// @vitest-environment node
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RATE_LIMIT_PROBE } from "./stub-assistant.ts";
import { createStubHandler } from "./stub-handler.ts";

// The stub mirrors the upstream contracts the BFF relays unchanged, so the web cannot drift from them unnoticed.
let server: Server;
let base = "";
let cookie = "";

async function call(method: string, path: string, body?: unknown, noKey = false) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cookie) headers["Cookie"] = cookie;
  if ((method === "POST" || method === "PATCH") && !noKey) headers["Idempotency-Key"] = crypto.randomUUID();
  const r = await fetch(`${base}/api/storefront${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const set = r.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0] ?? "";
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
}

beforeAll(async () => {
  const stub = createStubHandler();
  server = createServer((req, res) => void stub(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("stub BFF contract", () => {
  it("answers 400 idempotency-key-required on a POST/PATCH without the header, and 400 idempotency-key-invalid for a bad key", async () => {
    const missing = await call("POST", "/carts", undefined, true);
    expect(missing.status).toBe(400);
    expect(String(missing.json["type"])).toMatch(/idempotency-key-required$/);
    const r = await fetch(`${base}/api/storefront/carts`, { method: "POST", headers: { "Idempotency-Key": "x".repeat(129) } });
    expect(r.status).toBe(400);
    expect(String(((await r.json()) as { type: string }).type)).toMatch(/idempotency-key-invalid$/);
  });

  it.each([
    ["POST", "/products/item-kettle:delivery-dates"],
    ["POST", "/carts/c1/destination"],
    ["POST", "/carts/c1/delivery:quote"],
    ["POST", "/carts/c1/delivery:select"],
    ["POST", "/checkout/s1:confirm"],
    ["POST", "/orders/o1:cancel"],
  ])("retired route %s %s is gone", async (method, path) => {
    expect([404, 405]).toContain((await call(method, path, {})).status);
  });

  it("answers 422 session-required for GET /carts without a shopper session", async () => {
    expect((await call("GET", "/carts?state=OPEN")).status).toBe(422);
  });

  it("serves the category tree with purchasable counts and media on the request's host", async () => {
    const { json } = await call("GET", "/categories");
    const cats = json["categories"] as unknown as { categoryId: string; parentId?: string; name: string; purchasableCount: number }[];
    expect(cats.find((c) => c.name === "Kitchen & Dining")).toMatchObject({ categoryId: "cat-kitchen-dining", purchasableCount: 3 });
    expect(cats.filter((c) => !c.parentId)).toHaveLength(13);
    const { json: found } = await call("GET", "/products?categoryId=cat-kitchen-dining");
    const hits = found["items"] as unknown as { primaryMedia: { url: string }; categoryPath: string[] }[];
    expect(hits).toHaveLength(3);
    expect(hits[0]?.primaryMedia.url).toBe(`${base}/media/departments/kitchen-dining.svg`);
    expect(hits[0]?.categoryPath[0]).toBe("Kitchen & Dining");
  });

  it("quotes delivery dates only for a served 3-character prefix: a full ZIP is DESTINATION_NOT_SERVED", async () => {
    const full = await call("POST", "/products/item-kettle/delivery-date-quotes", { postalPrefix: "78701" });
    expect(full.json["tiers"]).toEqual([]);
    expect(JSON.stringify(full.json["unavailable"])).toContain("DESTINATION_NOT_SERVED");
    const served = await call("POST", "/products/item-kettle/delivery-date-quotes", { postalPrefix: "787" });
    expect((served.json["tiers"] as unknown as unknown[]).length).toBeGreaterThan(0);
  });

  it("sends each tier's window as the real promise does: 14:00Z..02:00Z instants with the destination's timeZone", async () => {
    const { json } = await call("POST", "/products/item-kettle/delivery-date-quotes", { postalPrefix: "787" });
    const tiers = json["tiers"] as unknown as { tier: string; deliverByEarliest: string; deliverByLatest: string; timeZone: string }[];
    for (const t of tiers) {
      expect(t.timeZone).toBe("America/Chicago");
      expect(t.deliverByEarliest).toMatch(/T14:00:00Z$/);
      expect(t.deliverByLatest).toMatch(/T02:00:00Z$/);
    }
    const next = tiers.find((t) => t.tier === "NEXT_DAY");
    expect(Date.parse(next?.deliverByLatest ?? "") - Date.parse(next?.deliverByEarliest ?? "")).toBe(12 * 3_600_000);
  });

  it("rejects postalPrefix on the cart destination (strict decoder) and answers DESTINATION_NOT_SERVED for an unserved prefix", async () => {
    const { json: cart } = await call("POST", "/carts");
    const id = String(cart["cartId"]);
    await call("POST", `/carts/${id}/lines`, { catalogItemId: "item-kettle", quantity: 1 });
    const wrong = await call("PUT", `/carts/${id}/destination`, { postalPrefix: "787" });
    expect(wrong.status).toBe(400);
    expect(wrong.json["detail"]).toBe('json: unknown field "postalPrefix"');
    expect((await call("PUT", `/carts/${id}/destination`, { destinationPostalPrefix: "78701" })).status).toBe(200);
    const unserved = await call("POST", `/carts/${id}/delivery-quotes`);
    const quote = unserved.json["deliveryQuote"] as unknown as { groups: unknown[]; unavailable: { constraint: string }[] };
    expect(quote.groups).toEqual([]);
    expect(quote.unavailable[0]?.constraint).toBe("DESTINATION_NOT_SERVED");
    await call("PUT", `/carts/${id}/destination`, { destinationPostalPrefix: "787" });
    const served = await call("POST", `/carts/${id}/delivery-quotes`);
    const groups = (served.json["deliveryQuote"] as unknown as { groups: { offers: { offerId: string }[] }[] }).groups;
    expect(groups[0]?.offers.length).toBeGreaterThan(0);
    expect((await call("PUT", `/carts/${id}/delivery-selection`, { groupNo: 1, offerId: "stale" })).status).toBe(409);
    const selected = await call("PUT", `/carts/${id}/delivery-selection`, { groupNo: 1, offerId: groups[0]?.offers[0]?.offerId });
    expect(selected.json["checkoutReadiness"]).toMatchObject({ ready: true });
  });
});

describe("stub BFF POST /assistant/turns (pinned assistant contract, deterministic mode)", () => {
  const turn = (body: unknown, raw?: string) =>
    fetch(`${base}/api/storefront/assistant/turns`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
      body: raw ?? JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, json: (await r.json()) as Record<string, unknown> }));
  const ask = (text: string, extra: Record<string, unknown> = {}) => turn({ messages: [{ role: "shopper", text }], ...extra });

  it("is a safe POST: no Idempotency-Key needed; one product match brings exactly one add_to_cart proposal", async () => {
    const { status, json } = await ask("Find a desk lamp under $50");
    expect(status).toBe(200);
    expect(json).toMatchObject({ source: "deterministic", proposals: [{ kind: "add_to_cart", productId: "item-lamp", title: "Desk Lamp, Warm White", quantity: 1 }] });
    expect(json["products"]).toEqual([{ id: "item-lamp", title: "Desk Lamp, Warm White", priceMinor: 2599, currency: "USD", inStock: true, purchasable: true }]);
    expect(json["turnId"]).toMatch(/^turn-[0-9a-f]{24}$/);
    expect(json["handoff"]).toBeUndefined();
    expect(Object.keys(json).sort()).toEqual(["products", "proposals", "reply", "source", "turnId"]);
  });

  it("honours the price ceiling, proposes nothing for several or unpurchasable matches, and takes the quantity", async () => {
    expect((await ask("lamp under $20")).json["products"]).toEqual([]);
    const bags = await ask("show me bags");
    expect((bags.json["products"] as unknown[]).length).toBeGreaterThanOrEqual(1);
    const pen = await ask("fountain pen");
    expect(pen.json["products"]).toMatchObject([{ id: "item-pen", inStock: false, purchasable: false }]);
    expect(pen.json["proposals"]).toEqual([]);
    expect((await ask("add 2 kettle")).json["proposals"]).toMatchObject([{ productId: "item-kettle", quantity: 2 }]);
  });

  it("answers delivery questions from the postal prefix and hands off to the cart and checkout", async () => {
    expect(String((await ask("When would a coffee maker arrive?", { postalPrefix: "787" })).json["reply"])).toContain("next-day delivery");
    expect(String((await ask("When would it arrive?", { postalPrefix: "100" })).json["reply"])).toContain("do not deliver");
    const { json: cart } = await call("POST", "/carts");
    await call("POST", `/carts/${String(cart["cartId"])}/lines`, { catalogItemId: "item-mug", quantity: 2 });
    const mine = await ask("What's in my cart?");
    expect(mine.json["handoff"]).toEqual({ kind: "view_cart", path: "/cart" });
    expect(String(mine.json["reply"])).toContain("2 × Stoneware Mug Set (4)");
    expect((await ask("take me to checkout")).json["handoff"]).toEqual({ kind: "checkout", path: "/checkout" });
  });

  it.each([
    ["an unknown top-level field", { messages: [{ role: "shopper", text: "hi" }], shopperId: "x" }],
    ["an unknown message field", { messages: [{ role: "shopper", text: "hi", at: 1 }] }],
    ["messages that is not an array", { messages: "hi" }],
    ["a text that is not a string", { messages: [{ role: "shopper", text: 3 }] }],
  ])("answers 400 malformed-request for %s", async (_, body) => {
    const r = await turn(body);
    expect(r.status).toBe(400);
    expect(String(r.json["type"])).toMatch(/malformed-request$/);
  });

  it("answers 400 malformed-request for a body that is not JSON", async () => {
    expect((await turn(undefined, "{not json")).status).toBe(400);
  });

  const many = Array.from({ length: 21 }, (_, i) => ({ role: i % 2 === 0 ? "shopper" : "assistant", text: `m${i}` }));
  it.each([
    ["no messages field", {}],
    ["an empty transcript", { messages: [] }],
    ["more than 20 messages", { messages: many }],
    ["an unknown role", { messages: [{ role: "system", text: "hi" }] }],
    ["an empty text", { messages: [{ role: "shopper", text: "" }] }],
    ["a blank text", { messages: [{ role: "shopper", text: "  \n " }] }],
    ["a text with a NUL character", { messages: [{ role: "shopper", text: "a\u0000b" }] }],
    ["a text over 2000 characters", { messages: [{ role: "shopper", text: "a".repeat(2001) }] }],
    ["a last message from the assistant", { messages: [{ role: "shopper", text: "hi" }, { role: "assistant", text: "hello" }] }],
    ["a full ZIP as postalPrefix", { messages: [{ role: "shopper", text: "hi" }], postalPrefix: "78701" }],
  ])("answers 422 validation-failed for %s", async (_, body) => {
    const r = await turn(body);
    expect(r.status).toBe(422);
    expect(String(r.json["type"])).toMatch(/validation-failed$/);
  });

  it("accepts the 20-message maximum and a 2000-character text", async () => {
    const twenty = many.slice(1);
    twenty[19] = { role: "shopper", text: "a".repeat(2000) };
    expect((await turn({ messages: twenty })).status).toBe(200);
  });
});

describe("stub BFF 429 rate-limited and POST /assistant/feedback (pinned contract, BFF ADR 0011)", () => {
  const post = (path: string, body: unknown, raw?: string) =>
    fetch(`${base}/api/storefront${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: raw ?? JSON.stringify(body) });
  const turnId = "turn-0123456789abcdef01234567";

  it("answers the rate-limit probe turn with 429 rate-limited problem+json and an integer Retry-After", async () => {
    const r = await post("/assistant/turns", { messages: [{ role: "shopper", text: RATE_LIMIT_PROBE }] });
    expect(r.status).toBe(429);
    expect(r.headers.get("content-type")).toBe("application/problem+json");
    expect(r.headers.get("retry-after")).toMatch(/^[1-9]\d*$/);
    expect(await r.json()).toMatchObject({ type: "/problems/rate-limited", status: 429 });
  });

  it("accepts a rating with or without a reason: 202 with no body, no Idempotency-Key needed", async () => {
    for (const body of [{ turnId, rating: "up" }, { turnId, rating: "down", reason: "wrong_price_or_delivery" }]) {
      const r = await post("/assistant/feedback", body);
      expect(r.status).toBe(202);
      expect(await r.text()).toBe("");
    }
  });

  it.each<[string, string]>([
    ["an unknown field (no free text)", JSON.stringify({ turnId, rating: "down", comment: "bad" })],
    ["a wrong JSON type", JSON.stringify({ turnId: 7, rating: "up" })],
    ["a body that is not an object", "[1]"],
    ["broken JSON", "{oops"],
  ])("answers 400 malformed-request for %s", async (_, raw) => {
    const r = await post("/assistant/feedback", undefined, raw);
    expect(r.status).toBe(400);
    expect(((await r.json()) as { type: string }).type).toBe("/problems/malformed-request");
  });

  it.each([
    ["a missing turnId", { rating: "up" }],
    ["a turnId the assistant never mints", { turnId: "turn-1", rating: "up" }],
    ["a missing rating", { turnId }],
    ["a rating other than up or down", { turnId, rating: "meh" }],
    ["an unknown reason", { turnId, rating: "down", reason: "too_slow" }],
  ])("answers 422 validation-failed for %s", async (_, body) => {
    const r = await post("/assistant/feedback", body);
    expect(r.status).toBe(422);
    expect(((await r.json()) as { type: string }).type).toBe("/problems/validation-failed");
  });

  it("answers 405 for another method", async () => {
    expect((await fetch(`${base}/api/storefront/assistant/feedback`)).status).toBe(405);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as q from "./queries.ts";

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response("{}", { status: 200 })));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const last = () => {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { url, method: init.method, body: init.body as string | undefined, headers: init.headers as Record<string, string> };
};

describe("BFF operations hit only /api/storefront with the documented verbs", () => {
  const cases: [string, () => Promise<unknown>, string, string, unknown?][] = [
    ["searchProducts", () => q.searchProducts({ q: "mug", limit: 5 }), "GET", "/api/storefront/products?q=mug&limit=5"],
    ["searchProducts by category", () => q.searchProducts({ categoryId: "cat-1" }), "GET", "/api/storefront/products?categoryId=cat-1"],
    ["getProduct", () => q.getProduct("a/b"), "GET", "/api/storefront/products/a%2Fb"],
    ["listCategories", () => q.listCategories(), "GET", "/api/storefront/categories"],
    ["quoteDeliveryDates", () => q.quoteDeliveryDates("p1", "787"), "POST", "/api/storefront/products/p1/delivery-date-quotes", { postalPrefix: "787" }],
    ["createCart", () => q.createCart("act"), "POST", "/api/storefront/carts"],
    ["listCarts", () => q.listCarts(), "GET", "/api/storefront/carts?state=OPEN"],
    ["getCart", () => q.getCart("c1"), "GET", "/api/storefront/carts/c1"],
    ["addCartLine", () => q.addCartLine("c1", "i1", 2), "POST", "/api/storefront/carts/c1/lines", { catalogItemId: "i1", quantity: 2 }],
    ["setLineQuantity", () => q.setLineQuantity("c1", "i1", 3), "PATCH", "/api/storefront/carts/c1/lines/i1", { quantity: 3 }],
    ["removeLine", () => q.removeLine("c1", "i1"), "DELETE", "/api/storefront/carts/c1/lines/i1"],
    ["setDestination", () => q.setDestination("c1", "787"), "PUT", "/api/storefront/carts/c1/destination", { destinationPostalPrefix: "787" }],
    ["quoteCartDelivery", () => q.quoteCartDelivery("c1"), "POST", "/api/storefront/carts/c1/delivery-quotes"],
    ["selectCartDelivery", () => q.selectCartDelivery("c1", 1, "o1"), "PUT", "/api/storefront/carts/c1/delivery-selection", { groupNo: 1, offerId: "o1" }],
    ["openCheckout", () => q.openCheckout("addr-1"), "POST", "/api/storefront/checkout", { shipToAddressId: "addr-1" }],
    ["getCheckout", () => q.getCheckout("s1"), "GET", "/api/storefront/checkout/s1"],
    ["confirmCheckout", () => q.confirmCheckout("s1", "tok_approve"), "POST", "/api/storefront/checkout/s1/confirmations", { paymentMethodToken: "tok_approve" }],
    ["listOrders", () => q.listOrders("n1"), "GET", "/api/storefront/orders?cursor=n1"],
    ["getOrder", () => q.getOrder("o1"), "GET", "/api/storefront/orders/o1"],
    ["cancelOrder", () => q.cancelOrder("o1", "why"), "POST", "/api/storefront/orders/o1/cancellations", { reason: "why" }],
    ["createSession", () => q.createSession("a@example.test"), "POST", "/api/storefront/sessions", { email: "a@example.test" }],
    ["registerShopper", () => q.registerShopper({ email: "a@example.test" }), "POST", "/api/storefront/shoppers", { email: "a@example.test" }],
    ["getMe", () => q.getMe(), "GET", "/api/storefront/me"],
    ["addMyAddress", () => q.addMyAddress({ line1: "x" }), "POST", "/api/storefront/me/addresses", { line1: "x" }],
    ["recordAssistantFeedback", () => q.recordAssistantFeedback({ turnId: "turn-0123456789abcdef01234567", rating: "down", reason: "wrong_product" }), "POST", "/api/storefront/assistant/feedback", { turnId: "turn-0123456789abcdef01234567", rating: "down", reason: "wrong_product" }],
    ["takeAssistantTurn", () => q.takeAssistantTurn({ messages: [{ role: "shopper", text: "hi" }], postalPrefix: "787" }), "POST", "/api/storefront/assistant/turns", { messages: [{ role: "shopper", text: "hi" }], postalPrefix: "787" }],
  ];
  it.each(cases)("%s", async (_n, run, method, url, body) => {
    await run();
    const c = last();
    expect(c.method).toBe(method);
    expect(c.url).toBe(url);
    if (body) expect(JSON.parse(c.body ?? "null")).toEqual(body);
  });

  it("sends the cart destination as exactly {destinationPostalPrefix}: shopping-cart's strict decoder rejects postalPrefix", async () => {
    await q.setDestination("c1", "787", "act-9");
    expect(Object.keys(JSON.parse(last().body ?? "{}"))).toEqual(["destinationPostalPrefix"]);
    expect(last().method).toBe("PUT");
    expect(last().headers["Idempotency-Key"]).toBeUndefined();
  });

  it("sends a fresh Idempotency-Key on every POST and PATCH, never the retired X-Action-Id, and none on GET/PUT/DELETE", async () => {
    await q.addCartLine("c1", "i1", 1);
    const a = last().headers["Idempotency-Key"];
    await q.addCartLine("c1", "i1", 1);
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(last().headers["Idempotency-Key"]).not.toBe(a);
    await q.setLineQuantity("c1", "i1", 2);
    expect(last().headers["Idempotency-Key"]).toBeTruthy();
    await q.setDestination("c1", "787");
    expect(last().headers["Idempotency-Key"]).toBeUndefined();
    expect(last().headers["X-Action-Id"]).toBeUndefined();
  });

  it("passes the optional cartId and action ids through", async () => {
    await q.openCheckout("addr-1", "c9", "act-1");
    expect(JSON.parse(last().body ?? "{}")).toEqual({ shipToAddressId: "addr-1", cartId: "c9" });
    expect(last().headers["Idempotency-Key"]).toBe("act-1");
  });

  it("sends the assistant turn with the per-click key; its deadline outlasts the BFF's 25 s turn budget", async () => {
    await q.takeAssistantTurn({ messages: [{ role: "shopper", text: "hi" }] }, "act-7");
    expect(last().headers["Idempotency-Key"]).toBe("act-7");
    expect(q.ASSISTANT_TIMEOUT_MS).toBeGreaterThan(30_000);
  });

  it("records assistant feedback with an empty 202 answer", async () => {
    fetchMock.mockImplementationOnce(() => Promise.resolve(new Response(null, { status: 202 })));
    await expect(q.recordAssistantFeedback({ turnId: "turn-0123456789abcdef01234567", rating: "up" })).resolves.toBeNull();
  });
});

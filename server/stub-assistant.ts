import { PRODUCTS, byId, type StubProduct } from "./fixtures.ts";
import { isServed } from "./stub-delivery.ts";
import { nextId } from "./stub-state.ts";
import { isMalformed, ok, problem, unknownField, type Ctx, type Reply } from "./stub.ts";

// POST /assistant/turns as storefront-bff answers it in ASSISTANT_MODE=deterministic (BFF ADR 0010):
// a stateless turn over the client's transcript. The request is decoded strictly (unknown field or a
// wrong JSON type: 400 malformed-request; transcript rules: 422 validation-failed), and the answer
// comes from the stub catalogue with source "deterministic". Nothing is stored, the key is optional.
// POST /assistant/feedback (BFF ADR 0011) is decoded as strictly and answers 202 with no body.
const MAX_MESSAGES = 20;
const MAX_TEXT = 2000;
const MAX_PRODUCTS = 6;
const PREFIX = /^[A-Za-z0-9]{3}$/;
const TURN_ID = /^turn-[0-9a-f]{24}$/;
const REASONS = ["wrong_product", "wrong_price_or_delivery", "unhelpful", "unsafe", "other"];

/**
 * Stub-only trigger for the BFF's 429 (ADR 0011): a turn whose last shopper message is exactly this text is refused
 * as rate-limited with Retry-After, so the e2e journey can show the drawer's wait message deterministically.
 */
export const RATE_LIMIT_PROBE = "stub: rate limit probe";
export const PROBE_RETRY_AFTER_SECONDS = 2;
const rateLimited = (): Reply => ({
  ...problem(429, "rate-limited", "Too many assistant requests from this client", "retry after the number of seconds in Retry-After"),
  headers: { "Retry-After": String(PROBE_RETRY_AFTER_SECONDS) },
});
const STOP = new Set(["the", "and", "for", "find", "show", "need", "want", "with", "under", "below", "less", "than", "over", "about", "some", "any", "what", "whats", "when", "where", "would", "will", "could", "can", "does", "how", "much", "arrive", "arrives", "deliver", "delivery", "delivered", "ship", "shipping", "get", "buy", "add", "please", "you", "your", "have", "has", "there", "this", "that", "looking", "like", "cheap", "price", "cost", "one", "two", "item", "items"]);

const malformedRequest = (detail: string) => problem(400, "malformed-request", "Malformed request", detail);
const invalid = (detail: string) => problem(422, "validation-failed", "Validation failed", detail);

type Message = { role: "shopper" | "assistant"; text: string };

/** The request rules of AssistantTurnRequest: a Reply when the body breaks one, else the decoded request. */
function decode(body: Record<string, unknown>): Reply | { messages: Message[]; postalPrefix?: string } {
  if (isMalformed(body)) return malformedRequest("request body must be a JSON object");
  const extra = unknownField(body, ["messages", "postalPrefix"]);
  if (extra) return extra;
  const raw = body["messages"];
  if (raw === undefined) return invalid("messages is required");
  if (!Array.isArray(raw)) return malformedRequest("json: messages must be an array");
  if (raw.length < 1 || raw.length > MAX_MESSAGES) return invalid(`messages must hold 1 to ${MAX_MESSAGES} entries`);
  const messages: Message[] = [];
  for (const [i, m] of raw.entries()) {
    if (typeof m !== "object" || m === null || Array.isArray(m)) return malformedRequest(`json: messages[${i}] must be an object`);
    const bad = unknownField(m as Record<string, unknown>, ["role", "text"]);
    if (bad) return bad;
    const { role, text } = m as Record<string, unknown>;
    if ((role !== undefined && typeof role !== "string") || (text !== undefined && typeof text !== "string")) return malformedRequest(`json: messages[${i}] role and text must be strings`);
    if (role !== "shopper" && role !== "assistant") return invalid(`messages[${i}].role must be shopper or assistant`);
    const length = Array.from(text ?? "").length;
    if (length < 1 || length > MAX_TEXT) return invalid(`messages[${i}].text must be 1 to ${MAX_TEXT} characters`);
    if ((text ?? "").trim() === "" || (text ?? "").includes("\u0000")) return invalid(`messages[${i}].text must not be blank or hold a NUL character`);
    messages.push({ role, text: text as string });
  }
  if (messages.at(-1)?.role !== "shopper") return invalid("the last message must be the shopper's");
  const prefix = body["postalPrefix"];
  if (prefix === undefined) return { messages };
  if (typeof prefix !== "string") return malformedRequest("json: postalPrefix must be a string");
  if (!PREFIX.test(prefix)) return invalid("postalPrefix must be 3 letters or digits");
  return { messages, postalPrefix: prefix };
}

const usd = (minor: number) => `$${(minor / 100).toFixed(2)}`;
const words = (s: string) => s.toLowerCase().replace(/[’']/g, "").split(/[^a-z0-9]+/).filter(Boolean);
const stem = (w: string) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w);

/** Catalogue hits for the shopper's words: the best-scoring titles, within an "under $N" ceiling. */
function search(text: string): { terms: string[]; hits: StubProduct[] } {
  const terms = [...new Set(words(text).filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w)).map(stem))];
  const ceiling = /(?:under|below|less than|up to)\s*\$?\s*(\d+(?:\.\d{1,2})?)/i.exec(text);
  const max = ceiling ? Math.round(Number(ceiling[1]) * 100) : Number.MAX_SAFE_INTEGER;
  const scored = PRODUCTS.filter((p) => p.priceMinor <= max)
    .map((p) => ({ p, score: terms.filter((t) => words(p.title).map(stem).includes(t)).length }))
    .filter((x) => x.score > 0);
  const best = Math.max(0, ...scored.map((x) => x.score));
  return { terms, hits: scored.filter((x) => x.score === best).map((x) => x.p).slice(0, MAX_PRODUCTS) };
}

function deliveryLine(prefix: string | undefined): string {
  if (!prefix) return "Set your ZIP code under \"Deliver to\" and I can tell you when it would arrive.";
  if (!isServed(prefix)) return `We do not deliver to the ${prefix} area yet.`;
  return `To the ${prefix} area: next-day delivery is available, and standard delivery takes 4 to 6 days.`;
}

function cartReply(ctx: Ctx): string {
  const cart = ctx.state.c ? ctx.store.carts.get(ctx.state.c) : undefined;
  const lines = cart?.state === "OPEN" ? cart.lines : [];
  if (lines.length === 0) return "Your cart is empty.";
  const rows = lines.map((l) => `- ${l.quantity} × ${byId(l.catalogItemId)?.title ?? l.catalogItemId}`);
  return `Your cart has ${lines.reduce((n, l) => n + l.quantity, 0)} item(s):\n${rows.join("\n")}`;
}

/** A turn id in the shape the BFF mints (turn- and 24 lower-case hex digits), from the stub's counter. */
const turnId = (ctx: Ctx): string => `turn-${Number(nextId(ctx.store, "t").slice(2)).toString(16).padStart(24, "0")}`;

function answer(ctx: Ctx, text: string, prefix: string | undefined) {
  const base = { turnId: turnId(ctx), products: [] as unknown[], proposals: [] as unknown[], source: "deterministic" as const };
  const lower = text.toLowerCase();
  if (/\bcheck ?out\b/.test(lower)) return { ...base, reply: "You can review your order and pay at checkout.", handoff: { kind: "checkout", path: "/checkout" } };
  if (/\b(cart|basket)\b/.test(lower)) return { ...base, reply: cartReply(ctx), handoff: { kind: "view_cart", path: "/cart" } };
  const { terms, hits } = search(text);
  const asksDelivery = /\b(arriv\w*|deliver\w*|ship\w*)\b/.test(lower);
  const lines: string[] = [];
  if (hits.length > 0) lines.push(`I found ${hits.length} product${hits.length === 1 ? "" : "s"} for "${terms.join(" ")}":`, ...hits.map((p) => `- ${p.title}, ${usd(p.priceMinor)}`));
  else if (terms.length > 0) lines.push(`I could not find products for "${terms.join(" ")}". Try another word, such as "kettle" or "backpack".`);
  if (asksDelivery) lines.push(deliveryLine(prefix));
  if (lines.length === 0) lines.push("I can search products, check delivery dates and read your cart. What are you looking for?");
  const qty = /\b(?:add|buy|get)\s+(\d{1,2})\b/i.exec(text);
  const quantity = Math.min(99, Math.max(1, Number(qty?.[1] ?? "1")));
  const only = hits.length === 1 && hits[0]?.inStock ? hits[0] : undefined;
  return {
    ...base,
    reply: lines.join("\n"),
    products: hits.map((p) => ({ id: p.id, title: p.title, priceMinor: p.priceMinor, currency: "USD", inStock: p.inStock, purchasable: p.inStock })),
    proposals: only ? [{ kind: "add_to_cart", productId: only.id, title: only.title, quantity, reason: `It matches "${terms.join(" ")}" and is in stock.` }] : [],
  };
}

/** POST /assistant/feedback (AssistantFeedbackRequest): strict decode, 202 with no body; nothing is stored. */
function feedback(body: Record<string, unknown>): Reply {
  if (isMalformed(body)) return malformedRequest("request body must be a JSON object");
  const extra = unknownField(body, ["turnId", "rating", "reason"]);
  if (extra) return extra;
  const { turnId: id, rating, reason } = body;
  if ([id, rating, reason].some((v) => v !== undefined && typeof v !== "string")) return malformedRequest("json: turnId, rating and reason must be strings");
  if (typeof id !== "string" || !TURN_ID.test(id)) return invalid("turnId must be turn- and 24 lower-case hex digits");
  if (rating !== "up" && rating !== "down") return invalid("rating must be up or down");
  if (reason !== undefined && !REASONS.includes(reason as string)) return invalid(`reason must be one of ${REASONS.join(", ")}`);
  return { status: 202 };
}

export function assistantRoutes(ctx: Ctx): Reply | null {
  if (ctx.path !== "/assistant/turns" && ctx.path !== "/assistant/feedback") return null;
  if (ctx.method !== "POST") return problem(405, "method-not-allowed", "Method not allowed");
  if (ctx.path === "/assistant/feedback") return feedback(ctx.body);
  const req = decode(ctx.body);
  if ("status" in req) return req;
  const last = req.messages.at(-1)?.text ?? "";
  if (last.trim() === RATE_LIMIT_PROBE) return rateLimited();
  return ok(answer(ctx, last, req.postalPrefix));
}

import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { beforeEach, describe, expect } from "vitest";
import { P } from "~/test/fc.ts";
import { ApiError } from "./api.ts";
import { MAX_MESSAGES, MAX_TEXT, type AssistantTurn } from "./assistant-types.ts";
import {
  DEFAULT_RETRY_SECONDS, FEEDBACK_REASONS, TRANSCRIPT_KEY, capTranscript, cleanText, handoffLink, rateLimitMessage, rateLimitSeconds, readTranscript, turnErrorMessage, turnRequest, writeTranscript,
  type ChatEntry,
} from "./assistant.ts";

const roleArb = fc.constantFrom("shopper", "assistant");
const entry: fc.Arbitrary<ChatEntry> = fc.record(
  {
    role: roleArb,
    text: fc.string({ unit: "grapheme", maxLength: 12, size: "max" }),
    feedback: fc.record({ rating: fc.constantFrom("up", "down"), reason: fc.constantFrom(...FEEDBACK_REASONS.map((r) => r.value)) }, { requiredKeys: ["rating"] }),
  },
  { requiredKeys: ["role", "text"] },
);
const entries = fc.array(entry, { maxLength: 60, size: "max" });
// Text that trips the cleaning: NULs, edge whitespace, astral characters, and runs around the 2000-character cut
// (where a space can end up last).
const typed = fc.oneof(
  fc.string({ unit: "grapheme", maxLength: 40, size: "max" }),
  fc.array(fc.constantFrom("a", " ", "\u0000", "\n", "\u{1F600}", "\u00e9", "\u2003"), { maxLength: 30, size: "max" }).map((a) => a.join("")),
  fc.integer({ min: 1996, max: 2008 }).chain((n) => fc.array(fc.constantFrom("x", " ", "x", "\u{1F600}"), { minLength: n, maxLength: n }).map((a) => a.join(""))),
);

beforeEach(() => sessionStorage.clear());

describe("assistant transcript (properties)", () => {
  it.prop([entries, fc.integer({ min: 1, max: 30 })], P)("capTranscript keeps at most max entries, a suffix of the input, opening with the shopper", (es, max) => {
    const out = capTranscript(es, max);
    expect(out.length).toBeLessThanOrEqual(max);
    expect(es.slice(es.length - out.length)).toEqual(out);
    if (out.length > 0) expect(out[0]?.role).toBe("shopper");
  });

  it.prop([entries, fc.integer({ min: 1, max: 30 })], P)("capTranscript is idempotent, and does nothing to a transcript that already fits", (es, max) => {
    const once = capTranscript(es, max);
    expect(capTranscript(once, max)).toEqual(once);
    if (es.length <= max && es[0]?.role === "shopper") expect(once).toEqual(es);
  });

  it.prop([entries], P)("capTranscript drops the OLDEST exchange first: the newest entry survives whenever anything does", (es) => {
    const out = capTranscript(es);
    if (out.length > 0) expect(out.at(-1)).toBe(es.at(-1));
  });

  it.prop([entries], P)("write then read gives the capped transcript back", (es) => {
    writeTranscript(es);
    expect(readTranscript()).toEqual(capTranscript(es));
  });

  it.prop([fc.oneof(fc.jsonValue(), fc.string(), fc.array(fc.jsonValue()), fc.array(fc.record({ role: fc.jsonValue(), text: fc.jsonValue(), feedback: fc.jsonValue() })))], P)(
    "readTranscript survives whatever sits in sessionStorage and only returns well-formed, capped entries",
    (stored) => {
      sessionStorage.setItem(TRANSCRIPT_KEY, typeof stored === "string" ? stored : JSON.stringify(stored));
      const out = readTranscript();
      expect(out.length).toBeLessThanOrEqual(MAX_MESSAGES);
      if (out.length > 0) expect(out[0]?.role).toBe("shopper");
      for (const e of out) {
        expect(["shopper", "assistant"]).toContain(e.role);
        expect(typeof e.text).toBe("string");
        if (e.feedback !== undefined) expect(["up", "down"]).toContain(e.feedback.rating);
      }
    },
  );
});

describe("assistant text and requests (properties)", () => {
  it.prop([typed], P)("cleanText never leaves a NUL, trims, keeps at most 2000 characters, and cleaning twice changes nothing", (t) => {
    const c = cleanText(t);
    expect(c).not.toContain("\u0000");
    expect(c).toBe(c.trim());
    expect(Array.from(c).length).toBeLessThanOrEqual(MAX_TEXT);
    expect(cleanText(c)).toBe(c);
  });

  it.prop([typed], P)("cleanText keeps what the shopper wrote: it is a prefix of the text without NULs, trimmed", (t) => {
    const c = cleanText(t);
    expect(t.replaceAll("\u0000", "").trim().startsWith(c)).toBe(true);
  });

  it.prop([entries, fc.option(fc.string({ maxLength: 5, size: "max" }), { nil: null })], P)("turnRequest respects the contract's limits and never sends a full ZIP as the prefix", (es, prefix) => {
    const req = turnRequest(es, prefix);
    expect(req.messages.length).toBeLessThanOrEqual(MAX_MESSAGES);
    for (const m of req.messages) {
      expect(m.text).not.toBe("");
      expect(Array.from(m.text).length).toBeLessThanOrEqual(MAX_TEXT);
    }
    if (req.postalPrefix !== undefined) expect(req.postalPrefix).toMatch(/^[A-Za-z0-9]{3}$/);
    if (prefix && /^[A-Za-z0-9]{3}$/.test(prefix)) expect(req.postalPrefix).toBe(prefix);
    expect(Object.keys(req).every((k) => k === "messages" || k === "postalPrefix")).toBe(true);
  });

  it.prop([entries], P)("turnRequest keeps the transcript's order and roles", (es) => {
    const req = turnRequest(es);
    const kept = capTranscript(es).filter((e) => cleanText(e.text) !== "");
    expect(req.messages.map((m) => m.role)).toEqual(kept.map((e) => e.role));
  });
});

describe("assistant errors and hand-offs (properties)", () => {
  const apiError = fc.record({ status: fc.oneof(fc.constant(429), fc.constantFrom(500, 503, 504), fc.integer({ min: 400, max: 599 })), retry: fc.option(fc.integer({ min: 1, max: 999_999 }), { nil: null }) }).map(({ status, retry }) => new ApiError(status, null, retry));
  const anyError = fc.oneof(apiError, fc.anything(), fc.constant(new DOMException("t", "TimeoutError")), fc.constant(new DOMException("a", "AbortError")), fc.constant(new Error("x")));

  it.prop([anyError], P)("turnErrorMessage always returns text for the shopper, never throws", (e) => {
    const m = turnErrorMessage(e);
    expect(typeof m).toBe("string");
    expect(m.length).toBeGreaterThan(0);
  });

  it.prop([anyError], P)("rateLimitSeconds is a positive whole number exactly for a 429, else null", (e) => {
    const s = rateLimitSeconds(e);
    if (e instanceof ApiError && e.status === 429) {
      expect(Number.isInteger(s) && (s as number) >= 1).toBe(true);
      expect(s).toBe(e.retryAfterSeconds ?? DEFAULT_RETRY_SECONDS);
    } else expect(s).toBeNull();
  });

  it.prop([fc.integer({ min: 1, max: 999_999 })], P)("rateLimitMessage names the wait and is singular only for 1", (n) => {
    expect(rateLimitMessage(n)).toContain(`${n} ${n === 1 ? "second" : "seconds"}.`);
  });

  it.prop([fc.jsonValue()], P)("handoffLink only ever links the two paths the contract names, whatever the BFF sent", (j) => {
    const link = handoffLink({ handoff: j } as unknown as AssistantTurn);
    if (link) expect(["/cart", "/checkout"]).toContain(link.to);
  });

  it.prop([fc.constantFrom("view_cart", "checkout"), fc.string({ maxLength: 12 })], P)("a hand-off kind with a path other than its own is refused (no open redirect)", (kind, path) => {
    const own = kind === "view_cart" ? "/cart" : "/checkout";
    const link = handoffLink({ handoff: { kind, path } } as unknown as AssistantTurn);
    expect(link === null).toBe(path !== own);
  });
});

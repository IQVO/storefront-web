import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { P, isoInstantArb, tierArb } from "~/test/fc.ts";
import { isInDoubt, offerById, outcomeMessage, reviewGroups } from "./checkout.ts";
import type { Cart, CheckoutSession, QuotedOffer, SessionState } from "./types.ts";

const STATES: SessionState[] = ["OPEN", "AUTHORIZING", "DECLINED", "PLACING", "REQUOTE_REQUIRED", "COMPLETED", "EXPIRED", "FAILED"];
const noteworthy = new Set<string>(["DECLINED", "REQUOTE_REQUIRED", "EXPIRED", "FAILED"]);

const offerId = fc.constantFrom("o1", "o2", "o3", "o4", "o5");
const offer: fc.Arbitrary<QuotedOffer> = fc.record({ offerId, groupNo: fc.integer({ min: 1, max: 3 }), tier: tierArb, deliverByEarliest: isoInstantArb, deliverByLatest: isoInstantArb, expiresAt: isoInstantArb });
const lineNos = fc.array(fc.integer({ min: 0, max: 5 }), { maxLength: 4 });
const quoteGroup = fc.record({ groupNo: fc.integer({ min: 1, max: 3 }), lineNos, offers: fc.array(offer, { maxLength: 3 }) });
const cart: fc.Arbitrary<Cart> = fc.record(
  {
    cartId: fc.constant("c1"),
    state: fc.constant("OPEN"),
    lines: fc.array(fc.record({ catalogItemId: fc.constantFrom("a", "b", "c"), quantity: fc.integer({ min: 1, max: 9 }) }), { maxLength: 5 }),
    version: fc.constant(1),
    deliveryQuote: fc.record({ groups: fc.array(quoteGroup, { maxLength: 3 }), unavailableTiers: fc.constant([]), quotedAt: isoInstantArb }),
    selections: fc.array(fc.record({ groupNo: fc.integer({ min: 1, max: 3 }), offerId }), { maxLength: 3 }),
  },
  { requiredKeys: ["cartId", "state", "lines", "version"] },
);
const session: fc.Arbitrary<CheckoutSession> = fc.record(
  {
    sessionId: fc.constant("s1"),
    state: fc.constantFrom(...STATES),
    cartId: fc.constant("c1"),
    shopperId: fc.constant("sh"),
    shipToAddressId: fc.constant("ad"),
    lines: fc.array(fc.record({ lineNo: fc.integer({ min: 0, max: 5 }), catalogItemId: fc.constantFrom("a", "b"), quantity: fc.integer({ min: 1, max: 5 }) }), { maxLength: 5 }),
    groups: fc.array(fc.record({ groupNo: fc.integer({ min: 1, max: 3 }), offerId, tier: tierArb, lineNos, amountMinor: fc.nat(10_000) }), { maxLength: 3 }),
    quoteExpiresAt: isoInstantArb,
    failureCode: fc.option(fc.string({ maxLength: 8 }), { nil: null }),
    version: fc.constant(1),
  },
  { requiredKeys: ["sessionId", "state", "cartId", "shopperId", "shipToAddressId", "lines", "groups", "quoteExpiresAt", "version"] },
);
const maybeCart = fc.option(cart, { nil: undefined });

describe("checkout (properties)", () => {
  it.prop([session], P)("outcomeMessage speaks exactly for the sessions that did not succeed and are not still going", (s) => {
    const m = outcomeMessage(s);
    expect(m !== null).toBe(noteworthy.has(s.state));
    if (s.state === "FAILED" && s.failureCode) expect(m).toContain(s.failureCode);
    if (m !== null) expect(m).toMatch(/\.$/);
  });

  it.prop([fc.constantFrom(...STATES), fc.string({ maxLength: 8 })], P)("isInDoubt is true only while the placement is unsettled", (state, other) => {
    expect(isInDoubt(state)).toBe(state === "PLACING" || state === "AUTHORIZING");
    expect(isInDoubt(other)).toBe(other === "PLACING" || other === "AUTHORIZING");
  });

  it.prop([fc.option(cart, { nil: null }), fc.option(offerId, { nil: "zz" }).map((x) => x ?? "zz")], P)("offerById finds an offer that really is in the quote, with the id asked for, or nothing", (c, id) => {
    const found = offerById(c, id);
    const all = (c?.deliveryQuote?.groups ?? []).flatMap((g) => g.offers);
    if (found) {
      expect(found.offerId).toBe(id);
      expect(all).toContain(found);
    } else expect(all.some((o) => o.offerId === id)).toBe(false);
  });

  it.prop([maybeCart, fc.option(session, { nil: undefined })], P)("reviewGroups never throws, whatever mix of cart and session the pages hold", (c, s) => {
    const groups = reviewGroups(c, s);
    expect(Array.isArray(groups)).toBe(true);
  });

  it.prop([maybeCart, session], P)("with a session, one review group per session group, in order, listing only lines the session has", (c, s) => {
    const groups = reviewGroups(c, s);
    expect(groups.map((g) => g.groupNo)).toEqual(s.groups.map((g) => g.groupNo));
    groups.forEach((g, i) => {
      const want = (s.groups[i]?.lineNos ?? []).filter((n) => s.lines.some((l) => l.lineNo === n));
      expect(g.lines).toHaveLength(want.length);
      expect(g.tier).toBe(s.groups[i]?.tier);
      for (const l of g.lines) expect(s.lines.map((x) => x.catalogItemId)).toContain(l.catalogItemId);
    });
  });

  it.prop([cart], P)("without a session, one review group per selection, and every listed line is a line of the cart", (c) => {
    const groups = reviewGroups(c, null);
    expect(groups.map((g) => g.groupNo)).toEqual((c.selections ?? []).map((s) => s.groupNo));
    for (const g of groups) for (const l of g.lines) expect(c.lines).toContain(l);
  });
});

import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { P, TIERS, isoInstantArb, tierArb } from "~/test/fc.ts";
import { chargeText, effectiveCharge, hideDominatedOffers, pickPromise, tierLabel } from "./promise.ts";
import type { DeliveryTier, QuotedOffer } from "./types.ts";

const money = fc.record({ amountMinor: fc.integer({ min: 0, max: 100_000 }) }, { requiredKeys: ["amountMinor"] });
const window2 = fc.tuple(isoInstantArb, isoInstantArb).map(([a, b]) => (a <= b ? [a, b] : [b, a]) as [string, string]);

const deliveryTier = (tier: DeliveryTier["tier"]): fc.Arbitrary<DeliveryTier> =>
  fc.record(
    { tier: fc.constant(tier), win: window2, charge: fc.option(money, { nil: undefined }), freeOver: fc.option(money, { nil: undefined }), timeZone: fc.constantFrom("America/Chicago", "UTC", "Asia/Kolkata") },
    { requiredKeys: ["tier", "win"] },
  ).map(({ win, ...rest }) => ({ ...rest, deliverByEarliest: win[0], deliverByLatest: win[1] }) as DeliveryTier);

/** A quote carries each tier at most once. */
const tiers: fc.Arbitrary<DeliveryTier[]> = fc
  .subarray([...TIERS], { minLength: 1 })
  .chain((ts) => fc.tuple(...ts.map(deliveryTier)))
  .chain((arr) => fc.shuffledSubarray(arr, { minLength: arr.length, maxLength: arr.length }));

const key = (o: { chargeMinor: number | null; latest: string; earliest: string }) => [o.chargeMinor ?? Number.MAX_SAFE_INTEGER, o.latest, o.earliest];

describe("delivery promise (properties)", () => {
  it.prop([tiers, fc.integer({ min: 0, max: 1_000_000 })], P)("effectiveCharge: free at or over the threshold, else the tier's charge", (ts, order) => {
    for (const t of ts) {
      const c = effectiveCharge(t, order);
      const over = t.freeOver?.amountMinor;
      if (over !== undefined && order >= over) expect(c).toBe(0);
      else expect(c).toBe(t.charge?.amountMinor ?? null);
    }
  });

  it.prop([tiers, fc.integer({ min: 0, max: 1_000_000 }), fc.integer({ min: 0, max: 1_000_000 })], P)(
    "a bigger order never pays more for the same tier (charges only go down as the order grows)",
    (ts, a, b) => {
      const [lo, hi] = a <= b ? [a, b] : [b, a];
      for (const t of ts) {
        const cl = effectiveCharge(t, lo);
        const ch = effectiveCharge(t, hi);
        if (cl !== null && ch !== null) expect(ch).toBeLessThanOrEqual(cl);
        if (cl === 0) expect(ch).toBe(0);
      }
    },
  );

  it.prop([fc.array(tierArb, { maxLength: 0 }), fc.nat()], P)("no tiers, no promise", (ts, order) => {
    expect(pickPromise(ts as unknown as DeliveryTier[], order)).toBeNull();
  });

  it.prop([tiers, fc.integer({ min: 0, max: 1_000_000 })], P)("main is the cheapest option (unknown charge last), the earliest arrival on a tie", (ts, order) => {
    const { main, fastest } = pickPromise(ts, order)!;
    const opts = ts.map((t) => pickPromise([t], order)!.main);
    const cost = (o: { chargeMinor: number | null }) => o.chargeMinor ?? Number.MAX_SAFE_INTEGER;
    const cheapest = Math.min(...opts.map(cost));
    expect(cost(main)).toBe(cheapest);
    const arrivals = opts.filter((o) => cost(o) === cheapest).map((o) => `${o.latest}|${o.earliest}`).sort();
    expect(`${main.latest}|${main.earliest}`).toBe(arrivals[0]);
    // The fastest line, when shown, is another tier that arrives no later than any option.
    if (fastest) {
      expect(fastest.tier).not.toBe(main.tier);
      for (const o of opts) expect(`${fastest.latest}|${fastest.earliest}` <= `${o.latest}|${o.earliest}`).toBe(true);
    }
  });

  it.prop([tiers, fc.integer({ min: 0, max: 1_000_000 })], P)("the order of the quote does not change what the shopper is offered (cost and arrival of main and fastest)", (ts, order) => {
    const a = pickPromise(ts, order)!;
    const b = pickPromise([...ts].reverse(), order)!;
    expect(key(a.main)).toEqual(key(b.main));
    if (a.fastest && b.fastest) expect([a.fastest.latest, a.fastest.earliest]).toEqual([b.fastest.latest, b.fastest.earliest]);
  });

  it.prop([tiers, fc.integer({ min: 0, max: 1_000_000 })], P)("one tier is both the cheapest and the fastest: nothing extra to show", (ts, order) => {
    const [only] = ts;
    expect(pickPromise([only as DeliveryTier], order)?.fastest).toBeNull();
  });

  it.prop([fc.option(fc.integer({ min: 0, max: 100_000 }), { nil: null }), fc.string({ maxLength: 4 })], P)("chargeText: unknown is null, zero is FREE, else the formatted charge", (chargeMinor, currency) => {
    const t = chargeText({ chargeMinor, currency }, (m, c) => `${c}${m}`);
    if (chargeMinor === null) expect(t).toBeNull();
    else if (chargeMinor === 0) expect(t).toBe("FREE");
    else expect(t).toBe(`${currency}${chargeMinor}`);
  });

  it.prop([fc.oneof(fc.string(), fc.constantFrom("constructor", "toString", "valueOf", "__proto__", "hasOwnProperty"))], P)("tierLabel always answers text: the label of a known tier, else the raw value", (t) => {
    expect(typeof tierLabel(t)).toBe("string");
    if (!(TIERS as readonly string[]).includes(t)) expect(tierLabel(t)).toBe(t);
  });
});

// Windows drawn from a few days only, so ties and dominance are common (random instants almost never tie).
const FEW_DAYS = ["2030-01-05T00:00:00Z", "2030-01-06T00:00:00Z", "2030-01-07T00:00:00Z"] as const;
const fewWindows = fc.tuple(fc.constantFrom(...FEW_DAYS), fc.constantFrom(...FEW_DAYS)).map(([a, b]) => (a <= b ? [a, b] : [b, a]) as [string, string]);
const offerArb = (id: string): fc.Arbitrary<QuotedOffer> =>
  fc.record({
    offerId: fc.constant(id),
    groupNo: fc.constant(1),
    tier: tierArb,
    win: fc.oneof(fewWindows, window2),
    expiresAt: isoInstantArb,
  }).map(({ win, ...r }) => ({ ...r, deliverByEarliest: win[0], deliverByLatest: win[1] }));

const offers: fc.Arbitrary<QuotedOffer[]> = fc
  .uniqueArray(fc.stringMatching(/^o[0-9]{1,3}$/), { maxLength: 7 })
  .chain((ids) => fc.tuple(...ids.map(offerArb)).map((x) => x as QuotedOffer[]));
const chargeTable = fc.record(Object.fromEntries(TIERS.map((t) => [t, fc.option(fc.constantFrom(0, 499, 799, 1299), { nil: null })])) as Record<(typeof TIERS)[number], fc.Arbitrary<number | null>>);

describe("hideDominatedOffers (properties)", () => {
  const run = (os: QuotedOffer[], table: Record<string, number | null>, sel?: string) => hideDominatedOffers(os, (t) => table[t] ?? null, sel);

  it.prop([offers, chargeTable], P)("keeps a subsequence of the offers, in the same order", (os, table) => {
    const out = run(os, table);
    let i = 0;
    for (const o of out) {
      while (i < os.length && os[i] !== o) i++;
      expect(i).toBeLessThan(os.length);
      i++;
    }
  });

  it.prop([offers, chargeTable], P)("never hides everything: some offer always remains", (os, table) => {
    expect(run(os, table).length > 0).toBe(os.length > 0);
  });

  it.prop([offers, chargeTable, fc.nat(7)], P)("the selected offer is always kept, even one another offer beats", (os, table, k) => {
    const sel = os[k]?.offerId;
    const out = run(os, table, sel);
    for (const o of os) if (o.offerId === sel) expect(out).toContain(o);
  });

  it.prop([offers, chargeTable, fc.nat(7)], P)("idempotent: showing the survivors again hides nothing more", (os, table, k) => {
    const sel = os[k]?.offerId;
    const once = run(os, table, sel);
    expect(run(once, table, sel)).toEqual(once);
  });

  it.prop([offers, chargeTable], P)("a shown offer is never beaten by another shown offer (no dominated pair survives)", (os, table) => {
    const out = run(os, table);
    for (const x of out) for (const y of out) {
      if (x === y) continue;
      const cx = table[x.tier] ?? null;
      const cy = table[y.tier] ?? null;
      if (cx === null || cy === null) continue;
      const strictlyBetter = y.deliverByEarliest <= x.deliverByEarliest && y.deliverByLatest <= x.deliverByLatest && cy <= cx
        && (y.deliverByEarliest < x.deliverByEarliest || y.deliverByLatest < x.deliverByLatest || cy < cx);
      expect(strictlyBetter).toBe(false);
    }
  });

  it.prop([offers, chargeTable, fc.integer({ min: 0, max: 5 })], P)("the outcome does not depend on how the offers are ordered (as a set)", (os, table, rot) => {
    const rotated = [...os.slice(rot % (os.length || 1)), ...os.slice(0, rot % (os.length || 1))];
    const ids = (xs: QuotedOffer[]) => xs.map((o) => o.offerId).sort();
    expect(ids(run(rotated, table))).toEqual(ids(run(os, table)));
  });
});

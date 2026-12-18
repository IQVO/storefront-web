import * as fc from "fast-check";

/**
 * Property-based tests (`*.prop.test.ts[x]`, fast-check) run under the ordinary `vitest run`.
 * FC_RUNS raises the case count for CI (`npm run test:prop`, 2000) and the nightly (50000);
 * the default of 200 keeps `npm test` fast. fast-check prints the seed and the shrunk
 * counterexample on failure; replay with `{ seed, path }` from that report.
 */
export const FC_RUNS: number = (() => {
  const n = Number(process.env["FC_RUNS"]);
  return Number.isInteger(n) && n > 0 ? n : 200;
})();

/** The parameters every property passes: `it.prop([...], P)(name, fn)` or `fc.assert(prop, P)`. */
export const P = { numRuns: FC_RUNS };

/** Runs for the stateful (model-based) properties: one case is a whole command sequence. */
export const P_STATEFUL = { numRuns: FC_RUNS };

// --- shared arbitraries (domain-shaped data, never random DOM) -----------------------------------------

export const TIERS = ["SAME_DAY", "NEXT_DAY", "TWO_DAY", "STANDARD", "CONSOLIDATED"] as const;
export const tierArb = fc.constantFrom(...TIERS);

/** An instant as the BFF sends it: UTC ISO-8601 with seconds, years 2000-2100 (fixed width, so strings sort like instants). */
export const isoInstantArb: fc.Arbitrary<string> = fc
  .date({ min: new Date("2000-01-01T00:00:00Z"), max: new Date("2100-12-31T23:59:59Z"), noInvalidDate: true })
  .map((d) => `${d.toISOString().slice(0, 19)}Z`);

/** A calendar day, "YYYY-MM-DD" (the cart quote's date-only values). */
export const ymdArb: fc.Arbitrary<string> = isoInstantArb.map((s) => s.slice(0, 10));

/** IANA zones this runtime knows. */
export const knownZoneArb = fc.constantFrom(...Intl.supportedValuesOf("timeZone"), "UTC");

/** A short id/label of the shapes the BFF mints. */
export const idArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,30}$/);

export const minorArb = fc.integer({ min: 0, max: 100_000_000 });

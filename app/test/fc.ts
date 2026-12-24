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

/**
 * Seed of every property under StrykerJS (`npm run test:mutation`; Stryker sets STRYKER_MUTATOR_WORKER in its
 * workers). `@fast-check/vitest` names a property test "<label> (with seed=<seed>)": with a random seed the name
 * differs between Stryker's dry run and each mutant run, Stryker's per-test filter then matches nothing and every
 * `it.prop` is silently skipped, so the mutants it would kill survive. A fixed seed keeps the names stable.
 * `FC_SEED` replays a failure outside Stryker.
 */
export const STRYKER_SEED = 20261219;

export const FC_SEED: number | undefined = (() => {
  const raw = process.env["FC_SEED"] || (process.env["STRYKER_MUTATOR_WORKER"] === undefined ? undefined : String(STRYKER_SEED));
  const n = Number(raw);
  return raw !== undefined && Number.isInteger(n) ? n : undefined;
})();

const seeded = (numRuns: number): { numRuns: number; seed?: number } => (FC_SEED === undefined ? { numRuns } : { numRuns, seed: FC_SEED });

/** The parameters every property passes: `it.prop([...], P)(name, fn)` or `fc.assert(prop, P)`. */
export const P = seeded(FC_RUNS);

/** Runs for the stateful (model-based) properties: one case is a whole command sequence. */
export const P_STATEFUL = seeded(FC_RUNS);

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

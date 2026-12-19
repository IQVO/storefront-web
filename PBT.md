# Property-based tests (fast-check + vitest)

Fleet rule `property-and-fuzz-testing`, frontend flavour. The properties live next to the code as `*.prop.test.ts`
and run in the same vitest project as every other test (`npm test`). Nothing replaces the example tests: a property
states what must hold for **all** inputs, the examples pin the cases someone cared about.

## Running

| Command | What | Cases per property |
|---|---|---|
| `npm test` | everything, properties included | 200 (default) |
| `npm run test:prop` | only `*.prop.test.*` | `FC_RUNS` (default 200) |
| `FC_RUNS=2000 npm run test:prop` | CI job `prop-fuzz` | 2000 |
| `FC_RUNS=50000 npm run test:prop` | `fuzz-nightly.yml` (daily 03:30 UTC, `workflow_dispatch` input `runs`) | 50000 (about 5 minutes, peak about 1 GB per worker) |

`app/test/fc.ts` reads `FC_RUNS` (`P` for plain properties, `P_STATEFUL` for command sequences) and holds the shared
domain arbitraries. `vitest.config.ts` lifts the 5 s test timeout when `FC_RUNS > 1000`.

A failure prints the **seed and the shrunk counterexample** (fast-check). Replay: `fc.assert(prop, { seed, path })`, or
paste the counterexample into an example test. A failing nightly uploads the vitest output (artifact `fuzz-output`) and
opens or comments on the `harness:red` issue (`scripts/harness/red_issue.py fuzz`), like the Go services' nightly. It
never blocks a PR; the PR job `prop-fuzz` does.

Authoring notes (each cost a wrong green once):

- **Memory at high `FC_RUNS`.** The first nightly was killed by the runner (exit 143, no test failure): at 10000 cases
  `promise.prop` peaked at 24.3 GB and `dates.prop` at 21.0 GB, `action-id.prop` at 1.9 GB (50000: V8 heap OOM). Two causes,
  both measured (200000 `new Intl.DateTimeFormat` in a bare node loop: 2.9 GB RSS and 33 s, against 70 MB and 0.6 s
  with one formatter per zone). (1) An `Intl.DateTimeFormat` keeps ~15 KB of native ICU state that V8 does not count
  when it decides to collect, so a formatter built per call (`dates.ts` did, and `promiseDate` runs inside `promise`)
  or per generated case (oracles in `dates.prop.test.ts`) grows without bound: reuse one per (options, zone), never
  build one per case. (2) A hook rendered per case keeps its container in `document.body` until the end of the test
  (`unmount()` does not remove it): call `cleanup()` per case. No property was capped or loosened; if a future property
  is inherently heavy, cap it with a documented per-property `numRuns`, not by lowering `FC_RUNS`.
  Check: `FC_RUNS=50000 /usr/bin/time -l npm run test:prop` (macOS) or `-v` (Linux), max RSS under 3 GB per process.

- Bounded generators need `size: "max"` (`fc.string({ maxLength: 16, size: "max" })`). By default fast-check keeps a
  bounded string far shorter than its bound, which hid the 10-character and 2000-character edges of `cleanZip` and
  `cleanText` until the generator was changed.
- Always give unbounded `size: "max"` generators a `maxLength` (an unbounded one allocates until the worker dies).
- Random instants never tie. For dominance/tie logic draw from a few values (see `promise.prop.test.ts`).

## Properties

Every property was **mutation-checked**: the code under test was broken (about 90 mutants, listed under "Mutation
checks"), the property failed and shrank, and the code was restored. Two mutants are equivalent (below).

| Module | Properties |
|---|---|
| `money` | `formatMinor` never throws; `priceParts` round-trips (whole + cents rebuild `amountMinor`); `formatMinor` contains the parts; formatting is order-preserving; `formatMoney` fallback exactly when no price |
| `destination` | prefix is `""` or 3 upper-case alphanumerics; prefix idempotent and case-blind; `cleanZip` charset/length/trimmed; **`cleanZip` idempotent (finding)**; BFF prefix = prefix of the ZIP shown; short ZIPs keep the first 3 typed characters; **cookie round trip** `readDestination(destinationCookie(d)) == d` behind other cookies; `readDestination` never throws; cookie holds only `p` and `z` |
| `search-params` | `paramsFromUrl` total on hostile queries (page size fixed, integers >= 0, sort from the list, no unknown keys); **round trip** `paramsFromUrl(searchHref(p)) == p`; overrides applied, new page unless told; empty/false override removes a filter; `offsetFromUrl` |
| `cart-link` | `isCartId` equals an independent character-by-character oracle of the BFF rule (128-char edge, trailing newline); `cartIdSearch` carries every occurrence in order; `adoptLinkedCart`: BFF asked only for one well-formed id, nothing else adopted, outage rethrown |
| `order-status` | `trackStep` range, stopped stays stopped, package-order invariance, only delivered reaches the last step; `statusLabel` loses nothing; `canRequestCancel` locked after shipment |
| `promise` | `effectiveCharge` free at/over threshold and monotone in the order value; `pickPromise` main is cheapest (unknown last, earliest on tie), fastest no later than any option, quote-order invariance; `chargeText`; **`tierLabel` total (finding)**; `hideDominatedOffers`: subsequence, never empty, selected kept, idempotent, no dominated pair survives, set-invariant under rotation |
| `departments` | departments are roots (buyable first); tree name beats hit name; `breadcrumb` terminates on cyclic graphs, root-first on chains; facets; illustration/`mediaSrc` same-origin and idempotent; `priceBand` for `<N`, `A-B`, `N+`, nothing else parses |
| `assistant` | `capTranscript` suffix, bounded, opens with the shopper, idempotent, newest kept; write/read round trip; `readTranscript` total on any stored JSON; **`cleanText` trimmed + idempotent (finding)**; `turnRequest` limits, prefix rule, order; error messages total; `rateLimitSeconds`; `handoffLink` only the two contract paths |
| `checkout` | `outcomeMessage` exactly for non-success settled states; `isInDoubt`; `offerById` finds a real offer; `reviewGroups` total, one group per session group / selection, only known lines |
| `cart-session` | **model-based** (`fc.commands`) against an in-memory fake BFF: adds, reads, sign-in/out, session expiry, cart ordered/expired elsewhere, stale ids, cleared storage, outages. Invariants: exactly the requested quantity lands once (conservation), on an open cart that exists; no second cart while one is reachable; remembered id = cart used; an outage changes nothing; reading never creates. `lineCount` counts units |
| `shopper` | `/me` is the authority (remember / forget on 422,404 / keep on other errors); marker on exactly between remember and forget |
| `action-id` | model-based: one key per action, retries reuse it, `reset()` renews, no key reused; `useRenewedActionId` stable except on a successful submit |
| `api` | `query` round trip; **`seg` cannot alter the route, decodes back (finding for `.` and `..`)**; POST/PATCH always carry an Idempotency-Key (caller's when given), nothing else does; 2xx JSON round trip; any error answer is an `ApiError` with the same status and a sane `Retry-After`; `optional` swallows only 404 |
| `action-result`, `payment` | `guarded` turns any thrown value into text, passes values through; `formString` trims, files/missing are empty; `tokenFor`/`isScenario` round trip, three scenarios exactly |
| `dates` | `zoneFor` total and idempotent; no formatter throws on a valid instant with any zone name; calendar days are zone-free and match a UTC oracle; instants read on the destination clock (fixed-offset zone == shifted UTC); UTC fallback; `formatHour` oracle; one-instant window collapses; window one-day iff same local day, symmetric; text equal whichever space ICU emits before AM/PM |
| `server/proxy` | `clientAddress` answers `undefined` or one valid IP; **spoof resistance** (anything left of the gateway's entry never changes the answer); peer-address fallback; IPv4-mapped unwrapped; array header == comma join; only `POST /api/storefront/assistant/turns` gets the long deadline |
| `server/static` | against a real temp directory with secrets outside the root and in a sibling directory named like it: **never serves outside the root** for generated and hand-written traversal spellings; existing files served, GET == HEAD; only GET/HEAD |
| `csp` | policy adds exactly the nonce to `script-src`, nothing unsafe, same directives for any nonce; `newNonce` is 128 random bits, never repeats |

## Findings (fixed, each in its own commit with the shrunk counterexample as a regression test)

1. **`cleanZip` was not idempotent.** `trim().slice(0, 10)` can end on a space. Counterexample `"AAAAAAAAA A"` -> `"AAAAAAAAA "`; the cookie round trip then returned a different ZIP. Fix: trim after the cut.
2. **`cleanText` (assistant) could end with whitespace**, so it was not idempotent either. Counterexample: 1999 characters, a space, one more character. Fix: `trimEnd()` after the cut.
3. **`tierLabel("constructor")` returned a function** (and `valueOf`, `toString`, `hasOwnProperty`...): a plain-object lookup answers from `Object.prototype`. `speedOf` in `hideDominatedOffers` had the same lookup and produced `NaN` ranks. Fix: `Object.hasOwn`.
4. **`seg("..")` climbed out of its path segment.** `encodeURIComponent` leaves dots alone and a URL resolves `..` and `%2E%2E` to the parent, so `/carts/${seg("..")}/lines` fetched `/api/storefront/lines`. Reachable for an id that arrives as data (a BFF answer, or the `:id` of `products/:id` when a non-browser client sends `/products/%2e%2e`; browsers normalise that path themselves). Fix: dot segments are sent as literal text (`%252E%252E`), which no BFF id equals, so the answer is a 404.
5. **`serveStatic` leaked a file descriptor on every HEAD request** (the read stream was opened and never read or closed; 300 HEADs left 300 descriptors open, a cheap way to reach EMFILE). Fix: open the stream only when a body is sent. Regression test counts descriptors.

## Observations (not changed; contract or product decisions)

- `callRaw`: a **2xx answer whose body is not JSON** (an HTML error page from a proxy) throws a bare `SyntaxError`, not an `ApiError`; `problemMessage` shows the generic text. Non-2xx answers are always `ApiError` (property).
- `dates` formatters throw `RangeError` for a string that is not a valid instant (they trust the BFF's ISO strings); the properties use valid instants and arbitrary zone names, which are handled.
- `seg(id)` throws `URIError` for an id with a lone surrogate (JSON from the BFF can carry one).
- `destinationOf`: for a ZIP with 8 or more leading punctuation characters before the digits (`"----------78701"`) the prefix is taken from the 10 kept characters and is `""`, while `postalPrefixOf` of the raw text is `787`. The shown ZIP and the BFF prefix always agree (property); only the "typed text" reading differs.
- `priceBand("500-100")` yields `priceMin > priceMax` (the facet values come from product-discovery; no guard).
- `turnRequest` drops blank entries after capping, so the request can start with an assistant entry or end with one; the contract wants the last message from the shopper, which the caller guarantees by appending first.
- `contentSecurityPolicy(nonce)` interpolates the nonce unvalidated; safe only because the one caller passes `newNonce()`. The property uses base64 nonces.
- A request target the server cannot parse (`/\`) or a malformed `%` escape in a static path answers **500** (caught in `server/index.ts`), not 400.

## Not covered, and why

- `app/routes/*` loaders/actions/components and `app/components/*`: they are React/router glue over the functions above, and the brief rules out DOM snapshots of random data. Covered by the existing example tests and Playwright.
- `server/stub*.ts`: the in-memory BFF double for local runs and e2e; its own contract tests exist (`server/stub.test.ts`).
- `app/lib/api-schema.ts`: generated; `check:api` guards drift.
- `server/proxy.ts` `proxyToBff` streaming (sockets, timeouts): covered by the real-socket example tests in `proxy.test.ts`; only the pure parts (`clientAddress`, `upstreamTimeoutMs`) are properties.

## Mutation checks

80 mutants over the 19 modules above (a source line changed, the module's `*.prop.test.ts` run, expected: fails). The run is a throwaway script, not part of the repo. Equivalent mutants (no observable
change, so not killable): lower-casing the ZIP inside the cookie (the reader upper-cases again) and `\d+` -> `\d*` in
`paramsFromUrl` (empty values are already `undefined`). The `plain()` space normalisation is a no-op on this machine's ICU, so its
property simulates an ICU that emits U+202F / U+00A0 and fails without `plain()`.

The `dates.ts` formatter cache (memory fix, above) was mutation-checked too: leaving the zone out of the cache key, leaving the
options out of it, and dropping the date-only-is-UTC rule each fail `dates.test.ts` / `dates.prop.test.ts` / `promise.prop.test.ts`
(8, 12 and 2 tests at `FC_RUNS=500`).

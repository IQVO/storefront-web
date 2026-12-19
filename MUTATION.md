# Mutation testing

> Fleet standard, section 4 (wave 2). Tool: StrykerJS 10 with `@stryker-mutator/vitest-runner`, config in
> `stryker.config.json`. It measures whether the tests in `PBT.md` and the example tests would notice a bug: each
> mutant is a small change to the code (a flipped condition, an emptied string, `>` for `>=`), and a mutant that no
> test fails on "survived".

## How to run

```bash
npm run test:mutation          # incremental run against reports/stryker-incremental.json
npx stryker run --force        # every mutant again (what the weekly job does)
STRYKER_SHARD=session npx stryker run stryker.shard.config.mjs --incremental   # one CI shard: client|session|lib|server
node scripts/mutation-score.mjs reports/mutation/mutation.json                 # total score vs thresholds.break
npx stryker run --mutate app/lib/promise.ts --incrementalFile reports/probe.json  # one file, own baseline
```

The HTML report lands in `reports/mutation/mutation.html` (the JSON next to it); `reports/` and `.stryker-tmp/` are
gitignored (and ignored by ESLint). A full run takes about 9 minutes on a laptop with 4 workers (2057 mutants
tested); the incremental run only re-tests mutants in changed code or covered by changed tests. After changing
`mutate`, delete `reports/` first: the incremental file keeps files that are no longer mutated.

## What is mutated, and what is not

Mutated: every `app/**/*.ts` except tests, test support (`app/test/**`), types (`types.ts`, `assistant-types.ts`), the
generated `api-schema.ts` and the route table `routes.ts`; on the server `proxy.ts` and `static.ts`, and of the stub
BFF the cart routes (`server/stub.ts:143-212`), `stub-commerce.ts` (checkout, orders, accounts) and `stub-state.ts`:
the cart/checkout state machine the stub model test covers (PBT.md, model-based coverage).

Not mutated, and why (a gap, not an equivalence):

- `.tsx` components and routes (`app/routes/*`, `app/components/*`, `root.tsx`, `entry.*.tsx`): React glue over the
  modules above, pinned by the example tests and Playwright. As in warehouse-console, mutating them mostly yields
  markup and copy mutants no unit test reads; moving logic out of them into `.ts` brings it under the gate.
- The rest of the stub BFF (`stub.ts` product search, `stub-assistant.ts`, `stub-delivery.ts`, `stub-handler.ts`,
  `fixtures.ts`): test doubles and fixtures with their own contract tests (`server/stub.test.ts`).
- `server/index.ts` (wiring).

Static mutants (module-level constants evaluated once at import) are ignored (`ignoreStatic`).

## Property tests under Stryker

`@fast-check/vitest` names an `it.prop` "`<label> (with seed=<seed>)`". With a random seed the name differs between
Stryker's dry run and each mutant run, Stryker's per-test filter then matches nothing and every `it.prop` is
silently skipped. `app/test/fc.ts` fixes the seed (`STRYKER_SEED = 20261219`) whenever `STRYKER_MUTATOR_WORKER` is set
(Stryker sets it in its workers). Verified on the measured run: the 110 `it.prop` tests appear with that seed, and
the property and model tests are the killers of about 1000 mutants (the stub model test alone 506). The model tests
use plain `it`, so their names never carry a seed.

`app/lib/dates.test.ts` "renders the same text whatever zone" is skipped under Stryker when `TZ` cannot be changed
in-process (the vitest runner uses worker threads, where Intl keeps its zone); `npm test` always runs it.

## CI

| Where | What | Gate |
|---|---|---|
| `ci.yml` job `mutation-shard` (matrix `client`, `session`, `lib`, `server`), every pull request | `npx stryker run stryker.shard.config.mjs --incremental`, each shard restoring its `reports/stryker-incremental.json` from this branch's cache, else develop's; uploads `mutation-report-<shard>` | a shard never fails on its score (break off); 30-minute timeout |
| `ci.yml` job `mutation`, every pull request | `scripts/mutation-score.mjs` adds up the four shard reports, counting from each only the files its shard owns (`scripts/mutation-shards.mjs`: with `incremental`, a shard's report also repeats the baseline's results for the other shards' files) | total score below `thresholds.break` fails; any shard that did not finish fails |
| `mutation-weekly.yml`, Sundays 05:00 UTC and on demand | `npx stryker run --force` on develop, saves the result under the develop cache key (every shard's fallback) | `thresholds.break`; a scheduled failure opens the `harness:red` issue |

Why shards: a cold run of all 2057 mutants is about 9 minutes locally and was measured at 18 to 26 minutes while the
laptop was also busy; a GitHub runner is slower, and the first run of a PR has no develop baseline yet. Four shards
(the BFF client `api.ts`/`queries.ts`, which nearly every page test covers; the model-tested session modules; the
other `app/` modules; the server) keep that first run inside 30 minutes.

## Score

thresholds: high 90, low 75, **break 88** (the measured score, floored; never lower it).

Measured on 2026-12-19 (`npx stryker run --force`, 8.5 minutes): 2039 mutants with a result, 1803 killed, 6 timeouts,
189 survived, 41 without coverage: **88.72** (`scripts/mutation-score.mjs` over the JSON gives the same).

| File | Score | Killed | Survived | No coverage |
|---|---|---|---|---|
| `action-result`, `api.server`, `cart-events`, `money`, `order-status`, `payment`, `csp` | 100 | 139 | 0 | 0 |
| `app/lib/api.ts` | 98.51 | 132 | 2 | 0 |
| `search-params.ts` | 96.67 | 58 | 1 | 1 |
| `promise.ts` | 95.45 | 105 | 5 | 0 |
| `checkout.ts` | 94.29 | 66 | 4 | 0 |
| `departments.ts` | 92.38 | 95 (+2 timeouts) | 7 | 1 |
| `dates.ts` | 92.05 | 81 | 7 | 0 |
| `assistant.ts` | 92.00 | 157 (+4 timeouts) | 13 | 1 |
| `cart-link.ts` | 89.47 | 51 | 5 | 1 |
| `cart-session.ts` | 88.33 | 53 | 5 | 2 |
| `action-id.ts` | 88.24 | 15 | 2 | 0 |
| `shopper.ts` | 88.00 | 22 | 2 | 1 |
| `queries.ts` | 86.90 | 73 | 2 | 9 |
| `destination.ts` | 86.05 | 37 | 5 | 1 |
| `server/stub-state.ts` | 84.38 | 54 | 10 | 0 |
| `server/stub-commerce.ts` | 83.73 | 319 | 50 | 12 |
| `server/static.ts` | 82.28 | 65 | 11 | 3 |
| `server/stub.ts` (cart routes) | 81.74 | 197 | 39 | 5 |
| `server/proxy.ts` | 78.50 | 84 | 19 | 4 |

History: 61.5 with every server file (the whole stub) mutated and only the wave-1 tests; 79.6 with the scope above;
87.5 after the wave-2 model tests and the exact-contract example tests (`csp.test.ts`, `api.contract.test.ts`,
`api.server.test.ts`, `cart-events.ssr.test.ts`, `static.headers.test.ts`); 88.7 after the edge tests
(`edges.test.ts`, `proxy.edges.test.ts`, the 404 listing command of the cart-session model, the UUID postcondition of
the action-id model).

## Surviving mutants

Equivalent (no observable change, not killable):

- `store()` guards `typeof localStorage === "undefined"` / `sessionStorage` (`cart-session.ts:13`, `shopper.ts:13`,
  `assistant.ts:36`) mutated to `false` or `typeof ... === ""`: when storage is missing the variable is `undefined`
  either way, and `undefined?.getItem` answers the same; the `?.` -> `.` mutants on `store()?.x` only differ in a
  runtime without storage AND without the guard. The `catch {}` blocks around them are not reachable in jsdom
  (NoCoverage).
- `typeof window`/`document` guards (`cart-link.ts:54`, `destination.ts:56`): jsdom always has both; the server path
  is covered for `cart-events` by a node-environment test, the others are only called from the browser.
- `dates.ts:17-24`: the zone-validity cache (`known`); dropping it only costs time.
- `useMemo`/`useEffect` dependency `[]` -> `["Stryker was here"]` (`action-id.ts:16`, `cart-link.ts:63`): a constant
  list, still never changing.
- `api.ts:54-55` `header.trim()` -> `header`: the Fetch `Headers` object already strips the value.
- `proxy.ts:11` `raw?.trim()`: entries are trimmed before, and a socket address carries no spaces; `proxy.ts:24`
  `xff ?? ""` -> any non-address text, and `proxy.ts:27` `last === undefined` -> `false`: both fall back to the peer.
- `static.ts:15` `req.url ?? "/"` -> `""`: `new URL("", base)` is the same root.
- `checkout.ts:50/55` and similar `?.` -> `.` where the left side is never null on that path.

Weak oracle or no test (real gaps, listed for the next round):

- `server/stub-commerce.ts` / `stub.ts`: problem titles and slugs of rarely-hit errors (`"Cart not found"`,
  `"Line not found"`), route regex anchors of `/carts/...` and the method half of `rest === ... && method === ...`
  (the model sends each route only with its own method). An example test per wrong method, like the one for the
  checkout/order routes in `server/stub-commerce.test.ts`, would kill most.
- `server/proxy.ts:78-95`: the streaming proxy (hop-by-hop response header filter, https selection, error titles):
  covered by the real-socket tests in `proxy.test.ts` without asserting those details.
- `server/static.ts`: the exact 1024-byte compression edge and the HEAD early returns (the body path is not read by
  the header tests).
- `queries.ts` NoCoverage: request builders for routes no unit test calls with an action id (covered by Playwright).
- `destination.ts:39-42`: cookie parsing fallbacks for a missing `cookieHeader`.
- `promise.ts:40/47/56/83`, `dates.ts:42/63/78`: default currency, the "same days" branch of `pickPromise`, the hour
  format edge; properties hold for both versions with the generators used.

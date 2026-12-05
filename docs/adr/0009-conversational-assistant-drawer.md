# 9. Conversational assistant drawer

Status: Accepted. Design source: the storefront shopping-assistant plan (2026-12-05) and storefront-bff ADR 0010
(the assistant lives inside the BFF as `POST /assistant/turns`).

## Context

The shopper should be able to ask for products, prices, delivery dates and their cart in plain words, and act on
the answer. The assistant itself (model, tools, the deterministic fallback, the control envelope) belongs to
storefront-bff: a second backend would break ADR 0002, and the BFF already owns the shopper-shaped use cases behind
its MCP and A2A surfaces. The web needs a chat surface that keeps this app's rules: BFF only, no invented ids, no
personal data persisted, strict CSP and the Lighthouse budgets.

## Decision

- **BFF only.** The drawer calls exactly one operation, `POST /api/storefront/assistant/turns` (`takeAssistantTurn`
  in `app/lib/queries.ts`, on `API_BASE` from `app/lib/api.ts`). No new origin, no model or vendor endpoint, no
  streaming socket. The CSP of ADR 0003 is unchanged; the drawer's styles live in `app/app.css`.
- **Stateless transcript in `sessionStorage`.** The BFF stores nothing, so the client sends the whole transcript
  (`messages`, at most 20, each at most 2000 characters, the last one the shopper's) on every turn, plus the
  destination's 3-character `postalPrefix` (ADR rule 4) when the shopper has one. The transcript is kept under
  `sf.assistant` in `sessionStorage`, never `localStorage`: the shopper's own words may hold personal text, and
  the tab's end discards them. Past 20 messages the oldest exchange is dropped first (`capTranscript`).
- **Proposals are confirmed by click.** The assistant never changes the cart. It answers `proposals`
  (`add_to_cart`, product, quantity, reason); the shopper's click on "Add to cart" runs the product page's path
  (`addToCart` in `app/lib/cart-session.ts`, then the cart-changed event the header badge follows), with its own
  per-click `Idempotency-Key`. A `handoff` (`view_cart` / `checkout`) is a link to `/cart` or `/checkout`; any other
  path is ignored.
- **Plain text replies.** A reply is rendered as text (React escapes it; CSS keeps its line breaks). No markdown or
  HTML renderer is added.
- **Accessible dialog.** A header button opens a right-side `role="dialog"` with `aria-modal`, focus moved to the
  labelled textarea, Tab kept inside, Escape and the backdrop closing it and focus returned to the button. The
  conversation is a polite live region; Enter sends and Shift+Enter adds a line; the input is disabled with a
  "Thinking…" note while a turn is on its way. A failed turn shows the problem text (`ProblemAlert`) and gives the
  typed text back for a retry with the same key.
- **Loaded on demand.** The drawer is a `React.lazy` chunk fetched on the button's first hover, focus or click, so
  the pages' first-load bundles and the ADR 0005 budgets do not carry it. It renders in place (no portal: importing
  `react-dom` from the chunk splits it out of the entry chunk and adds a request to every page).
- **The header keeps its height.** Below 860 px the button is an icon with the same accessible name. With the full
  label the phone header wrapped onto another row, which pushed the footer below the fold and made the client-rendered
  `/cart` heading the LCP element (mobile LCP 0.76 s -> 2.5 s in Lighthouse).
- **Basic mode is visible.** A turn with `source: "deterministic"` (the BFF's fallback when the model is off or
  failing) carries a small "Basic search mode" note.
- **Stub BFF.** `server/stub-assistant.ts` answers the route deterministically from the stub catalogue and enforces
  the pinned contract strictly (unknown field or wrong JSON type 400 `malformed-request`, transcript rules 422
  `validation-failed`, optional key), with contract tests in `server/stub.test.ts`.

## Consequences

- Until storefront-bff's assistant PR merges and the pin is refreshed, the turn's TypeScript types are hand-written
  in `app/lib/assistant-types.ts`; the refresh replaces them with the generated `api-schema.ts` types.
- Closing the tab loses the conversation; reloading the tab keeps it. Two tabs have two conversations.
- Each turn re-sends up to 20 messages; the 2000-character cap per message bounds the request.
- The shopper's words reach the BFF (and, in model mode, its model provider behind the BFF) but are never stored or
  logged by this app.

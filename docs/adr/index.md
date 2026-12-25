---
id: index
title: Architecture decision records
sidebar_label: ADR index
slug: /
sidebar_position: 0
---

# Architecture decision records

The decisions of `storefront-web`, in the order they were taken. The ADR bodies are
immutable; a changed decision gets a new ADR that supersedes the old one. The
*Status* column is copied from each ADR's own status line.

| ADR | Title | Status |
| --- | --- | --- |
| [0001](/docs/adr/0001-react-router-7-framework-ssr) | React Router 7 framework mode with SSR on Node | Accepted. Design source: campaign plan section 0b (storefront-web row) and Phase 5. |
| [0002](/docs/adr/0002-bff-only-and-state-cookie) | The web app talks only to the BFF and never invents ids | Accepted. Design source: plan section 4.7 (storefront-bff) and rules 3 and 4 of the campaign. |
| [0003](/docs/adr/0003-strict-csp) | Strict Content-Security-Policy | Accepted. |
| [0004](/docs/adr/0004-simulated-payment-fields) | Simulated hosted payment fields | Accepted. Design source: campaign rule 4 (the storefront never sees a card number, only PSP tokens). |
| [0005](/docs/adr/0005-ci-sensors-and-stub-bff) | CI sensors and the stub BFF | Accepted. Design source: plan section 0b (storefront sensors) and section 8 (web budgets). |
| [0006](/docs/adr/0006-promise-windows-in-the-destination-time-zone) | Promise windows are shown in the destination's time zone | Accepted. Design source: delivery-promise ADR 0011 (optional `timeZone` on every delivery window) and the storefront campaign brief "carry the delivery window's time zone to every place a shopper sees a promise". |
| [0007](/docs/adr/0007-adopt-the-fleet-rest-api-guideline) | Adopt the fleet REST API guideline | Accepted. Design source: the fleet REST API guideline (warehouse-docs STANDARD.md) and the storefront-bff cutover. |
| [0008](/docs/adr/0008-cart-id-query-parameter) | `/cart` and `/checkout` accept a `cartId` query parameter | Accepted. Design source: storefront-bff ADR 0008 (MCP surface, the `continue_url` hand-off). |
| [0009](/docs/adr/0009-conversational-assistant-drawer) | Conversational assistant drawer | Accepted. Design source: the storefront shopping-assistant plan (2026-12-05) and storefront-bff ADR 0010. |
| [0010](/docs/adr/0010-ai-disclosure-feedback-and-client-address) | AI disclosure, reply feedback, the rate-limit wait and the forwarded client address | Accepted. Design source: the AI product remediation plan (2026-12-06, D4 web half and D6) and storefront-bff ADR 0011. |
| [0011](/docs/adr/0011-observability) | Server-side observability with OpenTelemetry | Accepted. Design source: the fleet observability standard v2. |

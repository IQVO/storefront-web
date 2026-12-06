// The types of storefront-bff POST /assistant/turns (operationId takeAssistantTurn, BFF ADR 0010) and
// POST /assistant/feedback (recordAssistantFeedback, BFF ADR 0011),
// aliased from the types generated off the pinned BFF spec (openapi/storefront-bff.yaml ->
// app/lib/api-schema.ts, `make gen-api`). Never hand-write a shape here: refresh the pin instead.
import type { components } from "./api-schema";

type Schemas = components["schemas"];

/** One transcript entry as the BFF receives it: text is 1..2000 characters. */
export type AssistantMessage = Schemas["AssistantMessage"];
export type AssistantRole = AssistantMessage["role"];
/** messages: 1..20, the last one from the shopper; postalPrefix is a 3-character prefix, never a ZIP. */
export type AssistantTurnRequest = Schemas["AssistantTurnRequest"];
export type AssistantProduct = Schemas["AssistantProduct"];
/** A cart change the assistant PROPOSES; only the shopper's click performs it (REST add-to-cart). */
export type CartProposal = Schemas["CartProposal"];
export type AssistantHandoff = Schemas["AssistantHandoff"];
/** The 200 answer: products <= 6, proposals <= 4, reply plain text <= 4000 characters. */
export type AssistantTurn = Schemas["AssistantTurn"];
/** POST /assistant/feedback (BFF ADR 0011): {turnId, rating, reason?}, no free text; 202 with no body. */
export type AssistantFeedbackRequest = Schemas["AssistantFeedbackRequest"];
export type AssistantRating = AssistantFeedbackRequest["rating"];
export type AssistantFeedbackReason = NonNullable<AssistantFeedbackRequest["reason"]>;

/** Contract limits the client keeps to so the BFF never answers 422 for a transcript it built. */
export const MAX_MESSAGES = 20;
export const MAX_TEXT = 2000;

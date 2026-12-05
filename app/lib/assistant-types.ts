// HAND-WRITTEN, TEMPORARY. The types of storefront-bff POST /assistant/turns (operationId
// takeAssistantTurn), written from the contract pinned in the assistant plan while the producer PR
// is open. The pinned spec openapi/storefront-bff.yaml is a byte copy of storefront-bff develop and is
// never edited here (CLAUDE.md rule 2). Once the producer PR merges: refresh the pin, run
// `make gen-api`, then replace every type below with an alias of
// components["schemas"]["AssistantTurnRequest" | "AssistantTurn" | ...] from ./api-schema.ts and
// delete this file's hand-written shapes.
// Checked field by field against IQVO/storefront-bff PR #73 (apis/openapi.yaml at 95a6498): same names,
// enums and limits (text 1..2000, not blank, no NUL; reply <= 4000; reason <= 200; products <= 6;
// proposals <= 4; every object additionalProperties false).

export type AssistantRole = "shopper" | "assistant";

/** One transcript entry as the BFF receives it: text is 1..2000 characters. */
export interface AssistantMessage {
  role: AssistantRole;
  text: string;
}

/** AssistantTurnRequest (additionalProperties false). messages: 1..20, the last one from the shopper. */
export interface AssistantTurnRequest {
  messages: AssistantMessage[];
  /** The destination's 3-character postal prefix (^[A-Za-z0-9]{3}$), never the full ZIP. */
  postalPrefix?: string;
}

export interface AssistantProduct {
  id: string;
  title: string;
  priceMinor: number;
  currency: string;
  inStock: boolean;
  purchasable: boolean;
  imageUrl?: string;
}

/** A cart change the assistant PROPOSES; only the shopper's click performs it (REST add-to-cart). */
export interface CartProposal {
  kind: "add_to_cart";
  productId: string;
  title: string;
  quantity: number;
  reason: string;
}

export interface AssistantHandoff {
  kind: "view_cart" | "checkout";
  path: "/cart" | "/checkout";
}

/** AssistantTurn: the 200 answer. products <= 6, proposals <= 4. */
export interface AssistantTurn {
  turnId: string;
  /** Plain text, at most 4000 characters (cleanText clips it to 2000 when it goes back in the transcript). */
  reply: string;
  products: AssistantProduct[];
  proposals: CartProposal[];
  handoff?: AssistantHandoff;
  source: "model" | "deterministic";
}

/** Contract limits the client keeps to so the BFF never answers 422 for a transcript it built. */
export const MAX_MESSAGES = 20;
export const MAX_TEXT = 2000;

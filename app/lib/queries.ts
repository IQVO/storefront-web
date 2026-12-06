import { call, query, seg, type CallOptions } from "./api.ts";
import type { AssistantFeedbackRequest, AssistantTurn, AssistantTurnRequest } from "./assistant-types.ts";
import type {
  CancelOrderRequest,
  Cart,
  CategoryList,
  CheckoutSession,
  ConfirmCheckoutRequest,
  CreateSessionRequest,
  DeliveryDates,
  DeliveryDatesRequest,
  OpenCheckoutRequest,
  Order,
  OrderList,
  ProductSearchResult,
  ProductView,
  Shopper,
} from "./types.ts";

export interface SearchParams {
  q?: string | undefined;
  categoryId?: string | undefined;
  inStock?: boolean | undefined;
  priceMin?: number | undefined;
  priceMax?: number | undefined;
  sort?: string | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

export const searchProducts = (p: SearchParams, o?: CallOptions) =>
  call<ProductSearchResult>(`/products${query({ ...p })}`, o);
export const getProduct = (id: string, o?: CallOptions) => call<ProductView>(`/products/${seg(id)}`, o);
export const listCategories = (o?: CallOptions) => call<CategoryList>("/categories", o);
export const quoteDeliveryDates = (id: string, postalPrefix: string, o?: CallOptions) =>
  call<DeliveryDates>(`/products/${seg(id)}/delivery-date-quotes`, { ...o, method: "POST", body: { postalPrefix } satisfies DeliveryDatesRequest });

export const createCart = (actionId?: string) =>
  call<Cart>("/carts", { method: "POST", ...(actionId ? { idempotencyKey: actionId } : {}) });
export const listCarts = (state = "OPEN", cursor?: string) =>
  call<{ items: Cart[]; nextCursor?: string }>(`/carts${query({ state, cursor })}`);
export const getCart = (id: string) => call<Cart>(`/carts/${seg(id)}`);
export const addCartLine = (id: string, catalogItemId: string, quantity: number, actionId?: string) =>
  call<Cart>(`/carts/${seg(id)}/lines`, { method: "POST", body: { catalogItemId, quantity }, ...(actionId ? { idempotencyKey: actionId } : {}) });
export const setLineQuantity = (id: string, item: string, quantity: number, actionId?: string) =>
  call<Cart>(`/carts/${seg(id)}/lines/${seg(item)}`, { method: "PATCH", body: { quantity }, ...(actionId ? { idempotencyKey: actionId } : {}) });
export const removeLine = (id: string, item: string, actionId?: string) =>
  call<Cart>(`/carts/${seg(id)}/lines/${seg(item)}`, { method: "DELETE", ...(actionId ? { idempotencyKey: actionId } : {}) });
/** The BFF relays the body unchanged to shopping-cart :set-destination, whose strict decoder wants destinationPostalPrefix. */
export const setDestination = (id: string, destinationPostalPrefix: string, actionId?: string) =>
  call<Cart>(`/carts/${seg(id)}/destination`, { method: "PUT", body: { destinationPostalPrefix }, ...(actionId ? { idempotencyKey: actionId } : {}) });
export const quoteCartDelivery = (id: string, actionId?: string) =>
  call<Cart>(`/carts/${seg(id)}/delivery-quotes`, { method: "POST", ...(actionId ? { idempotencyKey: actionId } : {}) });
export const selectCartDelivery = (id: string, groupNo: number, offerId: string, actionId?: string) =>
  call<Cart>(`/carts/${seg(id)}/delivery-selection`, { method: "PUT", body: { groupNo, offerId }, ...(actionId ? { idempotencyKey: actionId } : {}) });

export const openCheckout = (shipToAddressId: string, cartId?: string, actionId?: string) =>
  call<CheckoutSession>("/checkout", {
    method: "POST",
    body: { shipToAddressId, ...(cartId ? { cartId } : {}) } satisfies OpenCheckoutRequest,
    ...(actionId ? { idempotencyKey: actionId } : {}),
  });
export const getCheckout = (id: string) => call<CheckoutSession>(`/checkout/${seg(id)}`);
export const confirmCheckout = (id: string, paymentMethodToken: string, actionId?: string) =>
  call<CheckoutSession>(`/checkout/${seg(id)}/confirmations`, {
    method: "POST",
    body: { paymentMethodToken } satisfies ConfirmCheckoutRequest,
    ...(actionId ? { idempotencyKey: actionId } : {}),
  });

export const listOrders = (cursor?: string) => call<OrderList>(`/orders${query({ cursor })}`);
export const getOrder = (id: string) => call<Order>(`/orders/${seg(id)}`);
export const cancelOrder = (id: string, reason: string, actionId?: string) =>
  call<Order>(`/orders/${seg(id)}/cancellations`, { method: "POST", body: { reason } satisfies CancelOrderRequest, ...(actionId ? { idempotencyKey: actionId } : {}) });

/**
 * The BFF's turn budget is 25 s (BUDGET_ASSISTANT_TURN_MS) and the Node proxy gives the turn 30 s
 * (server/proxy.ts); the browser waits a little longer still, so the proxy's 504 problem arrives first.
 */
export const ASSISTANT_TIMEOUT_MS = 32_000;
/** A safe POST (nothing stored): the BFF ignores the key, the web still sends its per-click one. */
export const takeAssistantTurn = (body: AssistantTurnRequest, actionId?: string) =>
  call<AssistantTurn>("/assistant/turns", { method: "POST", body, timeoutMs: ASSISTANT_TIMEOUT_MS, ...(actionId ? { idempotencyKey: actionId } : {}) });
/** One rating of one turn (safe POST, 202 with no body; BFF ADR 0011). */
export const recordAssistantFeedback = (body: AssistantFeedbackRequest) => call<null>("/assistant/feedback", { method: "POST", body });

export const createSession = (email: string) =>
  call<Shopper>("/sessions", { method: "POST", body: { email } satisfies CreateSessionRequest });
export const registerShopper = (body: unknown, actionId?: string) =>
  call<Shopper>("/shoppers", { method: "POST", body, ...(actionId ? { idempotencyKey: actionId } : {}) });
export const getMe = () => call<Shopper>("/me");
export const addMyAddress = (body: unknown, actionId?: string) =>
  call<unknown>("/me/addresses", { method: "POST", body, ...(actionId ? { idempotencyKey: actionId } : {}) });

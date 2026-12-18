import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { beforeEach, describe, expect, vi } from "vitest";
import { P } from "~/test/fc.ts";
import { ApiError } from "./api.ts";
import { CART_ID_PARAM, adoptLinkedCart, cartIdSearch, isCartId } from "./cart-link.ts";
import { readCartId } from "./cart-session.ts";
import * as q from "./queries.ts";
import type { Cart } from "./types.ts";

vi.mock("./queries.ts");

const ALNUM = /^[A-Za-z0-9]$/;
const REST = /^[A-Za-z0-9._-]$/;
// An oracle written from the BFF's rule in prose (1..128 chars, first alphanumeric, the rest letters, digits . _ -),
// character by character, so it does not share the implementation's regular expression.
const spec = (id: string): boolean => {
  const chars = [...id];
  if (id.length < 1 || id.length > 128 || chars.length !== id.length) return false;
  return chars.every((c, i) => (i === 0 ? ALNUM.test(c) : REST.test(c)));
};

const validId = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
// Right at the 128-character limit, in the characters the rule allows.
const nearLimit = fc.integer({ min: 124, max: 132 }).chain((n) => fc.array(fc.constantFrom(..."aZ09._-"), { minLength: n, maxLength: n }).map((a) => `x${a.join("")}`.slice(0, n)));
const anyId = fc.oneof(
  validId,
  nearLimit,
  fc.string({ maxLength: 140, size: "max" }),
  fc.array(fc.constantFrom(..."aZ09._- \n\t/%\u00e9\u0661"), { maxLength: 8, size: "max" }).map((a) => a.join("")),
  fc.tuple(validId, fc.constantFrom("\n", " ", "\r\n", "/", "\u0000")).map(([a, b]) => a + b),
);
const cartOf = (id: string, state: string): Cart => ({ cartId: id, state, lines: [], version: 1 });
const reqWith = (ids: string[]) => {
  const u = new URL("http://web.test/checkout");
  for (const v of ids) u.searchParams.append(CART_ID_PARAM, v);
  return new Request(u);
};

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
});

describe("cart link (properties)", () => {
  it.prop([anyId], P)("isCartId accepts exactly the ids of the BFF's rule", (id) => {
    expect(isCartId(id)).toBe(spec(id));
  });

  it.prop([validId], P)("every id of the rule is accepted, and a trailing newline/space/slash makes it invalid", (id) => {
    expect(isCartId(id)).toBe(true);
    for (const tail of ["\n", " ", "/", "\u0000"]) expect(isCartId(id + tail)).toBe(false);
  });

  it.prop([fc.array(anyId, { maxLength: 4 })], P)("cartIdSearch carries every occurrence of cartId, in order, and nothing else", (ids) => {
    const request = reqWith(ids);
    const out = cartIdSearch(request);
    expect(out === "" || out.startsWith("?")).toBe(true);
    expect(new URLSearchParams(out).getAll(CART_ID_PARAM)).toEqual(ids);
    expect([...new URLSearchParams(out).keys()].every((k) => k === CART_ID_PARAM)).toBe(true);
  });

  it.prop([fc.array(anyId, { maxLength: 3 }), fc.constantFrom("OPEN", "CLOSED", "ORDERED"), fc.constantFrom(404, 422)], P)(
    "adoptLinkedCart: the BFF is asked only for one well-formed id; nothing else is ever adopted",
    async (ids, state, failStatus) => {
      vi.resetAllMocks();
      localStorage.clear();
      const problem = new ApiError(failStatus, { type: "/problems/x", title: "x", status: failStatus });
      vi.mocked(q.getCart).mockImplementation(async (id) => {
        if (id.length % 2 === 0 && state !== "OPEN") throw problem;
        return cartOf(id, state);
      });
      const out = await adoptLinkedCart(reqWith(ids));
      if (ids.length === 0) {
        expect(out).toEqual({ linked: false });
        expect(q.getCart).not.toHaveBeenCalled();
        return;
      }
      expect(out.linked).toBe(true);
      const only = ids.length === 1 ? (ids[0] as string) : "";
      if (!isCartId(only)) {
        expect(out).toEqual({ linked: true, cart: null });
        expect(q.getCart).not.toHaveBeenCalled();
        expect(readCartId()).toBeNull();
        return;
      }
      expect(q.getCart).toHaveBeenCalledExactlyOnceWith(only);
      if (out.linked && out.cart) {
        expect(out.cart.state).toBe("OPEN");
        expect(readCartId()).toBe(only);
      } else expect(readCartId()).toBeNull();
    },
  );

  it.prop([validId, fc.constantFrom(401, 500, 502, 503)], P)("an outage while resolving a linked cart is thrown and adopts nothing", async (id, status) => {
    vi.resetAllMocks();
    localStorage.clear();
    vi.mocked(q.getCart).mockRejectedValue(new ApiError(status, null));
    await expect(adoptLinkedCart(reqWith([id]))).rejects.toBeInstanceOf(ApiError);
    expect(readCartId()).toBeNull();
  });
});

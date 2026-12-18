import * as fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { P } from "~/test/fc.ts";
import { ApiError } from "./api.ts";
import * as q from "./queries.ts";
import { currentShopper, forgetShopper, hasShopperSession, rememberShopper } from "./shopper.ts";
import type { Shopper } from "./types.ts";

vi.mock("./queries.ts");
const me = (id: string): Shopper => ({ shopperId: id, email: "a@b.test", status: "ACTIVE", registeredAt: "2030-01-01T00:00:00Z", savedAddresses: [] });

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
});

describe("shopper session marker (properties)", () => {
  it("currentShopper: /me is the authority. Success remembers the id, 422/404 forget it, anything else throws and leaves the marker alone", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.oneof(fc.constant(200), fc.constantFrom(404, 422), fc.constantFrom(401, 403, 429, 500, 503, 504)),
        fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,20}$/),
        async (marked, status, id) => {
          localStorage.clear();
          if (marked) rememberShopper("old");
          if (status === 200) vi.mocked(q.getMe).mockResolvedValue(me(id));
          else vi.mocked(q.getMe).mockRejectedValue(new ApiError(status, null));
          if (status === 200) {
            expect((await currentShopper())?.shopperId).toBe(id);
            expect(hasShopperSession()).toBe(true);
          } else if (status === 404 || status === 422) {
            expect(await currentShopper()).toBeNull();
            expect(hasShopperSession()).toBe(false);
          } else {
            await expect(currentShopper()).rejects.toBeInstanceOf(ApiError);
            expect(hasShopperSession()).toBe(marked);
          }
        },
      ),
      P,
    );
  });

  it("remember then forget: the marker is on exactly between them, for any sequence", () => {
    fc.assert(
      fc.property(fc.array(fc.option(fc.string({ minLength: 1, maxLength: 6 }), { nil: null }), { maxLength: 12 }), (ops) => {
        localStorage.clear();
        for (const op of ops) {
          if (op === null) forgetShopper();
          else rememberShopper(op);
          expect(hasShopperSession()).toBe(op !== null);
        }
      }),
      P,
    );
  });
});

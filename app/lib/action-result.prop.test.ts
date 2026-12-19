import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { P } from "~/test/fc.ts";
import { formString, guarded } from "./action-result.ts";
import { ApiError } from "./api.ts";

describe("action results (properties)", () => {
  it.prop([fc.anything()], P)("guarded turns any thrown value into shopper text; route actions never throw to the boundary", async (thrown) => {
    const r = await guarded(async () => {
      throw thrown;
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.length).toBeGreaterThan(0);
  });

  it.prop([fc.anything()], P)("guarded passes a returned value through untouched", async (v) => {
    const r = await guarded(async () => v);
    expect(r).toEqual({ ok: true, value: v });
  });

  it.prop([fc.record({ status: fc.integer({ min: 400, max: 599 }), title: fc.string({ minLength: 1, maxLength: 10 }), detail: fc.option(fc.string({ minLength: 1, maxLength: 10 }), { nil: undefined }) })], P)(
    "guarded on an ApiError answers with text, never with the status code alone",
    async ({ status, title, detail }) => {
      const r = await guarded(async () => {
        throw new ApiError(status, { type: "/problems/x", title, status, ...(detail ? { detail } : {}) });
      });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.length).toBeGreaterThan(0);
    },
  );

  it.prop([fc.string({ unit: "grapheme", maxLength: 20, size: "max" }), fc.string({ maxLength: 8 }), fc.boolean()], P)("formString: text values come back trimmed; missing keys and files come back empty", (value, key, asFile) => {
    const form = new FormData();
    if (asFile) form.set(key, new Blob([value]), "f.txt");
    else form.set(key, value);
    const got = formString(form, key);
    expect(got).toBe(asFile ? "" : value.trim());
    expect(got).toBe(got.trim());
    expect(formString(form, `${key}-missing`)).toBe("");
  });
});

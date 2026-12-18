import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { P } from "~/test/fc.ts";
import { SCENARIOS, isScenario, tokenFor } from "./payment.ts";

describe("payment token (properties)", () => {
  it.prop([fc.constantFrom(...SCENARIOS.map((s) => s.id))], P)("tokenFor is tok_<scenario> and reads back as that scenario (no card data ever)", (id) => {
    const token = tokenFor(id);
    expect(token).toBe(`tok_${id}`);
    expect(isScenario(token.slice("tok_".length))).toBe(true);
    expect(token).not.toMatch(/\d{4}/);
  });

  it.prop([fc.oneof(fc.string(), fc.constantFrom("constructor", "toString", "__proto__", "Approve", "approve ", ""))], P)("isScenario accepts exactly the three scenarios", (v) => {
    expect(isScenario(v)).toBe(["approve", "decline", "timeout"].includes(v));
  });
});

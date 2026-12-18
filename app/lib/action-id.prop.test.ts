import { act, renderHook } from "@testing-library/react";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { P_STATEFUL } from "~/test/fc.ts";
import { useActionId, useRenewedActionId } from "./action-id.ts";

describe("action id (model-based)", () => {
  it("useActionId: one key per user action. Retries reuse it, reset() renews it, and an id is never used by two actions", () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom("click", "retry", "success"), { minLength: 1, maxLength: 30 }), (steps) => {
        const { result } = renderHook(() => useActionId());
        const used = new Set<string>();
        let current: string | null = null; // the model: the key of the action in flight
        for (const step of steps) {
          if (step === "success") {
            act(() => result.current.reset());
            current = null;
            continue;
          }
          const key = result.current.current();
          if (current === null) {
            expect(used.has(key)).toBe(false);
            used.add(key);
            current = key;
          } else expect(key).toBe(current);
        }
      }),
      P_STATEFUL,
    );
  });

  it("useRenewedActionId: the id is stable across re-renders and failed submits, renewed exactly when a submit succeeded", () => {
    fc.assert(
      fc.property(fc.array(fc.oneof(fc.constant(undefined), fc.constant(null), fc.record({ ok: fc.constant(true), n: fc.nat() })), { minLength: 1, maxLength: 20 }), (results) => {
        const { result, rerender } = renderHook(({ r }: { r: unknown }) => useRenewedActionId(r), { initialProps: { r: undefined as unknown } });
        let prev = result.current;
        let prevResult: unknown = undefined;
        for (const r of results) {
          rerender({ r });
          const changedToSuccess = r !== prevResult && Boolean(r);
          if (changedToSuccess) expect(result.current).not.toBe(prev);
          else expect(result.current).toBe(prev);
          prev = result.current;
          prevResult = r;
        }
      }),
      P_STATEFUL,
    );
  });
});

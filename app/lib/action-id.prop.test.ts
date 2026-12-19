import { act, cleanup, renderHook } from "@testing-library/react";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { P_STATEFUL } from "~/test/fc.ts";
import { useActionId, useRenewedActionId } from "./action-id.ts";

// Each case mounts a hook. Testing Library removes the mounted containers only after the whole test (afterEach), so FC_RUNS
// cases left FC_RUNS roots in document.body: 1.9 GB at 10000 and a V8 heap OOM at 50000 (measured: ~70 KB of JS heap per
// case, flat once each case is cleaned up). cleanup() unmounts AND removes the container (unmount() alone does not).
describe("action id (model-based)", () => {
  it("useActionId: one key per user action. Retries reuse it, reset() renews it, and an id is never used by two actions", () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom("click", "retry", "success"), { minLength: 1, maxLength: 30 }), (steps) => {
        const { result } = renderHook(() => useActionId());
        try {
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
        } finally {
          cleanup();
        }
      }),
      P_STATEFUL,
    );
  });

  it("useRenewedActionId: the id is stable across re-renders and failed submits, renewed exactly when a submit succeeded", () => {
    fc.assert(
      fc.property(fc.array(fc.oneof(fc.constant(undefined), fc.constant(null), fc.record({ ok: fc.constant(true), n: fc.nat() })), { minLength: 1, maxLength: 20 }), (results) => {
        const { result, rerender } = renderHook(({ r }: { r: unknown }) => useRenewedActionId(r), { initialProps: { r: undefined as unknown } });
        try {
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
        } finally {
          cleanup();
        }
      }),
      P_STATEFUL,
    );
  });
});

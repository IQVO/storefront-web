import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api.ts";
import { capTranscript, cleanText, clearTranscript, handoffLink, readTranscript, SLOW_TURN, TRANSCRIPT_KEY, turnErrorMessage, turnRequest, writeTranscript, type ChatEntry } from "./assistant.ts";
import type { AssistantTurn } from "./assistant-types.ts";

const turn = (handoff?: AssistantTurn["handoff"]): AssistantTurn => ({ turnId: "t", reply: "r", products: [], proposals: [], source: "model", ...(handoff ? { handoff } : {}) });
const pairs = (n: number): ChatEntry[] => Array.from({ length: n }, (_, i) => ({ role: i % 2 === 0 ? "shopper" : "assistant", text: `m${i}` }));

describe("assistant transcript", () => {
  it("caps by dropping the oldest exchange, so the transcript opens with the shopper", () => {
    expect(capTranscript(pairs(4))).toHaveLength(4);
    const capped = capTranscript(pairs(21));
    expect(capped).toHaveLength(19);
    expect(capped[0]).toEqual({ role: "shopper", text: "m2" });
    expect(capTranscript(pairs(22))).toHaveLength(20);
    expect(capTranscript([{ role: "assistant", text: "hello" }, { role: "shopper", text: "hi" }])).toEqual([{ role: "shopper", text: "hi" }]);
  });

  it("round-trips through sessionStorage and ignores anything malformed", () => {
    writeTranscript(pairs(2));
    expect(readTranscript()).toEqual(pairs(2));
    expect(localStorage.length).toBe(0);
    sessionStorage.setItem(TRANSCRIPT_KEY, "{oops");
    expect(readTranscript()).toEqual([]);
    sessionStorage.setItem(TRANSCRIPT_KEY, JSON.stringify({ role: "shopper" }));
    expect(readTranscript()).toEqual([]);
    sessionStorage.setItem(TRANSCRIPT_KEY, JSON.stringify([{ role: "system", text: "x" }, { role: "shopper", text: "ok" }, { role: "shopper" }]));
    expect(readTranscript()).toEqual([{ role: "shopper", text: "ok" }]);
    clearTranscript();
    expect(readTranscript()).toEqual([]);
  });

  it("survives a storage that refuses writes", () => {
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(() => writeTranscript(pairs(2))).not.toThrow();
    spy.mockRestore();
  });

  it("builds the request: {role, text} only, trimmed to 2000 characters, prefix only when it is 3 characters", () => {
    const entries: ChatEntry[] = [{ role: "shopper", text: "  hi  " }, { role: "assistant", text: "x".repeat(2100), turn: turn() }, { role: "shopper", text: "more" }];
    const req = turnRequest(entries, "787");
    expect(req.postalPrefix).toBe("787");
    expect(req.messages[0]).toEqual({ role: "shopper", text: "hi" });
    expect(req.messages[1]?.text).toHaveLength(2000);
    expect(Object.keys(req.messages[1] ?? {})).toEqual(["role", "text"]);
    expect(turnRequest(entries, "78701")).not.toHaveProperty("postalPrefix");
    expect(turnRequest(entries, null)).not.toHaveProperty("postalPrefix");
    expect(turnRequest([{ role: "shopper", text: "   " }]).messages).toEqual([]);
    expect(cleanText(" a\nb ")).toBe("a\nb");
    expect(cleanText("a\u0000b")).toBe("ab");
  });

  it("links only the two hand-offs the contract names", () => {
    expect(handoffLink(turn({ kind: "view_cart", path: "/cart" }))).toEqual({ to: "/cart", label: "View cart" });
    expect(handoffLink(turn({ kind: "checkout", path: "/checkout" }))).toEqual({ to: "/checkout", label: "Go to checkout" });
    expect(handoffLink(turn({ kind: "view_cart", path: "/checkout" }))).toBeNull();
    expect(handoffLink(turn())).toBeNull();
  });

  it("asks for a retry when the turn timed out (504 or the browser deadline), else shows the problem text", () => {
    expect(turnErrorMessage(new ApiError(504, null))).toBe(SLOW_TURN);
    expect(turnErrorMessage(new DOMException("t", "TimeoutError"))).toBe(SLOW_TURN);
    expect(turnErrorMessage(new ApiError(503, null))).toMatch(/temporarily unavailable/);
    expect(turnErrorMessage(new Error("x"))).toMatch(/Something went wrong/);
  });
});

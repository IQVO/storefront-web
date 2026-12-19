import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { P_STATEFUL } from "~/test/fc.ts";
import { modelCoverage } from "~/test/modelCoverage.ts";
import { MAX_MESSAGES } from "./assistant-types.ts";
import { clearTranscript, readTranscript, TRANSCRIPT_KEY, turnRequest, writeTranscript, type ChatEntry, type SentFeedback } from "./assistant.ts";

// Model-based test of the assistant transcript store (sessionStorage, ADR 0009) as the drawer drives it: append the
// shopper's message, append the reply, rate a reply, clear, a reload (read), storage full, a stored value written by
// another version (junk). The model is the transcript the drawer should show after a reload.

interface Model {
  shown: ChatEntry[];
  full: boolean;
}
type Real = Record<string, never>;
type Cmd = fc.Command<Model, Real>;

/** The reference cap, written independently of capTranscript: the LONGEST suffix of at most MAX entries that opens with the shopper. */
function oracleCap(entries: ChatEntry[]): ChatEntry[] {
  for (let k = Math.min(entries.length, MAX_MESSAGES); k > 0; k--) {
    const s = entries.slice(entries.length - k);
    if (s[0]?.role === "shopper") return s;
  }
  return [];
}

const cov = modelCoverage();
const plant = Storage.prototype.setItem;
const textArb = fc.oneof(fc.constantFrom("", " ", "lamp", "a\u0000b"), fc.string({ maxLength: 12 }));
const feedbackArb: fc.Arbitrary<SentFeedback> = fc.oneof(
  fc.constantFrom<SentFeedback>({ rating: "up" }, { rating: "down" }),
  fc.constantFrom("wrong_product", "wrong_price_or_delivery", "unhelpful", "unsafe", "other").map((reason) => ({ rating: "down", reason }) as SentFeedback),
);

/** Invariants after every command: what a reload shows equals the model, is bounded and opens with the shopper. */
function check(m: Model): void {
  const read = readTranscript();
  expect(read).toEqual(m.shown);
  expect(read.length).toBeLessThanOrEqual(MAX_MESSAGES);
  if (read.length > 0) expect(read[0]?.role).toBe("shopper");
  // The request built from it stays inside the contract's 1..20 messages, never blank.
  const req = turnRequest(read);
  expect(req.messages.length).toBeLessThanOrEqual(MAX_MESSAGES);
  for (const msg of req.messages) expect(msg.text.trim()).not.toBe("");
  if (m.shown.length === MAX_MESSAGES) cov.note("state: transcript at the cap");
  if (m.full) cov.note("state: storage full");
  if (m.shown.some((e) => e.feedback)) cov.note("state: a reply was rated");
}

class Append implements Cmd {
  readonly entry: ChatEntry;
  constructor(entry: ChatEntry) {
    this.entry = entry;
  }
  check = () => true;
  run(m: Model): void {
    writeTranscript([...readTranscript(), this.entry]);
    // A full storage only loses the history: the write is swallowed and the stored transcript is unchanged.
    if (!m.full) m.shown = oracleCap([...m.shown, this.entry]);
    check(m);
  }
  toString = () => `Append(${this.entry.role}, ${JSON.stringify(this.entry.text)})`;
}

class Rate implements Cmd {
  readonly pick: number;
  readonly feedback: SentFeedback;
  constructor(pick: number, feedback: SentFeedback) {
    this.pick = pick;
    this.feedback = feedback;
  }
  check = () => true;
  run(m: Model): void {
    const now = readTranscript();
    const replies = now.flatMap((e, i) => (e.role === "assistant" ? [i] : []));
    const index = replies.length === 0 ? -1 : (replies[this.pick % replies.length] ?? -1);
    writeTranscript(now.map((e, i) => (i === index ? { ...e, feedback: this.feedback } : e)));
    if (!m.full && index >= 0) m.shown = m.shown.map((e, i) => (i === index ? { ...e, feedback: this.feedback } : e));
    check(m);
  }
  toString = () => `Rate(${this.pick}, ${JSON.stringify(this.feedback)})`;
}

/** Another version (or a hand-edit) left this in sessionStorage: valid entries mixed with junk. */
class Planted implements Cmd {
  readonly raw: string;
  readonly expected: ChatEntry[];
  readonly label: string;
  constructor(raw: string, expected: ChatEntry[], label: string) {
    this.raw = raw;
    this.expected = expected;
    this.label = label;
  }
  check = () => true;
  run(m: Model): void {
    // Planted with the real setter, even while the StorageFull command has stubbed it.
    plant.call(sessionStorage, TRANSCRIPT_KEY, this.raw);
    m.shown = oracleCap(this.expected);
    check(m);
  }
  toString = () => `Planted(${this.label})`;
}

const entryArb: fc.Arbitrary<ChatEntry> = fc.record({ role: fc.constantFrom<ChatEntry["role"]>("shopper", "assistant"), text: textArb });
// Each stored item with what this version must read from it: the entry, the entry without an unknown feedback, or nothing.
const storedItemArb: fc.Arbitrary<{ stored: unknown; reads: ChatEntry | null }> = fc.oneof(
  entryArb.map((e) => ({ stored: e, reads: e })),
  fc.tuple(entryArb, feedbackArb).map(([e, f]) => ({ stored: { ...e, feedback: f }, reads: { ...e, feedback: f } })),
  fc.tuple(entryArb, fc.constantFrom<unknown>({ rating: "meh" }, { rating: "down", reason: "rude" }, null, 3)).map(([e, f]) => ({ stored: { ...e, feedback: f }, reads: e })),
  fc.constantFrom<unknown>(3, null, "x", [], { role: "bot", text: "x" }, { role: "shopper" }, { role: "assistant", text: 5 }).map((j) => ({ stored: j, reads: null })),
);

const commands = [
  cov.counted("Append shopper", textArb.map((text) => new Append({ role: "shopper", text }))),
  cov.counted("Append shopper", textArb.map((text) => new Append({ role: "shopper", text }))),
  cov.counted("Append reply", textArb.map((text) => new Append({ role: "assistant", text }))),
  cov.counted("Append reply", textArb.map((text) => new Append({ role: "assistant", text }))),
  cov.counted("Rate", fc.tuple(fc.nat(30), feedbackArb).map(([i, f]) => new Rate(i, f))),
  cov.counted("Clear", fc.constant<Cmd>({
    check: () => true,
    run: (m) => {
      clearTranscript();
      m.shown = [];
      check(m);
    },
    toString: () => "Clear",
  })),
  cov.counted("Reload", fc.constant<Cmd>({ check: () => true, run: (m) => check(m), toString: () => "Reload" })),
  cov.counted("Planted entries", fc.array(storedItemArb, { maxLength: 30, size: "max" }).map((items) =>
    new Planted(JSON.stringify(items.map((i) => i.stored)), items.flatMap((i) => (i.reads ? [i.reads] : [])), `${items.length} items`))),
  cov.counted("Planted junk", fc.oneof(fc.constantFrom("{", "null", "{}", "\"x\"", "42", "", "[1,null]"), fc.string({ maxLength: 8 }))
    // No entry fits in 8 characters, so every one of these reads as an empty transcript.
    .map((raw) => new Planted(raw, [], JSON.stringify(raw)))),
  cov.counted("StorageFull", fc.constant<Cmd>({
    check: () => true,
    run: (m) => {
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
      m.full = true;
      check(m);
    },
    toString: () => "StorageFull",
  })),
  cov.counted("StorageFreed", fc.constant<Cmd>({
    check: () => true,
    run: (m) => {
      vi.restoreAllMocks();
      m.full = false;
      check(m);
    },
    toString: () => "StorageFreed",
  })),
];

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe("assistant transcript store (model-based)", () => {
  it("any sequence of messages, ratings, clears, reloads, planted values and full storage: a reload shows exactly the model's capped transcript", () => {
    fc.assert(
      fc.property(fc.commands(commands, { maxCommands: 60, size: "max" }), (cmds) => {
        vi.restoreAllMocks();
        sessionStorage.clear();
        fc.modelRun(() => ({ model: { shown: [], full: false }, real: {} }), cmds);
      }),
      P_STATEFUL,
    );
    cov.expectReached([
      ...["Append shopper", "Append reply", "Rate", "Clear", "Reload", "Planted entries", "Planted junk", "StorageFull", "StorageFreed"].map((c) => `cmd: ${c}`),
      "state: transcript at the cap",
      "state: storage full",
      "state: a reply was rated",
    ]);
  });
});

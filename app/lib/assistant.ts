import { problemMessage } from "~/components/ProblemAlert.tsx";
import { ApiError } from "./api.ts";
import { MAX_MESSAGES, MAX_TEXT, type AssistantMessage, type AssistantTurn, type AssistantTurnRequest } from "./assistant-types.ts";

// The assistant transcript lives ONLY in this tab's sessionStorage: the BFF is stateless and gets the
// whole transcript on every turn. Never localStorage: the shopper's own words may hold personal text,
// and sessionStorage ends with the tab (ADR 0009).

/** One entry of the conversation shown in the drawer; an assistant entry keeps the turn it came from. */
export interface ChatEntry {
  role: AssistantMessage["role"];
  text: string;
  turn?: AssistantTurn;
}

export const TRANSCRIPT_KEY = "sf.assistant";

function store(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

const isEntry = (v: unknown): v is ChatEntry =>
  typeof v === "object" && v !== null && ((v as ChatEntry).role === "shopper" || (v as ChatEntry).role === "assistant") && typeof (v as ChatEntry).text === "string";

/**
 * Keeps at most `max` entries by dropping the OLDEST exchange first: the first entry goes, and an
 * assistant reply left at the front goes with it, so the transcript always opens with the shopper.
 */
export function capTranscript(entries: ChatEntry[], max = MAX_MESSAGES): ChatEntry[] {
  let out = entries;
  while (out.length > max || out[0]?.role === "assistant") {
    out = out.slice(1);
  }
  return out;
}

export function readTranscript(): ChatEntry[] {
  const raw = store()?.getItem(TRANSCRIPT_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? capTranscript(parsed.filter(isEntry)) : [];
  } catch {
    return [];
  }
}

export function writeTranscript(entries: ChatEntry[]): void {
  try {
    store()?.setItem(TRANSCRIPT_KEY, JSON.stringify(capTranscript(entries)));
  } catch {
    // A full or blocked storage only loses the history; the conversation on screen goes on.
  }
}

export const clearTranscript = (): void => store()?.removeItem(TRANSCRIPT_KEY);

/** The shopper's typed text as the BFF accepts it: no NUL character, trimmed, at most 2000 characters. */
export const cleanText = (text: string): string => Array.from(text.replaceAll("\u0000", "").trim()).slice(0, MAX_TEXT).join("");

export const SLOW_TURN = "The assistant took too long to answer. Nothing was changed; please send your message again.";

/** Shopper-facing text for a failed turn: a timeout (the BFF's or proxy's 504, or the browser's deadline) asks for a retry. */
export function turnErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 504) return SLOW_TURN;
  if (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")) return SLOW_TURN;
  return problemMessage(error);
}

const PREFIX = /^[A-Za-z0-9]{3}$/;

/** The request for a turn: the capped transcript as {role, text} plus the destination prefix when known. */
export function turnRequest(entries: ChatEntry[], postalPrefix?: string | null): AssistantTurnRequest {
  const messages = capTranscript(entries)
    .map((e) => ({ role: e.role, text: cleanText(e.text) }))
    .filter((m) => m.text !== "");
  return postalPrefix && PREFIX.test(postalPrefix) ? { messages, postalPrefix } : { messages };
}

/** A handoff path the web links to: only the two the contract names, never an arbitrary URL. */
export function handoffLink(turn: AssistantTurn): { to: "/cart" | "/checkout"; label: string } | null {
  const h = turn.handoff;
  if (h?.kind === "view_cart" && h.path === "/cart") return { to: "/cart", label: "View cart" };
  if (h?.kind === "checkout" && h.path === "/checkout") return { to: "/checkout", label: "Go to checkout" };
  return null;
}

export const STARTER_PROMPTS = ["Find a desk lamp under $50", "What's in my cart?", "When would a coffee maker arrive?"] as const;

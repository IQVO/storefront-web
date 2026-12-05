import { useEffect, useRef, useState } from "react";
import { useActionId } from "~/lib/action-id.ts";
import { capTranscript, cleanText, clearTranscript, readTranscript, STARTER_PROMPTS, turnErrorMessage, turnRequest, writeTranscript, type ChatEntry } from "~/lib/assistant.ts";
import { MAX_TEXT } from "~/lib/assistant-types.ts";
import { takeAssistantTurn } from "~/lib/queries.ts";
import { TurnExtras } from "./AssistantCards.tsx";
import { useSession } from "./Session.tsx";

const FOCUSABLE = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Keeps Tab and Shift+Tab inside the dialog: from the last control back to the first and vice versa. */
function trapTab(e: React.KeyboardEvent, root: HTMLElement | null) {
  if (e.key !== "Tab" || !root) return;
  const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE));
  const first = items[0];
  const last = items.at(-1);
  if (!first || !last) return;
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

function Message({ entry, onNavigate }: { entry: ChatEntry; onNavigate: () => void }) {
  const mine = entry.role === "shopper";
  return (
    <li className={mine ? "asst-msg asst-msg-shopper" : "asst-msg asst-msg-assistant"}>
      <span className="sr-only">{mine ? "You said:" : "Assistant:"}</span>
      {/* Plain text only: React escapes it, and CSS keeps the reply's line breaks. */}
      <p className="asst-text">{entry.text}</p>
      {!mine && entry.turn && <TurnExtras turn={entry.turn} onNavigate={onNavigate} />}
    </li>
  );
}

/**
 * The shopper's chat with the storefront assistant (ADR 0009): a right-side dialog, loaded on demand.
 * Each send posts the whole transcript (kept in sessionStorage) to the BFF; proposals change nothing
 * until the shopper clicks them.
 */
export default function AssistantDrawer({ onClose }: { onClose: () => void }) {
  const { destination } = useSession();
  const [entries, setEntries] = useState<ChatEntry[]>(() => readTranscript());
  const [text, setText] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const action = useActionId();
  const dialog = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "end" });
  }, [entries, pending]);

  async function send(raw: string) {
    const said = cleanText(raw);
    if (!said || pending !== null) return;
    const next: ChatEntry[] = [...entries, { role: "shopper", text: said }];
    setPending(said);
    setError(null);
    setText("");
    try {
      const turn = await takeAssistantTurn(turnRequest(next, destination?.prefix), action.current());
      action.reset();
      const done = capTranscript([...next, { role: "assistant", text: turn.reply, turn }]);
      setEntries(done);
      writeTranscript(done);
    } catch (e) {
      setError(e);
      setText(raw);
    } finally {
      setPending(null);
    }
  }

  useEffect(() => {
    if (pending === null) input.current?.focus();
  }, [pending]);

  // Escape closes from anywhere, also while the disabled textarea has dropped focus during a turn.
  useEffect(() => {
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [onClose]);

  function onInputKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(text);
    }
  }

  function restart() {
    clearTranscript();
    setEntries([]);
    setError(null);
    input.current?.focus();
  }

  // Rendered in place (no portal: importing react-dom here would split it out of the entry chunk and add a
  // request to every page's critical path); the fixed layer covers the viewport from the header.
  return (
    <div className="asst-layer">
      <div className="asst-backdrop" aria-hidden="true" onClick={onClose} />
      <div className="asst-drawer" role="dialog" aria-modal="true" aria-labelledby="asst-title" ref={dialog} onKeyDown={(e) => trapTab(e, dialog.current)}>
        <div className="asst-head">
          <h2 id="asst-title">Shopping assistant</h2>
          {entries.length > 0 && <button type="button" className="btn btn-secondary btn-sm" onClick={restart}>New chat</button>}
          <button type="button" className="asst-close" aria-label="Close assistant" onClick={onClose}>×</button>
        </div>
        <div className="asst-log" role="log" aria-live="polite" aria-label="Conversation">
          {entries.length === 0 && pending === null && (
            <div className="asst-empty">
              <p>Ask about products, prices, delivery dates or your cart.</p>
              <ul className="asst-starters" aria-label="Suggested questions">
                {STARTER_PROMPTS.map((s) => (
                  <li key={s}><button type="button" className="btn btn-secondary btn-sm" onClick={() => void send(s)}>{s}</button></li>
                ))}
              </ul>
            </div>
          )}
          <ol className="asst-msgs">
            {entries.map((e, i) => <Message key={`${i}-${e.role}`} entry={e} onNavigate={onClose} />)}
            {pending !== null && <Message entry={{ role: "shopper", text: pending }} onNavigate={onClose} />}
          </ol>
          {pending !== null && <p className="asst-thinking">Thinking…</p>}
          <div ref={end} />
        </div>
        <form className="asst-form" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
          {error !== null && <p className="alert" role="alert">{turnErrorMessage(error)}</p>}
          <label htmlFor="asst-input" className="asst-label">Message the assistant</label>
          <div className="asst-compose">
            <textarea id="asst-input" ref={input} rows={2} maxLength={MAX_TEXT} value={text} disabled={pending !== null}
              onChange={(e) => setText(e.target.value)} onKeyDown={onInputKey} placeholder="e.g. a kettle under $40" />
            <button type="submit" className="btn btn-primary" disabled={pending !== null || cleanText(text) === ""}>Send</button>
          </div>
          <p className="muted small">Suggestions only: your cart changes when you click a button. Do not share personal details.</p>
        </form>
      </div>
    </div>
  );
}

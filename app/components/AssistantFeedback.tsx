import { useState } from "react";
import { ApiError } from "~/lib/api.ts";
import { FEEDBACK_REASONS, type SentFeedback } from "~/lib/assistant.ts";
import { recordAssistantFeedback } from "~/lib/queries.ts";

/**
 * Helpful / Not helpful under one assistant reply (BFF ADR 0011, web ADR 0010). One rating per turn: once the BFF
 * answered 202 the rating is kept with the transcript and both buttons stay disabled. After Not helpful the five
 * contract reasons are offered as chips (one click sends) plus "Send without a reason". A failed call is never an
 * alert: a small note for a real failure, nothing at all for a 429 (no silent retry; the buttons stay enabled).
 */
export function AssistantFeedback({ turnId, sent, onSent }: { turnId: string; sent?: SentFeedback; onSent: (f: SentFeedback) => void }) {
  const [busy, setBusy] = useState(false);
  const [askReason, setAskReason] = useState(false);
  const [failed, setFailed] = useState(false);
  const done = sent !== undefined;

  // A click while a rating is on its way is ignored rather than disabling the focused button (which drops focus).
  async function send(f: SentFeedback) {
    if (busy || done) return;
    setBusy(true);
    setFailed(false);
    try {
      await recordAssistantFeedback({ turnId, ...f });
      setAskReason(false);
      onSent(f);
    } catch (e) {
      setFailed(!(e instanceof ApiError && e.status === 429));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="asst-feedback">
      <div className="asst-rate-row">
        <button type="button" className="asst-rate" aria-label="Helpful" title="Helpful" aria-pressed={sent?.rating === "up"} disabled={done} onClick={() => void send({ rating: "up" })}>
          <span aria-hidden="true">👍</span>
        </button>
        <button type="button" className="asst-rate" aria-label="Not helpful" title="Not helpful" aria-pressed={sent?.rating === "down"} aria-expanded={done ? undefined : askReason} disabled={done} onClick={() => setAskReason(true)}>
          <span aria-hidden="true">👎</span>
        </button>
        {done && <p className="asst-feedback-note" role="status">Thanks for the feedback</p>}
      </div>
      {!done && askReason && (
        <div className="asst-reasons" role="group" aria-label="What went wrong? (optional)">
          {FEEDBACK_REASONS.map((r) => (
            <button key={r.value} type="button" className="asst-chip" onClick={() => void send({ rating: "down", reason: r.value })}>{r.label}</button>
          ))}
          <button type="button" className="asst-chip asst-chip-skip" onClick={() => void send({ rating: "down" })}>Send without a reason</button>
        </div>
      )}
      {failed && <p className="asst-feedback-note">Your feedback could not be sent. You can try again.</p>}
    </div>
  );
}

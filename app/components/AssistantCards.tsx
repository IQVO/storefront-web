import { useState } from "react";
import { Link } from "react-router";
import { useActionId } from "~/lib/action-id.ts";
import { handoffLink } from "~/lib/assistant.ts";
import type { AssistantProduct, AssistantTurn, CartProposal } from "~/lib/assistant-types.ts";
import { announceCartChanged } from "~/lib/cart-events.ts";
import { addToCart, lineCount } from "~/lib/cart-session.ts";
import { Price } from "./Price.tsx";
import { ProblemAlert } from "./ProblemAlert.tsx";

const productPath = (id: string) => `/products/${encodeURIComponent(id)}`;

function ProductTile({ product, onNavigate }: { product: AssistantProduct; onNavigate: () => void }) {
  return (
    <li className="asst-card">
      <Link to={productPath(product.id)} className="asst-card-title" onClick={onNavigate}>{product.title}</Link>
      <div className="asst-card-row">
        <Price money={{ amountMinor: product.priceMinor, currency: product.currency }} size="sm" />
        <span className={product.inStock ? "asst-badge asst-badge-ok" : "asst-badge"}>{product.inStock ? "In stock" : "Out of stock"}</span>
      </div>
    </li>
  );
}

/**
 * A proposed cart change. Nothing happens until the shopper clicks: the click runs the product page's
 * add-to-cart path (cart-session addToCart + the cart-changed event the header badge follows).
 */
export function ProposalCard({ proposal, onNavigate }: { proposal: CartProposal; onNavigate: () => void }) {
  const action = useActionId();
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function add() {
    setBusy(true);
    setError(null);
    try {
      const cart = await addToCart(proposal.productId, proposal.quantity, action.current());
      action.reset();
      announceCartChanged(lineCount(cart));
      setAdded(true);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="asst-card asst-proposal">
      <p className="asst-card-title">Add {proposal.quantity} × {proposal.title} to cart</p>
      <p className="muted small asst-reason">{proposal.reason}</p>
      {added ? (
        <p className="added" role="status">Added. <Link to="/cart" onClick={onNavigate}>View cart</Link></p>
      ) : (
        <button type="button" className="btn btn-cart btn-sm" disabled={busy} onClick={() => void add()}>{busy ? "Adding…" : "Add to cart"}</button>
      )}
      <ProblemAlert error={error} />
    </li>
  );
}

/** What comes with a reply: product cards, cart proposals, a hand-off link and the basic-mode note. */
export function TurnExtras({ turn, onNavigate }: { turn: AssistantTurn; onNavigate: () => void }) {
  const handoff = handoffLink(turn);
  const products = turn.products ?? [];
  const proposals = turn.proposals ?? [];
  return (
    <>
      {products.length > 0 && (
        <ul className="asst-cards" aria-label="Products">
          {products.map((p) => <ProductTile key={p.id} product={p} onNavigate={onNavigate} />)}
        </ul>
      )}
      {proposals.length > 0 && (
        <ul className="asst-cards" aria-label="Suggested cart changes">
          {proposals.map((p) => <ProposalCard key={`${p.productId}-${p.quantity}`} proposal={p} onNavigate={onNavigate} />)}
        </ul>
      )}
      {handoff && <Link to={handoff.to} className="btn btn-secondary btn-sm asst-handoff" onClick={onNavigate}>{handoff.label}</Link>}
      {turn.source === "deterministic" && <p className="asst-mode">Basic search mode (AI unavailable)</p>}
    </>
  );
}

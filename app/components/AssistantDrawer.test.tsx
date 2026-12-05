import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRoutesStub } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "~/lib/api.ts";
import { TRANSCRIPT_KEY, type ChatEntry } from "~/lib/assistant.ts";
import type { AssistantTurn } from "~/lib/assistant-types.ts";
import { CART_CHANGED } from "~/lib/cart-events.ts";
import * as session from "~/lib/cart-session.ts";
import * as q from "~/lib/queries.ts";
import AssistantDrawer from "./AssistantDrawer.tsx";
import { SessionProvider } from "./Session.tsx";
import { SiteHeader } from "./SiteHeader.tsx";

vi.mock("~/lib/queries.ts");
vi.mock("~/lib/cart-session.ts", async (orig) => ({ ...(await orig<typeof session>()), addToCart: vi.fn(), currentCart: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(session.currentCart).mockResolvedValue(null);
  sessionStorage.clear();
});

const lampTurn = (over: Partial<AssistantTurn> = {}): AssistantTurn => ({
  turnId: "turn-1",
  reply: "I found 1 product:\n- Desk Lamp, Warm White",
  products: [{ id: "item-lamp", title: "Desk Lamp, Warm White", priceMinor: 2599, currency: "USD", inStock: true, purchasable: true }],
  proposals: [{ kind: "add_to_cart", productId: "item-lamp", title: "Desk Lamp, Warm White", quantity: 2, reason: "It matches your search." }],
  source: "deterministic",
  ...over,
});

const mountDrawer = (onClose = vi.fn(), prefix: string | null = "787") => {
  const Stub = createRoutesStub([
    {
      path: "*",
      Component: () => (
        <SessionProvider initialDestination={prefix ? { zip: "78701", prefix } : null}>
          <AssistantDrawer onClose={onClose} />
        </SessionProvider>
      ),
    },
  ]);
  render(<Stub />);
  return onClose;
};

const ask = async (text: string) => {
  await userEvent.type(await screen.findByLabelText("Message the assistant"), `${text}{Enter}`);
};

describe("assistant header button", () => {
  it("opens the lazily loaded drawer, and Escape closes it and returns focus to the button", async () => {
    const Stub = createRoutesStub([{ path: "*", Component: () => <SiteHeader depts={[]} /> }]);
    render(<Stub />);
    const button = await screen.findByRole("button", { name: "Ask the assistant" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(button);
    const dialog = await screen.findByRole("dialog", { name: "Shopping assistant" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    await waitFor(() => expect(screen.getByLabelText("Message the assistant")).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(button).toHaveFocus();
  });
});

describe("AssistantDrawer", () => {
  it("offers starter prompts and sends one as the shopper's message", async () => {
    vi.mocked(q.takeAssistantTurn).mockResolvedValue(lampTurn());
    mountDrawer();
    await userEvent.click(await screen.findByRole("button", { name: "Find a desk lamp under $50" }));
    expect(q.takeAssistantTurn).toHaveBeenCalledWith({ messages: [{ role: "shopper", text: "Find a desk lamp under $50" }], postalPrefix: "787" }, expect.any(String));
    expect(await screen.findByText(/I found 1 product/)).toBeInTheDocument();
  });

  it("sends on Enter, keeps Shift+Enter as a newline, and renders products, proposals and the basic-mode note", async () => {
    vi.mocked(q.takeAssistantTurn).mockResolvedValue(lampTurn());
    mountDrawer(vi.fn(), null);
    const box = await screen.findByLabelText("Message the assistant");
    await userEvent.type(box, "a desk lamp{Shift>}{Enter}{/Shift}warm");
    expect(box).toHaveValue("a desk lamp\nwarm");
    expect(q.takeAssistantTurn).not.toHaveBeenCalled();
    await userEvent.type(box, "{Enter}");
    expect(q.takeAssistantTurn).toHaveBeenCalledWith({ messages: [{ role: "shopper", text: "a desk lamp\nwarm" }] }, expect.any(String));
    const log = screen.getByRole("log", { name: "Conversation" });
    expect(log).toHaveAttribute("aria-live", "polite");
    expect(await within(log).findByRole("link", { name: "Desk Lamp, Warm White" })).toHaveAttribute("href", "/products/item-lamp");
    expect(within(log).getByText("$25.99")).toBeInTheDocument();
    expect(within(log).getByText("In stock")).toBeInTheDocument();
    expect(within(log).getByText("Add 2 × Desk Lamp, Warm White to cart")).toBeInTheDocument();
    expect(within(log).getByText("It matches your search.")).toBeInTheDocument();
    expect(within(log).getByText("Basic search mode")).toBeInTheDocument();
    expect(box).toHaveValue("");
  });

  it("renders a reply as plain text, never as HTML, and shows the hand-off link", async () => {
    vi.mocked(q.takeAssistantTurn).mockResolvedValue(lampTurn({ reply: "<img src=x onerror=alert(1)>", products: [], proposals: [], source: "model", handoff: { kind: "view_cart", path: "/cart" } }));
    mountDrawer();
    await ask("cart");
    expect(await screen.findByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(document.querySelector(".asst-log img")).toBeNull();
    expect(screen.getByRole("link", { name: "View cart" })).toHaveAttribute("href", "/cart");
    expect(screen.queryByText("Basic search mode")).toBeNull();
  });

  it("links checkout hand-offs and ignores a hand-off path the contract does not name", async () => {
    vi.mocked(q.takeAssistantTurn)
      .mockResolvedValueOnce(lampTurn({ products: [], proposals: [], handoff: { kind: "checkout", path: "/checkout" } }))
      .mockResolvedValueOnce(lampTurn({ reply: "odd", products: [], proposals: [], handoff: { kind: "checkout", path: "//elsewhere" as "/checkout" } }));
    mountDrawer();
    await ask("checkout");
    expect(await screen.findByRole("link", { name: "Go to checkout" })).toHaveAttribute("href", "/checkout");
    await ask("again");
    await screen.findByText("odd");
    expect(screen.getAllByRole("link", { name: "Go to checkout" })).toHaveLength(1);
  });

  it("shows Thinking… and disables the input while a turn is on its way", async () => {
    let finish: (t: AssistantTurn) => void = () => undefined;
    vi.mocked(q.takeAssistantTurn).mockReturnValue(new Promise((r) => { finish = r; }));
    mountDrawer();
    await ask("lamp");
    expect(await screen.findByText("Thinking…")).toBeInTheDocument();
    expect(screen.getByLabelText("Message the assistant")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await act(async () => finish(lampTurn()));
    expect(screen.queryByText("Thinking…")).toBeNull();
    expect(screen.getByLabelText("Message the assistant")).toBeEnabled();
  });

  it("adds a proposal only on click, through the shared add-to-cart path, and announces the new count", async () => {
    vi.mocked(q.takeAssistantTurn).mockResolvedValue(lampTurn());
    vi.mocked(session.addToCart).mockResolvedValue({ cartId: "cart-1", state: "OPEN", version: 2, lines: [{ catalogItemId: "item-lamp", quantity: 2 }, { catalogItemId: "item-mug", quantity: 1 }] });
    const seen: number[] = [];
    const onChange = (e: Event) => seen.push((e as CustomEvent<number>).detail);
    window.addEventListener(CART_CHANGED, onChange);
    mountDrawer();
    await ask("lamp");
    const add = await screen.findByRole("button", { name: "Add to cart" });
    expect(session.addToCart).not.toHaveBeenCalled();
    await userEvent.click(add);
    expect(session.addToCart).toHaveBeenCalledWith("item-lamp", 2, expect.any(String));
    expect(await screen.findByText(/Added\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View cart" })).toHaveAttribute("href", "/cart");
    expect(seen).toEqual([3]);
    window.removeEventListener(CART_CHANGED, onChange);
  });

  it("keeps the proposal and reuses its key when add-to-cart fails", async () => {
    vi.mocked(q.takeAssistantTurn).mockResolvedValue(lampTurn());
    vi.mocked(session.addToCart).mockRejectedValue(new ApiError(503, null));
    mountDrawer();
    await ask("lamp");
    await userEvent.click(await screen.findByRole("button", { name: "Add to cart" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("temporarily unavailable");
    await userEvent.click(screen.getByRole("button", { name: "Add to cart" }));
    const keys = vi.mocked(session.addToCart).mock.calls.map((c) => c[2]);
    expect(keys[0]).toBe(keys[1]);
  });

  it("shows the problem and keeps the typed text for a retry with the same key", async () => {
    vi.mocked(q.takeAssistantTurn).mockRejectedValueOnce(new ApiError(504, null)).mockResolvedValueOnce(lampTurn());
    mountDrawer();
    await ask("a lamp please");
    expect(await screen.findByRole("alert")).toHaveTextContent("The assistant took too long to answer. Nothing was changed; please send your message again.");
    const box = screen.getByLabelText("Message the assistant");
    expect(box).toHaveValue("a lamp please");
    expect(screen.queryByText("a lamp please", { selector: ".asst-text" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(/I found 1 product/);
    const keys = vi.mocked(q.takeAssistantTurn).mock.calls.map((c) => c[1]);
    expect(keys[0]).toBe(keys[1]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the transcript in sessionStorage only, capped at 20 messages, and sends it on every turn", async () => {
    const old: ChatEntry[] = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 === 0 ? "shopper" : "assistant", text: `m${i}` }));
    sessionStorage.setItem(TRANSCRIPT_KEY, JSON.stringify(old));
    vi.mocked(q.takeAssistantTurn).mockResolvedValue(lampTurn({ reply: "latest" }));
    mountDrawer();
    expect(await screen.findByText("m19")).toBeInTheDocument();
    await ask("next");
    await screen.findByText("latest");
    const sent = vi.mocked(q.takeAssistantTurn).mock.calls[0]?.[0];
    expect(sent?.messages).toHaveLength(19);
    expect(sent?.messages[0]).toEqual({ role: "shopper", text: "m2" });
    expect(sent?.messages.at(-1)).toEqual({ role: "shopper", text: "next" });
    const stored = JSON.parse(sessionStorage.getItem(TRANSCRIPT_KEY) ?? "[]") as ChatEntry[];
    expect(stored).toHaveLength(20);
    expect(stored.at(-1)).toMatchObject({ role: "assistant", text: "latest" });
    expect(localStorage.getItem(TRANSCRIPT_KEY)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(sessionStorage.getItem(TRANSCRIPT_KEY)).toBeNull();
    expect(screen.getByRole("button", { name: "What's in my cart?" })).toBeInTheDocument();
  });

  it("closes from the close button and the backdrop, and keeps Tab inside the dialog", async () => {
    const onClose = mountDrawer();
    const close = await screen.findByRole("button", { name: "Close assistant" });
    await userEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(document.querySelector(".asst-backdrop") as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(2);
    close.focus();
    await userEvent.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(screen.getByLabelText("Message the assistant")).toHaveFocus();
    await userEvent.tab();
    expect(close).toHaveFocus();
  });
});

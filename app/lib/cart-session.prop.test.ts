import * as fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { P, P_STATEFUL } from "~/test/fc.ts";
import { ApiError } from "./api.ts";
import { addToCart, currentCart, forgetCartId, lineCount, readCartId, rememberCartId } from "./cart-session.ts";
import * as q from "./queries.ts";
import { forgetShopper, hasShopperSession, rememberShopper } from "./shopper.ts";
import type { Cart } from "./types.ts";

vi.mock("./queries.ts");

// --- a fake storefront-bff: the server side of the cart, in memory ------------------------------------------
class Bff {
  carts: Cart[] = [];
  session = false; // does the BFF hold a shopper session (the HttpOnly cookie)?
  outage = false;
  seq = 0;
  creates = 0;
  problem = (status: number) => new ApiError(status, { type: `/problems/s${status}`, title: "x", status });
  copy = (c: Cart): Cart => structuredClone(c);
  find(id: string): Cart {
    if (this.outage) throw this.problem(503);
    const c = this.carts.find((x) => x.cartId === id);
    if (!c) throw this.problem(404);
    return c;
  }
  total(item: string): number {
    return this.carts.reduce((n, c) => n + c.lines.filter((l) => l.catalogItemId === item).reduce((m, l) => m + l.quantity, 0), 0);
  }
  open = (): Cart[] => this.carts.filter((c) => c.state === "OPEN");
  install(): void {
    vi.mocked(q.getCart).mockImplementation(async (id) => this.copy(this.find(id)));
    vi.mocked(q.listCarts).mockImplementation(async (state = "OPEN") => {
      if (this.outage) throw this.problem(503);
      if (!this.session) throw this.problem(422);
      return { items: this.carts.filter((c) => c.state === state).map(this.copy) };
    });
    vi.mocked(q.createCart).mockImplementation(async () => {
      if (this.outage) throw this.problem(503);
      const c: Cart = { cartId: `c${++this.seq}`, state: "OPEN", lines: [], version: 1 };
      this.carts.push(c);
      this.creates++;
      return this.copy(c);
    });
    vi.mocked(q.addCartLine).mockImplementation(async (id, item, quantity) => {
      const c = this.find(id);
      if (c.state !== "OPEN") throw this.problem(409);
      const line = c.lines.find((l) => l.catalogItemId === item);
      if (line) line.quantity += quantity;
      else c.lines.push({ catalogItemId: item, quantity });
      c.version++;
      return this.copy(c);
    });
  }
}

interface Real { bff: Bff }
interface Model { added: number }
type Cmd = fc.AsyncCommand<Model, Real>;

const item = fc.constantFrom("sku-a", "sku-b", "sku-c");

/** The shopper clicks "Add to cart". */
class Add implements Cmd {
  readonly sku: string;
  readonly qty: number;
  constructor(sku: string, qty: number) {
    this.sku = sku;
    this.qty = qty;
  }
  check = () => true;
  async run(m: Model, { bff }: Real): Promise<void> {
    const beforeTotal = bff.total(this.sku);
    const beforeOpen = bff.open().length;
    const remembered = readCartId();
    const rememberedOpen = remembered !== null && bff.open().some((c) => c.cartId === remembered);
    const listable = hasShopperSession() && bff.session && bff.open().length > 0;
    if (bff.outage) {
      await expect(addToCart(this.sku, this.qty)).rejects.toBeInstanceOf(ApiError);
      // An outage never loses the remembered cart nor changes the server.
      expect(readCartId()).toBe(remembered);
      expect(bff.total(this.sku)).toBe(beforeTotal);
      expect(bff.open().length).toBe(beforeOpen);
      return;
    }
    const cart = await addToCart(this.sku, this.qty);
    // Conservation: exactly the requested quantity landed, once, on an open cart that exists on the server.
    expect(bff.total(this.sku)).toBe(beforeTotal + this.qty);
    expect(cart.state).toBe("OPEN");
    expect(bff.find(cart.cartId).lines).toEqual(cart.lines);
    // The cart used is the one the shopper can reach: never a second cart while one is reachable.
    if (rememberedOpen) expect(cart.cartId).toBe(remembered);
    expect(bff.open().length).toBe(beforeOpen + (rememberedOpen || listable ? 0 : 1));
    // And the browser remembers the cart that now holds the item.
    expect(readCartId()).toBe(cart.cartId);
    m.added += this.qty;
  }
  toString = () => `Add(${this.sku}, ${this.qty})`;
}

/** Reading the cart is a pure query: it never creates anything on the server. */
class Read implements Cmd {
  check = () => true;
  async run(_m: Model, { bff }: Real): Promise<void> {
    const before = JSON.stringify(bff.carts);
    const remembered = readCartId();
    if (bff.outage) {
      // Without a remembered id or a shopper marker no call is made at all, so the answer is simply "no cart".
      if (remembered === null && !hasShopperSession()) expect(await currentCart()).toBeNull();
      else await expect(currentCart()).rejects.toBeInstanceOf(ApiError);
      expect(readCartId()).toBe(remembered);
    } else {
      const cart = await currentCart();
      if (cart) {
        expect(cart.state).toBe("OPEN");
        expect(bff.find(cart.cartId).state).toBe("OPEN");
        expect(readCartId()).toBe(cart.cartId);
      } else {
        // No cart answered: nothing is remembered that points at a dead cart.
        const r = readCartId();
        expect(r === null || bff.open().some((c) => c.cartId === r)).toBe(true);
      }
    }
    expect(JSON.stringify(bff.carts)).toBe(before);
  }
  toString = () => "Read";
}

const act = (name: string, f: (r: Real) => void): Cmd => ({ check: () => true, run: async (_m, r) => f(r), toString: () => name });
const commands = [
  // Adds weigh more: they are what the page does, and what the other commands change the meaning of.
  fc.tuple(item, fc.integer({ min: 1, max: 5 })).map(([s, n]) => new Add(s, n)),
  fc.tuple(item, fc.integer({ min: 1, max: 5 })).map(([s, n]) => new Add(s, n)),
  fc.tuple(item, fc.integer({ min: 1, max: 5 })).map(([s, n]) => new Add(s, n)),
  fc.constant(new Read()),
  fc.constant(act("SignIn (server session + browser marker)", ({ bff }) => { bff.session = true; rememberShopper("sh-1"); })),
  fc.constant(act("SignOut (both)", ({ bff }) => { bff.session = false; forgetShopper(); })),
  fc.constant(act("SessionExpires (server only: the browser marker goes stale)", ({ bff }) => { bff.session = false; })),
  fc.constant(act("ClearBrowserData", () => { localStorage.clear(); })),
  fc.constant(act("ForgetCartId", () => forgetCartId())),
  fc.nat(5).map((i) => act(`OrderedElsewhere(${i})`, ({ bff }) => { const c = bff.carts[i % (bff.carts.length || 1)]; if (c) c.state = "ORDERED"; })),
  fc.nat(5).map((i) => act(`CartExpiresOnServer(${i})`, ({ bff }) => { bff.carts.splice(i % (bff.carts.length || 1), 1); })),
  fc.constant(act("StaleCartId", () => rememberCartId("c-gone"))),
  fc.constant(act("OutageStarts", ({ bff }) => { bff.outage = true; })),
  fc.constant(act("OutageEnds", ({ bff }) => { bff.outage = false; })),
] as fc.Arbitrary<Cmd>[];

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
});

describe("cart session (model-based)", () => {
  it("any sequence of adds, reads, sign-ins, expiries and outages: nothing lost, nothing duplicated, no cart created needlessly", async () => {
    await fc.assert(
      fc.asyncProperty(fc.commands(commands, { maxCommands: 25, size: "max" }), async (cmds) => {
        vi.resetAllMocks();
        localStorage.clear();
        const bff = new Bff();
        bff.install();
        await fc.asyncModelRun(() => ({ model: { added: 0 }, real: { bff } }), cmds);
      }),
      P_STATEFUL,
    );
  });
});

describe("lineCount (properties)", () => {
  const lines = fc.array(fc.record({ catalogItemId: fc.string({ maxLength: 3 }), quantity: fc.integer({ min: 1, max: 99 }) }), { maxLength: 8 });
  const cartOf = (ls: { catalogItemId: string; quantity: number }[]): Cart => ({ cartId: "c", state: "OPEN", lines: ls, version: 1 });

  it("counts units: additive over the lines and independent of their order; zero for no cart", () => {
    fc.assert(
      fc.property(lines, lines, (a, b) => {
        expect(lineCount(null)).toBe(0);
        expect(lineCount(cartOf(a))).toBe(a.reduce((n, l) => n + l.quantity, 0)); // units, not lines
        expect(lineCount(cartOf([...a, ...b]))).toBe(lineCount(cartOf(a)) + lineCount(cartOf(b)));
        expect(lineCount(cartOf([...a].reverse()))).toBe(lineCount(cartOf(a)));
        expect(lineCount(cartOf(a))).toBeGreaterThanOrEqual(a.length);
      }),
      P,
    );
  });
});

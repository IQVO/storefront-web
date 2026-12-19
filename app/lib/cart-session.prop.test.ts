import * as fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { P, P_STATEFUL } from "~/test/fc.ts";
import { modelCoverage } from "~/test/modelCoverage.ts";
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
  listingGone = false; // GET /carts answers 404 (a BFF that does not list carts): the same as "no cart"
  seq = 0;
  /** Every call goes through it first (the scheduled race property delays the answers with it). */
  gate: <T>(f: () => T) => Promise<T> = async (f) => f();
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
    vi.mocked(q.getCart).mockImplementation((id) => this.gate(() => this.copy(this.find(id))));
    vi.mocked(q.listCarts).mockImplementation((state = "OPEN") =>
      this.gate(() => {
        if (this.outage) throw this.problem(503);
        if (this.listingGone) throw this.problem(404);
        if (!this.session) throw this.problem(422);
        return { items: this.carts.filter((c) => c.state === state).map(this.copy) };
      }),
    );
    vi.mocked(q.createCart).mockImplementation(() =>
      this.gate(() => {
        if (this.outage) throw this.problem(503);
        const c: Cart = { cartId: `c${++this.seq}`, state: "OPEN", lines: [], version: 1 };
        this.carts.push(c);
        return this.copy(c);
      }),
    );
    vi.mocked(q.addCartLine).mockImplementation((id, item, quantity) =>
      this.gate(() => {
        const c = this.find(id);
        if (c.state !== "OPEN") throw this.problem(409);
        const line = c.lines.find((l) => l.catalogItemId === item);
        if (line) line.quantity += quantity;
        else c.lines.push({ catalogItemId: item, quantity });
        c.version++;
        return this.copy(c);
      }),
    );
  }
}

interface Real {
  bff: Bff;
}
/** The model: the browser/server flags the commands toggled (the fake BFF is the server, not the model). */
interface Model {
  marker: boolean;
  serverSession: boolean;
  outage: boolean;
  listingGone: boolean;
}
type Cmd = fc.AsyncCommand<Model, Real>;

const SKUS = ["sku-a", "sku-b", "sku-c"] as const;
const item = fc.constantFrom(...SKUS);
const cov = modelCoverage();

/** Labels for the states a run reached (generator coverage, asserted after the property). */
function noteState(m: Model, { bff }: Real): void {
  if (m.outage) cov.note("state: outage");
  if (m.listingGone && m.marker && m.serverSession) cov.note("state: listing answers 404");
  if (m.marker && m.serverSession) cov.note("state: signed in");
  if (m.marker && !m.serverSession) cov.note("state: stale shopper marker");
  const r = readCartId();
  if (r !== null && !bff.open().some((c) => c.cartId === r)) cov.note("state: remembered cart is dead");
  if (bff.open().length > 1) cov.note("state: several open carts");
  if (bff.carts.some((c) => c.state === "ORDERED")) cov.note("state: a cart was ordered");
}

/** The shopper clicks "Add to cart". */
class Add implements Cmd {
  readonly sku: string;
  readonly qty: number;
  constructor(sku: string, qty: number) {
    this.sku = sku;
    this.qty = qty;
  }
  check = () => true;
  async run(m: Model, r: Real): Promise<void> {
    const { bff } = r;
    const beforeTotal = bff.total(this.sku);
    const beforeOpen = bff.open().length;
    const remembered = readCartId();
    const rememberedOpen = remembered !== null && bff.open().some((c) => c.cartId === remembered);
    const listable = m.marker && m.serverSession && !m.listingGone && bff.open().length > 0;
    if (m.outage) {
      await expect(addToCart(this.sku, this.qty)).rejects.toBeInstanceOf(ApiError);
      // An outage never loses the remembered cart nor changes the server.
      expect(readCartId()).toBe(remembered);
      expect(bff.total(this.sku)).toBe(beforeTotal);
      expect(bff.open().length).toBe(beforeOpen);
      noteState(m, r);
      return;
    }
    const cart = await addToCart(this.sku, this.qty);
    // Conservation: exactly the requested quantity landed, once, on an open cart that exists on the server.
    expect(bff.total(this.sku)).toBe(beforeTotal + this.qty);
    expect(cart.state).toBe("OPEN");
    expect(bff.find(cart.cartId).lines).toEqual(cart.lines);
    // The cart used is the one the shopper can reach: never a second cart while one is reachable.
    if (rememberedOpen) expect(cart.cartId).toBe(remembered);
    else if (listable) expect(bff.open()[0]?.cartId).toBe(cart.cartId);
    expect(bff.open().length).toBe(beforeOpen + (rememberedOpen || listable ? 0 : 1));
    // And the browser remembers the cart that now holds the item.
    expect(readCartId()).toBe(cart.cartId);
    noteState(m, r);
  }
  toString = () => `Add(${this.sku}, ${this.qty})`;
}

/** Reading the cart is a pure query: it never creates anything on the server. */
class Read implements Cmd {
  check = () => true;
  async run(m: Model, r: Real): Promise<void> {
    const { bff } = r;
    const before = JSON.stringify(bff.carts);
    const remembered = readCartId();
    if (m.outage) {
      // Without a remembered id or a shopper marker no call is made at all, so the answer is simply "no cart".
      if (remembered === null && !m.marker) expect(await currentCart()).toBeNull();
      else await expect(currentCart()).rejects.toBeInstanceOf(ApiError);
      expect(readCartId()).toBe(remembered);
    } else {
      const rememberedOpen = remembered !== null && bff.open().some((c) => c.cartId === remembered);
      const listable = m.marker && m.serverSession && !m.listingGone && bff.open().length > 0;
      const cart = await currentCart();
      if (cart) {
        expect(cart.state).toBe("OPEN");
        expect(bff.find(cart.cartId).state).toBe("OPEN");
        expect(readCartId()).toBe(cart.cartId);
        expect(cart.cartId).toBe(rememberedOpen ? remembered : bff.open()[0]?.cartId);
      } else {
        // No cart answered: there is none the shopper can reach, and nothing remembered points at a dead cart.
        expect(rememberedOpen || listable).toBe(false);
        expect(readCartId()).toBeNull();
      }
    }
    expect(JSON.stringify(bff.carts)).toBe(before);
    noteState(m, r);
  }
  toString = () => "Read";
}

/** A change of the world outside the cart code: sign-in, expiry, storage cleared, cart ordered/expired, outage. */
class World implements Cmd {
  readonly name: string;
  readonly f: (m: Model, r: Real) => void;
  constructor(name: string, f: (m: Model, r: Real) => void) {
    this.name = name;
    this.f = f;
  }
  check = () => true;
  async run(m: Model, r: Real): Promise<void> {
    this.f(m, r);
    // Invariant: the browser marker is exactly what the model says.
    expect(hasShopperSession()).toBe(m.marker);
    noteState(m, r);
  }
  toString = () => this.name;
}

const world = (label: string, name: string, f: (m: Model, r: Real) => void) => cov.countedAsync(label, fc.constant(new World(name, f)));
const at = (bff: Bff, i: number): Cart | undefined => bff.carts[i % (bff.carts.length || 1)];

const commands = [
  // Adds weigh more: they are what the page does, and what the other commands change the meaning of.
  ...[1, 2, 3].map(() => cov.countedAsync("Add", fc.tuple(item, fc.integer({ min: 1, max: 5 })).map(([s, n]) => new Add(s, n)))),
  cov.countedAsync("Read", fc.constant(new Read())),
  world("SignIn", "SignIn (server session + browser marker)", (m, { bff }) => {
    bff.session = m.serverSession = true;
    rememberShopper("sh-1");
    m.marker = true;
  }),
  world("SignOut", "SignOut (both)", (m, { bff }) => {
    bff.session = m.serverSession = false;
    forgetShopper();
    m.marker = false;
  }),
  world("SessionExpires", "SessionExpires (server only: the browser marker goes stale)", (m, { bff }) => {
    bff.session = m.serverSession = false;
  }),
  world("ClearBrowserData", "ClearBrowserData", (m) => {
    localStorage.clear();
    m.marker = false;
  }),
  world("ForgetCartId", "ForgetCartId", () => forgetCartId()),
  fc.nat(5).chain((i) =>
    world("OrderedElsewhere", `OrderedElsewhere(${i})`, (_m, { bff }) => {
      const c = at(bff, i);
      if (c) c.state = "ORDERED";
    }),
  ),
  fc.nat(5).chain((i) =>
    world("CartExpiresOnServer", `CartExpiresOnServer(${i})`, (_m, { bff }) => {
      bff.carts.splice(i % (bff.carts.length || 1), 1);
    }),
  ),
  world("StaleCartId", "StaleCartId", () => rememberCartId("c-gone")),
  world("OutageStarts", "OutageStarts", (m, { bff }) => {
    bff.outage = m.outage = true;
  }),
  world("OutageEnds", "OutageEnds", (m, { bff }) => {
    bff.outage = m.outage = false;
  }),
  world("ListingGone", "ListingGone (GET /carts answers 404)", (m, { bff }) => {
    bff.listingGone = m.listingGone = true;
  }),
  world("ListingBack", "ListingBack", (m, { bff }) => {
    bff.listingGone = m.listingGone = false;
  }),
];

const CMD_LABELS = ["Add", "Read", "SignIn", "SignOut", "SessionExpires", "ClearBrowserData", "ForgetCartId", "OrderedElsewhere", "CartExpiresOnServer", "StaleCartId", "OutageStarts", "OutageEnds", "ListingGone", "ListingBack"];
const STATE_LABELS = ["state: listing answers 404", "state: outage", "state: signed in", "state: stale shopper marker", "state: remembered cart is dead", "state: several open carts", "state: a cart was ordered"];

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
        await fc.asyncModelRun(() => ({ model: { marker: false, serverSession: false, outage: false, listingGone: false }, real: { bff } }), cmds);
      }),
      P_STATEFUL,
    );
    cov.expectReached([...CMD_LABELS.map((l) => `cmd: ${l}`), ...STATE_LABELS]);
  });

  // Two clicks on "Add to cart" (two product cards, or the assistant's proposal and the page) can be in flight
  // at once. fc.scheduler releases the BFF's answers in every order; nothing may be lost or land twice.
  it("concurrent adds (BFF answers in any order): every unit lands exactly once on an open cart, and the browser remembers a cart that was used", async () => {
    let duplicates = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.array(fc.tuple(item, fc.integer({ min: 1, max: 5 })), { minLength: 2, maxLength: 4 }),
        fc.boolean(),
        fc.boolean(),
        async (s, adds, existing, signedIn) => {
          vi.resetAllMocks();
          localStorage.clear();
          const bff = new Bff();
          bff.install();
          if (signedIn) {
            bff.session = true;
            rememberShopper("sh-1");
          }
          if (existing) rememberCartId((await q.createCart()).cartId);
          bff.gate = (f) => s.schedule(Promise.resolve()).then(() => f());
          const carts = await s.waitFor(Promise.all(adds.map(([sku, n]) => addToCart(sku, n))));
          for (const sku of SKUS) expect(bff.total(sku)).toBe(adds.filter(([x]) => x === sku).reduce((t, [, n]) => t + n, 0));
          for (const c of carts) expect(bff.find(c.cartId).state).toBe("OPEN");
          expect(carts.map((c) => c.cartId)).toContain(readCartId());
          if (existing) expect(new Set(carts.map((c) => c.cartId)).size).toBe(1);
          if (bff.open().length > 1) duplicates++;
        },
      ),
      P_STATEFUL,
    );
    // Observation in PBT.md: concurrent FIRST adds each create a cart. The generator must reach that race.
    if (P_STATEFUL.numRuns >= 100) expect(duplicates).toBeGreaterThan(0);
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

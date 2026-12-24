import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { P } from "~/test/fc.ts";
import type { SearchParams } from "./queries.ts";
import { PAGE_SIZE, SORTS, offsetFromUrl, paramsFromUrl, searchHref } from "./search-params.ts";

const SORT_IDS: readonly string[] = SORTS.map((s) => s.id);
const text = fc.string({ unit: "grapheme", minLength: 1, maxLength: 24, size: "max" });

// Any query a visitor (or a crawler) can put in the address bar.
const urlWith = (pairs: [string, string][]): URL => {
  const url = new URL("http://x.test/search");
  for (const [k, v] of pairs) url.searchParams.append(k, v);
  return url;
};
const DIGITS = fc.array(fc.constantFrom(..."0123456789"), { minLength: 1, maxLength: 21, size: "max" }).map((a) => a.join(""));
const KEYS = ["q", "categoryId", "inStock", "priceMin", "priceMax", "sort", "cursor", "from", "other"];
const hostilePairs = fc.array(
  fc.tuple(
    fc.constantFrom(...KEYS),
    fc.oneof(fc.string({ maxLength: 12, size: "max" }), fc.constantFrom("true", "false", "0", "007", "-1", "1e9", "99999999999999999999", "price-asc", "title", "relevance", "evil", " 5", "5 ", "٣"), DIGITS),
  ),
  { maxLength: 8, size: "max" },
);

const paramsArb: fc.Arbitrary<SearchParams> = fc.record(
  {
    q: text,
    categoryId: text,
    inStock: fc.constant(true),
    priceMin: fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }),
    priceMax: fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }),
    sort: fc.constantFrom(...SORT_IDS),
  },
  { requiredKeys: [] },
);

describe("search params (properties)", () => {
  it.prop([hostilePairs], P)("paramsFromUrl never throws and only ever yields well-formed values", (pairs) => {
    const p = paramsFromUrl(urlWith(pairs));
    expect(p.limit).toBe(PAGE_SIZE);
    for (const n of [p.priceMin, p.priceMax]) if (n !== undefined) expect(Number.isInteger(n) && n >= 0).toBe(true);
    if (p.sort !== undefined) expect(SORT_IDS).toContain(p.sort);
    expect(p.inStock === true || p.inStock === undefined).toBe(true);
    for (const s of [p.q, p.categoryId, p.cursor]) expect(s).not.toBe("");
  });

  it.prop([hostilePairs], P)("paramsFromUrl drops every parameter it does not know (nothing is forwarded)", (pairs) => {
    const p = paramsFromUrl(urlWith(pairs));
    expect(Object.keys(p).sort()).toEqual(["categoryId", "cursor", "inStock", "limit", "priceMax", "priceMin", "q", "sort"]);
  });

  it.prop([paramsArb], P)("round trip: paramsFromUrl(searchHref(p)) === p (plus the page size)", (p) => {
    const href = searchHref(p);
    const back = paramsFromUrl(new URL(href, "http://x.test"));
    const defined = Object.fromEntries(Object.entries(back).filter(([, v]) => v !== undefined));
    expect(defined).toEqual({ ...p, limit: PAGE_SIZE });
  });

  it.prop([paramsArb, fc.record({ cursor: text, from: fc.integer({ min: 0, max: 999_999 }) }, { requiredKeys: [] })], P)(
    "searchHref keeps the filters, starts a new page unless told otherwise, and only carries overrides",
    (p, overrides) => {
      const url = new URL(searchHref(p, overrides), "http://x.test");
      expect(url.pathname).toBe("/search");
      expect(url.searchParams.get("cursor") ?? undefined).toBe(overrides.cursor);
      expect(url.searchParams.get("from") ?? undefined).toBe(overrides.from === undefined ? undefined : String(overrides.from));
      if (p.q !== undefined) expect(url.searchParams.get("q")).toBe(p.q);
    },
  );

  it.prop([paramsArb, fc.constantFrom("q", "categoryId", "priceMin", "priceMax", "sort", "inStock")], P)(
    "an empty or false override removes that filter",
    (p, key) => {
      const off = key === "inStock" ? false : "";
      expect(new URL(searchHref(p, { [key]: off }), "http://x.test").searchParams.has(key)).toBe(false);
    },
  );

  const fromValue = fc.oneof(fc.string({ maxLength: 12, size: "max" }), fc.array(fc.constantFrom(..."0123456789"), { maxLength: 9, size: "max" }).map((a) => a.join("")));
  it.prop([fromValue], P)("offsetFromUrl: 1-6 digits are the offset, anything else is 0", (v) => {
    const out = offsetFromUrl(urlWith([["from", v]]));
    expect(Number.isInteger(out) && out >= 0 && out <= 999_999).toBe(true);
    if (!/^[0-9]{1,6}$/.test(v)) expect(out).toBe(0);
    else expect(out).toBe(Number.parseInt(v, 10));
  });
});

import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { P } from "~/test/fc.ts";
import { ILLUSTRATED, breadcrumb, categoryNames, departmentSlug, departments, facetValues, illustrationFor, mediaSrc, priceBand } from "./departments.ts";
import type { Category, CategoryList, ProductHit } from "./types.ts";

const catId = fc.constantFrom("c0", "c1", "c2", "c3", "c4", "c5");
// Any graph over six ids: orphans, self-parents and cycles included (the BFF's tree is trusted, the page must not be).
const categoryArb: fc.Arbitrary<Category> = fc.record(
  { categoryId: catId, parentId: fc.option(catId, { nil: null }), name: fc.string({ maxLength: 10 }), path: fc.string({ maxLength: 6 }), purchasableCount: fc.nat(5) },
  { requiredKeys: ["categoryId", "name", "path", "purchasableCount"] },
);
const listArb: fc.Arbitrary<CategoryList> = fc.record({ version: fc.nat(), categories: fc.array(categoryArb, { maxLength: 8, size: "max" }) });
const maybeList = fc.option(listArb, { nil: null });

describe("departments (properties)", () => {
  it.prop([maybeList], P)("departments are top-level categories, buyable ones when there are any", (list) => {
    const out = departments(list);
    const roots = (list?.categories ?? []).filter((c) => !c.parentId);
    for (const d of out) expect(roots).toContain(d);
    if (roots.some((c) => c.purchasableCount > 0)) expect(out.every((d) => d.purchasableCount > 0)).toBe(true);
    else expect(out).toEqual(roots);
  });

  it.prop([maybeList, fc.array(fc.record({ catalogItemId: fc.string({ maxLength: 3 }), title: fc.string({ maxLength: 4 }), categoryId: fc.option(catId, { nil: undefined }), categoryPath: fc.option(fc.array(fc.string({ maxLength: 5 }), { maxLength: 3 }), { nil: undefined }), inStock: fc.boolean(), purchasable: fc.boolean() }, { requiredKeys: ["catalogItemId", "title", "inStock", "purchasable"] }), { maxLength: 5 })], P)(
    "categoryNames: the tree's name always wins over a hit's category path",
    (list, hits) => {
      const names = categoryNames(list, hits as ProductHit[]);
      const last = new Map<string, string>();
      for (const c of list?.categories ?? []) last.set(c.categoryId, c.name);
      for (const [id, name] of last) expect(names.get(id)).toBe(name);
    },
  );

  it.prop([fc.option(catId, { nil: undefined }), fc.option(fc.array(fc.string({ maxLength: 5 }), { maxLength: 3 }), { nil: undefined }), maybeList], P)(
    "breadcrumb terminates on any category graph (cycles included), at most 8 levels deep",
    (id, names, list) => {
      const out = breadcrumb(id, names, list);
      expect(out.length).toBeLessThanOrEqual(Math.max(8, names?.length ?? 0));
    },
  );

  it.prop([fc.array(fc.string({ maxLength: 4 }), { maxLength: 6 })], P)("breadcrumb of a proper tree runs from the root down to the category", (names) => {
    // A chain c0 <- c1 <- ... : the breadcrumb of the last node lists the chain root first.
    const cats: Category[] = names.map((name, i) => ({ categoryId: `c${i}`, parentId: i === 0 ? null : `c${i - 1}`, name, path: "", purchasableCount: 1 }));
    fc.pre(cats.length > 0);
    const out = breadcrumb(`c${cats.length - 1}`, undefined, { version: 1, categories: cats });
    expect(out.map((b) => b.name)).toEqual(names.slice(-8));
  });

  it.prop([fc.array(fc.record({ name: fc.string({ maxLength: 3 }), values: fc.array(fc.record({ value: fc.string({ maxLength: 3 }), count: fc.nat() }), { maxLength: 3 }) }), { maxLength: 4 }), fc.string({ maxLength: 3 })], P)(
    "facetValues returns the values of the first facet with that name, else none",
    (facets, name) => {
      expect(facetValues(facets, name)).toEqual(facets.find((f) => f.name === name)?.values ?? []);
    },
  );
});

describe("department illustrations (properties)", () => {
  it.prop([fc.constantFrom(...ILLUSTRATED), fc.array(fc.constantFrom("&", " ", "-", "/", ", "), { maxLength: 3 }), fc.string({ maxLength: 8 })], P)(
    "a name that holds every word of an illustration's slug maps to an illustration, whatever surrounds it",
    (slug, seps, extra) => {
      const name = `${extra} ${slug.split("-").join(seps.join("") || " ")} ${extra}`;
      fc.pre(slug.split("-").every((w) => name.toLowerCase().split(/[^a-z0-9]+/).includes(w)));
      expect(departmentSlug(name)).not.toBeNull();
      expect(ILLUSTRATED).toContain(departmentSlug(name));
    },
  );

  it.prop([fc.option(fc.string({ maxLength: 30 }), { nil: undefined })], P)("illustrationFor yields nothing or a same-site /media/departments/<slug>.svg", (name) => {
    const url = illustrationFor(name);
    if (url !== null) expect(url).toMatch(/^\/media\/departments\/[a-z0-9-]+\.svg$/);
  });

  it.prop([fc.string({ maxLength: 40 }), fc.constantFrom("", "https://shop.example", "http://x.test", "//cdn")], P)("mediaSrc is idempotent and never lengthens a URL", (path, host) => {
    const url = `${host}/media/departments/${path}.svg`;
    const once = mediaSrc(url);
    expect(mediaSrc(once)).toBe(once);
    expect(once.length).toBeLessThanOrEqual(url.length);
  });

  it.prop([fc.stringMatching(/^[a-z0-9-]{1,12}$/), fc.constantFrom("https://shop.example", "http://x.test", "")], P)("a department illustration always loads from this origin (CSP img-src 'self')", (slug, host) => {
    expect(mediaSrc(`${host}/media/departments/${slug}.svg`)).toBe(`/media/departments/${slug}.svg`);
  });
});

describe("price bands (properties)", () => {
  const n = fc.integer({ min: 0, max: 10_000_000 });

  it.prop([n], P)("<N means up to N-1; N+ means from N", (a) => {
    expect(priceBand(`<${a}`)).toMatchObject({ priceMax: a - 1 });
    expect(priceBand(`<${a}`)?.priceMin).toBeUndefined();
    expect(priceBand(`${a}+`)).toMatchObject({ priceMin: a });
    expect(priceBand(`${a}+`)?.priceMax).toBeUndefined();
  });

  it.prop([n, n], P)("A-B is the closed range [A, B], labelled to B+1 dollars; the value is echoed back", (a, b) => {
    const band = priceBand(`${a}-${b}`);
    expect(band).toMatchObject({ value: `${a}-${b}`, priceMin: a, priceMax: b });
  });

  it.prop([fc.string({ maxLength: 12 })], P)("any other text is not a band, and nothing ever throws", (v) => {
    const band = priceBand(v);
    if (band === null) expect(v).not.toMatch(/^(<\d+|\d+-\d+|\d+\+)$/);
    else {
      expect(v).toMatch(/^(<\d+|\d+-\d+|\d+\+)$/);
      expect(band.label.length).toBeGreaterThan(0);
    }
  });
});

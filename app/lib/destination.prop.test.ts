import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { P } from "~/test/fc.ts";
import { PREFIX_LENGTH, cleanZip, destinationCookie, destinationOf, postalPrefixOf, readDestination } from "./destination.ts";

// What shoppers (and bots) type: mostly postal-ish characters, but also any unicode.
// size: "max" matters: by default fast-check keeps a bounded string far shorter than its bound, which hid the 10-character edge.
const zipArb = fc.oneof(
  fc.array(fc.constantFrom(..."ABCabc0123456789 -.,/\t"), { maxLength: 16, size: "max" }).map((a) => a.join("")),
  fc.string({ unit: "binary", maxLength: 16, size: "max" }),
  fc.string({ maxLength: 16, size: "max" }),
);

describe("destination (properties)", () => {
  it.prop([zipArb], P)("postalPrefixOf is empty or exactly 3 upper-case letters/digits, never the full ZIP", (zip) => {
    const p = postalPrefixOf(zip);
    expect(p === "" || /^[A-Z0-9]{3}$/.test(p)).toBe(true);
    expect(p.length === 0 || p.length === PREFIX_LENGTH).toBe(true);
  });

  it.prop([zipArb], P)("postalPrefixOf is idempotent and ignores case", (zip) => {
    const p = postalPrefixOf(zip);
    expect(postalPrefixOf(p)).toBe(p);
    expect(postalPrefixOf(zip.toLowerCase())).toBe(postalPrefixOf(zip.toUpperCase()));
  });

  it.prop([zipArb], P)("cleanZip yields only postal characters, at most 10, trimmed", (zip) => {
    const z = cleanZip(zip);
    expect(z).toMatch(/^[A-Z0-9 -]*$/);
    expect(z.length).toBeLessThanOrEqual(10);
    expect(z).toBe(z.trim());
  });

  it.prop([zipArb], P)("cleanZip is idempotent (the shown ZIP is stable when it is cleaned again)", (zip) => {
    expect(cleanZip(cleanZip(zip))).toBe(cleanZip(zip));
  });

  it.prop([zipArb], P)("destinationOf: the prefix the BFF receives is always the prefix of the ZIP shown back to the shopper", (zip) => {
    const d = destinationOf(zip);
    if (d) expect(d.prefix).toBe(postalPrefixOf(d.zip));
    else expect(postalPrefixOf(cleanZip(zip))).toBe("");
  });

  // Up to 10 typed characters nothing is cut, so the prefix is exactly the first 3 postal characters typed.
  // (Beyond that cleanZip keeps 10 characters and the prefix is taken from those: see PBT.md, observations.)
  const shortZip = fc.array(fc.constantFrom(..."ABCabc0123456789 -.,/\t"), { maxLength: 10, size: "max" }).map((a) => a.join(""));
  it.prop([shortZip], P)("destinationOf: a ZIP of up to 10 characters keeps the first 3 characters typed as the prefix, or is unusable", (zip) => {
    const typed = postalPrefixOf(zip);
    const d = destinationOf(zip);
    if (typed === "") expect(d).toBeNull();
    else expect(d?.prefix).toBe(typed);
  });

  // Round trip: cookie -> destination, also behind unrelated cookies of the same header.
  it.prop([zipArb, fc.array(fc.tuple(fc.stringMatching(/^[a-z]{1,6}$/), fc.stringMatching(/^[a-z0-9]{0,6}$/)), { maxLength: 3 })], P)(
    "readDestination(destinationCookie(d)) === d",
    (zip, others) => {
      const d = destinationOf(zip);
      fc.pre(d !== null);
      const set = destinationCookie(d!).split(";")[0] as string;
      const header = [...others.filter(([k]) => k !== "sf_dest").map(([k, v]) => `${k}=${v}`), set].join("; ");
      expect(readDestination(header)).toEqual(d);
    },
  );

  it.prop([fc.string(), fc.option(fc.string(), { nil: null })], P)("readDestination never throws on any cookie header and returns a usable destination or null", (a, b) => {
    for (const header of [a, b, `sf_dest=${a}`, `x=1; sf_dest=${encodeURIComponent(a)}`]) {
      const d = readDestination(header);
      if (d !== null) expect(d.prefix).toMatch(/^[A-Z0-9]{3}$/);
    }
  });

  it.prop([zipArb], P)("the cookie holds only the prefix and the cleaned ZIP", (zip) => {
    const d = destinationOf(zip);
    fc.pre(d !== null);
    const value = (destinationCookie(d!).split(";")[0] as string).slice("sf_dest=".length);
    expect([...new URLSearchParams(decodeURIComponent(value)).keys()].sort()).toEqual(["p", "z"]);
  });
});

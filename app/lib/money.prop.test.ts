import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { P } from "~/test/fc.ts";
import { formatMinor, formatMoney, priceParts } from "./money.ts";

const currencyArb = fc.constantFrom("USD", "EUR", "GBP", "BRL", "CAD", "AUD");
const minorArb = fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER });

describe("money (properties)", () => {
  it.prop([minorArb, currencyArb], P)("formatMinor never throws for a safe integer amount and a real currency", (amount, cur) => {
    expect(typeof formatMinor(amount, cur)).toBe("string");
  });

  // Round trip for the display the shopper reads: rebuilding the amount from the parts gives the input back.
  // Restricted to 2^53/100 so amountMinor/100 stays exact: beyond it the division itself loses digits.
  it.prop([fc.integer({ min: 0, max: 90_000_000_000_000 }), fc.constantFrom("USD", "EUR", "GBP", "CAD", "AUD")], P)(
    "priceParts round-trips: whole and cents rebuild amountMinor",
    (amount, cur) => {
      const { whole, cents } = priceParts(amount, cur);
      expect(cents).toMatch(/^\d{2}$/);
      expect(whole).toMatch(/^\d{1,3}(,\d{3})*$/);
      expect(Number(whole.replaceAll(",", "")) * 100 + Number(cents)).toBe(amount);
    },
  );

  it.prop([fc.integer({ min: 0, max: 90_000_000_000_000 }), fc.constantFrom("USD", "EUR", "GBP", "CAD", "AUD")], P)(
    "formatMinor is the concatenation of the parts the big-number display shows",
    (amount, cur) => {
      const { symbol, whole, cents } = priceParts(amount, cur);
      const full = formatMinor(amount, cur);
      expect(full).toContain(symbol);
      expect(full).toContain(`${whole}.${cents}`);
    },
  );

  it.prop([fc.integer({ min: 0, max: 1_000_000_000 }), fc.integer({ min: 0, max: 1_000_000_000 })], P)(
    "formatMinor is order-preserving: more money never reads as fewer digits",
    (a, b) => {
      const digits = (n: number) => Number(formatMinor(n, "USD").replace(/\D/g, ""));
      expect(digits(a) <= digits(b)).toBe(a <= b);
    },
  );

  it.prop([fc.option(fc.record({ amountMinor: minorArb, currency: currencyArb }), { nil: undefined }), fc.string()], P)(
    "formatMoney is the fallback exactly when there is no price",
    (m, fallback) => {
      const out = formatMoney(m, fallback);
      if (m === undefined) expect(out).toBe(fallback);
      else expect(out).toBe(formatMinor(m.amountMinor, m.currency));
    },
  );
});

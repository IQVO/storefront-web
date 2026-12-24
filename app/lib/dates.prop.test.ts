import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { P, isoInstantArb, knownZoneArb, ymdArb } from "~/test/fc.ts";
import { arriving, formatDay, formatHour, formatLongDay, formatMonthDay, formatPlaced, formatRange, promiseDate, zoneFor } from "./dates.ts";

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// A zone name as the BFF might send it: real, unknown, empty, absent, or plain garbage.
const anyZone = fc.oneof(knownZoneArb, fc.string({ maxLength: 20 }), fc.constantFrom("", "Mars/Olympus_Mons", "utc", "America/Chicago", "GMT+3", "+05:30", "__proto__"), fc.constantFrom(undefined, null));
// Fixed-offset zones: UTC-n is "Etc/GMT+n" (the sign is inverted by convention).
const fixedOffset = fc.integer({ min: -14, max: 12 }).map((n) => ({ zone: `Etc/GMT${n > 0 ? "+" : "-"}${Math.abs(n)}`, hours: -n }));
const withDate = (iso: string) => new Date(iso);

// The oracles below build their own Intl.DateTimeFormat. One per generated case holds ~15 KB of native ICU memory that
// V8 does not count when deciding to collect (GBs at FC_RUNS=50000), so one per (locale, zone) is reused: same oracle.
const oracles = new Map<string, Intl.DateTimeFormat>();
function oracle(locale: string, timeZone: string): Intl.DateTimeFormat {
  const k = `${locale}|${timeZone}`;
  let f = oracles.get(k);
  if (f === undefined) oracles.set(k, (f = new Intl.DateTimeFormat(locale, { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })));
  return f;
}

describe("dates: zones (properties)", () => {
  it.prop([anyZone], P)("zoneFor always yields a zone this runtime can format in, and is idempotent", (tz) => {
    const z = zoneFor(tz);
    expect(() => oracle("en-US", z)).not.toThrow();
    expect(zoneFor(z)).toBe(z);
  });

  it.prop([knownZoneArb], P)("a known zone is kept as the BFF sent it", (tz) => {
    expect(zoneFor(tz)).toBe(tz);
  });
});

describe("dates: formatting (properties)", () => {
  // ICU builds differ on the space before AM/PM (U+202F or U+00A0): simulate the one that is not a plain space.
  it.prop([isoInstantArb, isoInstantArb, fc.constantFrom("\u202f", "\u00a0"), anyZone], P)("server and browser text is equal whichever space ICU puts before AM/PM", (a, b, odd, tz) => {
    const plain = [formatHour(a, tz), arriving(a, b, tz)];
    const proto = Intl.DateTimeFormat.prototype;
    const original = Object.getOwnPropertyDescriptor(proto, "format") as PropertyDescriptor & { get: (this: Intl.DateTimeFormat) => (d?: Date | number) => string };
    Object.defineProperty(proto, "format", {
      ...original,
      get(this: Intl.DateTimeFormat) {
        const f = original.get.call(this);
        return (d?: Date | number) => f(d).replaceAll(" ", odd);
      },
    });
    try {
      expect([formatHour(a, tz), arriving(a, b, tz)]).toEqual(plain);
    } finally {
      Object.defineProperty(proto, "format", original);
    }
  });

  it.prop([isoInstantArb, isoInstantArb, anyZone], P)("no formatter throws on a valid instant, whatever the zone name is", (a, b, tz) => {
    for (const out of [formatDay(a, tz), formatLongDay(a, tz), formatMonthDay(a, tz), formatHour(a, tz), formatPlaced(a, tz), formatRange(a, b, tz), promiseDate(a, b, tz), arriving(a, b, tz)]) {
      expect(typeof out).toBe("string");
      expect(out.length).toBeGreaterThan(0);
      // One plain space on every server and browser (ICU differs: U+202F / U+00A0).
      expect(out).not.toMatch(/[\u202f\u00a0]/);
    }
    expect(arriving(a, b, tz).startsWith("Arriving ")).toBe(true);
  });

  it.prop([ymdArb, anyZone, anyZone], P)("a calendar day is shown as that day in every zone (it is not an instant)", (day, tz1, tz2) => {
    expect(formatDay(day, tz1)).toBe(formatDay(day, tz2));
    expect(arriving(day, day, tz1)).toBe(arriving(day, day, tz2));
    const d = withDate(`${day}T00:00:00Z`);
    expect(formatDay(day, tz1)).toBe(`${WEEKDAY[d.getUTCDay()]}, ${MONTH[d.getUTCMonth()]} ${d.getUTCDate()}`);
    expect(formatLongDay(day, tz1)).toBe(`${WEEKDAY_LONG[d.getUTCDay()]}, ${MONTH_LONG[d.getUTCMonth()]} ${d.getUTCDate()}`);
    expect(formatPlaced(day, tz1)).toBe(`${MONTH[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`);
  });

  it.prop([isoInstantArb, fixedOffset], P)("an instant is read on the destination's clock: shifting it by the zone's offset and reading UTC agrees", (iso, { zone, hours }) => {
    const shifted = new Date(withDate(iso).getTime() + hours * 3_600_000).toISOString().slice(0, 19) + "Z";
    expect(formatDay(iso, zone)).toBe(formatDay(shifted, "UTC"));
    expect(formatPlaced(iso, zone)).toBe(formatPlaced(shifted, "UTC"));
    expect(formatHour(iso, zone)).toBe(formatHour(shifted, "UTC"));
  });

  it.prop([isoInstantArb, anyZone], P)("without a zone (or an unknown one) the instant is read in UTC", (iso, tz) => {
    fc.pre(zoneFor(tz) === "UTC");
    expect(formatDay(iso, tz)).toBe(formatDay(iso, "UTC"));
    const d = withDate(iso);
    expect(formatDay(iso, tz)).toBe(`${WEEKDAY[d.getUTCDay()]}, ${MONTH[d.getUTCMonth()]} ${d.getUTCDate()}`);
    expect(formatPlaced(iso, tz)).toBe(`${MONTH[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`);
  });

  it.prop([isoInstantArb], P)("formatHour in UTC is the clock hour, with minutes only when it is not on the hour", (iso) => {
    const d = withDate(iso);
    const h12 = d.getUTCHours() % 12 === 0 ? 12 : d.getUTCHours() % 12;
    const suffix = d.getUTCHours() < 12 ? "AM" : "PM";
    const mm = String(d.getUTCMinutes()).padStart(2, "0");
    expect(formatHour(iso, "UTC")).toBe(d.getUTCMinutes() === 0 ? `${h12} ${suffix}` : `${h12}:${mm} ${suffix}`);
  });

  it.prop([isoInstantArb, anyZone], P)("a one-instant window reads as one day: range and promise date collapse to the day", (iso, tz) => {
    expect(formatRange(iso, iso, tz)).toBe(formatDay(iso, tz));
    expect(promiseDate(iso, iso, tz)).toBe(formatLongDay(iso, tz));
    expect(arriving(iso, iso, tz)).not.toContain("–");
  });

  it.prop([isoInstantArb, isoInstantArb, anyZone], P)("a window is one day exactly when both ends fall on the same local day (symmetric in its ends)", (a, b, tz) => {
    const one = formatRange(a, b, tz) === formatDay(a, tz);
    expect(formatRange(b, a, tz) === formatDay(b, tz)).toBe(one);
    expect(one).toBe(sameLocalDay(a, b, tz));
    if (!one) expect(formatRange(a, b, tz)).toBe(`${formatDay(a, tz)} – ${formatDay(b, tz)}`);
  });
});

/** The local calendar day of an instant, by a route that does not use the code under test. */
function sameLocalDay(a: string, b: string, tz: string | null | undefined): boolean {
  const z = zoneFor(tz);
  const key = (iso: string) => oracle("en-CA", z).format(new Date(iso));
  return key(a) === key(b);
}

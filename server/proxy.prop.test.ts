// @vitest-environment node
import { isIP } from "node:net";
import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { P } from "~/test/fc.ts";
import { ASSISTANT_TURN_TIMEOUT_MS, UPSTREAM_TIMEOUT_MS, clientAddress, upstreamTimeoutMs } from "./proxy.ts";

const ip = fc.oneof(fc.ipV4(), fc.ipV6());
const junk = fc.string({ maxLength: 20, size: "max" }).filter((s) => !s.includes(","));
const entry = fc.oneof(ip, junk, fc.constant(""), fc.ipV4().map((v4) => `::ffff:${v4}`));
const canonical = (v: string): string => /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(v)?.[1] ?? v;

describe("proxy: the client address the BFF rate-limits on (properties)", () => {
  it.prop([fc.option(fc.array(entry, { maxLength: 6 }), { nil: undefined }), fc.option(entry, { nil: undefined })], P)(
    "the answer is undefined or one valid IP address: nothing a browser writes survives as free text",
    (entries, remote) => {
      const out = clientAddress(entries?.join(","), remote);
      if (out !== undefined) {
        expect(isIP(out)).not.toBe(0);
        expect(out).not.toMatch(/[,\s;]/);
      }
    },
  );

  it.prop([fc.array(entry, { maxLength: 6 }), ip, fc.option(ip, { nil: undefined })], P)(
    "spoofing: whatever the browser put LEFT of the gateway's entry never changes the answer (only the rightmost entry counts)",
    (spoofed, trusted, remote) => {
      const clean = clientAddress(trusted, remote);
      expect(clientAddress([...spoofed, trusted].join(","), remote)).toBe(clean);
      expect(clientAddress([spoofed.join(","), trusted], remote)).toBe(clean);
      expect(clean).toBe(canonical(trusted));
    },
  );

  it.prop([fc.array(entry, { maxLength: 4 }), ip], P)("without a usable header the socket's peer address is used", (spoofed, remote) => {
    // The gateway always appends; an empty/garbage rightmost entry means no trustworthy header.
    const out = clientAddress([...spoofed, "not-an-ip"].join(","), remote);
    expect(out).toBe(canonical(remote));
  });

  it.prop([fc.ipV4()], P)("an IPv4-mapped IPv6 address is keyed as the IPv4 address", (v4) => {
    expect(clientAddress(undefined, `::ffff:${v4}`)).toBe(v4);
  });

  it.prop([fc.array(ip, { minLength: 1, maxLength: 4 }), fc.option(ip, { nil: undefined })], P)("a repeated header (array) reads as its entries joined by commas", (hs, remote) => {
    expect(clientAddress(hs, remote)).toBe(clientAddress(hs.join(","), remote));
  });
});

describe("proxy: upstream deadlines (properties)", () => {
  const method = fc.option(fc.constantFrom("GET", "POST", "PUT", "PATCH", "DELETE", "post", "OPTIONS"), { nil: undefined });
  const path = fc.oneof(fc.constantFrom("/api/storefront/assistant/turns", "/api/storefront/assistant/turns/", "/api/storefront/assistant/feedback", "/api/storefront/carts"), fc.string({ maxLength: 30 }));

  it.prop([method, path], P)("only POST /api/storefront/assistant/turns gets the long assistant deadline", (m, p) => {
    const ms = upstreamTimeoutMs(m, p);
    const long = m === "POST" && p === "/api/storefront/assistant/turns";
    expect(ms).toBe(long ? ASSISTANT_TURN_TIMEOUT_MS : UPSTREAM_TIMEOUT_MS);
    expect(ASSISTANT_TURN_TIMEOUT_MS).toBeGreaterThan(UPSTREAM_TIMEOUT_MS);
  });
});

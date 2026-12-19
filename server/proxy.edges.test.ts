// @vitest-environment node
import { describe, expect, it } from "vitest";
import { clientAddress } from "./proxy.ts";

// Edges StrykerJS showed no test pinned (MUTATION.md): the IPv4-mapped form must be the WHOLE entry, and an
// empty trailing entry is skipped, never mistaken for "no header".
describe("clientAddress edges", () => {
  it("unwraps only a whole, valid ::ffff:a.b.c.d", () => {
    expect(clientAddress("::ffff:203.0.113.9", undefined)).toBe("203.0.113.9");
    expect(clientAddress("x::ffff:203.0.113.9", "10.0.0.1")).toBe("10.0.0.1");
    expect(clientAddress("::ffff:203.0.113.9x", "10.0.0.1")).toBe("10.0.0.1");
    expect(clientAddress("::ffff:999.0.113.9", "10.0.0.1")).toBe("10.0.0.1");
  });

  it("skips empty entries: the rightmost non-empty one counts", () => {
    expect(clientAddress("198.51.100.1, 203.0.113.9, ", "10.0.0.1")).toBe("203.0.113.9");
    expect(clientAddress(["198.51.100.1", "203.0.113.9", ""], "10.0.0.1")).toBe("203.0.113.9");
  });
});

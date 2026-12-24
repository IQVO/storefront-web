import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { P } from "~/test/fc.ts";
import { TRACK_STEPS, canRequestCancel, statusLabel, trackStep } from "./order-status.ts";
import type { Order } from "./types.ts";

const GROUP_STATUSES = ["PLANNED", "ALLOCATED", "SHIPPED", "DELIVERED", "CANCELLED", "CANCELLATION_REQUESTED", "LOST", "RETURNED", "WEIRD_NEW_STATUS", ""];
const PACKAGE_STATES = ["LABELLED", "VOIDED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED", "EXCEPTION", "NEW_STATE", ""];
const groupStatus = fc.oneof(fc.constantFrom(...GROUP_STATUSES), fc.string({ maxLength: 12 }));
const packages = fc.array(fc.option(fc.constantFrom(...PACKAGE_STATES), { nil: undefined }), { maxLength: 6, size: "max" });
const STOPPED = ["CANCELLED", "CANCELLATION_REQUESTED", "LOST", "RETURNED"];

describe("order status (properties)", () => {
  it.prop([groupStatus, packages], P)("trackStep is a step of the tracker, or -1 for a stopped shipment", (g, pk) => {
    const s = trackStep(g, pk);
    expect([-1, 0, 1, 2, 3]).toContain(s);
    expect(s).toBeLessThan(TRACK_STEPS.length);
  });

  it.prop([fc.constantFrom(...STOPPED), packages], P)("a stopped shipment stays stopped whatever its packages say", (g, pk) => {
    expect(trackStep(g, pk)).toBe(-1);
  });

  it.prop([groupStatus, packages], P)("trackStep does not depend on the order of the packages", (g, pk) => {
    expect(trackStep(g, [...pk].reverse())).toBe(trackStep(g, pk));
    expect(trackStep(g, [...pk].sort())).toBe(trackStep(g, pk));
  });

  it.prop([groupStatus, packages], P)("a delivered group, or one whose packages are all delivered, is at the last step unless stopped", (g, pk) => {
    fc.pre(!STOPPED.includes(g));
    if (g === "DELIVERED" || (pk.length > 0 && pk.every((s) => s === "DELIVERED"))) expect(trackStep(g, pk)).toBe(3);
  });

  it.prop([groupStatus, packages], P)("only a delivered group, or one whose every package is delivered, reaches the last step", (g, pk) => {
    const allDelivered = pk.length > 0 && pk.every((s) => s === "DELIVERED");
    if (g !== "DELIVERED" && !allDelivered) expect(trackStep(g, pk)).not.toBe(3);
  });

  // Once any shipment left (or the order ended), an order cannot be cancelled; before that it can.
  const ORDER_STATUSES = ["PLACED", "CONFIRMED", "PENDING", "PROCESSING", "PARTIALLY_SHIPPED", "SHIPPED", "PARTIALLY_DELIVERED", "DELIVERED", "LOST", "RETURNED", "CANCELLED"];
  it.prop([fc.constantFrom(...ORDER_STATUSES)], P)("canRequestCancel: refused when a shipment left or the order ended, offered otherwise", (status) => {
    const locked = /SHIPPED|DELIVERED|LOST|RETURNED|CANCELLED/.test(status);
    expect(canRequestCancel({ status } as Order)).toBe(!locked);
  });

  it.prop([fc.array(fc.constantFrom("A", "B", "PARTIALLY", "SHIPPED", "X1"), { minLength: 1, maxLength: 4 })], P)(
    "statusLabel renders SNAKE_CASE as capitalised words, losing nothing",
    (parts) => {
      const status = parts.join("_");
      const label = statusLabel(status);
      expect(label).not.toContain("_");
      expect(label.split(" ")).toHaveLength(parts.length);
      expect(label.toLowerCase()).toBe(status.toLowerCase().replaceAll("_", " "));
      for (const w of label.split(" ")) expect(w[0]).toBe(w[0]?.toUpperCase());
    },
  );

  it.prop([fc.string({ maxLength: 20 })], P)("statusLabel and canRequestCancel never throw", (status) => {
    expect(typeof statusLabel(status)).toBe("string");
    expect(typeof canRequestCancel({ status } as Order)).toBe("boolean");
  });
});

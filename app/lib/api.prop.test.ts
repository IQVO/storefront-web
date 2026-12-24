import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { P } from "~/test/fc.ts";
import { API_BASE, ApiError, call, callRaw, optional, query, seg } from "./api.ts";

const key = fc.stringMatching(/^[a-zA-Z]{1,8}$/);
const value = fc.oneof(fc.string({ unit: "grapheme", maxLength: 12, size: "max" }), fc.integer(), fc.boolean(), fc.constant(undefined), fc.constant(null));
const params = fc.dictionary(key, value, { maxKeys: 6 });
const wellFormed = fc.string({ unit: "grapheme", maxLength: 20, size: "max" });

/** A recorder fetch: captures the request and answers with the given response. */
function recorder(answer: () => Response) {
  const seen: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return answer();
  }) as unknown as typeof fetch;
  return { seen, fetchImpl };
}

describe("api: paths and queries (properties)", () => {
  it.prop([params], P)("query round-trips: parsing it gives back exactly the defined, non-empty entries as strings", (p) => {
    const out = query(p);
    const expected = Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, String(v)]);
    if (expected.length === 0) expect(out).toBe("");
    else {
      expect(out.startsWith("?")).toBe(true);
      const parsed = new URLSearchParams(out.slice(1));
      expect(Object.fromEntries(parsed)).toEqual(Object.fromEntries(expected));
      expect([...parsed.keys()]).toHaveLength(expected.length);
    }
  });

  it.prop([wellFormed], P)("seg: an id can never alter the route, and decodes back to the id", (id) => {
    fc.pre(id !== "." && id !== "..");
    const s = seg(id);
    expect(s).not.toMatch(/[/?#\s]/);
    expect(decodeURIComponent(s)).toBe(id);
    // As a path segment of a URL, it stays one segment of the same path.
    const url = new URL(`/api/x/${s}/y`, "http://x.test");
    expect(url.pathname.split("/")).toHaveLength(5);
    expect(url.search + url.hash).toBe("");
  });

  it.prop([fc.constantFrom("/", "\\", "..", "%2e%2e", ".", "?", "#", "%", "%2F", "../..", "a/../b")], P)("seg neutralises traversal and separators in every spelling (the dot segments included)", (id) => {
    const url = new URL(`${API_BASE}/carts/${seg(id)}/lines`, "http://x.test");
    expect(url.pathname.startsWith(`${API_BASE}/carts/`)).toBe(true);
    expect(url.pathname.endsWith("/lines")).toBe(true);
    expect(url.pathname.split("/").filter((s) => s === "..")).toHaveLength(0);
    expect(url.pathname.split("/")).toHaveLength(`${API_BASE}/carts/x/lines`.split("/").length);
  });
});

describe("api: one BFF call (properties)", () => {
  const method = fc.constantFrom("GET", "POST", "PUT", "PATCH", "DELETE");

  it.prop([method, fc.option(fc.uuid(), { nil: undefined }), fc.option(fc.jsonValue(), { nil: undefined })], P)(
    "every POST and PATCH carries an Idempotency-Key (the caller's when given), no other method does",
    async (m, idem, body) => {
      const { seen, fetchImpl } = recorder(() => new Response("{}", { status: 200 }));
      await call("/x", { method: m, ...(idem ? { idempotencyKey: idem } : {}), body, fetchImpl });
      const headers = seen[0]?.init.headers as Record<string, string>;
      if (m === "POST" || m === "PATCH") {
        expect(headers["Idempotency-Key"]).toBeTruthy();
        if (idem) expect(headers["Idempotency-Key"]).toBe(idem);
      } else expect(headers["Idempotency-Key"]).toBeUndefined();
      expect(seen[0]?.url).toBe(`${API_BASE}/x`);
      expect(seen[0]?.init.credentials).toBe("same-origin");
      expect(headers["Content-Type"]).toBe(body === undefined ? undefined : "application/json");
    },
  );

  it.prop([fc.jsonValue()], P)("a 2xx JSON body comes back as the same data", async (data) => {
    const { fetchImpl } = recorder(() => new Response(JSON.stringify(data), { status: 200 }));
    data = JSON.parse(JSON.stringify(data)) as typeof data; // JSON has no -0
    const out = await callRaw("/x", { fetchImpl });
    expect(out.data).toEqual(data);
    expect(out.status).toBe(200);
  });

  it.prop([fc.integer({ min: 400, max: 599 }), fc.oneof(fc.string(), fc.jsonValue().map((j) => JSON.stringify(j)), fc.record({ type: fc.string(), title: fc.string(), status: fc.integer() }).map((j) => JSON.stringify(j))), fc.option(fc.oneof(fc.string(), fc.nat(10_000_000).map(String)), { nil: undefined })], P)(
    "any error answer, whatever the body and Retry-After, is an ApiError with the same status and a sane wait",
    async (status, body, retryAfter) => {
      const { fetchImpl } = recorder(() => new Response(body, { status, ...(retryAfter === undefined ? {} : { headers: { "Retry-After": retryAfter } }) }));
      const err = await call("/x", { fetchImpl }).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(ApiError);
      const e = err as ApiError;
      expect(e.status).toBe(status);
      expect(typeof e.message).toBe("string");
      expect(typeof e.slug).toBe("string");
      if (e.retryAfterSeconds !== null) {
        expect(Number.isInteger(e.retryAfterSeconds) && e.retryAfterSeconds >= 1).toBe(true);
        expect(retryAfter?.trim()).toMatch(/^\d{1,6}$/);
      }
      if (e.problem) expect(typeof e.problem.type === "string" && typeof e.problem.title === "string" && typeof e.problem.status === "number").toBe(true);
    },
  );

  it.prop([fc.integer({ min: 400, max: 599 })], P)("optional() swallows a 404 and nothing else", async (status) => {
    const p = Promise.reject(new ApiError(status, null));
    if (status === 404) expect(await optional(p)).toBeNull();
    else await expect(optional(p)).rejects.toBeInstanceOf(ApiError);
  });
});

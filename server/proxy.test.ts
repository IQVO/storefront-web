// @vitest-environment node
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ASSISTANT_TURN_TIMEOUT_MS, UPSTREAM_TIMEOUT_MS, clientAddress, proxyToBff, upstreamTimeoutMs } from "./proxy.ts";

// A recorder BFF: captures what the proxy actually sent upstream and echoes a body back.
let bff: Server;
let proxy: Server;
let bffBase = "";
let proxyBase = "";
const seen: { method: string; url: string; host: string; body: string; xff: string | undefined; forwarded: string | undefined }[] = [];

beforeAll(async () => {
  bff = createServer((r, s) => {
    const chunks: Buffer[] = [];
    r.on("data", (c) => chunks.push(c as Buffer));
    r.on("end", () => {
      seen.push({ method: r.method ?? "", url: r.url ?? "", host: r.headers["host"] ?? "", body: Buffer.concat(chunks).toString(), xff: r.headers["x-forwarded-for"]?.toString(), forwarded: r.headers["forwarded"] });
      s.writeHead(200, { "Content-Type": "application/json" });
      s.end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => bff.listen(0, "127.0.0.1", resolve));
  bffBase = `http://127.0.0.1:${(bff.address() as AddressInfo).port}`;
  proxy = createServer((req, res) => proxyToBff(bffBase, req, res));
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  proxyBase = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => proxy.close(() => resolve()));
  await new Promise<void>((resolve) => bff.close(() => resolve()));
});

// Speaks raw HTTP so we can send request targets a browser would never produce.
function raw(target: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = connect((proxy.address() as AddressInfo).port, "127.0.0.1");
    let data = "";
    sock.on("connect", () => sock.write(`GET ${target} HTTP/1.1\r\nHost: storefront.localhost\r\nConnection: close\r\n\r\n`));
    sock.on("data", (c) => (data += c.toString()));
    sock.on("error", reject);
    sock.on("close", () => resolve(data));
    sock.setTimeout(5_000, () => { sock.destroy(); resolve(data); });
  });
}

describe("proxyToBff", () => {
  it("forwards method, path and query to the BFF origin and pins the upstream Host", async () => {
    const r = await fetch(`${proxyBase}/api/storefront/carts?state=OPEN`, { headers: { "Content-Type": "application/json" } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    expect(seen.at(-1)).toMatchObject({ method: "GET", url: "/api/storefront/carts?state=OPEN", host: new URL(bffBase).host });
  });

  it("pipes request bodies upstream", async () => {
    const r = await fetch(`${proxyBase}/api/storefront/carts`, { method: "POST", body: '{"sku":"sku-1"}' });
    expect(r.status).toBe(200);
    expect(seen.at(-1)).toMatchObject({ method: "POST", url: "/api/storefront/carts", body: '{"sku":"sku-1"}' });
  });

  it("rejects an absolute-form request target instead of following it", async () => {
    const before = seen.length;
    const res = await raw("http://attacker.example/api/storefront/carts");
    expect(res).toMatch(/HTTP\/1\.1 400/);
    expect(res).toContain("/problems/invalid-request-target");
    expect(seen.length).toBe(before);
  });

  it("rejects a protocol-relative request target instead of following it", async () => {
    const before = seen.length;
    const res = await raw("//attacker.example/api/storefront/carts");
    expect(res).toMatch(/HTTP\/1\.1 400/);
    expect(res).toContain("/problems/invalid-request-target");
    expect(seen.length).toBe(before);
  });

  it("reports an unreachable upstream as 503 problem+json", async () => {
    const dead = createServer((req, res) => proxyToBff("http://127.0.0.1:1", req, res));
    await new Promise<void>((resolve) => dead.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(dead.address() as AddressInfo).port}`;
    const r = await fetch(`${base}/api/storefront/cats`);
    expect(r.status).toBe(503);
    expect(r.headers.get("content-type")).toBe("application/problem+json");
    expect(await r.json()).toMatchObject({ type: "/problems/upstream-unavailable", status: 503 });
    await new Promise<void>((resolve) => dead.close(() => resolve()));
  });

  it("gives POST /api/storefront/assistant/turns 30 s and every other call 20 s", () => {
    expect(UPSTREAM_TIMEOUT_MS).toBe(20_000);
    expect(ASSISTANT_TURN_TIMEOUT_MS).toBe(30_000);
    expect(ASSISTANT_TURN_TIMEOUT_MS).toBeGreaterThan(25_000); // the BFF's BUDGET_ASSISTANT_TURN_MS
    expect(upstreamTimeoutMs("POST", "/api/storefront/assistant/turns")).toBe(30_000);
    expect(upstreamTimeoutMs("GET", "/api/storefront/assistant/turns")).toBe(20_000);
    expect(upstreamTimeoutMs("POST", "/api/storefront/carts")).toBe(20_000);
    expect(upstreamTimeoutMs("POST", "/api/storefront/assistant/turns/x")).toBe(20_000);
  });

  it("waits the longer deadline only for an assistant turn and answers 504 gateway-timeout when a deadline passes", async () => {
    const slow = createServer((_r, s) => {
      setTimeout(() => {
        s.writeHead(200, { "Content-Type": "application/json" });
        s.end('{"slow":true}');
      }, 300);
    });
    await new Promise<void>((resolve) => slow.listen(0, "127.0.0.1", resolve));
    const slowBase = `http://127.0.0.1:${(slow.address() as AddressInfo).port}`;
    const front = createServer((req, res) => proxyToBff(slowBase, req, res, { defaultMs: 100, assistantTurnMs: 2_000 }));
    await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(front.address() as AddressInfo).port}`;
    const turn = await fetch(`${base}/api/storefront/assistant/turns`, { method: "POST", body: "{}" });
    expect(turn.status).toBe(200);
    expect(await turn.json()).toEqual({ slow: true });
    const other = await fetch(`${base}/api/storefront/carts`, { method: "POST", body: "{}" });
    expect(other.status).toBe(504);
    expect(other.headers.get("content-type")).toBe("application/problem+json");
    expect(await other.json()).toMatchObject({ type: "/problems/gateway-timeout", status: 504 });
    await new Promise<void>((resolve) => front.close(() => resolve()));
    slow.closeAllConnections();
    await new Promise<void>((resolve) => slow.close(() => resolve()));
  });
});

describe("clientAddress: the one X-Forwarded-For value sent upstream (ADR 0010, one trusted gateway hop)", () => {
  it("uses the socket address when there is no X-Forwarded-For", () => {
    expect(clientAddress(undefined, "203.0.113.7")).toBe("203.0.113.7");
    expect(clientAddress("", "203.0.113.7")).toBe("203.0.113.7");
    expect(clientAddress("  ,  ", "203.0.113.7")).toBe("203.0.113.7");
  });

  it("takes the RIGHTMOST entry the gateway appended, never the shopper's spoofed left entries", () => {
    expect(clientAddress("1.2.3.4, 198.51.100.20", "10.42.0.9")).toBe("198.51.100.20");
    expect(clientAddress("evil, 6.6.6.6,198.51.100.20 ", "10.42.0.9")).toBe("198.51.100.20");
    // Repeated headers arrive joined by Node; a string[] is accepted too.
    expect(clientAddress(["1.2.3.4", "198.51.100.21"], "10.42.0.9")).toBe("198.51.100.21");
  });

  it("falls back to the socket address when the rightmost entry is not an IP address", () => {
    expect(clientAddress("198.51.100.20, not-an-ip", "10.42.0.9")).toBe("10.42.0.9");
    expect(clientAddress("198.51.100.20, unknown", undefined)).toBeUndefined();
  });

  it("keeps IPv6 addresses and unwraps IPv4-mapped IPv6 to the IPv4 address", () => {
    expect(clientAddress(undefined, "2001:db8::1")).toBe("2001:db8::1");
    expect(clientAddress("1.2.3.4, 2001:db8::42", "::1")).toBe("2001:db8::42");
    expect(clientAddress(undefined, "::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(clientAddress("::FFFF:198.51.100.3", "::1")).toBe("198.51.100.3");
  });

  it("answers undefined when nothing is known", () => {
    expect(clientAddress(undefined, undefined)).toBeUndefined();
  });
});

describe("proxyToBff client address forwarding", () => {
  it("sends the socket address as the only X-Forwarded-For when the request has none", async () => {
    await fetch(`${proxyBase}/api/storefront/assistant/turns`, { method: "POST", body: "{}" });
    expect(seen.at(-1)?.xff).toBe("127.0.0.1");
  });

  it("replaces a gateway-appended header with its rightmost entry and drops Forwarded", async () => {
    await fetch(`${proxyBase}/api/storefront/assistant/feedback`, {
      method: "POST",
      body: "{}",
      headers: { "X-Forwarded-For": "6.6.6.6, 198.51.100.20", Forwarded: "for=6.6.6.6" },
    });
    expect(seen.at(-1)?.xff).toBe("198.51.100.20");
    expect(seen.at(-1)?.forwarded).toBeUndefined();
  });
});

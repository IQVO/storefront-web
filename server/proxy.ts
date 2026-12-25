import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { traceUpstream } from "./observe.ts";

// Hop-by-hop headers, plus the client-address headers this proxy sets itself (never relayed from the browser).
const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "te", "trailer", "host"]);
const CLIENT_ADDRESS = new Set(["x-forwarded-for", "forwarded"]);

/** An IP address as the BFF should key it: IPv4-mapped IPv6 (::ffff:a.b.c.d) unwrapped to IPv4, else unchanged. */
function normaliseIp(raw: string | undefined): string | undefined {
  const ip = raw?.trim() ?? "";
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped && isIP(mapped[1] ?? "") === 4) return mapped[1];
  return isIP(ip) === 0 ? undefined : ip;
}

/**
 * The ONE client address sent upstream as X-Forwarded-For (ADR 0010). The BFF keys its per-client assistant rate
 * limit on the first X-Forwarded-For entry, so the browser's own header must never reach it: a shopper could
 * write any address there. One trusted gateway sits in front of this server and APPENDS the address it saw, so
 * the RIGHTMOST entry is the only trustworthy one; without the header the socket's peer address is used.
 */
export function clientAddress(xff: string | string[] | undefined, remote: string | undefined): string | undefined {
  const joined = Array.isArray(xff) ? xff.join(",") : (xff ?? "");
  const entries = joined.split(",").map((e) => e.trim()).filter((e) => e !== "");
  const last = entries.at(-1);
  return (last === undefined ? undefined : normaliseIp(last)) ?? normaliseIp(remote);
}

// Requests are parsed against this throwaway origin: a request target that carries its own
// authority (absolute-form "http://host/x" or protocol-relative "//host/x") resolves to a
// different host than a plain root-relative path, which is how we detect it.
const PARSE_ORIGIN = "http://request.target.invalid";

function rejectTarget(res: ServerResponse): void {
  res.writeHead(400, { "Content-Type": "application/problem+json" });
  res.end(JSON.stringify({ type: "/problems/invalid-request-target", title: "Invalid request target", status: 400 }));
}

/** Upstream deadlines: 20 s for every BFF call, 30 s for an assistant turn (the BFF's own turn budget is 25 s). */
export const UPSTREAM_TIMEOUT_MS = 20_000;
export const ASSISTANT_TURN_TIMEOUT_MS = 30_000;
const ASSISTANT_TURNS = "/api/storefront/assistant/turns";

export interface ProxyLimits { defaultMs: number; assistantTurnMs: number }
const LIMITS: ProxyLimits = { defaultMs: UPSTREAM_TIMEOUT_MS, assistantTurnMs: ASSISTANT_TURN_TIMEOUT_MS };

/** The deadline for one proxied request: only POST /api/storefront/assistant/turns gets the longer one. */
export function upstreamTimeoutMs(method: string | undefined, pathname: string, limits: ProxyLimits = LIMITS): number {
  return method === "POST" && pathname === ASSISTANT_TURNS ? limits.assistantTurnMs : limits.defaultMs;
}

function problem(res: ServerResponse, status: number, slug: string, title: string): void {
  res.writeHead(status, { "Content-Type": "application/problem+json" });
  res.end(JSON.stringify({ type: `/problems/${slug}`, title, status }));
}

/**
 * Local/dev reverse proxy for /api/storefront to the BFF (BFF_URL). In the cluster the gateway
 * routes that prefix itself; this keeps `npm start` single-origin so the sf_state cookie flows.
 *
 * The upstream origin is pinned to `bffUrl`: scheme, host and port of the outgoing request come
 * from that trusted setting alone, and only the path and query of the incoming request are
 * forwarded. A request target with its own authority is rejected with 400 rather than followed,
 * so the proxy cannot be pointed at an arbitrary host (SSRF). X-Forwarded-For is rewritten to exactly one
 * address (`clientAddress`) and Forwarded is dropped, so the BFF's per-client limit cannot be spoofed.
 */
export function proxyToBff(bffUrl: string, req: IncomingMessage, res: ServerResponse, limits: ProxyLimits = LIMITS): void {
  let incoming: URL;
  try {
    incoming = new URL(req.url ?? "/", PARSE_ORIGIN);
  } catch {
    return rejectTarget(res);
  }
  if (incoming.host !== new URL(PARSE_ORIGIN).host) return rejectTarget(res);

  const base = new URL(bffUrl);
  const headers: Record<string, string | string[] | undefined> = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !HOP.has(k) && !CLIENT_ADDRESS.has(k)));
  const client = clientAddress(req.headers["x-forwarded-for"], req.socket.remoteAddress);
  if (client) headers["x-forwarded-for"] = client;
  const finish = traceUpstream(req.method, base, incoming.pathname, headers);
  const doRequest = base.protocol === "https:" ? httpsRequest : httpRequest;
  const up = doRequest(base, { method: req.method, path: `${incoming.pathname}${incoming.search}`, headers }, (r) => {
    const out = Object.fromEntries(Object.entries(r.headers).filter(([k]) => !HOP.has(k)));
    res.writeHead(r.statusCode ?? 502, out);
    r.pipe(res);
    r.once("close", () => finish(r.statusCode));
  });
  let timedOut = false;
  up.setTimeout(upstreamTimeoutMs(req.method, incoming.pathname, limits), () => {
    timedOut = true;
    up.destroy(new Error("upstream timeout"));
  });
  up.on("error", () => {
    finish();
    if (res.headersSent) res.destroy();
    else if (timedOut) problem(res, 504, "gateway-timeout", "The store took too long to answer");
    else problem(res, 503, "upstream-unavailable", "The store is temporarily unavailable");
  });
  req.pipe(up);
}

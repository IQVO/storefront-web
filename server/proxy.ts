import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";

const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "te", "trailer", "host"]);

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
 * so the proxy cannot be pointed at an arbitrary host (SSRF).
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
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !HOP.has(k)));
  const doRequest = base.protocol === "https:" ? httpsRequest : httpRequest;
  const up = doRequest(base, { method: req.method, path: `${incoming.pathname}${incoming.search}`, headers }, (r) => {
    const out = Object.fromEntries(Object.entries(r.headers).filter(([k]) => !HOP.has(k)));
    res.writeHead(r.statusCode ?? 502, out);
    r.pipe(res);
  });
  let timedOut = false;
  up.setTimeout(upstreamTimeoutMs(req.method, incoming.pathname, limits), () => {
    timedOut = true;
    up.destroy(new Error("upstream timeout"));
  });
  up.on("error", () => {
    if (res.headersSent) res.destroy();
    else if (timedOut) problem(res, 504, "gateway-timeout", "The store took too long to answer");
    else problem(res, 503, "upstream-unavailable", "The store is temporarily unavailable");
  });
  req.pipe(up);
}

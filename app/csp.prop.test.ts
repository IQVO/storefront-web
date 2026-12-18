import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { describe, expect, it as plain } from "vitest";
import { P } from "~/test/fc.ts";
import { SECURITY_HEADERS, contentSecurityPolicy, newNonce } from "./csp.ts";

const nonce = fc.base64String({ minLength: 4, maxLength: 40 }).filter((s) => s.length > 0);
const directives = (policy: string) => new Map(policy.split("; ").map((d) => [d.split(" ")[0] as string, d.split(" ").slice(1)] as const));

describe("csp (properties)", () => {
  it.prop([nonce], P)("the policy is strict for any nonce: it adds exactly one thing, the nonce, to script-src", (n) => {
    const policy = contentSecurityPolicy(n);
    const d = directives(policy);
    expect(d.get("script-src")).toEqual(["'self'", `'nonce-${n}'`]);
    expect(d.get("default-src")).toEqual(["'none'"]);
    expect(policy).not.toMatch(/unsafe-inline|unsafe-eval|\*|https?:/);
    // Every other directive is the same whatever the nonce is.
    const other = directives(contentSecurityPolicy("AAAA"));
    for (const [k, v] of d) if (k !== "script-src") expect(other.get(k)).toEqual(v);
    expect([...d.keys()]).toEqual([...other.keys()]);
  });

  it.prop([fc.nat(50)], P)("newNonce is 128 random bits as base64, and a new one every time", (n) => {
    const seen = new Set<string>();
    for (let i = 0; i <= n; i++) {
      const v = newNonce();
      expect(v).toMatch(/^[A-Za-z0-9+/]{22}==$/);
      expect(Buffer.from(v, "base64")).toHaveLength(16);
      seen.add(v);
    }
    expect(seen.size).toBe(n + 1);
  });

  plain("a request's real nonce yields exactly the 11 directives, none injected", () => {
    for (let i = 0; i < 50; i++) expect(contentSecurityPolicy(newNonce()).split("; ")).toHaveLength(11);
    expect(Object.keys(SECURITY_HEADERS).every((k) => /^[A-Za-z-]+$/.test(k))).toBe(true);
  });
});

// Upstream fetch helpers (v0.2.2): polite pools, upstream response caching,
// in-flight de-duplication, rate-limit header awareness, and per-client fair use.

export interface UpstreamEnv {
  CONTACT_MAILTO?: string;
  OPENALEX_API_KEY?: string;
  CLIENT_RATE_LIMITER?: { limit: (opts: { key: string }) => Promise<{ success: boolean }> };
}

export interface UpstreamConfig {
  mailto: string;
  openalexKey: string | null;
  userAgent: string;
}

export const DEFAULT_MAILTO = "support@pandafederation.com";

export function buildUpstreamConfig(env: UpstreamEnv | undefined, version: string): UpstreamConfig {
  const mailto = (env?.CONTACT_MAILTO || "").trim() || DEFAULT_MAILTO;
  const key = (env?.OPENALEX_API_KEY || "").trim() || null;
  return {
    mailto,
    openalexKey: key,
    userAgent: "PandaFederationPublicMCP/" + version + " (https://pandafederation.com/mcp/remote/; mailto:" + mailto + ")",
  };
}

/** Add polite-pool identification to Crossref and OpenAlex URLs. */
export function politeUrl(url: string, cfg: UpstreamConfig): string {
  try {
    const u = new URL(url);
    if (u.hostname === "api.crossref.org" || u.hostname === "api.openalex.org") {
      u.searchParams.set("mailto", cfg.mailto);
    }
    if (u.hostname === "api.openalex.org") {
      // Never trust a caller-supplied api_key; only the configured secret is sent.
      u.searchParams.delete("api_key");
      if (cfg.openalexKey) u.searchParams.set("api_key", cfg.openalexKey);
    }
    return u.toString();
  } catch {
    return url;
  }
}

export function upstreamHeaders(url: string, cfg: UpstreamConfig): Record<string, string> {
  const h: Record<string, string> = { "User-Agent": cfg.userAgent, Accept: "application/json" };
  try {
    if (new URL(url).hostname === "api.openalex.org" && cfg.openalexKey) {
      h["Authorization"] = "Bearer " + cfg.openalexKey;
    }
  } catch {
    // ignore
  }
  return h;
}

/** TTL for caching the raw upstream response. DOI records change rarely; searches change faster. */
export function upstreamCacheTtl(url: string): number {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 0;
  }
  const host = u.hostname;
  const path = u.pathname;
  if (host === "api.crossref.org") {
    if (/^\/works\/10\./i.test(path)) return 24 * 3600; // single DOI record incl. retraction updates
    return 30 * 60; // searches
  }
  if (host === "api.openalex.org") {
    if (/^\/works\/.+/i.test(path)) return 24 * 3600;
    return 30 * 60;
  }
  if (host === "vpic.nhtsa.dot.gov") return 24 * 3600; // VIN decoding is static
  if (host === "api.nhtsa.gov") return 6 * 3600;
  if (host === "api.grants.gov" || host === "www.federalregister.gov" || host === "www.saferproducts.gov") return 30 * 60;
  if (host === "cloudflare-dns.com") return 15 * 60;
  if (host === "earthquake.usgs.gov") return 5 * 60;
  return 0;
}

export const UPSTREAM_CACHE_POLICY = {
  "api.crossref.org single DOI record (metadata + retraction updates)": 24 * 3600,
  "api.crossref.org searches": 30 * 60,
  "api.openalex.org single work": 24 * 3600,
  "api.openalex.org searches": 30 * 60,
  "vpic.nhtsa.dot.gov VIN decode": 24 * 3600,
  "api.nhtsa.gov recalls": 6 * 3600,
  "api.grants.gov, federalregister.gov, saferproducts.gov": 30 * 60,
  "cloudflare-dns.com DNS-over-HTTPS": 15 * 60,
  "earthquake.usgs.gov": 5 * 60,
};

// ---------- rate-limit header awareness ----------

interface HostLimitState {
  blockedUntil: number; // epoch ms; skip calls until then
  lastLimit: string | null;
  lastRemaining: string | null;
  lastSeen: number;
}

const hostState = new Map<string, HostLimitState>();

/**
 * Back-off state is kept per host AND per credential mode. A 429 earned by keyless
 * OpenAlex requests (shared network budget) must not block requests that carry an API key,
 * so adding OPENALEX_API_KEY takes effect immediately on warm isolates.
 */
export function hostLimitKey(host: string, keyed = false): string {
  return host === "api.openalex.org" ? host + (keyed ? "|keyed" : "|anon") : host;
}

/** Remove api_key values from any text (URLs echoed in errors, messages). */
export function redactApiKey(text: string): string {
  return String(text).replace(/([?&]api_key=)[^&#\s"']*/gi, "$1REDACTED");
}

function num(v: string | null): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Record rate-limit headers from a response so we can back off before the next 429. */
export function noteRateLimitHeaders(host: string, status: number, headers: Headers, retryAfterSeconds: number | null, keyed = false): void {
  host = hostLimitKey(host, keyed);
  const now = Date.now();
  const st = hostState.get(host) || { blockedUntil: 0, lastLimit: null, lastRemaining: null, lastSeen: now };
  st.lastSeen = now;
  const limit = headers.get("x-rate-limit-limit");
  if (limit) st.lastLimit = limit + (headers.get("x-rate-limit-interval") ? " per " + headers.get("x-rate-limit-interval") : "");

  // OpenAlex: daily budget remaining (credits) and reset seconds
  const oaRemainingUsd = num(headers.get("x-ratelimit-remaining-usd"));
  const oaRemaining = num(headers.get("x-ratelimit-remaining"));
  const oaReset = num(headers.get("x-ratelimit-reset"));
  const remaining = oaRemainingUsd ?? oaRemaining;
  if (remaining !== null) st.lastRemaining = String(remaining);

  if (status === 429) {
    const wait = retryAfterSeconds ?? oaReset ?? 30;
    st.blockedUntil = Math.max(st.blockedUntil, now + Math.min(Math.max(wait, 1), 3600) * 1000);
  } else if (remaining !== null && remaining <= 0) {
    const wait = oaReset ?? 60;
    st.blockedUntil = Math.max(st.blockedUntil, now + Math.min(Math.max(wait, 1), 3600) * 1000);
  } else if (status >= 200 && status < 300) {
    // A successful response proves this credential mode is not blocked.
    st.blockedUntil = 0;
  }
  hostState.set(host, st);
}

/** Seconds to wait if this host is currently backed off, else 0. */
export function hostBackoffSeconds(host: string, keyed = false): number {
  const st = hostState.get(hostLimitKey(host, keyed));
  if (!st) return 0;
  const left = st.blockedUntil - Date.now();
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

export function hostLimitSnapshot(): Record<string, { backed_off_seconds: number; last_limit: string | null; last_remaining: string | null }> {
  const out: Record<string, { backed_off_seconds: number; last_limit: string | null; last_remaining: string | null }> = {};
  for (const [h, st] of hostState) {
    const left = st.blockedUntil - Date.now();
    out[h] = { backed_off_seconds: left > 0 ? Math.ceil(left / 1000) : 0, last_limit: st.lastLimit, last_remaining: st.lastRemaining };
  }
  return out;
}

export function resetHostLimitsForTests(): void {
  hostState.clear();
}

// ---------- in-flight de-duplication ----------

const inflight = new Map<string, Promise<any>>();

export function dedupe<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key);
  if (existing) return existing as Promise<T>;
  const p = fn().finally(() => {
    if (inflight.get(key) === p) inflight.delete(key);
  });
  inflight.set(key, p);
  return p;
}

// ---------- per-client fair use ----------

export const CLIENT_LIMIT_PER_MINUTE = 60;
const clientWindows = new Map<string, { start: number; count: number }>();

export interface ClientLimitResult {
  allowed: boolean;
  retry_after_seconds: number;
  limit: number;
  method: "ratelimit_binding" | "isolate_counter";
}

export async function checkClientLimit(ip: string, env: UpstreamEnv | undefined): Promise<ClientLimitResult> {
  const cached = await cacheClientLimit(ip);
  const local = cached ?? localClientLimit(ip);
  const limiter = env?.CLIENT_RATE_LIMITER;
  if (limiter && typeof limiter.limit === "function") {
    try {
      const { success } = await limiter.limit({ key: ip });
      if (!success) {
        return { allowed: false, retry_after_seconds: 60, limit: CLIENT_LIMIT_PER_MINUTE, method: "ratelimit_binding" };
      }
    } catch {
      // binding unavailable; local counter still applies
    }
  }
  return local;
}

function localClientLimit(ip: string): ClientLimitResult {
  const now = Date.now();
  const w = clientWindows.get(ip);
  if (!w || now - w.start >= 60_000) {
    clientWindows.set(ip, { start: now, count: 1 });
    if (clientWindows.size > 5000) {
      for (const [k, v] of clientWindows) if (now - v.start >= 60_000) clientWindows.delete(k);
    }
    return { allowed: true, retry_after_seconds: 0, limit: CLIENT_LIMIT_PER_MINUTE, method: "isolate_counter" };
  }
  w.count++;
  if (w.count > CLIENT_LIMIT_PER_MINUTE) {
    return {
      allowed: false,
      retry_after_seconds: Math.max(1, Math.ceil((w.start + 60_000 - now) / 1000)),
      limit: CLIENT_LIMIT_PER_MINUTE,
      method: "isolate_counter",
    };
  }
  return { allowed: true, retry_after_seconds: 0, limit: CLIENT_LIMIT_PER_MINUTE, method: "isolate_counter" };
}

/** Per-minute counter in the Cloudflare Cache API (shared within a data center). */
async function cacheClientLimit(ip: string): Promise<ClientLimitResult | null> {
  try {
    const cache = (globalThis as any).caches?.default;
    if (!cache || typeof cache.match !== "function") return null;
    const now = Date.now();
    const bucket = Math.floor(now / 60_000);
    const key = new Request("https://client-limit.mcp.pandafederation.com/" + bucket + "/" + encodeURIComponent(ip), { method: "GET" });
    const hit = await cache.match(key);
    const prev = hit ? Number(await hit.text()) || 0 : 0;
    const count = prev + 1;
    try {
      await cache.put(key, new Response(String(count), { headers: { "Cache-Control": "public, max-age=120" } }));
    } catch (e: any) {
    }
    const retry = Math.max(1, Math.ceil(((bucket + 1) * 60_000 - now) / 1000));
    return {
      allowed: count <= CLIENT_LIMIT_PER_MINUTE,
      retry_after_seconds: count <= CLIENT_LIMIT_PER_MINUTE ? 0 : retry,
      limit: CLIENT_LIMIT_PER_MINUTE,
      method: "isolate_counter",
    };
  } catch {
    return null;
  }
}

/** Group IPv6 clients by /64 so rotating privacy addresses share one fair-use bucket. */
export function clientBucketKey(ip: string): string {
  const raw = String(ip || "unknown").split(",")[0].trim().toLowerCase();
  if (!raw.includes(":")) return raw;
  const [head, tail] = raw.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined && tail ? tail.split(":") : [];
  let parts: string[];
  if (tail === undefined) parts = h;
  else {
    const missing = Math.max(0, 8 - h.length - t.length);
    parts = [...h, ...Array(missing).fill("0"), ...t];
  }
  const four = parts.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "") || "0");
  while (four.length < 4) four.push("0");
  return four.join(":") + "::/64";
}

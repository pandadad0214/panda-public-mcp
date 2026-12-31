import test from "node:test";
import assert from "node:assert/strict";
import { resetHostLimitsForTests, politeUrl, buildUpstreamConfig } from "../src/upstream.ts";
import { isDegradedResult, upstreamCacheKey } from "../src/index.ts";

function stubCaches() {
  const store = new Map<string, string>();
  (globalThis as any).caches = {
    default: {
      match: async (req: Request) => {
        const v = store.get(req.url);
        return v === undefined ? undefined : new Response(v, { headers: { "content-type": "application/json" } });
      },
      put: async (req: Request, resp: Response) => {
        store.set(req.url, await resp.text());
      },
    },
  };
  return store;
}

async function call(name: string, args: any, env?: any) {
  const { default: worker } = await import("../src/index.ts");
  const req = new Request("https://mcp.pandafederation.com/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": "192.0.2." + Math.floor(Math.random() * 250) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const resp = await (worker as any).fetch(req, env || {}, { waitUntil() {} });
  const body: any = await resp.json();
  if (body.error) return { http: resp.status, rpcError: body.error };
  const text = body.result.content[0].text;
  return { http: resp.status, isError: body.result.isError, payload: JSON.parse(text), text };
}

const json = (obj: any, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", ...headers } });

const CR_HIT = {
  message: {
    items: [{ DOI: "10.1038/nature26160", title: ["Unconventional superconductivity in magic-angle graphene superlattices"], author: [], issued: { "date-parts": [[2018]] } }],
  },
};

test("OpenAlex requests carry api_key from env (query param) and Bearer header; Crossref never gets it", async () => {
  stubCaches();
  resetHostLimitsForTests();
  const orig = globalThis.fetch;
  const seen: Array<{ url: string; auth: string | null }> = [];
  globalThis.fetch = (async (input: any, init: any) => {
    const url = String(input);
    seen.push({ url, auth: init?.headers?.["Authorization"] || null });
    if (url.includes("api.crossref.org")) return json({ message: { items: [] } });
    if (url.includes("api.openalex.org")) return json({ results: [] });
    throw new Error("unexpected " + url);
  }) as any;
  try {
    await call("check_citation", { title: "api key query param probe" }, { OPENALEX_API_KEY: "secret-test-key" });
    const oa = seen.find((s) => s.url.includes("openalex"))!;
    const cr = seen.find((s) => s.url.includes("crossref"))!;
    assert.equal(new URL(oa.url).searchParams.get("api_key"), "secret-test-key");
    assert.equal(oa.auth, "Bearer secret-test-key");
    assert.ok(!cr.url.includes("api_key"));
    assert.equal(cr.auth, null);
  } finally {
    globalThis.fetch = orig;
  }
});

test("cache keys and error text never contain the OpenAlex api_key", async () => {
  const cfg = buildUpstreamConfig({ OPENALEX_API_KEY: "secret-test-key" }, "0.2.2");
  const u = politeUrl("https://api.openalex.org/works?search=x", cfg);
  assert.match(u, /api_key=secret-test-key/);
  const key = upstreamCacheKey(u).url;
  assert.ok(!key.includes("secret-test-key"), "cache key must not include api_key");

  stubCaches();
  resetHostLimitsForTests();
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.includes("api.crossref.org")) return json({}, 500);
    // Simulate a fetch failure whose message echoes the full URL including the key.
    throw new TypeError("fetch failed for " + url);
  }) as any;
  try {
    const r = await call("search_academic_papers", { query: "leak probe query" }, { OPENALEX_API_KEY: "secret-test-key" });
    assert.ok(!String(r.text || JSON.stringify(r)).includes("secret-test-key"), "response must not echo api_key");
  } finally {
    globalThis.fetch = orig;
  }
});

test("keyless OpenAlex 429 back-off does not block OpenAlex once an API key is configured", async () => {
  stubCaches();
  resetHostLimitsForTests();
  const orig = globalThis.fetch;
  let oaCalls = 0;
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.includes("api.crossref.org")) return json(CR_HIT);
    if (url.includes("api.openalex.org")) {
      oaCalls++;
      if (!url.includes("api_key=")) return json({ error: "rate" }, 429, { "retry-after": "72619" });
      return json({ results: [{ display_name: "Unconventional superconductivity in magic-angle graphene superlattices", doi: "https://doi.org/10.1038/nature26160" }] });
    }
    throw new Error("unexpected " + url);
  }) as any;
  try {
    const keyless = await call("check_citation", { title: "backoff keyless probe one" }, {});
    assert.equal(keyless.payload.sources.openalex.rate_limited, true);
    const before = oaCalls;
    // Same isolate, now with a key: must call OpenAlex instead of short-circuiting on the keyless back-off.
    const keyed = await call("check_citation", { title: "backoff keyed probe two" }, { OPENALEX_API_KEY: "secret-test-key" });
    assert.equal(keyed.isError, false);
    assert.equal(keyed.payload.sources.openalex.found, true);
    assert.equal(keyed.payload.sources.openalex.rate_limited, undefined);
    assert.equal(oaCalls, before + 2); // relevance search plus cited-by ranking lookup
  } finally {
    globalThis.fetch = orig;
  }
});

test("upstream 429 responses are never cached", async () => {
  const store = stubCaches();
  resetHostLimitsForTests();
  const orig = globalThis.fetch;
  let oaCalls = 0;
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.includes("api.crossref.org")) return json(CR_HIT);
    if (url.includes("api.openalex.org")) {
      oaCalls++;
      if (oaCalls === 1) return json({ error: "rate" }, 429, { "retry-after": "1" });
      return json({ results: [{ display_name: "Recovered OpenAlex Result", doi: "https://doi.org/10.1/r" }] });
    }
    throw new Error("unexpected " + url);
  }) as any;
  try {
    const first = await call("check_citation", { title: "no error caching probe" }, { OPENALEX_API_KEY: "k" });
    assert.equal(first.payload.sources.openalex.rate_limited, true);
    for (const [k, v] of store) {
      assert.ok(!v.includes("rate_limited\":true") && !v.includes("\"error\":\"rate\""), "cached error at " + k);
    }
    resetHostLimitsForTests(); // simulate back-off expiry
    const second = await call("check_citation", { title: "no error caching probe" }, { OPENALEX_API_KEY: "k" });
    assert.equal(second.cached ?? second.payload.cached, false);
    assert.equal(second.payload.sources.openalex.found, true, "second call retries OpenAlex instead of serving a cached failure");
  } finally {
    globalThis.fetch = orig;
  }
});

test("title-only check_citation falls back to Crossref when OpenAlex is backed off (short-circuit)", async () => {
  stubCaches();
  resetHostLimitsForTests();
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.includes("api.crossref.org/works?query.title=")) return json(CR_HIT);
    if (url.includes("api.openalex.org")) return json({ error: "rate" }, 429, { "retry-after": "72619" });
    throw new Error("unexpected " + url);
  }) as any;
  try {
    const a = await call("check_citation", { title: "Unconventional superconductivity in magic-angle graphene superlattices" });
    assert.equal(a.isError, false);
    assert.equal(a.payload.verdict, "MATCH_FOUND");
    // Second call: OpenAlex is in back-off and short-circuits without a network call.
    const b = await call("check_citation", { title: "Unconventional superconductivity in magic-angle graphene superlattices" });
    assert.equal(b.isError, false);
    assert.equal(b.payload.verdict, "MATCH_FOUND");
    assert.equal(b.payload.sources.crossref.found, true);
    assert.equal(b.payload.sources.openalex.rate_limited, true);
  } finally {
    globalThis.fetch = orig;
  }
});

test("title-only check_citation returns UPSTREAM_RATE_LIMITED only when both sources fail", async () => {
  stubCaches();
  resetHostLimitsForTests();
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.includes("api.crossref.org")) return json({}, 429, { "retry-after": "5" });
    if (url.includes("api.openalex.org")) return json({}, 429, { "retry-after": "72619" });
    throw new Error("unexpected " + url);
  }) as any;
  try {
    const r = await call("check_citation", { title: "both sources down probe" });
    assert.equal(r.isError, true);
    assert.equal(r.payload.error.code, "UPSTREAM_RATE_LIMITED");
  } finally {
    globalThis.fetch = orig;
  }
});

test("title-only check_citation with OpenAlex 429 and Crossref success with zero hits is not an error", async () => {
  stubCaches();
  resetHostLimitsForTests();
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.includes("api.crossref.org")) return json({ message: { items: [] } });
    if (url.includes("api.openalex.org")) return json({}, 429, { "retry-after": "72619" });
    throw new Error("unexpected " + url);
  }) as any;
  try {
    const r = await call("check_citation", { title: "zero hits probe" });
    assert.equal(r.isError, false);
    assert.equal(r.payload.sources.openalex.rate_limited, true);
  } finally {
    globalThis.fetch = orig;
  }
});

test("isDegradedResult flags partial results", () => {
  assert.equal(isDegradedResult({ sources: { openalex: { found: false, rate_limited: true } } }), true);
  assert.equal(isDegradedResult({ sources: { openalex: { found: true } } }), false);
  assert.equal(isDegradedResult({ error: { code: "X" } }), true);
});

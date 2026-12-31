import test from "node:test";
import assert from "node:assert/strict";
import { resetHostLimitsForTests } from "../src/upstream.ts";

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
    headers: { "content-type": "application/json", "CF-Connecting-IP": "203.0.113." + Math.floor(Math.random() * 250) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const resp = await (worker as any).fetch(req, env || {}, { waitUntil() {} });
  const body: any = await resp.json();
  if (body.error) return { http: resp.status, rpcError: body.error };
  const text = body.result.content[0].text;
  return { http: resp.status, isError: body.result.isError, payload: JSON.parse(text) };
}

const json = (obj: any, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", ...headers } });


type Fixture = { cr?: any[]; oa?: any[]; crFail?: boolean; oaFail?: boolean };

async function scenario(f: Fixture, fn: (urls: URL[]) => Promise<void>) {
  stubCaches();
  resetHostLimitsForTests();
  const orig = globalThis.fetch;
  const urls: URL[] = [];
  globalThis.fetch = (async (input: any) => {
    const u = new URL(String(input));
    urls.push(u);
    if (u.hostname === "api.crossref.org") {
      if (f.crFail) return json({}, 500);
      return json({ message: { items: f.cr || [], "total-results": (f.cr || []).length } });
    }
    if (u.hostname === "api.openalex.org") {
      if (f.oaFail) return json({}, 500);
      return json({ results: f.oa || [], meta: { count: (f.oa || []).length } });
    }
    throw new Error("unexpected " + u.hostname);
  }) as any;
  try { await fn(urls); } finally { globalThis.fetch = orig; }
}

const cr = (doi: string, title: string, year: number | null, cites: number, extra: any = {}) => ({
  DOI: doi, title: [title], author: [], ...(year ? { issued: { "date-parts": [[year]] } } : {}),
  "is-referenced-by-count": cites, ...extra,
});
const oa = (doi: string, title: string, year: number | null, cites: number, extra: any = {}) => ({
  doi: "https://doi.org/" + doi, display_name: title, publication_year: year,
  cited_by_count: cites, authorships: [], ...extra,
});
const T = "Attention Is All You Need";
const original = oa("10.48550/arxiv.1706.03762", "Attention is all you need", 2017, 138178);
const repost = cr("10.65215/ysbyhc05", T, 2025, 2);

test("Attention Is All You Need returns the 2017 original, not a 2025 Crossref re-post", async () => {
  await scenario({
    cr: [cr("10.1000/lookalike", "Attention Is All You Need: An Analysis", 2010, 900000), repost],
    oa: [oa("10.1000/reordered", "Is Attention All You Need?", 2000, 999999), original],
  }, async (urls) => {
    const r = await call("check_citation", { title: T });
    assert.equal(r.payload.verdict, "MATCH_FOUND");
    assert.equal(r.payload.best_match.doi.toLowerCase(), "10.48550/arxiv.1706.03762");
    assert.equal(r.payload.best_match.year, 2017);
    assert.equal(r.payload.best_match.source, "openalex");
    assert.equal(r.payload.best_match.cited_by_count, 138178);
    assert.equal(r.payload.sources.crossref.top_matches[0].doi, "10.65215/ysbyhc05");
    assert.equal(r.payload.sources.openalex.top_matches[0].doi, "10.48550/arxiv.1706.03762");
    const c = urls.find((u) => u.hostname === "api.crossref.org")!;
    assert.ok((c.searchParams.get("select") || "").split(",").includes("is-referenced-by-count"));
    assert.ok(!JSON.stringify(r.payload).includes("_rank"));
  });
});

test("exact-title ties are ordered by citations within both sources and across them", async () => {
  await scenario({
    cr: [cr("10.1/a", T, 2025, 1), cr("10.1/b", T, 2020, 500)],
    oa: [oa("10.1/c", T, 2019, 20), oa("10.1/d", T, 2018, 100)],
  }, async () => {
    const r = await call("check_citation", { title: T });
    assert.equal(r.payload.best_match.doi, "10.1/b");
    assert.equal(r.payload.best_match.source, "crossref");
    assert.deepEqual(r.payload.sources.crossref.top_matches.map((x: any) => x.doi), ["10.1/b", "10.1/a"]);
    assert.deepEqual(r.payload.sources.openalex.top_matches.map((x: any) => x.doi), ["10.1/d", "10.1/c"]);
  });
});

test("equal citation counts prefer the older year, with unknown years last", async () => {
  await scenario({
    cr: [cr("10.1/unknown", T, null, 5), cr("10.1/new", T, 2024, 5)],
    oa: [oa("10.1/old", T, 2016, 5)],
  }, async () => {
    const r = await call("check_citation", { title: T });
    assert.equal(r.payload.best_match.doi, "10.1/old");
    assert.deepEqual(r.payload.sources.crossref.top_matches.map((x: any) => x.doi), ["10.1/new", "10.1/unknown"]);
  });
});

test("the same DOI uses the highest citation count and keeps retraction flags from either source", async () => {
  await scenario({
    cr: [
      cr("10.1/shared", T, 2018, 3, { "updated-by": [{ DOI: "10.1/notice", type: "retraction" }] }),
      cr("10.1/other", T, 2025, 50),
    ],
    oa: [oa("10.1/shared", T, 2018, 800)],
  }, async () => {
    const r = await call("check_citation", { title: T });
    assert.equal(r.payload.best_match.doi.toLowerCase(), "10.1/shared");
    assert.equal(r.payload.verdict, "RETRACTED");
    assert.equal(r.payload.safeToCite, false);
  });
});

test("single-source fallback still ranks exact titles by citations", async () => {
  const f = { cr: [cr("10.1/low", T, 2010, 1), cr("10.1/high", T, 2020, 99)], oa: [repost && oa("10.1/oa1", T, 2025, 1), oa("10.1/oa2", T, 2017, 99)] };
  await scenario({ ...f, oaFail: true }, async () => {
    const r = await call("check_citation", { title: T });
    assert.equal(r.payload.best_match.doi, "10.1/high");
    assert.equal(r.payload.integrityCrossCheck, "single-source");
  });
  await scenario({ ...f, crFail: true }, async () => {
    const r = await call("check_citation", { title: T });
    assert.equal(r.payload.best_match.doi, "10.1/oa2");
  });
});

test("DOI lookup still returns exactly the requested DOI", async () => {
  stubCaches();
  resetHostLimitsForTests();
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const u = new URL(String(input));
    if (u.hostname === "api.crossref.org") return json({ message: repost });
    return json({ doi: "https://doi.org/10.65215/ysbyhc05", display_name: T, is_retracted: false });
  }) as any;
  try {
    const r = await call("check_citation", { doi: "10.65215/ysbyhc05", title: T });
    assert.equal(r.payload.verdict, "OK");
    assert.equal(r.payload.sources.crossref.doi, "10.65215/ysbyhc05");
  } finally { globalThis.fetch = orig; }
});

test("search_academic_papers puts the canonical exact title first and respects limit", async () => {
  await scenario({ cr: [repost], oa: [oa("10.1/near", "Is Attention All You Need?", 2000, 999999), original] }, async () => {
    const r = await call("search_academic_papers", { query: T, limit: 1 });
    assert.equal(r.payload.returned, 1);
    assert.equal(r.payload.papers[0].doi, "10.48550/arxiv.1706.03762");
    const all = await call("search_academic_papers", { query: T, limit: 5 });
    assert.deepEqual(all.payload.papers.map((x: any) => x.doi), ["10.48550/arxiv.1706.03762", "10.65215/ysbyhc05"]);
  });
  await scenario({
    cr: [cr("10.1/topic1", "First topic result", 2025, 1), cr("10.1/topic2", "Second topic result", 2020, 99)],
    oa: [],
  }, async () => {
    const r = await call("search_academic_papers", { query: "general topic", limit: 2 });
    assert.deepEqual(r.payload.papers.map((x: any) => x.doi), ["10.1/topic1", "10.1/topic2"]);
  });
  await scenario({ cr: [repost], oaFail: true }, async () => {
    const r = await call("search_academic_papers", { query: T });
    assert.equal(r.payload.papers[0].doi, "10.65215/ysbyhc05");
    assert.equal(r.payload.incomplete, true);
  });
});

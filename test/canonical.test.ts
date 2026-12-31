
import test from "node:test";
import assert from "node:assert/strict";
import { resetHostLimitsForTests } from "../src/upstream.ts";
import { prefixVariantTitle, publicationTier } from "../src/citation.ts";

function stubCaches() {
  const store = new Map<string, string>();
  (globalThis as any).caches = {
    default: {
      match: async (req: Request) => {
        const v = store.get(req.url);
        return v === undefined ? undefined : new Response(v, { headers: { "content-type": "application/json" } });
      },
      put: async (req: Request, resp: Response) => { store.set(req.url, await resp.text()); },
    },
  };
}

async function call(name: string, args: any) {
  const { default: worker } = await import("../src/index.ts");
  const req = new Request("https://mcp.pandafederation.com/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": "203.0.113." + Math.floor(Math.random() * 250) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const resp = await (worker as any).fetch(req, {}, { waitUntil() {} });
  const body: any = await resp.json();
  return JSON.parse(body.result.content[0].text);
}

const json = (obj: any) => new Response(JSON.stringify(obj), { status: 200, headers: { "content-type": "application/json" } });

test("nets/networks is a close title variant, extra words are not", () => {
  assert.equal(prefixVariantTitle("Generative Adversarial Nets", "Generative Adversarial Networks"), true);
  assert.equal(prefixVariantTitle("Generative Adversarial Nets", "Conditional Generative Adversarial Nets"), false);
  assert.equal(publicationTier("book-chapter"), 3);
  assert.equal(publicationTier("conference-paper"), 0);
});

test("Generative Adversarial Nets returns Goodfellow 2014 and flags the 2023 chapter", async () => {
  stubCaches();
  resetHostLimitsForTests();
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const u = new URL(String(input));
    if (u.hostname === "api.crossref.org") {
      return json({ message: { items: [{
        DOI: "10.1007/978-3-658-40442-0_9",
        title: ["Generative Adversarial Nets"],
        type: "book-chapter",
        author: [{ given: "Raphael", family: "Labaca-Castro" }],
        issued: { "date-parts": [[2023]] },
        "is-referenced-by-count": 196,
      }] } });
    }
    if (u.hostname === "api.openalex.org") {
      const cited = u.searchParams.get("sort") === "cited_by_count:desc";
      const chapter = {
        id: "https://openalex.org/W4320013936",
        doi: "https://doi.org/10.1007/978-3-658-40442-0_9",
        display_name: "Generative Adversarial Nets",
        publication_year: 2023,
        type: "book-chapter",
        cited_by_count: 427,
        authorships: [{ author: { display_name: "Raphael Labaca-Castro" } }],
      };
      const original = {
        id: "https://openalex.org/W4298289240",
        doi: "https://doi.org/10.48550/arxiv.1406.2661",
        display_name: "Generative Adversarial Networks",
        publication_year: 2014,
        type: "conference-paper",
        cited_by_count: 10388,
        authorships: [
          { author: { display_name: "Ian J. Goodfellow" } },
          { author: { display_name: "Jean Pouget-Abadie" } },
        ],
      };
      return json({ results: cited ? [original, chapter] : [chapter], meta: { count: 2 } });
    }
    throw new Error("unexpected " + u.hostname);
  }) as any;
  try {
    const r = await call("check_citation", { title: "Generative Adversarial Nets" });
    assert.equal(r.best_match.doi, "10.48550/arxiv.1406.2661");
    assert.equal(r.best_match.year, 2014);
    assert.equal(r.verdict, "MATCH_FOUND");
    assert.equal(r.safeToCite, false);
    assert.equal(r.title_collision, true);
    assert.equal(r.same_title_works[0].doi, "10.1007/978-3-658-40442-0_9");
    const s = await call("search_academic_papers", { query: "Generative Adversarial Nets", limit: 3 });
    assert.equal(s.papers[0].doi, "10.48550/arxiv.1406.2661");
  } finally {
    globalThis.fetch = orig;
  }
});

test("ImageNet reprint does not outrank the earlier established 2012 record", async () => {
  stubCaches();
  resetHostLimitsForTests();
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const u = new URL(String(input));
    const title = "ImageNet classification with deep convolutional neural networks";
    if (u.hostname === "api.crossref.org") {
      return json({ message: { items: [{
        DOI: "10.1145/3065386", title: [title], type: "journal-article",
        author: [{ given: "Alex", family: "Krizhevsky" }, { given: "Ilya", family: "Sutskever" }],
        issued: { "date-parts": [[2017]] }, "is-referenced-by-count": 33708,
      }] } });
    }
    if (u.hostname === "api.openalex.org") {
      return json({ results: [
        { id: "https://openalex.org/W2017", doi: "https://doi.org/10.1145/3065386", display_name: title, publication_year: 2017, type: "article", cited_by_count: 95258, authorships: [{ author: { display_name: "Alex Krizhevsky" } }] },
        { id: "https://openalex.org/W3147600416", doi: null, display_name: title, publication_year: 2012, type: "article", cited_by_count: 58158, authorships: [{ author: { display_name: "Alex Krizhevsky" } }] },
      ], meta: { count: 2 } });
    }
    throw new Error("unexpected " + u.hostname);
  }) as any;
  try {
    const r = await call("check_citation", { title: "ImageNet Classification with Deep Convolutional Neural Networks" });
    assert.equal(r.best_match.year, 2012);
    assert.equal(r.best_match.openalex_id, "https://openalex.org/W3147600416");
  } finally {
    globalThis.fetch = orig;
  }
});

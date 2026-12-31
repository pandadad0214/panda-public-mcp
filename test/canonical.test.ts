
import test from "node:test";
import assert from "node:assert/strict";
import { resetHostLimitsForTests } from "../src/upstream.ts";
import { prefixVariantTitle, publicationTier, isDominantTitleMatch } from "../src/citation.ts";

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
    assert.equal(r.safeToCite, true);
    assert.equal(r.title_collision, true);
    assert.equal(r.title_collision_resolved, true);
    assert.equal(r.same_title_works[0].doi, "10.1007/978-3-658-40442-0_9");
    const s = await call("search_academic_papers", { query: "Generative Adversarial Nets", limit: 3 });
    assert.equal(s.papers[0].doi, "10.48550/arxiv.1406.2661");
  } finally {
    globalThis.fetch = orig;
  }
});

test("ImageNet returns the citable 2017 DOI and notes the original 2012 publication", async () => {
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
    assert.equal(r.best_match.doi, "10.1145/3065386");
    assert.equal(r.best_match.year, 2017);
    assert.equal(r.best_match.original_publication.year, 2012);
    assert.equal(r.best_match.original_publication.openalex_id, "https://openalex.org/W3147600416");
    assert.match(r.version_note, /first published in 2012/);
    assert.equal(r.safeToCite, true);
    const s = await call("search_academic_papers", { query: "ImageNet Classification with Deep Convolutional Neural Networks", limit: 3 });
    assert.equal(s.papers[0].doi, "10.1145/3065386");
    assert.equal(s.papers[0].original_publication.year, 2012);
  } finally {
    globalThis.fetch = orig;
  }
});

async function withWorks(works: any[], fn: () => Promise<void>) {
  stubCaches();
  resetHostLimitsForTests();
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const u = new URL(String(input));
    if (u.hostname === "api.crossref.org") return json({ message: { items: [] } });
    if (u.hostname === "api.openalex.org") return json({ results: works, meta: { count: works.length } });
    throw new Error("unexpected " + u.hostname);
  }) as any;
  try { await fn(); } finally { globalThis.fetch = orig; }
}

const work = (id: string, title: string, year: number, cites: number, author: string, type = "article", doi: string | null = "10.1/" + id) => ({
  id: "https://openalex.org/" + id,
  doi: doi ? "https://doi.org/" + doi : null,
  display_name: title,
  publication_year: year,
  type,
  cited_by_count: cites,
  authorships: [{ author: { display_name: author } }],
});

test("Attention Is All You Need stays safe to cite and lists a minor same-title chapter", async () => {
  const t = "Attention Is All You Need";
  await withWorks([
    work("W2", t, 2025, 34, "John Mark Bishop", "book-chapter"),
    work("W1", t, 2017, 138382, "Ashish Vaswani", "conference-paper", "10.48550/arxiv.1706.03762"),
  ], async () => {
    const r = await call("check_citation", { title: t });
    assert.equal(r.best_match.doi, "10.48550/arxiv.1706.03762");
    assert.equal(r.safeToCite, true);
    assert.equal(r.title_collision, true);
    assert.equal(r.title_collision_resolved, true);
    assert.equal(r.same_title_works[0].year, 2025);
    assert.match(r.collision_note, /Other later works share this title/);
  });
});

test("a genuinely ambiguous same-title collision is not safe to cite", async () => {
  const t = "Shared Title Study";
  await withWorks([
    work("W1", t, 2010, 900, "Alice Smith"),
    work("W2", t, 2018, 400, "Bob Jones"),
  ], async () => {
    const r = await call("check_citation", { title: t });
    assert.equal(r.title_collision, true);
    assert.equal(r.title_collision_resolved, false);
    assert.equal(r.safeToCite, false);
  });
  const top = { title: t, year: 2010, type: "article", cited_by_count: 5000, authors: ["Alice Smith"] };
  const later = { title: t, year: 2018, type: "article", cited_by_count: 100, authors: ["Bob Jones"] };
  assert.equal(isDominantTitleMatch(top, [later]), true);
  assert.equal(isDominantTitleMatch(top, [{ ...later, year: 2005 }]), false);
  assert.equal(isDominantTitleMatch(top, [later, later, later, later, later, later]), false);
  assert.equal(isDominantTitleMatch({ ...top, type: "book-chapter" }, [later]), false);
  assert.equal(isDominantTitleMatch({ ...top, cited_by_count: 900 }, [later]), false);
  assert.equal(isDominantTitleMatch({ ...top, cited_by_count: 50 }, [{ ...later, cited_by_count: 0 }]), false);
});

test("a retracted dominant work is still not safe to cite", async () => {
  const t = "Attention Is All You Need";
  await withWorks([
    { ...work("W1", t, 2017, 138382, "Ashish Vaswani", "conference-paper"), is_retracted: true },
    work("W2", t, 2025, 34, "John Mark Bishop", "book-chapter"),
  ], async () => {
    const r = await call("check_citation", { title: t });
    assert.equal(r.verdict, "RETRACTED");
    assert.equal(r.safeToCite, false);
  });
});

test("a DOI is not taken from a different author's work", async () => {
  const t = "ImageNet classification with deep convolutional neural networks";
  await withWorks([
    work("W3147600416", t, 2012, 58158, "Krizhevsky", "article", null),
    work("W3", t, 2020, 5, "Someone Else", "article", "10.1/other-author"),
  ], async () => {
    const r = await call("check_citation", { title: t });
    assert.equal(r.best_match.doi, null);
    assert.equal(r.best_match.year, 2012);
  });
});

import test from "node:test";
import assert from "node:assert/strict";
import { resetHostLimitsForTests } from "../src/upstream.ts";

// Regression set for ReviewRamble's Jan 1, 2027 retest (remote MCP 0.2.8).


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

type W = { locations?: any[]; ids?: any; relation?: any; doi: string | null; title: string; year: number; cites: number; type: string; authors: string[]; crType?: string; crCites?: number };

function hash(s: string): number {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return Math.abs(h);
}

async function withFixture(cr: W[], oa: W[], fn: () => Promise<void>, onlyCited = false) {
  stubCaches();
  resetHostLimitsForTests();
  const orig = globalThis.fetch;
  const crRecord = (w: W) => ({
    DOI: w.doi, title: [w.title], type: w.crType || w.type, relation: w.relation || {},
    author: w.authors.map((n) => { const p = n.split(" "); return { given: p.slice(0, -1).join(" "), family: p[p.length - 1] }; }),
    issued: { "date-parts": [[w.year]] }, "is-referenced-by-count": w.crCites ?? w.cites,
  });
  const oaRecord = (w: W) => ({
    id: "https://openalex.org/W" + hash(w.title + w.year + (w.doi || "") + w.authors.join()),
    doi: w.doi ? "https://doi.org/" + w.doi : null,
    display_name: w.title, publication_year: w.year, type: w.type, cited_by_count: w.cites,
    authorships: w.authors.map((n) => ({ author: { display_name: n } })),
    locations: w.locations || [], ids: w.ids || {},
  });
  globalThis.fetch = (async (input: any) => {
    const u = new URL(String(input));
    if (u.hostname === "api.crossref.org") {
      if (u.pathname !== "/works") {
        const d = decodeURIComponent(u.pathname.slice("/works/".length)).toLowerCase();
        const w = cr.find((x) => x.doi?.toLowerCase() === d);
        return w ? json({ message: crRecord(w) }) : new Response("{}", { status: 404 });
      }
      return json({ message: { items: cr.map(crRecord) } });
    }
    if (u.hostname === "api.openalex.org") {
      if (u.pathname !== "/works") {
        const key = decodeURIComponent(u.pathname.slice("/works/".length));
        const w = oa.map(oaRecord).find((x) => key.startsWith("doi:") ? x.doi?.toLowerCase() === "https://doi.org/" + key.slice(4).toLowerCase() : x.id.endsWith("/" + key));
        return w ? json(w) : new Response("{}", { status: 404 });
      }
      let records = oa.map(oaRecord);
      if (onlyCited && !u.searchParams.has("sort")) return json({ results: [], meta: { count: 0 } });
      const select = u.searchParams.get("select")?.split(",");
      if (select) records = records.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => select.includes(k))) as any);
      return json({ results: records, meta: { count: records.length } });
    }
    throw new Error("unexpected " + u.hostname);
  }) as any;
  try { await fn(); } finally { globalThis.fetch = orig; }
}

const surveyTitle = "A Survey of Large Language Models";
const zhao = ["Wayne Xin Zhao", "Kun Zhou", "Junyi Li"];
const survey: W = {
  doi: "10.1007/s11704-026-60308-3", title: surveyTitle, year: 2026, cites: 9795,
  type: "review", crType: "journal-article", authors: zhao,
  locations: [
    { doi: "https://doi.org/10.1007/s11704-026-60308-3", landing_page_url: "https://doi.org/10.1007/s11704-026-60308-3", version: "publishedVersion" },
    { id: "pmh:oai:arXiv.org:2303.18223", doi: "https://doi.org/10.48550/arxiv.2303.18223", landing_page_url: "https://arxiv.org/abs/2303.18223", pdf_url: "https://arxiv.org/pdf/2303.18223", version: "submittedVersion" },
    { id: "pmh:oai:deepblue.lib.umich.edu:2027.42/191367", doi: null, landing_page_url: "http://deepblue.lib.umich.edu/bitstream/2027.42/191367/1/pra2820.pdf", version: "submittedVersion" },
  ],
  ids: { arxiv: "https://arxiv.org/abs/2303.18223" },
};
const unrelatedSurvey: W = {
  doi: "10.36227/techrxiv.23589741.v8",
  title: "A Survey on Large Language Models: Applications, Challenges, Limitations, and Practical Usage",
  year: 2023, cites: 1282, type: "preprint", authors: ["Muhammad Usman Hadi"],
};

test("A Survey of Large Language Models keeps the 2026 journal version and notes arXiv 2303.18223 (2023)", async () => {
  await withFixture([survey], [survey, unrelatedSurvey], async () => {
    for (const args of [{ title: surveyTitle }, { doi: survey.doi }]) {
      const r = await call("check_citation", args);
      if (args.title) {
        assert.equal(r.best_match.doi, survey.doi);
        assert.equal(r.best_match.year, 2026);
      }
      assert.equal(r.safeToCite, true);
      assert.equal(r.related_preprints.length, 1);
      assert.deepEqual(
        { identifier: r.related_preprints[0].identifier, year: r.related_preprints[0].year, url: r.related_preprints[0].url },
        { identifier: "arXiv:2303.18223", year: 2023, url: "https://arxiv.org/abs/2303.18223" },
      );
      assert.equal(r.version_note, "Earlier preprint: arXiv:2303.18223 (2023).");
      for (const src of Object.values(r.sources) as any[]) {
        for (const h of src?.top_matches || []) {
          assert.equal("locations" in h, false);
          assert.equal("_rank" in h, false);
        }
      }
    }
    const s = await call("search_academic_papers", { query: surveyTitle, limit: 3 });
    assert.equal(s.papers[0].doi, survey.doi);
    assert.match(s.papers[0].version_note, /2303\.18223/);
  });
});

test("a survey found only by the cited-by lookup still gets its preprint note", async () => {
  await withFixture([survey], [survey], async () => {
    const r = await call("check_citation", { title: surveyTitle });
    assert.equal(r.best_match.doi, survey.doi);
    assert.match(String(r.version_note), /arXiv:2303\.18223 \(2023\)/);
  }, true);
});

test("separate earlier preprints need the same title and authors", async () => {
  const journal: W = { ...survey, locations: [], ids: {} };
  const bio: W = { doi: "10.1101/2023.03.01.530000", title: surveyTitle, year: 2023, cites: 2, type: "preprint", authors: zhao };
  const other: W = { doi: "10.48550/arxiv.2001.00001", title: surveyTitle, year: 2020, cites: 1, type: "preprint", authors: ["Different Author"] };
  const later: W = { doi: "10.48550/arxiv.2701.00001", title: surveyTitle, year: 2027, cites: 0, type: "preprint", authors: zhao };
  await withFixture([journal], [journal, bio, other, later], async () => {
    const r = await call("check_citation", { title: surveyTitle });
    assert.equal(r.best_match.doi, journal.doi);
    assert.deepEqual(r.related_preprints.map((p: any) => p.doi), [bio.doi]);
    assert.match(r.version_note, /Earlier preprint: bioRxiv\/medRxiv/);
  });
  await withFixture([journal], [journal, other, later], async () => {
    const r = await call("check_citation", { title: surveyTitle });
    assert.equal(r.related_preprints, undefined);
    assert.equal(r.version_note, undefined);
  });
});

const gan = ["Ian J. Goodfellow", "Jean Pouget-Abadie", "Mehdi Mirza"];
const canonical: Array<[string, string, number, string[], string]> = [
  ["Auto-Encoding Variational Bayes", "10.48550/arxiv.1312.6114", 2013, ["Diederik P. Kingma", "Max Welling"], "preprint"],
  ["Generative Adversarial Networks", "10.48550/arxiv.1406.2661", 2014, gan, "conference-paper"],
  ["Generative Adversarial Nets", "10.48550/arxiv.1406.2661", 2014, gan, "conference-paper"],
  ["Attention Is All You Need", "10.48550/arxiv.1706.03762", 2017, ["Ashish Vaswani", "Noam Shazeer"], "conference-paper"],
];
for (const [query, doi, year, authors, type] of canonical) {
  test(query + " still returns " + doi, async () => {
    const title = query === "Generative Adversarial Nets" ? "Generative Adversarial Networks" : query;
    const original: W = {
      doi, title, year, cites: 50000, type, authors,
      locations: [{ doi: "https://doi.org/" + doi, landing_page_url: "https://arxiv.org/abs/" + doi.split("arxiv.")[1] }],
    };
    const later: W = { doi: "10.5555/later-" + year, title: query, year: 2024, cites: 30, type: "article", authors: ["Another Author"] };
    await withFixture([later], [later, original], async () => {
      const r = await call("check_citation", { title: query });
      assert.equal(r.best_match.doi, doi);
      assert.equal(r.safeToCite, true);
      assert.equal(r.related_preprints, undefined);
    });
  });
}

test("ImageNet still returns 10.1145/3065386 and preserves its 2012 original note", async () => {
  const t = "ImageNet Classification with Deep Convolutional Neural Networks";
  const authors = ["Alex Krizhevsky", "Ilya Sutskever", "Geoffrey E. Hinton"];
  const cacm: W = { doi: "10.1145/3065386", title: t, year: 2017, cites: 95258, crCites: 33708, type: "article", crType: "journal-article", authors };
  const orig: W = { doi: null, title: t, year: 2012, cites: 58158, type: "article", authors };
  await withFixture([cacm], [orig, cacm], async () => {
    const r = await call("check_citation", { title: t });
    assert.equal(r.best_match.doi, "10.1145/3065386");
    assert.equal(r.best_match.original_publication?.year, 2012);
    assert.match(String(r.version_note), /2012/);
  });
});

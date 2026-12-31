import test from "node:test";
import assert from "node:assert/strict";
import { resetHostLimitsForTests } from "../src/upstream.ts";

// Regression set for ReviewRamble's Dec 31, 2026 retest (remote MCP 0.2.7).
// Sheela named four of her 11 titles; the other seven are well-known titles from the same review rounds.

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

type W = { doi: string | null; title: string; year: number; cites: number; type: string; authors: string[]; crType?: string; crCites?: number };

function hash(s: string): number {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return Math.abs(h);
}

async function withFixture(cr: W[], oa: W[], fn: () => Promise<void>) {
  stubCaches();
  resetHostLimitsForTests();
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const u = new URL(String(input));
    if (u.hostname === "api.crossref.org") {
      return json({ message: { items: cr.map((w) => ({
        DOI: w.doi, title: [w.title], type: w.crType || w.type,
        author: w.authors.map((n) => { const p = n.split(" "); return { given: p.slice(0, -1).join(" "), family: p[p.length - 1] }; }),
        issued: { "date-parts": [[w.year]] }, "is-referenced-by-count": w.crCites ?? w.cites,
      })) } });
    }
    if (u.hostname === "api.openalex.org") {
      return json({ results: oa.map((w) => ({
        id: "https://openalex.org/W" + hash(w.title + w.year + (w.doi || "") + w.authors.join()),
        doi: w.doi ? "https://doi.org/" + w.doi : null,
        display_name: w.title, publication_year: w.year, type: w.type, cited_by_count: w.cites,
        authorships: w.authors.map((n) => ({ author: { display_name: n } })),
      })), meta: { count: oa.length } });
    }
    throw new Error("unexpected " + u.hostname);
  }) as any;
  try { await fn(); } finally { globalThis.fetch = orig; }
}

const vaeLater: W = { doi: "10.61603/ceas.v2i1.33", title: "Auto-Encoding Variational Bayes", year: 2024, cites: 189, crCites: 115, type: "article", crType: "journal-article", authors: ["Yankun Chen", "Jingxuan Liu", "Lingyun Peng"] };
const vaeOriginal: W = { doi: "10.48550/arxiv.1312.6114", title: "Auto-Encoding Variational Bayes", year: 2013, cites: 50165, type: "preprint", authors: ["Diederik P. Kingma", "Max Welling"] };
const vaeThesis: W = { doi: null, title: "Auto-Encoding Variational Bayes", year: 2021, cites: 0, type: "dissertation", authors: ["Mattia Bruno"] };

test("Auto-Encoding Variational Bayes returns Kingma and Welling 2013, safe to cite", async () => {
  await withFixture([vaeLater], [vaeLater, vaeOriginal, vaeThesis], async () => {
    const r = await call("check_citation", { title: "Auto-Encoding Variational Bayes" });
    assert.equal(r.best_match.doi, "10.48550/arxiv.1312.6114");
    assert.equal(r.best_match.year, 2013);
    assert.equal(r.safeToCite, true);
    assert.equal(r.title_collision_resolved, true);
    assert.ok((r.same_title_works || []).some((w: any) => w.doi === "10.61603/ceas.v2i1.33"));
    const s = await call("search_academic_papers", { query: "Auto-Encoding Variational Bayes", limit: 3 });
    assert.equal(s.papers[0].doi, "10.48550/arxiv.1312.6114");
  });
});

const ganAuthors = ["Ian J. Goodfellow", "Jean Pouget-Abadie", "Mehdi Mirza", "Bing Xu", "David Warde-Farley"];
const gan2020: W = { doi: "10.1145/3422622", title: "Generative adversarial networks", year: 2020, cites: 23401, type: "article", authors: ganAuthors };
const gan2014: W = { doi: "10.48550/arxiv.1406.2661", title: "Generative Adversarial Networks", year: 2014, cites: 10388, type: "conference-paper", authors: ganAuthors };
const ganOthers: W[] = [
  { doi: "10.1109/icccnt56998.2023.10306417", title: "Generative Adversarial Networks", year: 2023, cites: 136, type: "proceedings-article", authors: ["Moez Krichen"] },
  { doi: "10.1007/978-1-4842-3679-6_8", title: "Generative Adversarial Networks", year: 2018, cites: 23, type: "book-chapter", authors: ["Mathew Salvaris", "Danielle Dean"] },
];

test("Generative Adversarial Networks returns the 2014 original, not the 2020 CACM version", async () => {
  await withFixture(ganOthers, [gan2020, gan2014, ...ganOthers], async () => {
    const r = await call("check_citation", { title: "Generative Adversarial Networks" });
    assert.equal(r.best_match.doi, "10.48550/arxiv.1406.2661");
    assert.equal(r.best_match.year, 2014);
    assert.equal(r.safeToCite, true);
    const s = await call("search_academic_papers", { query: "Generative Adversarial Networks", limit: 3 });
    assert.equal(s.papers[0].doi, "10.48550/arxiv.1406.2661");
  });
});

test("Generative Adversarial Nets still returns Goodfellow 2014, safe", async () => {
  const chapter: W = { doi: "10.1007/978-3-658-40442-0_9", title: "Generative Adversarial Nets", year: 2023, cites: 427, type: "book-chapter", authors: ["Raphael Labaca-Castro"] };
  await withFixture([chapter], [gan2014, chapter], async () => {
    const r = await call("check_citation", { title: "Generative Adversarial Nets" });
    assert.equal(r.best_match.doi, "10.48550/arxiv.1406.2661");
    assert.equal(r.safeToCite, true);
  });
});

test("Attention Is All You Need still returns the 2017 original, safe", async () => {
  const t = "Attention Is All You Need";
  const orig: W = { doi: "10.48550/arxiv.1706.03762", title: t, year: 2017, cites: 138382, type: "conference-paper", authors: ["Ashish Vaswani", "Noam Shazeer"] };
  const chapter: W = { doi: "10.1201/9781003561460-19", title: t, year: 2025, cites: 34, type: "book-chapter", authors: ["J. Mark Bishop"] };
  const repost: W = { doi: "10.65215/ctdc8e75", title: t, year: 2025, cites: 66, type: "posted-content", authors: ["Someone Else"] };
  await withFixture([repost], [orig, chapter], async () => {
    const r = await call("check_citation", { title: t });
    assert.equal(r.best_match.doi, "10.48550/arxiv.1706.03762");
    assert.equal(r.safeToCite, true);
  });
});

test("ImageNet title still returns the 2017 DOI and notes the 2012 original", async () => {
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

const simple: Array<[string, W, W | null]> = [
  ["Deep Residual Learning for Image Recognition", { doi: "10.1109/cvpr.2016.90", title: "Deep Residual Learning for Image Recognition", year: 2016, cites: 200000, type: "proceedings-article", authors: ["Kaiming He", "Xiangyu Zhang"] }, null],
  ["BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding", { doi: "10.18653/v1/n19-1423", title: "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding", year: 2019, cites: 100000, type: "proceedings-article", authors: ["Jacob Devlin", "Ming-Wei Chang"] }, null],
  ["Adam: A Method for Stochastic Optimization", { doi: "10.48550/arxiv.1412.6980", title: "Adam: A Method for Stochastic Optimization", year: 2014, cites: 150000, type: "preprint", authors: ["Diederik P. Kingma", "Jimmy Ba"] },
    { doi: "10.5555/adam-later", title: "Adam: A Method for Stochastic Optimization", year: 2022, cites: 40, type: "book-chapter", authors: ["Other Person"] }],
  ["Batch Normalization: Accelerating Deep Network Training by Reducing Internal Covariate Shift", { doi: "10.48550/arxiv.1502.03167", title: "Batch Normalization: Accelerating Deep Network Training by Reducing Internal Covariate Shift", year: 2015, cites: 40000, type: "preprint", authors: ["Sergey Ioffe", "Christian Szegedy"] }, null],
  ["Language Models are Few-Shot Learners", { doi: "10.48550/arxiv.2005.14165", title: "Language Models are Few-Shot Learners", year: 2020, cites: 30000, type: "preprint", authors: ["Tom B. Brown"] }, null],
  ["Denoising Diffusion Probabilistic Models", { doi: "10.48550/arxiv.2006.11239", title: "Denoising Diffusion Probabilistic Models", year: 2020, cites: 15000, type: "preprint", authors: ["Jonathan Ho", "Ajay Jain"] }, null],
  ["Very Deep Convolutional Networks for Large-Scale Image Recognition", { doi: "10.48550/arxiv.1409.1556", title: "Very Deep Convolutional Networks for Large-Scale Image Recognition", year: 2014, cites: 90000, type: "preprint", authors: ["Karen Simonyan", "Andrew Zisserman"] }, null],
];

for (const [title, original, later] of simple) {
  test("well-known title stays on its original: " + title, async () => {
    const oa = later ? [later, original] : [original];
    await withFixture(later ? [later] : [], oa, async () => {
      const r = await call("check_citation", { title });
      assert.equal(r.best_match.doi, original.doi);
      assert.equal(r.safeToCite, true);
    });
  });
}

test("a weakly cited earlier preprint does not displace a well cited later article", async () => {
  const t = "Shared Methods Paper";
  const early: W = { doi: "10.48550/arxiv.0000.0001", title: t, year: 2009, cites: 300, type: "preprint", authors: ["Ann Early"] };
  const later: W = { doi: "10.1000/later", title: t, year: 2012, cites: 9000, type: "article", authors: ["Bob Later"] };
  await withFixture([later], [early, later], async () => {
    const r = await call("check_citation", { title: t });
    assert.equal(r.best_match.doi, "10.1000/later");
  });
});

test("a genuinely ambiguous collision stays not safe to cite", async () => {
  const t = "Shared Title Study";
  const a: W = { doi: "10.1000/a", title: t, year: 2010, cites: 900, type: "article", authors: ["Alice Smith"] };
  const b: W = { doi: "10.1000/b", title: t, year: 2018, cites: 400, type: "article", authors: ["Bob Jones"] };
  await withFixture([], [a, b], async () => {
    const r = await call("check_citation", { title: t });
    assert.equal(r.safeToCite, false);
    assert.equal(r.title_collision_resolved, false);
  });
});

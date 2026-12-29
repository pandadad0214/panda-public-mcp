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

// ---------- Issue 1: strict title comparison ----------
async function withFetch(fn: (url: string) => Response, body: () => Promise<void>) {
  stubCaches();
  resetHostLimitsForTests();
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: any) => fn(String(input))) as any;
  try { await body(); } finally { globalThis.fetch = orig; }
}
let serial = 0;
function citationFetch(opts: { crossref?: any; openalex?: any }) {
  return (url: string) => {
    if (url.includes("api.crossref.org/works/")) return opts.crossref ? json({ message: opts.crossref }) : json({}, 404);
    if (url.includes("api.openalex.org/works/doi:")) return opts.openalex ? json(opts.openalex) : json({}, 404);
    if (url.includes("api.crossref.org/works?")) return json({ message: { items: [] } });
    if (url.includes("api.openalex.org/works?")) return json({ results: opts.openalex ? [opts.openalex] : [] });
    throw new Error("unexpected " + url);
  };
}

test("retraction wins over title mismatch, including OpenAlex-only retractions", async () => {
  const doi = "10.4242/retracted-" + (++serial);
  await withFetch(citationFetch({
    crossref: { DOI: doi, title: ["Quantum lattice dynamics"] },
    openalex: { doi: "https://doi.org/" + doi, display_name: "Quantum lattice dynamics", is_retracted: true },
  }), async () => {
    const r = await call("check_citation", { doi, title: "Completely different marine biology" });
    assert.equal(r.payload.verdict, "RETRACTED");
    assert.equal(r.payload.safeToCite, false);
    assert.equal(r.payload.metadataVerdict, "TITLE_MISMATCH");
    assert.equal(r.payload.title_mismatch, true);
  });
});

test("clean citations, concerns and DataCite DOIs get the right headline", async () => {
  const clean = "10.4242/clean";
  await withFetch(citationFetch({ crossref: { DOI: clean, title: ["Clean paper"] }, openalex: { doi: "https://doi.org/" + clean, is_retracted: false } }), async () => {
    const r = await call("check_citation", { doi: clean });
    assert.equal(r.payload.verdict, "OK");
    assert.equal(r.payload.safeToCite, true);
  });
  const concern = "10.4242/concern";
  await withFetch(citationFetch({ crossref: { DOI: concern, title: ["Concern paper"], "updated-by": [{ type: "expression_of_concern", label: "Expression of concern", DOI: "10.4242/n" }] } }), async () => {
    const r = await call("check_citation", { doi: concern });
    assert.equal(r.payload.verdict, "EXPRESSION_OF_CONCERN");
    assert.equal(r.payload.safeToCite, false);
  });
  const arxiv = "10.48550/arxiv.0000.00001";
  await withFetch(citationFetch({ openalex: { doi: "https://doi.org/" + arxiv, display_name: "An archived paper", is_retracted: true } }), async () => {
    const r = await call("check_citation", { doi: arxiv, title: "An archived paper" });
    assert.equal(r.payload.verdict, "RETRACTED");
    assert.equal(r.payload.safeToCite, false);
  });
});

test("failed VIN recall lookup returns COULD_NOT_CHECK and a null count", async () => {
  await withFetch((url) => {
    if (url.includes("vpic.")) return json({ Results: [{ Make: "HONDA", Model: "Accord", ModelYear: "2003" }] });
    if (url.includes("recallsByVehicle")) return json({ error: "unavailable" }, 404);
    throw new Error("unexpected " + url);
  }, async () => {
    const r = await call("decode_vin_recalls", { vin: "1HGCM82633A004352" });
    assert.equal(r.payload.verdict, "COULD_NOT_CHECK", JSON.stringify(r));
    assert.equal(r.payload.recall_count, null);
    assert.equal(r.payload.incomplete, true);
  });
});

test("urgent VIN recalls lead the headline", async () => {
  await withFetch((url) => {
    if (url.includes("vpic.")) return json({ Results: [{ Make: "HONDA", Model: "Accord", ModelYear: "2003" }] });
    if (url.includes("recallsByVehicle")) return json({ results: [{ NHTSACampaignNumber: "20V001", Summary: "Do not drive", parkIt: true }] });
    throw new Error("unexpected " + url);
  }, async () => {
    const r = await call("decode_vin_recalls", { vin: "1HGCM82633A004352" });
    assert.equal(r.payload.verdict, "URGENT_RECALL");
  });
});

test("email audit caps non-enforcing DMARC and distinguishes DNS failures", async () => {
  await withFetch((url) => {
    const name = new URL(url).searchParams.get("name") || "";
    const type = new URL(url).searchParams.get("type");
    let data: string[] = [];
    if (type === "MX") data = ["10 mail.example.org"];
    else if (name.startsWith("_dmarc.")) data = ['"v=DMARC1; p=reject; pct=0"'];
    else if (name.includes("_domainkey.")) data = ['"v=DKIM1; p=abc"'];
    else data = ['"v=spf1 -all"'];
    return json({ Status: 0, Answer: data.map((d) => ({ data: d })) });
  }, async () => {
    const r = await call("audit_email_security", { domain: "pct.example.org" });
    assert.equal(r.payload.verdict, "SPOOFABLE");
    assert.ok(r.payload.score <= 74);
    assert.equal(r.payload.raw_score, 100);
  });
  await withFetch(() => json({ Status: 2 }), async () => {
    const r = await call("audit_email_security", { domain: "failed.example.org" });
    assert.equal(r.payload.verdict, "INCOMPLETE");
    assert.equal(r.payload.incomplete, true);
  });
});

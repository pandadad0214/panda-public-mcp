import { normalizeTitle } from "./citation.ts";

export interface RelatedPreprint {
  source: string;
  identifier: string;
  doi: string | null;
  title: string | null;
  year: number | null;
  url: string;
}

const SERVERS: Array<[string, string]> = [
  ["10.1101/", "bioRxiv/medRxiv"],
  ["10.64898/", "bioRxiv/medRxiv"],
  ["10.21203/", "Research Square"],
  ["10.2139/ssrn", "SSRN"],
  ["10.20944/preprints", "Preprints.org"],
  ["10.36227/techrxiv", "TechRxiv"],
  ["10.31219/osf.io", "OSF Preprints"],
  ["10.31234/osf.io", "PsyArXiv"],
  ["10.26434/chemrxiv", "ChemRxiv"],
  ["10.31235/osf.io", "SocArXiv"],
];

export function cleanVersionDoi(d: unknown): string {
  return String(d || "").trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//, "").replace(/^doi:\s*/, "");
}

function identifier(value: unknown): RelatedPreprint | null {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const ar = raw.match(/(?:10\.48550\/arxiv\.|arxiv\.org\/(?:abs|pdf|html)\/|oai:arxiv\.org:)((?:\d{4}\.\d{4,5})|(?:[a-z][a-z.-]*\/\d{7}))(?:v\d+)?(?:\.pdf)?\/?(?:[?#].*)?$/i);
  if (ar) {
    const id = ar[1].toLowerCase();
    const stamp = id.includes("/") ? id.split("/")[1].slice(0, 4) : id.slice(0, 4);
    const yy = Number(stamp.slice(0, 2));
    const year = yy >= 91 ? 1900 + yy : 2000 + yy;
    return { source: "arXiv", identifier: "arXiv:" + id, doi: "10.48550/arxiv." + id, title: null, year, url: "https://arxiv.org/abs/" + id };
  }
  const bio = raw.match(/(?:bio|med)rxiv\.org\/content\/(10\.\d{4,9}\/[^?#]+?)(?:v\d+)?(?:\.full(?:\.pdf)?|\.abstract)?\/?$/i);
  const d = bio ? bio[1].toLowerCase() : cleanVersionDoi(raw);
  if (!/^10\.\d{4,9}\//.test(d)) return null;
  const server = SERVERS.find(([prefix]) => d.startsWith(prefix));
  if (!server) return null;
  let source = server[1];
  if (/medrxiv\.org/i.test(raw)) source = "medRxiv";
  else if (/biorxiv\.org/i.test(raw)) source = "bioRxiv";
  const dated = source.includes("Rxiv") ? d.match(/^10\.\d+\/((?:19|20)\d{2})\.\d{2}\.\d{2}\./) : null;
  return { source, identifier: "DOI " + d, doi: d, title: null, year: dated ? Number(dated[1]) : null, url: "https://doi.org/" + d };
}

function genericPreprint(d0: unknown): RelatedPreprint | null {
  const known = identifier(d0);
  if (known) return known;
  const d = cleanVersionDoi(d0);
  if (!/^10\.\d{4,9}\//.test(d)) return null;
  return { source: "preprint", identifier: "DOI " + d, doi: d, title: null, year: null, url: "https://doi.org/" + d };
}

const yearOf = (y: unknown): number | null => {
  const n = Number(y);
  return Number.isInteger(n) && n > 1000 ? n : null;
};

export function crossrefPreprintHit(w: any): any {
  return {
    doi: w?.DOI || null,
    title: w?.title?.[0] || null,
    year: w?.issued?.["date-parts"]?.[0]?.[0] || w?.published?.["date-parts"]?.[0]?.[0] || null,
    type: w?.type || null,
    authors: (w?.author || []).map((a: any) => a?.family || a?.name || "").filter(Boolean),
  };
}

export function openalexPreprintHit(w: any): any {
  return {
    doi: w?.doi ? cleanVersionDoi(w.doi) : null,
    openalex_id: w?.id || null,
    title: w?.display_name || w?.title || null,
    year: w?.publication_year || null,
    type: w?.type || null,
    authors: (w?.authorships || []).map((a: any) => a?.author?.display_name).filter(Boolean),
  };
}

function families(authors: unknown): string[] {
  if (!Array.isArray(authors)) return [];
  return authors.map((a) => normalizeTitle(String(a || "")).split(" ").filter(Boolean).pop() || "").filter(Boolean);
}

function samePaper(a: any, b: any): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const ad = cleanVersionDoi(a.doi), bd = cleanVersionDoi(b.doi);
  if (ad && bd) return ad === bd;
  return Boolean(a.openalex_id && b.openalex_id && a.openalex_id === b.openalex_id);
}

/** Related preprints of a published work. This only annotates the result; ranking is unchanged. */
export function findRelatedPreprints(
  best: any,
  hits: any[],
  openalex: any[] = [],
  crossref: any[] = [],
): RelatedPreprint[] {
  if (!best || !best.title) return [];
  const type = String(best.type || "").toLowerCase();
  const own = cleanVersionDoi(best.doi);
  if (type === "preprint" || type === "posted-content" || identifier(own)) return [];

  const year = yearOf(best.year);
  const found = new Map<string, RelatedPreprint>();
  const add = (p: RelatedPreprint | null, title?: string | null, y?: unknown) => {
    if (!p) return;
    const key = p.doi ? cleanVersionDoi(p.doi) : p.url;
    if (key === own) return;
    const py = yearOf(y) || p.year;
    if (year && py && py > year) return;
    const prev = found.get(key);
    if (prev) {
      if (!prev.year && py) prev.year = py;
      if ((prev.source === "bioRxiv/medRxiv" || prev.source === "preprint") && p.source !== "preprint") prev.source = p.source;
      return;
    }
    found.set(key, { ...p, title: title || best.title || null, year: py });
  };

  const sameOpenAlex = openalex.filter((w) => w && samePaper(best, openalexPreprintHit(w)));
  for (const w of sameOpenAlex) {
    if (["preprint", "posted-content"].includes(String(w.type || "").toLowerCase())) return [];
    const locations = [...(Array.isArray(w.locations) ? w.locations : []), w.primary_location, w.best_oa_location].filter(Boolean);
    for (const loc of locations) {
      let p: RelatedPreprint | null = null;
      for (const v of [loc.landing_page_url, loc.doi, loc.id, loc.pdf_url]) {
        p = identifier(v);
        if (p) break;
      }
      if (!p && String(loc.raw_type || "").toLowerCase() === "preprint") p = genericPreprint(loc.doi);
      if (p) add(p, w.display_name || w.title, loc.publication_year);
    }
    if (w.ids?.arxiv) add(identifier(w.ids.arxiv), w.display_name || w.title);
  }

  const sameCrossref = crossref.filter((w) => w && samePaper(best, crossrefPreprintHit(w)));
  const separate = [...hits, ...openalex.filter(Boolean).map(openalexPreprintHit), ...crossref.filter(Boolean).map(crossrefPreprintHit)];
  for (const cr of sameCrossref) {
    for (const rel of cr.relation?.["has-preprint"] || []) {
      if (rel?.["id-type"] !== "doi" || !rel.id) continue;
      const d = cleanVersionDoi(rel.id);
      const known = separate.find((h) => h && cleanVersionDoi(h.doi) === d);
      add(genericPreprint(d), known?.title, known?.year);
    }
  }

  const A = families(best.authors);
  const title = normalizeTitle(String(best.title));
  for (const h of separate) {
    if (!h || !h.title || samePaper(best, h)) continue;
    if (h.retracted || h.is_retraction_notice || h.is_retracted) continue;
    const ht = String(h.type || "").toLowerCase();
    if (["peer-review", "component", "dataset", "paratext"].includes(ht)) continue;
    const known = identifier(h.doi);
    if (!known && ht !== "preprint") continue;
    if (normalizeTitle(String(h.title)) !== title) continue;
    const B = families(h.authors);
    if (!A.length || !B.length) continue;
    const sa = new Set(A), sb = new Set(B);
    let overlap = 0;
    for (const x of sa) if (sb.has(x)) overlap++;
    if (!overlap || overlap * 2 < Math.min(sa.size, sb.size)) continue;
    if (A[0] !== B[0] && overlap < 2) continue;
    const hy = yearOf(h.year);
    if (!year || !hy || hy > year) continue;
    const p = known || genericPreprint(h.doi);
    if (p) add(p, h.title, hy);
    else if (h.openalex_id && /^https:\/\/openalex\.org\/W\d+$/.test(String(h.openalex_id))) {
      add({ source: "preprint", identifier: String(h.openalex_id), doi: null, title: h.title, year: hy, url: String(h.openalex_id) }, h.title, hy);
    }
  }

  return [...found.values()]
    .sort((a, b) => (a.year || 9999) - (b.year || 9999) || Number(b.source === "arXiv") - Number(a.source === "arXiv"))
    .slice(0, 3);
}

export function relatedPreprintNote(preprints: RelatedPreprint[], year: unknown): string {
  const y = yearOf(year);
  return preprints.map((p) => {
    const label = p.source === "arXiv" || p.source === "preprint" ? p.identifier : p.source + ", " + p.identifier;
    const when = p.year ? " (" + p.year + ")" : "";
    const prefix = y && p.year && p.year < y ? "Earlier preprint" : "Also available as a preprint";
    return prefix + ": " + label + when + ".";
  }).join(" ");
}

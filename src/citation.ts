// Pure citation verification helpers for Panda Federation Public Remote MCP.

export const MAX_RETRY_AFTER_SECONDS = 86400; // 24 hours sanity cap

export interface RetryAfterResult {
  raw: string | null;
  seconds: number | null;
}

export function parseRetryAfter(headerValue: string | null, nowMs = Date.now()): RetryAfterResult {
  if (!headerValue) return { raw: null, seconds: null };
  const trimmed = headerValue.trim();
  if (!trimmed) return { raw: null, seconds: null };

  // Integer delta-seconds (RFC 9110 §10.2.3)
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    if (!Number.isFinite(n)) return { raw: trimmed, seconds: null };
    return { raw: trimmed, seconds: Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(0, Math.floor(n))) };
  }

  // Reject bare numeric strings with signs/decimals so Date.parse doesn't misinterpret them as years
  if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) {
    return { raw: trimmed, seconds: null };
  }

  // HTTP-date format (e.g. "Wed, 21 Oct 2026 07:28:00 GMT")
  const parsedMs = Date.parse(trimmed);
  if (Number.isFinite(parsedMs)) {
    const delta = Math.ceil((parsedMs - nowMs) / 1000);
    return {
      raw: trimmed,
      seconds: Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(0, delta)),
    };
  }

  return { raw: trimmed, seconds: null };
}

export interface RetractionNotice {
  doi: string | null;
  type: string;
  label: string;
  source: string;
  date: string | null;
  self_notice?: boolean;
}

export interface CrossrefRetractionInfo {
  retracted: boolean;
  is_retraction_notice: boolean;
  notices: RetractionNotice[];
}

const RETRACT_RE = /retract|withdraw|removal|removed/i;
const TITLE_RETRACT_PREFIX_RE = /^(?:\[)?(?:retracted|withdrawn)(?:\s+article)?(?:\])?[\s:.\-–—]/i;
const TITLE_RETRACT_TAG_RE = /\[(?:retracted|withdrawn)(?:\s+article)?\]/i;

function extractCrossrefDate(updated: any): string | null {
  if (!updated) return null;
  if (typeof updated["date-time"] === "string" && updated["date-time"]) {
    return updated["date-time"].slice(0, 10);
  }
  const parts = updated["date-parts"]?.[0];
  if (Array.isArray(parts) && parts.length > 0) {
    return parts.map((p: number, idx: number) => (idx === 0 ? String(p) : String(p).padStart(2, "0"))).join("-");
  }
  return null;
}

export function detectCrossrefRetraction(work: any): CrossrefRetractionInfo {
  const notices: RetractionNotice[] = [];
  const seen = new Set<string>();
  const ownDoi = String(work?.DOI || "").trim().toLowerCase();
  let retracted = false;
  let isRetractionNotice = false;

  const byKey = new Map<string, RetractionNotice>();
  const addNotice = (n: RetractionNotice) => {
    const key = `${(n.doi || "").toLowerCase()}|${n.type.toLowerCase()}`;
    const existing = byKey.get(key);
    if (existing) {
      if (!existing.date && n.date) existing.date = n.date;
      if (!existing.source.includes(n.source)) existing.source = `${existing.source}, ${n.source}`;
      return;
    }
    byKey.set(key, n);
    notices.push(n);
  };

  // 1. Crossref "updated-by": incoming updates pointing at this paper (publisher & Retraction Watch)
  for (const u of work?.["updated-by"] || []) {
    const type = String(u?.type || "");
    const label = String(u?.label || type || "Retraction");
    if (RETRACT_RE.test(type) || RETRACT_RE.test(label)) {
      retracted = true;
      addNotice({
        doi: u?.DOI || null,
        type: type || "retraction",
        label,
        source: u?.source === "retraction-watch" ? "Crossref / Retraction Watch" : "Crossref",
        date: extractCrossrefDate(u?.updated),
      });
    }
  }

  // 2. Crossref "relation": retraction / is-retracted-by / is-withdrawn-by
  const rel = work?.relation || {};
  for (const key of ["retraction", "is-retracted-by", "is-withdrawn-by"]) {
    for (const r of rel[key] || []) {
      retracted = true;
      addNotice({
        doi: r?.["id-type"] === "doi" && r?.id ? String(r.id) : null,
        type: key === "is-withdrawn-by" ? "withdrawal" : "retraction",
        label: key === "is-withdrawn-by" ? "Withdrawal" : "Retraction",
        source: "Crossref relation",
        date: null,
      });
    }
  }

  // 3. Crossref "update-to": normally present on the retraction notice itself,
  //    or occasionally self-referencing the same DOI on a retracted record.
  for (const u of work?.["update-to"] || []) {
    const type = String(u?.type || "");
    const label = String(u?.label || type || "Retraction");
    if (RETRACT_RE.test(type) || RETRACT_RE.test(label)) {
      const targetDoi = String(u?.DOI || "").trim().toLowerCase();
      const sameDoi = !targetDoi || (ownDoi !== "" && targetDoi === ownDoi);
      retracted = true;
      if (!sameDoi) isRetractionNotice = true;
      addNotice({
        doi: sameDoi ? null : (u?.DOI || null),
        type: type || "retraction",
        label: sameDoi ? label : `This record is itself a ${label.toLowerCase()} notice`,
        source: "Crossref",
        date: extractCrossrefDate(u?.updated),
        self_notice: !sameDoi || undefined,
      });
    }
  }

  // 4. Title prefix/tag fallback (e.g. "RETRACTED: ..." or "[Retracted] ...")
  const rawTitle = String(work?.title?.[0] || "").trim();
  if (rawTitle && (TITLE_RETRACT_PREFIX_RE.test(rawTitle) || TITLE_RETRACT_TAG_RE.test(rawTitle))) {
    retracted = true;
    if (notices.length === 0) {
      addNotice({
        doi: null,
        type: "retraction",
        label: "Title marked as retracted",
        source: "Publication title",
        date: null,
      });
    }
  }

  return { retracted, is_retraction_notice: isRetractionNotice, notices };
}

function decodeBasicHtml(s: string): string {
  return s
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ");
}

export function normalizeTitle(title: string): string {
  return decodeBasicHtml(title)
    .replace(/^(?:\[?(?:retracted(?:\s+article)?|withdrawn(?:\s+article)?)\]?\s*[:.\-–—]\s*)+/i, "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  const compact = s.replace(/\s+/g, " ");
  for (let i = 0; i < compact.length - 1; i++) {
    const bg = compact.slice(i, i + 2);
    m.set(bg, (m.get(bg) || 0) + 1);
  }
  return m;
}

function diceBigrams(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const ma = bigrams(a);
  const mb = bigrams(b);
  let overlap = 0;
  let totalA = 0;
  let totalB = 0;
  for (const v of ma.values()) totalA += v;
  for (const v of mb.values()) totalB += v;
  for (const [k, va] of ma.entries()) {
    const vb = mb.get(k);
    if (vb) overlap += Math.min(va, vb);
  }
  return (2 * overlap) / (totalA + totalB);
}

const STOPWORDS = new Set([
  "a", "an", "the", "of", "in", "on", "for", "to", "and", "or", "with", "by", "from", "at", "as", "is", "are", "via",
]);

function tokenF1(a: string, b: string, dropStopwords: boolean): number {
  const ta = a.split(" ").filter((t) => t && (!dropStopwords || !STOPWORDS.has(t)));
  const tb = b.split(" ").filter((t) => t && (!dropStopwords || !STOPWORDS.has(t)));
  if (ta.length === 0 || tb.length === 0) return 0;
  const setA = new Set(ta);
  const setB = new Set(tb);
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter++;
  }
  return (2 * inter) / (setA.size + setB.size);
}

export interface TitleComparison {
  match: boolean;
  similarity: number;
  supplied_title: string;
  official_title: string;
  reason: string;
  /** exact = identical after normalization; main_title = supplied title is the official main title before a subtitle separator */
  match_type: "exact" | "main_title" | "stopword_variant" | "close_variant" | "none";
  extra_tokens: string[];
  missing_tokens: string[];
  substituted_tokens: string[];
  order_changed: boolean;
}

function tokensOf(norm: string): string[] {
  return norm ? norm.split(" ").filter(Boolean) : [];
}

function contentTokens(toks: string[]): string[] {
  return toks.filter((t) => !STOPWORDS.has(t));
}

/** Stopwords that sit between the first and last content token. */
function interiorStopwords(toks: string[]): string[] {
  const idx = toks.map((t, i) => (STOPWORDS.has(t) ? -1 : i)).filter((i) => i >= 0);
  if (idx.length === 0) return [];
  return toks.slice(idx[0] + 1, idx[idx.length - 1]).filter((t) => STOPWORDS.has(t));
}

function sameSeq(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((t, i) => t === b[i]);
}

function multisetDiff(a: string[], b: string[]): { onlyA: string[]; onlyB: string[] } {
  const count = (xs: string[]) => {
    const m = new Map<string, number>();
    for (const x of xs) m.set(x, (m.get(x) || 0) + 1);
    return m;
  };
  const ca = count(a);
  const cb = count(b);
  const onlyA: string[] = [];
  const onlyB: string[] = [];
  for (const [k, v] of ca) {
    const d = v - (cb.get(k) || 0);
    for (let i = 0; i < d; i++) onlyA.push(k);
  }
  for (const [k, v] of cb) {
    const d = v - (ca.get(k) || 0);
    for (let i = 0; i < d; i++) onlyB.push(k);
  }
  return { onlyA, onlyB };
}

function lcsLength(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  let prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Raw (HTML-decoded) main title before a subtitle separator (":", " - ", en/em dash). */
function mainTitleBeforeSeparator(raw: string): string | null {
  const cleaned = decodeBasicHtml(String(raw || ""))
    .replace(/^(?:\[?(?:retracted(?:\s+article)?|withdrawn(?:\s+article)?)\]?\s*[:.\-–—]\s*)+/i, "")
    .trim();
  const m = cleaned.match(/^(.{3,}?)\s*(?::\s+|\s+[-–—]\s+|[–—]\s+)(\S.*)$/);
  if (!m) return null;
  return m[1].trim();
}

/**
 * Strict, token-level title comparison (v0.2.2).
 * A match requires the same significant tokens in the same order. Added, missing or
 * substituted content words are never a match. Formatting, case, punctuation, HTML and
 * subtitle-separator differences are ignored, and a supplied title that is exactly the
 * official main title before a colon/dash subtitle still matches.
 */
export function compareTitles(supplied: string, official: string): TitleComparison {
  const normSupplied = normalizeTitle(supplied);
  const normOfficial = normalizeTitle(official);
  const base = { supplied_title: supplied, official_title: official };

  if (!normSupplied || !normOfficial) {
    return {
      ...base,
      match: false,
      similarity: 0,
      reason: "One or both titles are empty after normalization.",
      match_type: "none",
      extra_tokens: [],
      missing_tokens: [],
      substituted_tokens: [],
      order_changed: false,
    };
  }

  const ts = tokensOf(normSupplied);
  const to = tokensOf(normOfficial);
  const cs = contentTokens(ts);
  const co = contentTokens(to);
  const diff = multisetDiff(cs, co);
  const sameContentMultiset = diff.onlyA.length === 0 && diff.onlyB.length === 0;
  const orderChanged = sameContentMultiset && !sameSeq(cs, co);
  const substituted: string[] = [];
  if (!sameContentMultiset && diff.onlyA.length && diff.onlyB.length) {
    const n = Math.min(diff.onlyA.length, diff.onlyB.length);
    for (let i = 0; i < n; i++) substituted.push(diff.onlyA[i] + " -> " + diff.onlyB[i]);
  }

  const ok = (similarity: number, reason: string, match_type: TitleComparison["match_type"]): TitleComparison => ({
    ...base,
    match: true,
    similarity,
    reason,
    match_type,
    extra_tokens: [],
    missing_tokens: [],
    substituted_tokens: [],
    order_changed: false,
  });

  if (normSupplied === normOfficial) return ok(1, "Exact normalized title match.", "exact");

  // Supplied title is the official main title before a subtitle separator.
  const officialMain = mainTitleBeforeSeparator(official);
  if (officialMain) {
    const cm = contentTokens(tokensOf(normalizeTitle(officialMain)));
    if (cm.length > 0 && sameSeq(cm, cs)) {
      return ok(0.97, "Supplied title matches the official main title before its subtitle.", "main_title");
    }
  }

  // Only leading/trailing stopwords differ (e.g. "The Deep Learning" vs "Deep Learning").
  // Stopwords BETWEEN content words are significant: "Is Attention All You Need?" is not
  // "Attention Is All You Need".
  if (cs.length > 0 && sameSeq(cs, co) && sameSeq(interiorStopwords(ts), interiorStopwords(to))) {
    return ok(0.98, "Title matches apart from stopwords or formatting.", "stopword_variant");
  }

  const lcs = lcsLength(ts, to);
  const similarity = Math.min(Number(((2 * lcs) / (ts.length + to.length)).toFixed(3)), 0.949);
  let reason: string;
  if (orderChanged) {
    reason = "Supplied title uses the same words in a different order from the official title.";
  } else if (substituted.length && diff.onlyA.length === diff.onlyB.length) {
    reason = "Supplied title substitutes content word(s): " + substituted.join(", ") + " (supplied -> official).";
  } else if (diff.onlyA.length && !diff.onlyB.length) {
    reason = "Supplied title adds content word(s) not in the official title: " + diff.onlyA.join(", ") + ".";
  } else if (diff.onlyB.length && !diff.onlyA.length) {
    reason = "Supplied title omits content word(s) from the official title: " + diff.onlyB.join(", ") + ".";
  } else {
    reason = "Supplied title does not match the official work title.";
  }

  return {
    ...base,
    match: false,
    similarity,
    reason,
    match_type: "none",
    extra_tokens: diff.onlyA,
    missing_tokens: diff.onlyB,
    substituted_tokens: substituted,
    order_changed: orderChanged,
  };
}

export interface TitleRank {
  exact: boolean;
  similarity: number;
}

/**
 * Order-aware ranking score for title-only lookups. An exact normalized match
 * (same words, same order) scores 1 and always sorts first. Other candidates use
 * token LCS Dice, so reordered or partially overlapping titles score below 1.
 */
export function rankTitle(query: string, candidate: string): TitleRank {
  const nq = normalizeTitle(query);
  const nc = normalizeTitle(candidate);
  if (!nq || !nc) return { exact: false, similarity: 0 };
  if (nq === nc) return { exact: true, similarity: 1 };
  const tq = tokensOf(nq);
  const tc = tokensOf(nc);
  const lcs = lcsLength(tq, tc);
  let sim = (2 * lcs) / (tq.length + tc.length);
  const cmp = compareTitles(query, candidate);
  if (cmp.match && cmp.match_type === "main_title") sim = Math.max(sim, 0.95);
  return { exact: false, similarity: Number(Math.min(sim, 0.999).toFixed(4)) };
}

/** Comparator: exact matches first, then higher order-aware similarity. Stable for ties. */
export function compareTitleRanks(a: TitleRank | null | undefined, b: TitleRank | null | undefined): number {
  const ax = a?.exact ? 1 : 0;
  const bx = b?.exact ? 1 : 0;
  if (ax !== bx) return bx - ax;
  return (b?.similarity ?? -1) - (a?.similarity ?? -1);
}

export interface RankedWork {
  doi?: string | null;
  cited_by_count?: number | null;
  year?: number | null;
}

function citationCount(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * If both sources returned the same DOI, rank that work by the higher citation
 * count reported for it. Does not change the per-source cited_by_count fields.
 */
export function shareCitationCounts(works: (RankedWork & { _rankCitations?: number })[]): void {
  const counts = new Map<string, number>();
  for (const w of works) {
    const d = w.doi ? String(w.doi).trim().toLowerCase() : "";
    if (d) counts.set(d, Math.max(counts.get(d) || 0, citationCount(w.cited_by_count)));
  }
  for (const w of works) {
    const d = w.doi ? String(w.doi).trim().toLowerCase() : "";
    w._rankCitations = d ? counts.get(d) || 0 : citationCount(w.cited_by_count);
  }
}

/** Exact normalized titles first; among those, more cited, then older. Otherwise title similarity. */
export function compareCitationHits(
  a: { _rank?: TitleRank | null; _rankCitations?: number; cited_by_count?: number | null; year?: number | null },
  b: { _rank?: TitleRank | null; _rankCitations?: number; cited_by_count?: number | null; year?: number | null },
): number {
  const c = compareTitleRanks(a._rank, b._rank);
  if (c !== 0) return c;
  if (!a._rank?.exact || !b._rank?.exact) return 0;
  const ac = a._rankCitations ?? citationCount(a.cited_by_count);
  const bc = b._rankCitations ?? citationCount(b.cited_by_count);
  if (ac !== bc) return bc - ac;
  const ay = Number(a.year) || Infinity;
  const by = Number(b.year) || Infinity;
  if (ay !== by) return ay < by ? -1 : 1;
  return 0;
}

const SECONDARY_TYPES = new Set([
  "book-chapter", "book-section", "book-part", "book", "posted-content", "dataset",
  "peer-review", "component", "other", "paratext", "reference-entry", "report",
  "dissertation", "grant", "database", "supplementary-materials",
]);
const PREPRINT_TYPES = new Set(["preprint"]);

const PREPRINT_LIKE_TYPES = new Set(["preprint", "posted-content"]);

/** A preprint or arXiv record (famous ML originals are often indexed only this way). */
export function isPreprintLike(w: CanonicalHit): boolean {
  const t = String(w.type || "").trim().toLowerCase();
  const doi = String(w.doi || "").trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//, "");
  return PREPRINT_LIKE_TYPES.has(t) || doi.startsWith("10.48550/arxiv.");
}

/**
 * A preprint counts as a canonical original when it is heavily cited in absolute
 * terms and holds at least a quarter of the citations of the most cited
 * same-title candidate. Weak or later preprint copies stay secondary.
 */
export function preprintIsCanonicalOriginal(w: CanonicalHit, peerMaxCitations: number): boolean {
  if (!isPreprintLike(w)) return false;
  const c = hitCitations(w);
  return c >= 1000 && c >= 0.25 * Math.max(0, peerMaxCitations);
}

/** Publication tier for canonical ranking; an overwhelming preprint ranks with journal and conference papers. */
export function canonicalTier(w: CanonicalHit, peerMaxCitations: number): number {
  const t = publicationTier(w.type);
  if (t !== 0 && preprintIsCanonicalOriginal(w, peerMaxCitations)) return 0;
  return t;
}

/** Lower is a more canonical publication form. Unknown types sit between primary works and preprints. */
export function publicationTier(type: unknown): number {
  const t = String(type || "").trim().toLowerCase();
  if (!t) return 1;
  if (SECONDARY_TYPES.has(t)) return 3;
  if (PREPRINT_TYPES.has(t)) return 2;
  return 0;
}

/**
 * Same word count and order, with exactly one word replaced by a longer or shorter
 * form that shares its start (for example "nets" and "networks").
 */

function stemPlural(word: string): string {
  return word.length >= 4 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

/** One word is a longer form of the other, including plural forms such as nets/networks. */
function closeWordForms(a: string, b: string): boolean {
  if (!a || !b || a === b) return false;
  const pairs = [[a, b], [stemPlural(a), stemPlural(b)]];
  for (const [x, y] of pairs) {
    const shorter = x.length <= y.length ? x : y;
    const longer = x.length <= y.length ? y : x;
    if (shorter.length < 3) continue;
    if (longer.startsWith(shorter) && longer.length - shorter.length >= 2) return true;
  }
  return false;
}

export function prefixVariantTitle(query: string, candidate: string): boolean {
  const tq = tokensOf(normalizeTitle(query));
  const tc = tokensOf(normalizeTitle(candidate));
  if (tq.length < 2 || tq.length !== tc.length) return false;
  let diffs = 0;
  for (let i = 0; i < tq.length; i++) {
    if (tq[i] === tc[i]) continue;
    diffs++;
    if (diffs > 1) return false;
    if (!closeWordForms(tq[i], tc[i])) return false;
  }
  return diffs === 1;
}

export interface CanonicalHit {
  doi?: string | null;
  title?: string | null;
  year?: number | null;
  type?: string | null;
  cited_by_count?: number | null;
  _rankCitations?: number;
  authors?: string[] | null;
  _titleCandidate?: boolean;
}

function hitCitations(w: CanonicalHit): number {
  return w._rankCitations ?? citationCount(w.cited_by_count);
}

function hitYear(w: CanonicalHit): number {
  const y = Number(w.year);
  return Number.isFinite(y) && y > 0 ? y : 9999;
}

/**
 * Among exact-title records and accepted close variants, prefer a primary
 * publication form, then an established earlier year, then more citations.
 * A much less cited earlier record does not beat a well cited later one.
 */
export function compareCanonicalTitleHits(a: CanonicalHit, b: CanonicalHit, peerMaxCitations: number): number {
  const at = canonicalTier(a, peerMaxCitations);
  const bt = canonicalTier(b, peerMaxCitations);
  if (at !== bt) return at - bt;
  // A quarter of the most cited candidate: a later reprint can out-cite the
  // original (a journal reissue), so half was too strict.
  const threshold = Math.max(20, 0.25 * peerMaxCitations);
  const aEst = hitCitations(a) >= threshold ? 1 : 0;
  const bEst = hitCitations(b) >= threshold ? 1 : 0;
  if (aEst !== bEst) return bEst - aEst;
  if (aEst && bEst && hitYear(a) !== hitYear(b)) return hitYear(a) - hitYear(b);
  if (hitCitations(a) !== hitCitations(b)) return hitCitations(b) - hitCitations(a);
  if (hitYear(a) !== hitYear(b)) return hitYear(a) - hitYear(b);
  return 0;
}

function bestExactHit<T extends CanonicalHit & { _rank?: TitleRank | null }>(hits: T[]): T | null {
  const exact = hits.filter((h) => h._rank?.exact);
  if (!exact.length) return null;
  const maxC = Math.max(...exact.map(hitCitations), 0);
  return [...exact].sort((a, b) => compareCanonicalTitleHits(a, b, maxC))[0];
}

/** A close title variant may compete only when it is an earlier, more cited, stronger publication than the best exact match. */
export function variantBeatsExact(variant: CanonicalHit, exact: CanonicalHit | null): boolean {
  if (!exact) return false;
  const peer = Math.max(hitCitations(variant), hitCitations(exact));
  const vt = canonicalTier(variant, peer);
  const et = canonicalTier(exact, peer);
  if (vt > et) return false;
  if (vt >= 2 && et === 0) return false;
  if (hitYear(variant) >= hitYear(exact)) return false;
  if (hitCitations(variant) <= hitCitations(exact)) return false;
  const exactSecondary = et >= 3;
  const muchMoreCited = hitCitations(variant) >= Math.max(1000, 5 * Math.max(hitCitations(exact), 1));
  return exactSecondary || muchMoreCited;
}

export function markTitleCandidates<T extends CanonicalHit & { _rank?: TitleRank | null }>(query: string, hits: T[]): void {
  const bestExact = bestExactHit(hits);
  for (const h of hits) {
    const exact = Boolean(h._rank?.exact);
    const variant = !exact && Boolean(h.title) && prefixVariantTitle(query, String(h.title));
    h._titleCandidate = exact || (variant && variantBeatsExact(h, bestExact));
  }
}

export function compareTitleSearchHits<T extends CanonicalHit & { _rank?: TitleRank | null }>(a: T, b: T): number {
  const ac = a._titleCandidate ? 1 : 0;
  const bc = b._titleCandidate ? 1 : 0;
  if (ac !== bc) return bc - ac;
  if (ac && bc) {
    const maxC = Math.max(hitCitations(a), hitCitations(b));
    return compareCanonicalTitleHits(a, b, maxC);
  }
  return compareTitleRanks(a._rank, b._rank);
}

function authorFamilies(authors: unknown): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(authors)) return out;
  for (const raw of authors) {
    const parts = normalizeTitle(String(raw || "")).split(" ").filter(Boolean);
    if (parts.length) out.add(parts[parts.length - 1]);
  }
  return out;
}

export function authorsLookDifferent(a: unknown, b: unknown): boolean {
  const A = authorFamilies(a);
  const B = authorFamilies(b);
  if (!A.size || !B.size) return false;
  for (const x of A) if (B.has(x)) return false;
  return true;
}

function workKey(w: CanonicalHit & { openalex_id?: string | null }): string {
  const d = w.doi ? String(w.doi).trim().toLowerCase() : "";
  if (d) return "doi:" + d;
  if (w.openalex_id) return "oa:" + String(w.openalex_id).toLowerCase();
  return "title:" + normalizeTitle(String(w.title || "")) + "|" + String(w.year || "");
}

/** Same normalized title as the query, but a different author list from the chosen record. */
export function findTitleCollisions<T extends CanonicalHit & { openalex_id?: string | null; _rank?: TitleRank | null }>(
  query: string,
  chosen: T,
  hits: T[],
): T[] {
  const q = normalizeTitle(query);
  if (!q) return [];
  const chosenKey = workKey(chosen);
  const seen = new Set<string>([chosenKey]);
  const out: T[] = [];
  for (const h of hits) {
    if (!h.title || normalizeTitle(h.title) !== q) continue;
    const key = workKey(h);
    if (seen.has(key)) continue;
    seen.add(key);
    if (authorsLookDifferent(chosen.authors, h.authors)) out.push(h);
  }
  return out;
}

/** Sort title-search hits: exact titles and accepted close variants first, then canonical order. */
export function sortTitleSearchHits<T extends CanonicalHit & { _rank?: TitleRank | null }>(query: string, hits: T[]): T[] {
  markTitleCandidates(query, hits);
  const candidates = hits.filter((h) => h._titleCandidate);
  const peerMax = Math.max(0, ...candidates.map(hitCitations));
  return [...hits].sort((a, b) => {
    const ac = a._titleCandidate ? 1 : 0;
    const bc = b._titleCandidate ? 1 : 0;
    if (ac !== bc) return bc - ac;
    if (ac && bc) return compareCanonicalTitleHits(a, b, peerMax);
    return compareTitleRanks(a._rank, b._rank);
  });
}

/** Record a DOI-less canonical work's later, DOI-bearing version by the same first author. */
export function findCitableVersion<T extends CanonicalHit>(chosen: T | null | undefined, hits: T[]): T | null {
  if (!chosen || chosen.doi || !chosen.title || !chosen._titleCandidate) return null;
  const firstFamily = (w: CanonicalHit): string => {
    const a = Array.isArray(w.authors) && w.authors.length ? w.authors[0] : "";
    const parts = normalizeTitle(String(a || "")).split(" ").filter(Boolean);
    return parts.length ? parts[parts.length - 1] : "";
  };
  const first = firstFamily(chosen);
  if (!first) return null;
  const A = authorFamilies(chosen.authors);
  const same = hits.filter((h) => {
    if (!h || h === chosen || !h.doi || !h.title || !h._titleCandidate) return false;
    if (normalizeTitle(h.title) !== normalizeTitle(String(chosen.title))) return false;
    if (firstFamily(h) !== first) return false;
    const B = authorFamilies(h.authors);
    let overlap = 0;
    for (const x of A) if (B.has(x)) overlap++;
    if (overlap * 2 < Math.min(A.size, B.size)) return false;
    const cy = hitYear(chosen);
    const hy = hitYear(h);
    if (cy === 9999 || hy === 9999 || hy < cy) return false;
    return true;
  });
  same.sort((a, b) => {
    const t = publicationTier(a.type) - publicationTier(b.type);
    if (t !== 0) return t;
    return hitCitations(b) - hitCitations(a);
  });
  return same[0] || null;
}

export function originalPublication(w: any): any {
  return {
    title: w.title || null,
    year: w.year || null,
    doi: w.doi || null,
    ...(w.openalex_id ? { openalex_id: w.openalex_id } : {}),
    venue: w.venue || null,
    cited_by_count: hitCitations(w),
  };
}

export function citableVersionNote(original: any, citable: any): string {
  const when = original?.year ? `first published in ${original.year}` : "originally published";
  return `This work was ${when} in a record without a DOI. The citable result is the ${citable.year || "later"} version by the same authors, DOI ${citable.doi}.`;
}

/**
 * A collision is harmless only when the chosen record is the earliest work,
 * a primary publication (journal article or proceedings), and has at least ten
 * times as many citations as the other same-title works combined. One order of
 * magnitude is a clear gap; closer citation counts remain ambiguous.
 */
export function isDominantTitleMatch(chosen: any, collisions: any[]): boolean {
  if (!chosen || !collisions.length) return false;
  if (publicationTier(chosen.type) !== 0) {
    const peer = Math.max(hitCitations(chosen), ...collisions.map((c: any) => hitCitations(c)), 0);
    if (!preprintIsCanonicalOriginal(chosen, peer)) return false;
  }
  if (!Array.isArray(chosen.authors) || !chosen.authors.length) return false;
  const year = hitYear(chosen);
  if (year === 9999) return false;
  const top = hitCitations(chosen);
  if (top < 100) return false;
  let otherCitations = 0;
  for (const c of collisions) {
    const y = hitYear(c);
    if (y === 9999 || y <= year) return false;
    otherCitations += Math.max(0, hitCitations(c));
  }
  return top >= 10 * Math.max(1, otherCitations);
}

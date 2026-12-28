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
}

export function compareTitles(supplied: string, official: string): TitleComparison {
  const normSupplied = normalizeTitle(supplied);
  const normOfficial = normalizeTitle(official);

  if (!normSupplied || !normOfficial) {
    return {
      match: false,
      similarity: 0,
      supplied_title: supplied,
      official_title: official,
      reason: "One or both titles are empty after normalization.",
    };
  }

  if (normSupplied === normOfficial) {
    return {
      match: true,
      similarity: 1,
      supplied_title: supplied,
      official_title: official,
      reason: "Exact normalized title match.",
    };
  }

  // Handle main-title vs main-title + subtitle (e.g. "Deep learning" vs "Deep learning: a review")
  const shorter = normSupplied.length <= normOfficial.length ? normSupplied : normOfficial;
  const longer = normSupplied.length <= normOfficial.length ? normOfficial : normSupplied;
  const shorterWords = shorter.split(" ").filter(Boolean);
  if (
    (shorterWords.length >= 2 || shorter.length >= 12) &&
    (longer.startsWith(shorter + " ") || longer === shorter)
  ) {
    const ratio = Math.min(0.95, Math.max(0.85, shorter.length / longer.length));
    return {
      match: true,
      similarity: Number(ratio.toFixed(3)),
      supplied_title: supplied,
      official_title: official,
      reason: "Title matches the main title prefix of the official title.",
    };
  }

  const allTok = tokenF1(normSupplied, normOfficial, false);
  const contentTok = tokenF1(normSupplied, normOfficial, true);
  const bg = diceBigrams(normSupplied, normOfficial);

  // Weighted blend: require both lexical token overlap and character-level similarity
  const blended = Number((0.45 * contentTok + 0.25 * allTok + 0.30 * bg).toFixed(3));
  const match = blended >= 0.68 || (contentTok >= 0.8 && bg >= 0.6);

  return {
    match,
    similarity: blended,
    supplied_title: supplied,
    official_title: official,
    reason: match
      ? "Title closely matches the official work title."
      : "Supplied title does not match the official work title.",
  };
}

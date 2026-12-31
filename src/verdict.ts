// Headline decisions shared by the remote citation tools.
export function concernNotices(work: any): any[] {
  const own = String(work?.DOI || "").toLowerCase();
  const incoming = Array.isArray(work?.["updated-by"]) ? work["updated-by"] : [];
  const self = (Array.isArray(work?.["update-to"]) ? work["update-to"] : []).filter(
    (u: any) => own && String(u?.DOI || "").toLowerCase() === own,
  );
  return [...incoming, ...self]
    .filter((u: any) => /concern/i.test(String(u?.type || "") + " " + String(u?.label || "")))
    .map((u: any) => ({ doi: u?.DOI || null, type: String(u?.type || "expression_of_concern"), label: String(u?.label || "Expression of concern") }));
}

export function retractionTitle(title: unknown): boolean {
  const t = String(title || "");
  return /^(?:\[)?(?:retracted|withdrawn)(?:\s+article)?(?:\])?[\s:.\-–—]/i.test(t) || /\[(?:retracted|withdrawn)(?:\s+article)?\]/i.test(t);
}

export function finalizeCitation(out: any): any {
  let verdict = out.verdict;
  const metadata = out.title_check
    ? (out.title_check.match ? (out.query?.doi ? "OK" : "MATCH_FOUND") : "TITLE_MISMATCH")
    : verdict;
  const metadataVerdict = verdict === "NOT_FOUND" || verdict === "NOT_FOUND_BY_DOI" || verdict === "NO_STRONG_MATCH" || verdict === "CHECK"
    ? verdict
    : metadata;

  const doi = String(out.query?.doi || out.best_match?.doi || "").toLowerCase();
  const cr = out.sources?.crossref;
  const oa = out.sources?.openalex;
  const same = (x: any) => Boolean(doi && x?.doi && String(x.doi).toLowerCase() === doi);
  const crMatch = [cr, ...(cr?.top_matches || [])].filter(Boolean).filter(same);
  const oaMatch = [oa, ...(oa?.top_matches || [])].filter(Boolean).filter(same);

  const identified = verdict !== "NOT_FOUND" && verdict !== "NOT_FOUND_BY_DOI" && verdict !== "NO_STRONG_MATCH" && verdict !== "CHECK";
  const records = identified ? [...crMatch, ...oaMatch, ...(out.best_match ? [out.best_match] : [])] : [];
  const retracted = verdict === "RETRACTED" || records.some((r: any) => r.retracted || r.is_retracted || retractionTitle(r.title));
  const concerns = records.flatMap((r: any) => r.expression_of_concern || []);

  if (retracted) {
    verdict = "RETRACTED";
    const note = "RETRACTED. Do not cite this paper as supporting evidence.";
    if (!String(out.warning || "").startsWith("RETRACTED.")) out.warning = out.warning ? note + " " + out.warning : note;
    if (out.title_check && !out.title_check.match && !out.title_mismatch) out.title_mismatch = true;
  } else if (concerns.length && (verdict === "OK" || verdict === "MATCH_FOUND")) {
    verdict = "EXPRESSION_OF_CONCERN";
    out.warning = "An expression of concern has been published for this paper. Read the notice before citing it.";
  }

  const errors = [cr, oa].filter((s: any) => s && (s.error || s.rate_limited));
  const positive = verdict === "OK" || verdict === "MATCH_FOUND";
  // Either scholarly source independently records retractions, so a successful fallback remains usable.
  // When one source fails, the result is marked single-source and is not cached.
  const safeToCite = positive && !retracted && !concerns.length && !out.title_mismatch && (!out.title_collision || out.title_collision_resolved === true);
  out.integrityCrossCheck = errors.length ? "single-source" : "complete";

  const rest = { ...out };
  delete rest.verdict;
  return { verdict, safeToCite, metadataVerdict, ...rest };
}

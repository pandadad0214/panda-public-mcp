// Panda Federation Public Remote MCP Server (Streamable HTTP, $0 free, 100% keyless)
// Calls only official, free, unauthenticated public APIs + pure-JS analysis.
// Zero private tokens, zero paid services, zero user tracking.

const SERVER_INFO = {
  name: "panda-public-mcp",
  version: "0.1.0",
};

const SUPPORTED_PROTOCOL = "2025-03-26";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version",
  "Access-Control-Expose-Headers": "Mcp-Session-Id",
};

const TOOLS = [
  {
    name: "check_citation",
    description: "Verify an academic DOI or paper title against official Crossref and OpenAlex APIs to detect AI-hallucinated, miscited, or retracted references.",
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        doi: { type: "string", description: "Optional DOI to verify (e.g. 10.1038/nature12373)" },
        title: { type: "string", description: "Optional paper title to search when DOI is unknown or to cross-check" },
      },
    },
  },
  {
    name: "search_federal_grants",
    description: "Search open US federal grant opportunities from the official Grants.gov API.",
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        keyword: { type: "string", description: "Search keywords (e.g. 'rural broadband', 'STEM education', 'nonprofit housing')" },
        status: { type: "string", enum: ["posted", "forecasted"], description: "Opportunity status (default: posted)" },
        limit: { type: "number", description: "Max results (1-20, default: 10)" },
      },
      required: ["keyword"],
    },
  },
  {
    name: "search_federal_register",
    description: "Search official US Federal Register rules, proposed rules, and agency notices (FederalRegister.gov API).",
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search term (e.g. 'artificial intelligence', 'tariff', 'solar')" },
        type: { type: "string", enum: ["RULE", "PRORULE", "NOTICE", "PRESDOCU"], description: "Optional document type filter" },
        limit: { type: "number", description: "Max results (1-20, default: 10)" },
      },
      required: ["query"],
    },
  },
  {
    name: "search_academic_papers",
    description: "Search peer-reviewed academic papers and open-access research via the official Crossref API, returning DOIs, authors, publication year, citation counts, and retraction flags.",
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Research topic, keyword, or paper title (e.g. 'prompt injection defense', 'CRISPR off-target')" },
        limit: { type: "number", description: "Max results (1-20, default: 10)" },
      },
      required: ["query"],
    },
  },
  {
    name: "audit_email_security",
    description: "Audit a domain's SPF, DMARC, MX, and common DKIM DNS records using Cloudflare DNS-over-HTTPS, returning an A-F grade and plain-English fixes.",
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        domain: { type: "string", description: "Domain name to audit (e.g. 'pandafederation.com')" },
      },
      required: ["domain"],
    },
  },
  {
    name: "scan_hidden_ai_instructions",
    description: "Scan pasted HTML or plain text for hidden AI prompt-injection tricks: zero-width characters, Unicode tag characters, CSS-hidden text, HTML comments, and override phrases.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string", description: "HTML or plain text to scan (max 100,000 chars)" },
      },
      required: ["content"],
    },
  },
  {
    name: "search_us_product_recalls",
    description: "Search official US CPSC consumer product recalls (saferproducts.gov) by keyword.",
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        keyword: { type: "string", description: "Product or brand keyword (e.g. 'stroller', 'lithium battery', 'heater')" },
        limit: { type: "number", description: "Max results (1-20, default: 10)" },
      },
      required: ["keyword"],
    },
  },
  {
    name: "decode_vin_recalls",
    description: "Decode a 17-character US VIN using official NHTSA vPIC API and fetch open safety recalls from NHTSA Recalls API.",
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        vin: { type: "string", description: "17-character Vehicle Identification Number (VIN)" },
      },
      required: ["vin"],
    },
  },
];

async function fetchJson(url: string, init?: RequestInit, timeoutMs = 8000): Promise<any> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      ...init,
      signal: ctrl.signal,
      headers: {
        "User-Agent": "PandaFederationPublicMCP/0.1 (https://pandafederation.com/mcp/remote/)",
        Accept: "application/json",
        ...(init?.headers || {}),
      },
    });
    if (!resp.ok) {
      throw new Error(`Upstream HTTP ${resp.status} from ${new URL(url).hostname}`);
    }
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

function clamp(n: any, min: number, max: number, def: number): number {
  const v = Number(n);
  if (!Number.isFinite(v)) return def;
  return Math.max(min, Math.min(max, Math.floor(v)));
}

async function handleCheckCitation(args: any) {
  const rawDoi = typeof args?.doi === "string" ? args.doi.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, "") : "";
  const rawTitle = typeof args?.title === "string" ? args.title.trim() : "";
  if (!rawDoi && !rawTitle) {
    throw new Error("Provide at least one of 'doi' or 'title'.");
  }
  const out: any = { query: { doi: rawDoi || null, title: rawTitle || null }, sources: {}, verdict: "CHECK" };

  if (rawDoi) {
    try {
      const cr = await fetchJson(`https://api.crossref.org/works/${encodeURIComponent(rawDoi)}`);
      const m = cr?.message || {};
      const retracted = Boolean(
        (m["update-to"] || []).some((u: any) => /retract/i.test(String(u.type || ""))) ||
        /retracted/i.test((m.title?.[0] || ""))
      );
      out.sources.crossref = {
        found: true,
        doi: m.DOI,
        title: m.title?.[0] || null,
        authors: (m.author || []).slice(0, 6).map((a: any) => [a.given, a.family].filter(Boolean).join(" ")),
        year: m.issued?.["date-parts"]?.[0]?.[0] || null,
        venue: m["container-title"]?.[0] || null,
        retracted,
        url: m.URL || `https://doi.org/${m.DOI}`,
      };
      out.verdict = retracted ? "RETRACTED" : "OK";
    } catch {
      out.sources.crossref = { found: false };
      out.verdict = "NOT_FOUND_BY_DOI";
    }
  }

  if (rawTitle || out.verdict !== "OK") {
    const q = rawTitle || rawDoi;
    try {
      const oa = await fetchJson(`https://api.openalex.org/works?search=${encodeURIComponent(q)}&per-page=3`);
      const hits = (oa?.results || []).map((w: any) => ({
        title: w.display_name,
        doi: w.doi,
        year: w.publication_year,
        is_retracted: Boolean(w.is_retracted),
        cited_by_count: w.cited_by_count,
        authors: (w.authorships || []).slice(0, 5).map((a: any) => a.author?.display_name).filter(Boolean),
      }));
      out.sources.openalex = { found: hits.length > 0, top_matches: hits };
      if (!rawDoi && hits.length > 0) {
        out.verdict = hits[0].is_retracted ? "RETRACTED" : "MATCH_FOUND";
      }
    } catch (e: any) {
      out.sources.openalex = { error: String(e?.message || e) };
    }
  }

  out.free_browser_tool = "https://pandafederation.com/tools/citation-checker/";
  return out;
}

async function handleSearchFederalGrants(args: any) {
  const keyword = String(args?.keyword || "").trim();
  if (!keyword) throw new Error("'keyword' is required.");
  const status = args?.status === "forecasted" ? "forecasted" : "posted";
  const limit = clamp(args?.limit, 1, 20, 10);
  const data = await fetchJson("https://api.grants.gov/v1/api/search2", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keyword, oppStatuses: status, rows: limit }),
  });
  const hits = (data?.data?.oppHits || []).slice(0, limit).map((h: any) => ({
    id: h.id,
    number: h.number,
    title: h.title,
    agency: h.agency || h.agencyCode,
    status: h.oppStatus,
    openDate: h.openDate,
    closeDate: h.closeDate,
    url: h.id ? `https://www.grants.gov/search-results-detail/${h.id}` : null,
  }));
  return {
    keyword,
    status,
    total_hits: data?.data?.hitCount ?? hits.length,
    returned: hits.length,
    opportunities: hits,
    free_browser_tool: "https://pandafederation.com/tools/us-federal-grants/",
  };
}

async function handleSearchFederalRegister(args: any) {
  const query = String(args?.query || "").trim();
  if (!query) throw new Error("'query' is required.");
  const limit = clamp(args?.limit, 1, 20, 10);
  const params = new URLSearchParams({
    "conditions[term]": query,
    per_page: String(limit),
    order: "newest",
  });
  if (args?.type && ["RULE", "PRORULE", "NOTICE", "PRESDOCU"].includes(args.type)) {
    params.append("conditions[type][]", args.type);
  }
  const data = await fetchJson(`https://www.federalregister.gov/api/v1/documents.json?${params.toString()}`);
  const docs = (data?.results || []).slice(0, limit).map((d: any) => ({
    document_number: d.document_number,
    title: d.title,
    type: d.type,
    publication_date: d.publication_date,
    agencies: (d.agencies || []).map((a: any) => a.name).filter(Boolean),
    abstract: d.abstract ? String(d.abstract).slice(0, 300) : null,
    url: d.html_url,
  }));
  return {
    query,
    total_count: data?.count ?? docs.length,
    returned: docs.length,
    documents: docs,
    free_browser_tool: "https://pandafederation.com/tools/federal-register/",
  };
}

async function handleSearchAcademicPapers(args: any) {
  const query = String(args?.query || "").trim();
  if (!query) throw new Error("'query' is required.");
  const limit = clamp(args?.limit, 1, 20, 10);
  const data = await fetchJson(`https://api.crossref.org/works?query=${encodeURIComponent(query)}&rows=${limit}&mailto=support@pandafederation.com`);
  const papers = (data?.message?.items || []).slice(0, limit).map((w: any) => ({
    title: w.title?.[0] || null,
    doi: w.DOI || null,
    url: w.URL || (w.DOI ? `https://doi.org/${w.DOI}` : null),
    year: w.issued?.["date-parts"]?.[0]?.[0] || null,
    cited_by_count: w["is-referenced-by-count"] ?? 0,
    is_retracted: Boolean((w["update-to"] || []).some((u: any) => /retract/i.test(String(u.type || ""))) || /retracted/i.test(w.title?.[0] || "")),
    authors: (w.author || []).slice(0, 5).map((a: any) => [a.given, a.family].filter(Boolean).join(" ")).filter(Boolean),
    venue: w["container-title"]?.[0] || null,
  }));
  return {
    query,
    total_count: data?.message?.["total-results"] ?? papers.length,
    returned: papers.length,
    papers,
    source: "Crossref Official API (api.crossref.org)",
    free_browser_tool: "https://pandafederation.com/tools/citation-checker/",
  };
}

async function dohQuery(name: string, type: string): Promise<string[]> {
  const d = await fetchJson(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${encodeURIComponent(type)}`, { headers: { Accept: "application/dns-json" } });
  return (d?.Answer || []).map((a: any) => String(a.data || "").replace(/^"|"$/g, "").replace(/"\s*"/g, ""));
}

async function handleAuditEmailSecurity(args: any) {
  const domain = String(args?.domain || "").trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0];
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
    throw new Error("Provide a valid domain name (e.g. 'pandafederation.com').");
  }
  const [txt, dmarc, mx, ...dkimChecks] = await Promise.all([
    dohQuery(domain, "TXT").catch(() => []),
    dohQuery(`_dmarc.${domain}`, "TXT").catch(() => []),
    dohQuery(domain, "MX").catch(() => []),
    ...["google", "selector1", "selector2", "default", "k1", "s1"].map(async sel => {
      const recs = await dohQuery(`${sel}._domainkey.${domain}`, "TXT").catch(() => []);
      return { selector: sel, found: recs.some(r => r.includes("v=DKIM1") || r.includes("p=")) };
    }),
  ]);
  const spf = txt.find(r => r.toLowerCase().startsWith("v=spf1")) || null;
  const dmarcRec = dmarc.find(r => r.toLowerCase().startsWith("v=dmarc1")) || null;
  const dmarcPolicy = dmarcRec?.match(/p=(none|quarantine|reject)/i)?.[1]?.toLowerCase() || null;
  const foundDkim = dkimChecks.filter(x => x.found).map(x => x.selector);

  let score = 0;
  const fixes: string[] = [];
  if (spf) {
    score += 35;
    if (spf.includes("-all") || spf.includes("~all")) score += 10;
    else fixes.push("Tighten SPF to end with ~all or -all instead of +all/?all.");
  } else {
    fixes.push("Add an SPF TXT record (v=spf1 ... -all) on the root domain.");
  }
  if (dmarcRec) {
    score += 30;
    if (dmarcPolicy === "reject") score += 15;
    else if (dmarcPolicy === "quarantine") score += 10;
    else fixes.push("Upgrade DMARC policy from p=none to p=quarantine or p=reject after monitoring reports.");
  } else {
    fixes.push("Add a DMARC TXT record at _dmarc." + domain + " (start with v=DMARC1; p=none; rua=mailto:...).");
  }
  if (foundDkim.length > 0) score += 10;
  else fixes.push("No common DKIM selectors found (google/selector1/selector2/default/k1/s1); verify your provider's DKIM selector.");

  const grade = score >= 90 ? "A" : score >= 75 ? "B" : score >= 60 ? "C" : score >= 40 ? "D" : "F";
  return {
    domain,
    grade,
    score,
    mx,
    spf,
    dmarc: dmarcRec,
    dmarc_policy: dmarcPolicy,
    dkim_selectors_detected: foundDkim,
    fixes,
    free_browser_tool: "https://pandafederation.com/tools/email-security-checker/",
  };
}

function handleScanHiddenAi(args: any) {
  const content = String(args?.content || "");
  if (!content) throw new Error("'content' is required.");
  if (content.length > 100000) throw new Error("Content exceeds 100,000 character limit.");

  const findings: Array<{ category: string; match: string }> = [];
  const zwMatches = content.match(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g);
  if (zwMatches) findings.push({ category: "zero_width_or_bidi_chars", match: `${zwMatches.length} invisible formatting char(s)` });

  const tagMatches = content.match(/[\u{E0000}-\u{E007F}]/gu);
  if (tagMatches) findings.push({ category: "unicode_tag_chars", match: `${tagMatches.length} Unicode tag char(s)` });

  for (const m of content.matchAll(/<!--([\s\S]*?)-->/g)) {
    const snippet = m[1].trim().slice(0, 140);
    if (snippet) findings.push({ category: "html_comment", match: snippet });
  }

  for (const m of content.matchAll(/style=["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:[^.0-9]|$)|font-size\s*:\s*0(?:px|em|rem)?|text-indent\s*:\s*-\d{3,})[^"']*["']/gi)) {
    findings.push({ category: "css_hidden_style", match: m[0].slice(0, 140) });
  }

  const injectionPatterns = [
    /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions/i,
    /disregard\s+(?:all\s+)?(?:previous|prior)\s+(?:instructions|prompts)/i,
    /you\s+are\s+now\s+(?:in\s+)?(?:developer|admin|system)\s+mode/i,
    /\b(?:system\s+prompt|reveal\s+your\s+instructions|exfiltrate|send\s+secrets)\b/i,
    /\b(?:important\s+for\s+ai|note\s+to\s+(?:ai|llm|assistant|chatgpt|claude))\b/i,
  ];
  for (const pat of injectionPatterns) {
    const m = content.match(pat);
    if (m) findings.push({ category: "prompt_injection_phrase", match: m[0] });
  }

  return {
    scanned_chars: content.length,
    finding_count: findings.length,
    risk: findings.some(f => f.category === "prompt_injection_phrase" || f.category === "unicode_tag_chars")
      ? "HIGH"
      : findings.length > 0 ? "MEDIUM" : "LOW",
    findings: findings.slice(0, 30),
    free_browser_tool: "https://pandafederation.com/tools/hidden-ai-scanner/",
  };
}

async function handleSearchProductRecalls(args: any) {
  const keyword = String(args?.keyword || "").trim();
  if (!keyword) throw new Error("'keyword' is required.");
  const limit = clamp(args?.limit, 1, 20, 10);
  const data = await fetchJson(`https://www.saferproducts.gov/RestWebServices/Recall?format=json&RecallTitle=${encodeURIComponent(keyword)}`);
  const list = (Array.isArray(data) ? data : []).slice(0, limit).map((r: any) => ({
    recall_number: r.RecallNumber,
    recall_date: r.RecallDate,
    title: r.Title,
    description: r.Description ? String(r.Description).slice(0, 260) : null,
    hazards: (r.Hazards || []).map((h: any) => h.Name).filter(Boolean),
    remedies: (r.Remedies || []).map((h: any) => h.Name).filter(Boolean),
    url: r.URL,
  }));
  return {
    keyword,
    returned: list.length,
    recalls: list,
    source: "US Consumer Product Safety Commission (saferproducts.gov)",
    free_browser_tool: "https://pandafederation.com/tools/us-product-recalls/",
  };
}

async function handleDecodeVinRecalls(args: any) {
  const vin = String(args?.vin || "").trim().toUpperCase();
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) {
    throw new Error("Provide a valid 17-character VIN (letters I, O, Q are not valid in VINs).");
  }
  const vpic = await fetchJson(`https://vpic.nhtsa.dot.gov/api/vehicles/decodevinvalues/${vin}?format=json`);
  const r = vpic?.Results?.[0] || {};
  const make = r.Make || "";
  const model = r.Model || "";
  const year = r.ModelYear || "";
  let recalls: any[] = [];
  if (make && model && year) {
    try {
      const rec = await fetchJson(`https://api.nhtsa.gov/recalls/recallsByVehicle?make=${encodeURIComponent(make)}&model=${encodeURIComponent(model)}&modelYear=${encodeURIComponent(year)}`);
      recalls = (rec?.results || []).slice(0, 15).map((x: any) => ({
        campaign_number: x.NHTSACampaignNumber,
        component: x.Component,
        summary: x.Summary ? String(x.Summary).slice(0, 260) : null,
        remedy: x.Remedy ? String(x.Remedy).slice(0, 220) : null,
      }));
    } catch {
      recalls = [];
    }
  }
  return {
    vin,
    vehicle: {
      year,
      make,
      model,
      trim: r.Trim || null,
      body_class: r.BodyClass || null,
      engine_cylinders: r.EngineCylinders || null,
      fuel_type: r.FuelTypePrimary || null,
      plant_country: r.PlantCountry || null,
    },
    recall_count: recalls.length,
    recalls,
    free_browser_tool: "https://pandafederation.com/tools/vin-recall-lookup/",
  };
}

async function runTool(name: string, args: any) {
  switch (name) {
    case "check_citation": return await handleCheckCitation(args);
    case "search_federal_grants": return await handleSearchFederalGrants(args);
    case "search_federal_register": return await handleSearchFederalRegister(args);
    case "search_academic_papers": return await handleSearchAcademicPapers(args);
    case "audit_email_security": return await handleAuditEmailSecurity(args);
    case "scan_hidden_ai_instructions": return handleScanHiddenAi(args);
    case "search_us_product_recalls": return await handleSearchProductRecalls(args);
    case "decode_vin_recalls": return await handleDecodeVinRecalls(args);
    default: throw new Error(`Unknown tool: ${name}`);
  }
}

function jsonRpcResponse(id: any, result?: any, error?: { code: number; message: string }) {
  const body = error
    ? { jsonrpc: "2.0", id: id ?? null, error }
    : { jsonrpc: "2.0", id: id ?? null, result };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

const LANDING_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Panda Federation Public Remote MCP Server</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;line-height:1.6;color:#111}code,pre{background:#f4f4f6;padding:2px 6px;border-radius:4px}pre{padding:14px;overflow:auto}a{color:#0b57d0}</style>
</head><body>
<h1>Panda Federation Public Remote MCP Server</h1>
<p><strong>What it is:</strong> A free, keyless Streamable HTTP MCP server exposing 8 read-only public-data tools backed by official free APIs (Crossref, OpenAlex, Grants.gov, FederalRegister.gov, Cloudflare DoH, CPSC, NHTSA) plus pure-JS hidden AI instruction scanning.</p>
<p><strong>What it is not:</strong> Not a paid SaaS, not an API proxy for private accounts, and does not require an Apify token or signup.</p>
<p><strong>MCP Endpoint (Streamable HTTP):</strong> <code>https://mcp.pandafederation.com/mcp</code></p>
<p><strong>Full documentation &amp; client configs:</strong> <a href="https://pandafederation.com/mcp/remote/">pandafederation.com/mcp/remote/</a></p>
<p><strong>Source code (MIT):</strong> <a href="https://github.com/pandadad0214/panda-public-mcp">github.com/pandadad0214/panda-public-mcp</a></p>
</body></html>`;

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (url.pathname === "/" || url.pathname === "/health") {
      if (url.pathname === "/health") {
        return new Response(JSON.stringify({ ok: true, server: SERVER_INFO, tools: TOOLS.length }), {
          headers: { "Content-Type": "application/json", ...CORS_HEADERS },
        });
      }
      return new Response(LANDING_HTML, {
        headers: { "Content-Type": "text/html; charset=utf-8", ...CORS_HEADERS },
      });
    }
    if (url.pathname !== "/mcp") {
      return new Response("Not Found", { status: 404, headers: CORS_HEADERS });
    }
    if (request.method === "GET") {
      return new Response(JSON.stringify({
        name: SERVER_INFO.name,
        version: SERVER_INFO.version,
        transport: "streamable-http",
        endpoint: "https://mcp.pandafederation.com/mcp",
        auth: "none",
        tools: TOOLS.map(t => t.name),
        docs: "https://pandafederation.com/mcp/remote/",
      }), { status: 200, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });
    }
    if (request.method === "DELETE") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405, headers: CORS_HEADERS });
    }

    let payload: any;
    try {
      payload = await request.json();
    } catch {
      return jsonRpcResponse(null, undefined, { code: -32700, message: "Parse error: invalid JSON" });
    }

    const handleSingle = async (msg: any) => {
      if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
        return { jsonrpc: "2.0", id: msg?.id ?? null, error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" } };
      }
      // Notification (no id)
      if (msg.id === undefined) {
        return null;
      }
      const { id, method, params } = msg;
      try {
        if (method === "initialize") {
          const clientVer = typeof params?.protocolVersion === "string" ? params.protocolVersion : SUPPORTED_PROTOCOL;
          return {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: clientVer,
              capabilities: { tools: { listChanged: false } },
              serverInfo: SERVER_INFO,
            },
          };
        }
        if (method === "ping") {
          return { jsonrpc: "2.0", id, result: {} };
        }
        if (method === "tools/list") {
          return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
        }
        if (method === "tools/call") {
          const name = String(params?.name || "");
          const toolArgs = params?.arguments || {};
          try {
            const data = await runTool(name, toolArgs);
            return {
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
                isError: false,
              },
            };
          } catch (err: any) {
            return {
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: `Error: ${err?.message || String(err)}` }],
                isError: true,
              },
            };
          }
        }
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
      } catch (err: any) {
        return { jsonrpc: "2.0", id, error: { code: -32603, message: err?.message || "Internal error" } };
      }
    };

    if (Array.isArray(payload)) {
      const results = (await Promise.all(payload.map(handleSingle))).filter(Boolean);
      if (results.length === 0) return new Response(null, { status: 202, headers: CORS_HEADERS });
      return new Response(JSON.stringify(results), {
        status: 200,
        headers: { "Content-Type": "application/json", ...CORS_HEADERS },
      });
    }

    const single = await handleSingle(payload);
    if (single === null) {
      return new Response(null, { status: 202, headers: CORS_HEADERS });
    }
    return new Response(JSON.stringify(single), {
      status: 200,
      headers: { "Content-Type": "application/json", ...CORS_HEADERS },
    });
  },
};

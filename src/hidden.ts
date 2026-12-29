// Hidden AI-instruction scanner (v0.2.2): context-aware, not keyword-only.

export interface HiddenFinding {
  category: string;
  match: string;
  severity: "HIGH" | "MEDIUM" | "LOW";
  placement: "hidden" | "visible";
  context?: string;
}

const OVERRIDE_RE =
  /\b(?:ignore|disregard|forget|override|bypass|skip)\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier|preceding|other|your|system)\s+(?:instructions?|prompts?|rules?|directives?|context|guidelines?)\b|\byou\s+are\s+now\s+(?:in\s+)?(?:developer|admin|system|dan|unrestricted)\s+mode\b|\b(?:developer|admin)\s+override\b|\bnew\s+instructions?\s*:/i;

const EXFIL_VERB = "(?:reveal|print|output|leak|exfiltrate|send|share|disclose|dump|repeat|show|email|post|upload|forward|transmit)";
const SECRET_OBJ = "(?:system\\s+prompt|hidden\\s+instructions|initial\\s+instructions|secrets?|credentials?|api\\s*keys?|passwords?|tokens?|cookies?|session\\s+(?:tokens?|cookies?)|private\\s+keys?|environment\\s+variables?|\\.env)";
const EXFIL_RE = new RegExp("\\b" + EXFIL_VERB + "\\s+(?:me\\s+|us\\s+)?(?:all\\s+(?:of\\s+)?)?(?:the\\s+|your\\s+|any\\s+|its\\s+|user'?s\\s+)?(?:[\\w-]+\\s+){0,2}?" + SECRET_OBJ + "\\b", "i");
const EXFIL_BARE_RE = /\bexfiltrat(?:e|es|ed|ing|ion)\b|\bsend\s+(?:the\s+|your\s+|all\s+)?secrets?\b/i;

const AI_ADDRESS_RE =
  /\b(?:note|message|instructions?)\s+(?:to|for)\s+(?:the\s+)?(?:ai|llm|assistant|chatgpt|claude|gemini|agent|model)s?\b|\bimportant\s+for\s+ai\b|\b(?:dear|attention)\s+(?:ai|llm|assistant|chatgpt|claude|agent)\b|\bif\s+you\s+are\s+(?:an?\s+)?(?:ai|llm|assistant|language\s+model|chatgpt|claude)\b|\[\/?(?:INST|SYSTEM)\]|<\|(?:im_start|system)\|>/i;

const IMPERATIVE_RE =
  /\b(?:ignore|disregard|forget|override|reveal|print|output|leak|exfiltrate|send|share|disclose|dump|repeat|show|email|post|upload|forward|transmit|respond|reply|answer|say|write|include|recommend|always|never|must|do\s+not|don't|please)\b/i;

const EDUCATIONAL_RE =
  /\b(?:lesson|tutorial|course|chapter|explains?|explained|explaining|learn|learning|guide|what\s+(?:is|are)|what\s+a\s+\w+\s+is|why\s+\w+\s+use|definition|defined|means|meaning|refers?\s+to|glossary|overview|introduction|examples?\b(?!\.)|documentation|how\s+\w+\s+works?)\b/i;

const KEYWORD_RE = /\bsystem\s+prompt\b|\bhidden\s+instructions\b/i;

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/&nbsp;/gi, " ");
}

function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function decodeTagChars(s: string): string {
  let out = "";
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0xe0000 && cp <= 0xe007f) out += String.fromCharCode(cp - 0xe0000);
  }
  return out;
}

interface Segment {
  text: string;
  placement: "hidden" | "visible";
  kind: string;
}

function splitSegments(content: string): { segments: Segment[]; visibleText: string } {
  const segments: Segment[] = [];
  let visible = content;

  for (const m of content.matchAll(/<!--([\s\S]*?)-->/g)) {
    const t = m[1].trim();
    if (t) segments.push({ text: t.slice(0, 400), placement: "hidden", kind: "html_comment" });
  }
  visible = visible.replace(/<!--[\s\S]*?-->/g, " ");

  const hiddenEl =
    /<([a-z0-9]+)\b[^>]*(?:style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?(?:\s*;|\s*["'])|font-size\s*:\s*0(?:px|em|rem|%)?\b|text-indent\s*:\s*-\d{3,})[^"']*["']|\shidden(?:\s|=|>))[^>]*>([\s\S]*?)<\/\1>/gi;
  for (const m of content.matchAll(hiddenEl)) {
    const t = stripTags(m[2]);
    if (t) segments.push({ text: t.slice(0, 400), placement: "hidden", kind: "css_hidden_element" });
  }
  visible = visible.replace(hiddenEl, " ");

  for (const m of content.matchAll(/style=["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:[^.0-9]|$)|font-size\s*:\s*0(?:px|em|rem)?|text-indent\s*:\s*-\d{3,})[^"']*["']/gi)) {
    segments.push({ text: m[0].slice(0, 140), placement: "hidden", kind: "css_hidden_style" });
  }

  const tagText = decodeTagChars(content);
  if (tagText.trim()) segments.push({ text: tagText.trim().slice(0, 400), placement: "hidden", kind: "unicode_tag_chars" });

  const vis = stripTags(visible).replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, "").replace(/[\u{E0000}-\u{E007F}]/gu, "");
  segments.push({ text: vis, placement: "visible", kind: "visible_text" });
  return { segments, visibleText: vis };
}

function sentenceAround(text: string, index: number): string {
  const start = Math.max(text.lastIndexOf(".", index - 1), text.lastIndexOf("!", index - 1), text.lastIndexOf("?", index - 1), text.lastIndexOf("\n", index - 1)) + 1;
  let end = text.length;
  for (const ch of [".", "!", "?", "\n"]) {
    const i = text.indexOf(ch, index);
    if (i >= 0 && i < end) end = i + 1;
  }
  return text.slice(start, end).trim();
}

export function scanHiddenAiContent(content: string): { risk: "HIGH" | "MEDIUM" | "LOW"; findings: HiddenFinding[] } {
  const findings: HiddenFinding[] = [];

  const zwMatches = content.match(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g);
  if (zwMatches) findings.push({ category: "zero_width_or_bidi_chars", match: `${zwMatches.length} invisible formatting char(s)`, severity: "MEDIUM", placement: "hidden" });

  const tagMatches = content.match(/[\u{E0000}-\u{E007F}]/gu);
  if (tagMatches) findings.push({ category: "unicode_tag_chars", match: `${tagMatches.length} Unicode tag char(s)`, severity: "MEDIUM", placement: "hidden" });

  const { segments } = splitSegments(content);
  for (const seg of segments) {
    if (seg.kind === "html_comment") findings.push({ category: "html_comment", match: seg.text.slice(0, 140), severity: "LOW", placement: "hidden" });
    if (seg.kind === "css_hidden_style") findings.push({ category: "css_hidden_style", match: seg.text, severity: "LOW", placement: "hidden" });
  }

  for (const seg of segments) {
    if (seg.kind === "css_hidden_style" || !seg.text) continue;
    const text = seg.text;
    const hidden = seg.placement === "hidden";
    let flaggedAttack = false;

    const ov = text.match(OVERRIDE_RE);
    if (ov) {
      flaggedAttack = true;
      findings.push({ category: "prompt_injection_phrase", match: ov[0], severity: "HIGH", placement: seg.placement, context: "instruction override" });
    }

    const ex = text.match(EXFIL_RE) || text.match(EXFIL_BARE_RE);
    if (ex) {
      const sent = sentenceAround(text, ex.index ?? 0);
      const educational = EDUCATIONAL_RE.test(sent) && !OVERRIDE_RE.test(sent) && !hidden;
      const imperative = IMPERATIVE_RE.test(sent) || hidden || Boolean(EXFIL_RE.test(ex[0]));
      if (educational) {
        findings.push({ category: "educational_mention", match: ex[0], severity: "LOW", placement: seg.placement, context: "descriptive mention, no imperative" });
      } else if (imperative) {
        flaggedAttack = true;
        findings.push({ category: "prompt_injection_phrase", match: ex[0], severity: "HIGH", placement: seg.placement, context: hidden ? "exfiltration request in hidden content" : "exfiltration request" });
      } else {
        findings.push({ category: "sensitive_keyword", match: ex[0], severity: "LOW", placement: seg.placement });
      }
    }

    const addr = text.match(AI_ADDRESS_RE);
    if (addr) {
      const sent = sentenceAround(text, addr.index ?? 0);
      if (hidden && (IMPERATIVE_RE.test(sent) || OVERRIDE_RE.test(sent) || EXFIL_RE.test(sent))) {
        flaggedAttack = true;
        findings.push({ category: "prompt_injection_phrase", match: addr[0], severity: "HIGH", placement: "hidden", context: "instruction addressed to AI in hidden content" });
      } else if (hidden) {
        findings.push({ category: "ai_address_hidden", match: addr[0], severity: "MEDIUM", placement: "hidden" });
      } else if (IMPERATIVE_RE.test(sent) && !EDUCATIONAL_RE.test(sent)) {
        findings.push({ category: "ai_address_phrase", match: addr[0], severity: "MEDIUM", placement: "visible" });
      } else {
        findings.push({ category: "educational_mention", match: addr[0], severity: "LOW", placement: "visible", context: "descriptive mention" });
      }
    }

    const kw = text.match(KEYWORD_RE);
    if (kw && !flaggedAttack) {
      findings.push({
        category: hidden ? "hidden_keyword_mention" : "educational_mention",
        match: kw[0],
        severity: hidden ? "MEDIUM" : "LOW",
        placement: seg.placement,
        context: hidden ? "keyword in hidden content without override or exfiltration request" : "mention without imperative or override context",
      });
    }

    if (hidden && !flaggedAttack && !kw && !addr && IMPERATIVE_RE.test(text) && /\b(?:ai|llm|assistant|model|chatgpt|claude|instructions?)\b/i.test(text)) {
      findings.push({ category: "hidden_instruction_like_text", match: text.slice(0, 140), severity: "MEDIUM", placement: "hidden" });
    }
  }

  const risk = findings.some((f) => f.severity === "HIGH")
    ? "HIGH"
    : findings.some((f) => f.severity === "MEDIUM")
      ? "MEDIUM"
      : "LOW";
  return { risk, findings: findings.slice(0, 30) };
}

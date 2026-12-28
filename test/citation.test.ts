import test from "node:test";
import assert from "node:assert/strict";
import {
  parseRetryAfter,
  compareTitles,
  detectCrossrefRetraction,
  MAX_RETRY_AFTER_SECONDS,
} from "../src/citation.ts";

test("parseRetryAfter handles integer delta-seconds accurately (Bug 4)", () => {
  assert.deepEqual(parseRetryAfter("60"), { raw: "60", seconds: 60 });
  assert.deepEqual(parseRetryAfter(" 120 "), { raw: "120", seconds: 120 });
  assert.deepEqual(parseRetryAfter("0"), { raw: "0", seconds: 0 });
  assert.deepEqual(parseRetryAfter("9999999"), { raw: "9999999", seconds: MAX_RETRY_AFTER_SECONDS });
});

test("parseRetryAfter handles HTTP-date and invalid inputs safely (Bug 4)", () => {
  const now = Date.UTC(2026, 11, 28, 22, 0, 0);
  const future = new Date(now + 90_000).toUTCString();
  assert.deepEqual(parseRetryAfter(future, now), { raw: future, seconds: 90 });

  const past = new Date(now - 30_000).toUTCString();
  assert.deepEqual(parseRetryAfter(past, now), { raw: past, seconds: 0 });

  assert.deepEqual(parseRetryAfter(null), { raw: null, seconds: null });
  assert.deepEqual(parseRetryAfter(""), { raw: null, seconds: null });
  assert.deepEqual(parseRetryAfter("not-a-date"), { raw: "not-a-date", seconds: null });
  assert.deepEqual(parseRetryAfter("-10"), { raw: "-10", seconds: null });
  assert.deepEqual(parseRetryAfter("12.5"), { raw: "12.5", seconds: null });
});

test("compareTitles matches real titles and catches made-up titles (Bug 1)", () => {
  const exact = compareTitles("Deep learning", "Deep learning");
  assert.equal(exact.match, true);
  assert.equal(exact.similarity, 1);

  const punct = compareTitles("Attention Is All You Need!", "Attention is all you need");
  assert.equal(punct.match, true);

  const subtitle = compareTitles("Deep learning", "Deep learning: a comprehensive survey");
  assert.equal(subtitle.match, true);

  const htmlTitle = compareTitles("Nanometre-scale thermometry in a living cell", "<i>Nanometre-scale</i> thermometry in a living cell");
  assert.equal(htmlTitle.match, true);

  const fake = compareTitles("Quantum Banana Dynamics in Ancient Mars", "Deep learning");
  assert.equal(fake.match, false);
  assert.ok(fake.similarity < 0.3);

  const subtlyWrong = compareTitles("Machine learning", "Deep learning");
  assert.equal(subtlyWrong.match, false);
});

test("detectCrossrefRetraction catches updated-by retractions without retracted in title (Bug 2)", () => {
  // Exact Crossref shape for 10.1155/2021/5544375
  const work1 = {
    DOI: "10.1155/2021/5544375",
    title: ["Robotic Arm Control System Based on AI Wearable Acceleration Sensor"],
    "updated-by": [
      {
        DOI: "10.1155/2023/9782618",
        type: "retraction",
        label: "Retraction",
        source: "retraction-watch",
        updated: { "date-parts": [[2023, 7, 19]], "date-time": "2023-07-19T00:00:00Z" },
      },
      {
        DOI: "10.1155/2023/9782618",
        type: "retraction",
        label: "Retraction",
        source: "publisher",
        updated: { "date-parts": [[2023, 7, 19]], "date-time": "2023-07-19T00:00:00Z" },
      },
    ],
    relation: {
      retraction: [{ "id-type": "doi", id: "10.1155/2023/9782618", "asserted-by": "object" }],
    },
  };
  const r1 = detectCrossrefRetraction(work1);
  assert.equal(r1.retracted, true);
  assert.equal(r1.is_retraction_notice, false);
  assert.ok(r1.notices.length >= 1);
  assert.equal(r1.notices[0].doi, "10.1155/2023/9782618");
  assert.equal(r1.notices[0].date, "2023-07-19");

  // Clean paper about retractions should NOT be falsely flagged
  const metaPaper = {
    DOI: "10.1000/meta-study",
    title: ["A longitudinal analysis of retracted papers in biomedicine"],
  };
  const rMeta = detectCrossrefRetraction(metaPaper);
  assert.equal(rMeta.retracted, false);

  // Title-prefixed retracted paper
  const titlePrefixed = {
    DOI: "10.1000/prefixed",
    title: ["RETRACTED: Some Study on Widgets"],
  };
  assert.equal(detectCrossrefRetraction(titlePrefixed).retracted, true);

  // Retraction notice itself (update-to pointing to another DOI)
  const noticePaper = {
    DOI: "10.1155/2023/9782618",
    title: ["Retracted: Robotic Arm Control System"],
    "update-to": [{ DOI: "10.1155/2021/5544375", type: "retraction", label: "Retraction" }],
  };
  const rNotice = detectCrossrefRetraction(noticePaper);
  assert.equal(rNotice.retracted, true);
  assert.equal(rNotice.is_retraction_notice, true);
});

test("check_citation title-only succeeds via Crossref when OpenAlex returns 429 (Bug 3 + Bug 4)", async () => {
  const { default: worker } = await import("../src/index.ts");
  const origFetch = globalThis.fetch;
  const origCaches = (globalThis as any).caches;
  (globalThis as any).caches = {
    default: {
      match: async () => undefined,
      put: async () => {},
    },
  };
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.includes("api.openalex.org")) {
      return new Response(JSON.stringify({ error: "rate limited" }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "60" },
      });
    }
    if (url.includes("api.crossref.org/works?query.title=")) {
      return new Response(
        JSON.stringify({
          message: {
            items: [
              {
                DOI: "10.1038/nature14539",
                title: ["Deep learning"],
                author: [{ given: "Yann", family: "LeCun" }, { given: "Yoshua", family: "Bengio" }],
                issued: { "date-parts": [[2015, 5, 27]] },
                "container-title": ["Nature"],
                URL: "https://doi.org/10.1038/nature14539",
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    throw new Error("Unexpected URL: " + url);
  }) as any;

  try {
    const req = new Request("https://mcp.pandafederation.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "check_citation", arguments: { title: "Deep learning" } },
      }),
    });
    const resp = await worker.fetch(req, {}, { waitUntil() {} } as any);
    assert.equal(resp.status, 200);
    const body: any = await resp.json();
    const payload = JSON.parse(body.result.content[0].text);
    assert.equal(payload.verdict, "MATCH_FOUND");
    assert.equal(payload.best_match.doi, "10.1038/nature14539");
    assert.equal(payload.sources.openalex.rate_limited, true);
    assert.equal(payload.sources.openalex.retry_after_seconds, 60);
  } finally {
    globalThis.fetch = origFetch;
    (globalThis as any).caches = origCaches;
  }
});

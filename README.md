# Panda Federation Public Remote MCP Server

**What it is:** A **$0 free, 100% keyless** Streamable HTTP MCP server hosted at `https://mcp.pandafederation.com/mcp` exposing 8 read-only public-data and security tools backed by official free APIs (Crossref, OpenAlex, Grants.gov, FederalRegister.gov, USITC HTS, Cloudflare DNS-over-HTTPS, CPSC, NHTSA) plus pure-JS hidden AI instruction scanning.

**What it is not:** Not a paid SaaS, not an API proxy for private accounts, and requires no API key, no Apify token, and no signup. For bulk exports (Excel/CSV, 48 tools), see the full [Panda Federation MCP catalog](https://pandafederation.com/mcp.html).

- **Remote MCP Endpoint:** `https://mcp.pandafederation.com/mcp`
- **Product page & client setup:** [pandafederation.com/mcp/remote/](https://pandafederation.com/mcp/remote/)
- **Free browser companions (no signup):** [pandafederation.com/tools/](https://pandafederation.com/tools/)
- **Pricing:** 100% free (MIT license, zero signup, zero API keys)

## Tools (8)

| Tool | Source | Free Browser Companion |
| --- | --- | --- |
| `check_citation` | Crossref + OpenAlex | [Citation Checker](https://pandafederation.com/tools/citation-checker/) |
| `search_federal_grants` | Grants.gov official API | [US Federal Grants](https://pandafederation.com/tools/us-federal-grants/) |
| `search_federal_register` | FederalRegister.gov API | [Federal Register](https://pandafederation.com/tools/federal-register/) |
| `lookup_hts_tariff` | USITC HTS REST API | [US HTS Tariff Lookup](https://pandafederation.com/tools/hts-tariff-lookup/) |
| `audit_email_security` | Cloudflare DNS-over-HTTPS | [SPF/DKIM/DMARC Checker](https://pandafederation.com/tools/email-security-checker/) |
| `scan_hidden_ai_instructions` | Pure JS (zero external calls) | [Hidden AI Scanner](https://pandafederation.com/tools/hidden-ai-scanner/) |
| `search_us_product_recalls` | US CPSC official API | [US Product Recalls](https://pandafederation.com/tools/us-product-recalls/) |
| `decode_vin_recalls` | NHTSA vPIC + Recalls API | [VIN Recall Lookup](https://pandafederation.com/tools/vin-recall-lookup/) |

## Quickstart (Claude Desktop / Cursor / VS Code)

```json
{
  "mcpServers": {
    "panda-public-mcp": {
      "url": "https://mcp.pandafederation.com/mcp"
    }
  }
}
```

## Self-host on Cloudflare Workers (Free Tier)

```bash
wrangler deploy
```

## License

MIT

# Fodda MCP (`piers-fawkes/fodda-mcp`) — Agent Contract & Rules

> **Uniform Repo Contract**
> - **Owner:** `mcp-agent`
> - **Live URLs:** `https://mcp.fodda.ai` (`fodda-mcp`, Cloud Run `us-east4`, GCP project `fodda-mcp`) · `/mcp`, `/sse`, `/copilot`, `/claude`
> - **Map:** Read [`ARCHITECTURE.md`](./ARCHITECTURE.md) first before grepping; **do NOT read `CHANGELOG.md` in full** (only prepend new entries at line 1).
> - **Build / Typecheck:** `npm run build`
> - **Tests:** Targeted scripts live in `src/test_*.ts` (run with `npx tsx src/test_<name>.ts`). Never create root-level `test_*.ts` files.
> - **Deploy (manual only, never from CI):** `./deploy.sh` (only after `git status` is clean)
> - **Off-Limits / Cross-Repo:** Do NOT edit `Fodda` (API), `Fodda-website`, `Fodda-Sales`, or `metering.ts` — emit a companion brief instead. Do NOT put `$` prices, `tokens`, or `SPT` in MCP tool descriptions (**Cost Silence**).
> - **Handoff:** For multi-session work, leave a concise 1-page `HANDOFF.md` (Next Action first → Decisions → Open Loops) before clearing/compacting.

---

## Non-Negotiable MCP Rules
- **Consolidate, don't multiply:** Prefer one tool with a `view`/mode param over adding new standalone tools (context budget is tight). Only mark a param `required` at top level if *every* view needs it.
- **Cost Silence:** Never put `$` prices, `tokens`, or `via SPT` in any MCP tool description or human-visible output.
- **HMAC & Auth:** All outbound calls to `api.fodda.ai` go through `foddaRequest()` with `FODDA_MCP_SECRET` HMAC signing.
- **Zero-cost gates:** Triage/recon (`get_capabilities`) and blocked heavy-deliverable brief gates must bill **0 API calls**.
- **Public repo host for CI:** `.github/workflows/eng-brief-reusable-{reader,planner,builder}.yml` are called by all Fodda repos via `workflow_call` — keep them secret-free and generic.
- **Every change ships with:** `CHANGELOG.md` updated + real verification output stated.

## Publishing (npm & MCP Registry)
- **MCP Registry DNS auth:** The Ed25519 private key for `fodda.ai` lives at `~/.fodda-mcp-dns-key` (outside the repo). Refresh expired registry JWTs with:
  `mcp-publisher login dns --domain fodda.ai --private-key "$(cat ~/.fodda-mcp-dns-key)"`
  (Do **not** use the legacy ECDSA P-384 `fodda_mcp_registry_key.pem`, which fails against the Ed25519 DNS TXT record.)
- **Registry-only sync:** Use `./scripts/publish_registry.sh --registry` when npm is already published and only `registry.modelcontextprotocol.io` needs syncing.

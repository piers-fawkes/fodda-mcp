# ARCHITECTURE — `piers-fawkes/fodda-mcp` (Fodda MCP Server)

> Fast codebase map for agents & CI runners (~45 lines). Read this before grepping; skip full `CHANGELOG.md`.

## Runtime & Entrypoints
- **`src/index.ts`** — Express + MCP SDK server deployed to Cloud Run **`fodda-mcp`** (`mcp.fodda.ai`). Serves Streamable HTTP (`/mcp`), SSE (`/sse`), Copilot (`/copilot`), scoped Claude connector (`/claude` + OAuth discovery `/.well-known/oauth-protected-resource/claude`), and Google A2A (`/.well-known/agent.json`).
- **`tools-manifest.json`** — Canonical tool manifest (source of truth for MCP + M365 Copilot).

## Core Modules (`src/`)
- **`src/toolHandlers.ts`** — Tool schemas, handlers, `get_capabilities` (recon), `search_graph`, `consult_human_agent`, `consult_analyst`, `deep_research_topic`, `generate_comms_plan`, Turn-1 parallel `briefRefiner`, heavy-deliverable `brief_scope` gate, and `next_moves` assembly.
- **`src/foddaClient.ts`** — Outbound HTTP client to `api.fodda.ai` with `FODDA_MCP_SECRET` HMAC signing.
- **`src/sessionStore.ts` & `src/sessionTracker.ts`** — Per-session state, turn tracking, credential binding, and `next_moves` / triage gate telemetry.
- **`src/enrichment.ts` & `src/coverageRelevance.ts`** — Evidence ranking, 180-day freshness normalization, and graph relevance scoring.
- **`src/jobStore.ts` & `src/a2aHandler.ts`** — Durable Firestore async research jobs (`mcp_research_jobs`) and A2A tasks (`mcp_a2a_tasks`).
- **`src/catalogCache.ts`, `src/pricingCache.ts`, `src/queryCache.ts`** — In-memory TTL caches.
- **`src/systemPrompt.ts` & `src/toolGuide.ts`** — Host-LLM guidance and 5-section runtime tools guide.

## Verification & CI
- **Build:** `npm run build`
- **Tests:** `npx tsx src/test_<suite>.ts`
- **Reusable CI Workflows:** `.github/workflows/eng-brief-reusable-{reader,planner,builder}.yml` (public `workflow_call` host for all Fodda repos).

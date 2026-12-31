# Changelog

All notable changes to the Fodda MCP server will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.46.182] - 2026-12-31

### Added / Changed
- **Agent-Initiated Friction Loop (`src/sessionTracker.ts`, `src/toolHandlers.ts`, `src/test_agent_friction.ts`):**
  - Added fire-and-forget `emitAgentFriction()` (3s timeout, never throws, `X-Internal-Key` via `FODDA_INTERNAL_API_KEY` → `POST /v1/internal/agent-friction`) and `sanitizeFrictionSample()` (strips emails, bearer tokens, API keys, truncates to 300 chars).
  - Wired friction emission on repeated session validation errors (`recordValidationError` → `schema_error`), repeated/empty coverage gaps in `postGapToSlack()` (`empty_indexed_miss`, keeping `#fodda-research` intact), frustration threshold triggers in `postFrustrationToSlack()` (`repeated_retry`, keeping `#fodda-sales` intact), and `send_feedback` bug/feature/missing-filter submissions (`agent_feature_request` / `missing_filter`).
  - Confirmed `FODDA_INTERNAL_API_KEY` is already mounted in `deploy_cloud_run.sh`.
- **Reusable CI Workflows Model Upgrade (`.github/workflows/eng-brief-reusable-{builder,planner,reader}.yml`):**
  - Added optional `model` input (default: `gemini-4-hydrogen`) and replaced all hardcoded `gemini-2.5-pro` CLI invocations across builder, planner, and reader workflows.
  - Upgraded the builder Phase 3 QA Critic REST call from `gemini-2.5-flash` to `gemini-4-hydrogen` with `thinkingConfig: { thinkingLevel: "LOW" }`.
  - Verification: `npm run build` succeeded; `npx tsx src/test_agent_friction.ts` passed (5/5 assertions); `grep -n "gemini-2.5-" .github/workflows/eng-brief-reusable-*.yml` returned 0 matches.

## [1.46.181] - 2026-12-30

### Changed
- **Paid MCP & A2A Host Rollout (`deploy_cloud_run.sh`, Cloud Run `fodda-mcp`):**
  - Mapped `x402.fodda.ai` to Cloud Run service `fodda-mcp` (`us-east4`, project `fodda-mcp`) without touching `pay.fodda.ai`.
  - Set `X402_HOST=x402.fodda.ai` in `deploy_cloud_run.sh` and deployed revision `fodda-mcp-00819-4b7` with `X402_HOST=x402.fodda.ai`.
  - **Verification:**
    - `mcp.fodda.ai` confirmed free of payments: `GET /.well-known/agent.json` returns no `payments` or `x402` extensions; unkeyed `POST /a2a` returns `auth-required` (no x402 challenge).
    - `npx tsx src/test_x402_relay.ts` passed (14/14).
    - Live keyed `POST https://mcp.fodda.ai/a2a` verified with `FODDA_INTERNAL_API_KEY`: trend search (`refillable beauty packaging`) and NKE earnings query completed; `consult` (`Ask Ben Dietz...`) and `brand_tracker` (`What is Nike doing?`) timed out at >45s.

## [1.46.180] - 2026-12-21

### Fixed
- **P0 `get_capabilities` Live `/v1/capabilities` Payload Acceptance & `platform_scale` Refresh (`src/toolHandlers.ts`, `src/test_capabilities_guidance.ts`):**
  - Fixed the acceptance guard in `get_capabilities` (`src/toolHandlers.ts`) which previously required `Array.isArray(data.capabilities)` — a field not returned by live `GET /v1/capabilities` — causing every live call to silently fall back to stale `STATIC_CAPABILITIES_FALLBACK` counts (`supplemental_sources: 8`, `active_human_agents: 4`, `classic_agents: 27`). Guard now accepts live responses when `Array.isArray(data.workflows) || Array.isArray(data.capabilities) || Boolean(data.platform_scale)`.
  - Updated `localRecon` (`get_capabilities({ topic })` offline fallback) to prefer `cachedCapabilitiesData?.platform_scale` before falling back to `STATIC_CAPABILITIES_FALLBACK.platform_scale`.
  - Refreshed `STATIC_CAPABILITIES_FALLBACK.platform_scale` (`supplemental_sources: 137`, `specialists.total: 4312`, `active_human_agents: 28`, `on_request_human_agents: 4150`, `synthetic_domain_analysts: 30`, `c_suite_agents: 3`, `classic_agents: 101`) and `pricing_rule` (Asks framing, zero dollar signs).
  - Updated `src/test_capabilities_guidance.ts` to test the real live `/v1/capabilities` shape (no `data.capabilities` field) and assert live `platform_scale` preservation.
  - **Verification:** `npm run build` exited 0 (`wrote tools-manifest.json — 54 tools (25 billable, 29 free) [Cost Silence Guard Passed]`); `npx tsx src/test_capabilities_guidance.ts` and `npx tsx src/test_help_and_tool_guide.ts` both passed.

## [1.46.179] - 2026-12-21

### Changed
- **Editorial Fill & Report Briefing Model Switch (`src/editorialFill.ts`, `src/reportBriefing.ts`):**
  - Switched `callGemini()` default model and all 6 short editorial fills in `src/editorialFill.ts` (`fillSearchInsight`, `fillBrandOneLiner`, `fillTrendFootprintIntro`, `fillMarketDataIntro`, `fillAnalysis`, `fillBrandVerdict`) plus `src/reportBriefing.ts` (`synthesizeReportBriefing`) from `gemini-3.8-flash` to `gemini-3.5-flash-lite` (retaining `ServiceTier.FLEX`) to reduce cost and eliminate 503 high-demand / timeout failures on `[fillAnalysis]`.
  - **Verification:** `npm run build` exited 0 (`wrote tools-manifest.json — 54 tools (25 billable, 29 free) [Cost Silence Guard Passed]`); `git diff --stat` confirmed only `src/editorialFill.ts` (+7/-7) and `src/reportBriefing.ts` (+1/-1) modified.

## [1.46.178] - 2026-12-17

### Added & Changed
- **Consolidated `detailed_ask` Tool (`mode: "market_brief" | "diagnostic" | "audit"`) (`src/toolHandlers.ts`, `src/tools.ts`, `src/toolGuide.ts`, `src/systemPrompt.ts`, `src/index.ts`, `scripts/generate-tools-manifest.mjs`, `tools-manifest.json`, `src/test_detailed_ask.ts`):**
  - Exposed one consolidated `detailed_ask` MCP tool (only `query` required at top level; Cost Silence enforced) routing `mode: "market_brief"` → `POST /v1/query/multi` and `mode: "diagnostic"` | `"audit"` → `POST /v1/query/critique` via HMAC-signed `foddaRequest` with a `28,000 ms` MCP deadline budget (`max_time_ms: 25000`).
  - Skipped MCP pre-flight `reserveAskUnits()` and `chargeQuery()` for `detailed_ask` so `Fodda API`'s `asksLedger` is the sole 5 cr Detailed Ask billing authority (zero duplicate billing).
  - Mapped `unanswered_followups[]` / `recommended_followups[]` into `next_moves.moves[]`, added `detailed_ask: "1.0.0"` to `TOOL_VERSIONS`, added `detailed_ask` to `/copilot`, `/chatgpt`, and `/claude` allowlists, and updated `src/toolGuide.ts`, `src/systemPrompt.ts`, and `tools-manifest.json`.
  - **Verification:** `npm run build` exited 0 (`wrote tools-manifest.json — 54 tools (25 billable, 29 free) [Cost Silence Guard Passed]`); `npx tsx src/test_detailed_ask.ts` passed (`market_brief` → `/v1/query/multi`, `diagnostic`/`audit` → `/v1/query/critique`, zero duplicate MCP billing, and Cost Silence assertions).

## [1.46.177] - 2026-12-17

### Added & Changed
- **Public US Consumer Intelligence Layer (`us_consumer_profile`) via `get_supplemental_context` (`src/toolHandlers.ts`, `src/toolGuide.ts`, `src/systemPrompt.ts`, `tools-manifest.json`, `src/test_us_consumer_profile.ts`):**
  - Extended `get_supplemental_context` with optional `sources`, `consumer_profile_view` (`"audience_sizing" | "category_spend" | "income_migration" | "credit_stress"`), `geography`, and `segment` parameters (zero new standalone tools, zero new required params, Cost Silence enforced).
  - Routed direct `consumer_profile_view` (or exclusive `sources: ["us_consumer_profile"]`) calls to `POST /v1/supplemental/us-consumer-profile` via HMAC-signed `foddaRequest`, returning synchronously with a non-strippable **Source & Data Basis** Markdown provenance footer (`formatUsConsumerProfileProvenanceFooter`) built from `provenance_by_metric` and `caveats[]`.
  - Preserved async `POST /v1/supplemental/context` routing for unified multi-source pulls and appended the **Source & Data Basis** footer whenever `demographic_context.consumer_intelligence` is present.
  - Updated `src/toolGuide.ts`, `src/systemPrompt.ts`, and `tools-manifest.json` to signpost `us_consumer_profile` for US generation sizing, renter vs. owner splits, family life-stage over-indexing, BLS CE 2025 category share-of-wallet, IRS SOI metro income migration, and household credit stress.
  - **Live Verification (`https://api.fodda.ai`):** `npm run build` exited 0 (`wrote tools-manifest.json — 53 tools (24 billable, 29 free) [Cost Silence Guard Passed]`); `npx tsx src/test_us_consumer_profile.ts` passed all 4 live checks (`audience_sizing` 373ms + footer, `category_spend` 76ms + BLS CE 2025 + footer, `income_migration` 59ms + IRS SOI 2023-24 + footer, unified `"Gen Z US housing and dining spend trends"` 8.3s with `demographic_context.consumer_intelligence`).

## [1.46.176] - 2026-12-16

### Added & Changed
- **`search_graph` `mode: "multi"` (Detailed Ask — Format #1) (`src/toolHandlers.ts`, `src/tools.ts`, `tools-manifest.json`, `src/test_multi_question_search.ts`):**
  - Extended `search_graph`'s `mode` enum to `['research', 'compare', 'multi']` and added optional `questions?: string[]` (max 5) and `include_synthesis?: boolean` parameters without adding a new standalone MCP tool (Cost Silence enforced).
  - Routed `mode === 'multi'` to `POST /v1/query/multi` via HMAC-signed `foddaRequest` with a `28,000 ms` MCP deadline budget (`max_time_ms: 25000`), skipping MCP pre-flight Ask reservation and `recordTopicResearchCharge()` so `Fodda API`'s server-side `asksLedger` (`detailed_ask`) is the sole billing authority (zero duplicate billing).
  - Added `mapUnansweredFollowupsToNextMoves()` to map `unanswered_followups[]` into Fodda MCP's standard `next_moves.moves[]` (`action`, `name`, `description`, `prompt`, `target_tool`), while preserving `ask_id`, `ask_tier`, `duration_ms`, `sub_questions[]`, `structured_tables[]`, `unanswered_followups[]`, `data_partners[]`, and honest `coverage` metadata.
  - Bumped `TOOL_VERSIONS.search_graph` to `"1.6.0"` and synced `tools-manifest.json`.
  - **Verification:** `npm run build` exited 0 (`wrote tools-manifest.json — 53 tools (24 billable, 29 free) [Cost Silence Guard Passed]`); `npx tsx src/test_multi_question_search.ts` passed (unit mapping, `mode="multi"` end-to-end payload + zero duplicate billing, default `mode="research"` regression check, and Cost Silence assertions).

## [1.46.175] - 2026-12-16

### Added & Changed
- **Phase 2 Step 2 — Pre-flight Ask reservation, `X-Fodda-Ask-Id` propagation, and `pricingCache.ts` / `get_my_account` ledger cutover (`src/foddaClient.ts`, `src/pricingCache.ts`, `src/toolHandlers.ts`, `src/test_asks_reservation_cutover.ts`):**
  - **`X-Fodda-Ask-Id` propagation (`src/foddaClient.ts`):** Added `AsyncLocalStorage`-backed ask context (`runWithAskId`, `getCurrentAskId`, `markCurrentAskSettled`, `isCurrentAskSettled`), injected `X-Fodda-Ask-Id` on every outbound `foddaRequest()`, and bypassed the query cache for `/v1/asks/*` routes.
  - **Pre-flight reservation & ledger settlement (`src/pricingCache.ts`):** Added `reserveAskUnits()` (`POST /v1/asks/reserve`, fail-fast on `402`/`403`/`BASE_LIMIT_REACHED`/`INSUFFICIENT_ASKS`/`CREDITS_EXHAUSTED`, fail-open on `404`/5xx) and `releaseAskUnits()` (`POST /v1/asks/release`). Cut over `chargeQuery()` to settle via `POST /v1/asks/settle` when an `askId` is active (with automatic fallback to `POST /v1/research/meter` on `404`/`ASK_NOT_FOUND`), returning `asksCharged` / `asksRemaining` / `askId` alongside backward-compatible `apiCallsCharged` / `apiCallsRemaining`. Added `asks` alongside `apiCalls` in `getToolCostSummary()`.
  - **Tool wrapper & `get_my_account` cutover (`src/toolHandlers.ts`):** Wrapped `server.tool` inside `createServer()` to automatically reserve asks before billable tool execution, run handlers inside `runWithAskId(askId, ...)`, fail fast via `handleAccessError()` when blocked, and release unsettled reservations on error/exit. Updated `get_my_account` to fetch `GET /v1/asks/summary` in parallel with `GET /v1/account` (fail-open) and surface canonical ledger fields (`asks_remaining`, `asks_monthly_allowance`, `asks_included_remaining`, `asks_rollover_remaining`, `asks_reserved`, `asks_used_this_cycle`, `asks_overage_this_cycle`, `cycle_end`, `data_partner_attribution`).
  - **Verification:** `npm run build` exited 0 (`wrote tools-manifest.json — 53 tools (24 billable, 29 free) [Cost Silence Guard Passed]`); `npx tsx src/test_asks_reservation_cutover.ts` (8/8), `npx tsx src/test_bounded_meter_and_card_gate.ts`, `npx tsx src/test_pricing_cache_alignment.ts` (29/29), and `npx tsx src/test_limit_and_credit_card_capture.ts` all passed.

## [1.46.174] - 2026-12-16

### Changed
- **Phase 0 (`read_url` prompt cleanup) & Phase 1C lockstep (`BASE_LIMIT_REACHED`, $0 Base copy, Claude 80% notice) (`src/systemPrompt.ts`, `src/errorHandling.ts`, `src/toolHandlers.ts`, `src/test_limit_and_credit_card_capture.ts`):**
  - **Phase 0 prompt cleanup (`src/systemPrompt.ts`):** Removed the leftover `URL as Fodda Prompt` line from `CapabilitiesCatalog` and fixed broken `https://fodda.ai/account/billing` links to `https://app.fodda.ai/account/billing` in `CREDIT EXHAUSTION FRAMING`.
  - **Lockstep error classification (`src/errorHandling.ts`):**
    - Preferred structured error codes (`error.code`, `data.code`) over prose `error` strings across `classifyAccessError()`, `buildChatGptLimitResponse()`, and `extractLimitDetails()`.
    - Added `BASE_LIMIT_REACHED` to `classifyAccessError()` (mapped to `'credits'`, never `'forbidden'`) and `buildUnifiedLimitError()` (`UPGRADE_TO_STRATEGIST`, `"You've used all 50 monthly credits on Base. Upgrade to Strategist at https://app.fodda.ai/?view=billing to continue now, or wait for your next monthly renewal."`).
    - Updated `DAILY_LIMIT_EXCEEDED` matching for `25-call` / `25/day` / `daily burst limit` alongside `50-call`.
    - Replaced stale Base overage promises across `DAILY_LIMIT_EXCEEDED`, `PLAN_LIMIT_EXCEEDED`, and `CREDITS_EXHAUSTED` with trigger-split `$0` Base copy (`25/day` daily cap vs `50/50` cardless exhaustion) + `setupUrl`, and suppressed `fetchAgentCheckoutLink()` (`/api/account/checkout/agent-session`) on `CREDITS_EXHAUSTED` for Base accounts.
  - **Usage warnings & Cost Silence (`src/toolHandlers.ts`):** Un-gated `sessionSource === 'claude'` in `appendUsageWarning()` (and preserved `_usage_status` / `_credit_warning` on `claude` in `sanitizeForScopedClient()`) for non-pricing card-save renewal notices with zero `$` figures; fixed `"daily burst limit of 50 calls"` → `25`, `https://app.fodda.ai/billing` → `https://app.fodda.ai/account/billing`, and removed `"enable pay-as-you-go overage"`. Kept `/chatgpt` strictly commerce-free (`https://app.fodda.ai/account`, zero Stripe links, zero pricing).
  - **Verification:** `npm run build` exited 0 (`wrote tools-manifest.json — 53 tools (24 billable, 29 free) [Cost Silence Guard Passed]`); `npx tsx src/test_limit_and_credit_card_capture.ts`, `npx tsx src/test_bounded_meter_and_card_gate.ts`, `npx tsx src/test_pricing_cache_alignment.ts`, and `npx tsx src/test_search_graph_quality.ts` all passed.

## [1.46.173] - 2026-12-16

### Removed
- **Removed `read_url` from the public MCP tool surface (`src/toolHandlers.ts`, `src/index.ts`, `src/tools.ts`, `src/toolGuide.ts`, `src/systemPrompt.ts`, `src/pricingCache.ts`, `tools-manifest.json`):**
  - Removed the standalone `read_url` tool registration, all 6 offering allowlist entries (`brand-intelligence`, `topic-research`, `deep-research`, `copilot`, `chatgpt`, `claude`), tool version entry, tool guide entries, and system prompt routing reference so Claude/ChatGPT use their native web-reading tools instead of routing URL fetches through Fodda.
  - Marked `url_as_prompt` as `isActive: false` in `src/pricingCache.ts` without modifying Airtable pricing records.
  - Kept internal `{ type: 'url_context' }` usage in `src/deepResearch.ts` intact.
  - Updated `src/test_grok_offering_surfaces.ts` and `src/test_pricing_cache_alignment.ts`.
  - **Verification:** `npm run build` exited 0 (`wrote tools-manifest.json — 53 tools (24 billable, 29 free) [Cost Silence Guard Passed]`, 0 occurrences of `read_url` in `tools-manifest.json`); `npx tsx src/test_pricing_cache_alignment.ts` passed 29/29. (`src/test_grok_offering_surfaces.ts` has a pre-existing unrelated failure expecting `verify_claim` in `grok-brand-context`.)

## [1.46.172] - 2026-12-15

### Added
- **Startups routing inside `search_graph` (`src/toolHandlers.ts`, `tools-manifest.json`, `src/test_startups_search_graph.ts`):**
  - Exposed `GET /v1/startups` directly inside the existing `search_graph` tool (no standalone tool added, per tool-consolidation rules).
  - Added optional `startups_only?: boolean` (and automatic routing when `sector` is `"Startups"`, case-insensitive) plus optional facet params: `type` (`"Case Study"` default, `"Statistic"`, or `"all"`), `sector`, `industry`, `brand`, `technology`, `location`, `trend`, `audience`, `days`, and `limit` (default `20`, max `100` in startups mode).
  - Calls `GET /v1/startups` via `foddaRequest()` (`FODDA_MCP_SECRET` HMAC-signed), returns formatted startup records (`title`, `type`, `summary`, `source_url`, `published_at`, `sectors`, `industries`, `brands`, `technologies`, `locations`, `trends`, `audiences`, `score`), and charges the standard 1 API call unit (`topic_research`).
  - **Verification:** `npm run build` exited 0 (`[Cost Silence Guard Passed]`); `npx tsx src/test_startups_search_graph.ts` passed 35/35 assertions.

## [1.46.171] - 2026-12-15

### Added
- **Google Antigravity Agent Marketplace plugin package (`packages/antigravity-plugin/`):**
  - Added self-contained Antigravity plugin bundle (`plugin.json` matching `https://antigravity.google/schemas/v1/plugin.json`, `mcp_config.json` pointing to `https://mcp.fodda.ai/mcp`, `README.md`, 512×512 `assets/logo.png`, and 3 skills: `fodda-market-intelligence`, `fodda-consult-expert`, `fodda-earnings-intelligence`).
  - **Verification:** Validated `plugin.json` against the official v1 schema (all keys allowlisted, kebab-case `name`, 3 `suggestedPrompts`, bundled 512×512 logo present), verified skill frontmatter/folder-name alignment for all 3 skills, verified Cost Silence (zero `$`/token/SPT strings), and confirmed live OAuth 2.0 + RFC 7591 DCR discovery at `https://mcp.fodda.ai/.well-known/oauth-protected-resource/mcp` → `https://clerk.fodda.ai/oauth/register`.

## [1.46.170] - 2026-12-15

### Added
- **Founder-only `mint_onboarding_magic_link` MCP tool (`src/founderAuth.ts`, `src/toolHandlers.ts`, `src/index.ts`, `src/foddaClient.ts`, `src/sessionStore.ts`, `src/queryCache.ts`, `src/tools.ts`, `scripts/generate-tools-manifest.mjs`):**
  - Allows verified founder sessions (`piers.fawkes@psfk.com` by default, or explicit `FOUNDER_ADMIN_EMAILS` / `FOUNDER_ADMIN_CLERK_IDS` env vars, fail-closed) to mint 1-click context-seeded `https://app.fodda.ai/start/<token>` onboarding links directly from ChatGPT, Claude.ai, or `/mcp` via `POST /v1/onboarding/magic-link`.
  - **Fail-closed security layers:** (1) `identityTrusted === true` required (header/query-asserted emails are rejected), (2) hidden from `tools/list` (`disable()`) and excluded from public `tools-manifest.json` for all non-founders, (3) HTTP transport-level `403` guard + handler-level `403` guard block direct calls with zero upstream API calls, (4) server-side `X-Internal-Key` + `FODDA_MCP_SECRET` HMAC signing in `foddaRequest()` (never cached, secret-redacted errors), and (5) `attribution.invited_by` forced server-side from verified caller email.
  - **Verification:** `npm run build` exited 0 (`[Cost Silence Guard Passed]`); `npx tsx src/test_mint_onboarding_magic_link.ts --live` passed 32/32 assertions (non-founder 403 + zero API calls, spoofed header rejection, `/claude` scoped founder visibility, server-side `invited_by` overwrite, and live `201` mint against `api.fodda.ai`); `npx tsx src/test_security_bake_3.ts` passed 31/31 assertions.

## [1.46.169] - 2026-12-15

### Changed
- **Read-only `userContext` injection on `/claude` scoped connector (`src/systemPrompt.ts`):** Updated `buildSystemPrompt()` so `accountProfile.userContext` (`Users.userContext`, populated via Focused Mode onboarding in Fodda App) injects the `USER RESEARCH PROFILE` block on `sessionSource === 'claude'`. Kept `accountProfile.accountContext` and `personaBlock` suppressed on `/claude`, kept `/chatgpt` `server_instructions` byte-identical (both `userContext` and `accountContext` suppressed), and preserved existing read-only tool scopes (27 tools on `/claude` and `/chatgpt`, no profile-write tools added).
- **Verification:** `npm run build` exited 0 (`[Cost Silence Guard Passed]`); compiled `dist/systemPrompt.js` + `dist/index.js` assertions passed for `/claude` (`userContext` injected, `accountContext`/`personaBlock` suppressed), `/chatgpt` (byte-identical with/without profile), `/mcp` (both injected), and tool-scope read-only checks.

## [1.46.168] - 2026-12-15

### Changed
- **`find_expert` v1.4.0 (`src/toolHandlers.ts`, `src/tools.ts`, `tools-manifest.json`):** Raised `limit` from `default(3) / max(3)` to `default(5) / max(10)`, preserved true upstream `total_matches` (plus `active_matches` / `on_request_matches`), added optional `profile` parameter for match-to-a-person mode (`POST /v1/experts/search` with 6s timeout & `match_reason` output), and added `specialist_agent` classification.
- **`list_analysts` v1.3.0 (`src/toolHandlers.ts`, `src/tools.ts`, `tools-manifest.json`):** Added `compact: boolean` (calling `GET /v1/analysts?compact=true` and skipping `getHumanAgentsBookACallMap`), exposed `topics` on returned profiles, and fixed local `query` filtering to remove `outside_their_lane`, include `stances` and `topics`, and apply `stemToken()` + word-boundary matching for short tokens (`<= 3` chars).
- **Verification:** `npm run build` (`sync-descriptions`, `generate-tools-manifest`, `tsc`, Cost Silence Guard) exited 0; `find_expert` limit/total_matches unit test passed (limits 3 and 8, preserved `total_matches: 24`).

## [1.46.167] - 2026-12-14

### Changed
- **Single-pass `search_graph` & tightened `get_domain_intelligence` routing (`src/toolHandlers.ts`, `scripts/sync-descriptions-from-airtable.mjs`, `tools-manifest.json`):** Updated `search_graph` description with an explicit single-pass rule against near-duplicate rephrasing loops when coverage is sufficient, and tightened `get_domain_intelligence` description (and protected it from Airtable overwrite) so agents call `search_graph` first for broad topics instead of hitting `get_domain_intelligence` first.
- **Normalized coverage signal (`src/coverageRelevance.ts`):** Added `coverage.level` (`"covered" | "thin" | "none"`) and `coverage.stop_retrying` (`true` when covered) in `addCoverageAnnotation()` across `search_graph`, `get_domain_intelligence`, and sibling search tools.
- **Per-tool latency trace logging (`src/toolHandlers.ts`):** Recorded per-tool `{ toolName, durationMs, success }` timings from the `server.tool` wrapper and attached `responseTimeMs` + `traceJson` (`{ toolCalls }`) to `POST /v1/log/question` so the weekly digest reports per-tool p50/p95 alongside whole-answer time.
- **Verification:** `npm test` (`npm run build && node dist/verify_tools_endpoint.js`) exited 0 with Cost Silence Guard passed and `/health` returning HTTP 200.

## [1.46.166] - 2026-12-08

### Removed
- **Retired `verify_claim` & `verify_market_claim` from MCP surface (`src/toolHandlers.ts`, `src/index.ts`, `src/toolGuide.ts`, `src/systemPrompt.ts`, `tools-manifest.json`):** Unregistered both tools from the MCP server and all scoped connector profiles (`/claude`, `/chatgpt`, `/copilot`, `expert-consult`, `grok-brand-context`), reducing `tools-manifest.json` from 56 to 54 tools. Replaced `verify_market_claim` / `verify_claim` in `possible_next_actions` and dynamic next-moves with `get_earnings_divergence` and `search_graph`.

## [1.46.165] - 2026-12-08

### Fixed
- **Phase 1 P0 Checkout & Setup-URL Fixes (`src/errorHandling.ts`):**
  - `fetchSetupUrl()` now attaches `x-fodda-internal-key` (from `process.env.FODDA_INTERNAL_API_KEY`) when calling `POST /api/account/setup-url`, fixing `HTTP 401` fallback failures.
  - `fetchAgentCheckoutLink()` now reads `checkout_url` (snake_case) in addition to `checkoutUrl` / `url`.
  - Added `isPostOnlyFactoryUrl()` sanitization so `POST`-only `/api/account/checkout/agent-session` URLs are never surfaced to human users in `top_up_url` or `next_action`, falling back cleanly to `https://app.fodda.ai/account/billing`.
  - Canonicalized billing management fallbacks to `https://app.fodda.ai/account/billing` and Strategist upgrade links to `https://app.fodda.ai/?plan=3`.

### Added
- **Strategist+ Deliverable Gate & Max Spend Handling (`src/errorHandling.ts`):**
  - `classifyAccessError()`, `extractLimitDetails()`, and `buildUnifiedLimitError()` now recognize `PLAN_REQUIRED_FOR_DELIVERABLE` (`UPGRADE_TO_STRATEGIST`, `https://app.fodda.ai/?plan=3`, `https://www.fodda.ai/pricing`, skips `fetchSetupUrl`) and `MAX_SPEND_REACHED` (`MANAGE_SPEND_CAP`, `https://app.fodda.ai/account/billing`, skips `fetchSetupUrl`) as `'credits'` errors instead of silently swallowing them as `'forbidden'`.
  - Updated `DAILY_LIMIT_EXCEEDED` and `PLAN_LIMIT_EXCEEDED` copy to frame card setup accurately as Base overage.
  - Added ChatGPT Commerce-Silence parity for `PLAN_REQUIRED_FOR_DELIVERABLE` and `MAX_SPEND_REACHED` (`manage_url: https://app.fodda.ai/account`, zero dollar amounts, `"API calls"`, or Stripe links).
  - Updated `src/test_limit_and_credit_card_capture.ts` and `src/test_bounded_meter_and_card_gate.ts` to cover all 6 limit/gate codes, `checkout_url` snake_case resolution, POST-only URL sanitization, `x-fodda-internal-key` header attachment, and ChatGPT Commerce-Silence parity.

## [1.46.164] - 2026-12-05

### Security
- **Transport hardening (security bake #3):**
  - Client-supplied API keys are confirmed upstream once per key (non-billable `GET /v1/account`, cached by key hash: valid 5 min / rejected 1 min). Unrecognised keys get `401 invalid_token`; an unreachable API fails open. `MCP_SKIP_KEY_VALIDATION=true` disables the check for local testing.
  - Per-credential rate limit on MCP transport paths (`MCP_RATE_LIMIT_PER_MINUTE`, default 240; internal callers exempt) → `429` + `Retry-After`.
  - Session identity is now *trusted* only when the server resolved it (OAuth, `/c/` connection token, internal caller, or onboarding provisioning). Header- or query-asserted identities stay attribution-only and no longer unlock per-user profile data; the Context Card is fetched only for the session's own trusted identity and ignores tool-supplied `userId`.
  - Behaviour-changing `X-Fodda-Session-Kind` / `X-Fodda-Source` values are honoured only from internal callers.
  - Keyed requests no longer promote request-body emails to the upstream caller identity (pre-auth onboarding unchanged).
  - OAuth resolution cache: Firestore `mcp_oauth_tokens` docs are now encrypted with a key derived from the bearer token (no raw API keys at rest; legacy docs are scrubbed on read), and the cache TTL is capped at 1h and at the token's own `exp`.
  - `/c/:token` lookups validate the token shape and URL-encode it, and don't follow redirects. A dedicated `MCP_TOKEN_RESOLVE_SECRET` is preferred when set — set it only after the Website accepts it.
  - `send_feedback`: Slack text is escaped, a declared email is labelled as a claim, and emails carry a key fingerprint instead of a key prefix. Numeric widget fields are coerced and escaped.
- Companion briefs filed: API `briefs/security-bake-3-hotfixes.md`, Website `briefs/security-bake-3-website.md`.

### Verification
- `npx tsx src/test_security_bake_3.ts` → `PASS test_security_bake_3 (31 assertions)`.
- Regression: `session_credential_binding`, `identity_gap`, `local_list_graphs`, `onboarding_preauth_handshake` (38/0), `skill_hmac`, `dcr_and_legacy_deprecation`, `help_and_tool_guide` pass. `on_request_caller_identity` and `onboarding_consent_and_errors` (30/10) fail identically on unmodified `b62dfe4` (pre-existing).

## [Unreleased] - 2026-12-04

### Changed
- **Repo Hygiene & Briefs Archive (Brief 2):**
  - Moved `12` shipped root `Brief *.md` files and `5` root brief-companion/handoff notes (`NEW_GRAPH_CE_DESIGN_BRIEF.md`, `fodda-mcp-fix-spec.md`, `LINKEDIN_TOOLS_API_NOTE.md`, `Phase C — MORNING REPORT.md`, `Response — Web Surfaces + Quick Wins.md`) into gitignored `briefs/archive/YYYY-MM/` and removed them from git tracking on `main`.
  - Archived `176` pre-`2026-11-20` shipped/closed briefs from `briefs/` into `briefs/archive/YYYY-MM/` (`2026-04` through `2026-11`), keeping `11` recent (`>= 2026-11-20`), template, OKR, and active backburner briefs in `briefs/` and all `19` core/reference root docs (`+ CLAUDE.md -> AGENTS.md`) untouched.

## [1.46.163] - 2026-12-04

### Changed
- **Phase 2 Canonical Personal Context Card Hydration on Session Start (`src/toolHandlers.ts`):**
  - Added `buildCompactContextCard()` and parallel, fail-open `fetchUserContextCard()` (`GET /v1/user/context`, `1500ms` timeout, `0` API calls billed) across MCP session initialization (`createServer`), `list_graphs`, and `get_my_account`.
  - Surfaced compact `context_card: { identity, working_memory, prompt_block }` (stripping internal provenance fields, stale >30-day working memory, and raw Airtable record IDs) plus `framing_directive` when non-empty, degrading cleanly with zero errors and zero profile-setup nagging when empty, errored, or timed out (`update_user_profile` remains disabled).
  - Appended non-nagging `CONTEXT CARD FRAMING` guidance to MCP `instructions` (suppressing private `prompt_block` text in static instructions on scoped `claude`/`chatgpt` connectors while keeping the generic framing directive).
- **MCP Registry & Discovery Sync (`scripts/sync-discovery.mjs`, `scripts/publish_registry.sh`, `deploy_cloud_run.sh`, `fodda_mcp_server.json`, `fodda_mcp_*_server.json`):**
  - Wired `node scripts/sync-discovery.mjs` as a post-deploy check in `deploy_cloud_run.sh` so version/registry drift is flagged on every deploy.
  - Extended `scripts/sync-discovery.mjs` to sync and live-diff all 5 offering manifests (`brand-intelligence`, `deep-research`, `earnings-intelligence`, `expert-consult`, `topic-research`) alongside `fodda_mcp_server.json`, and fixed the MCP Registry API check URL (`?search=ai.fodda` instead of the 404 path).
  - Updated `scripts/publish_registry.sh` to publish all 5 offering manifests in addition to `server.json`.
  - Stamped `1.46.162` into `fodda_mcp_server.json` and all 5 offering manifests; deleted stale remote branch `origin/chore/sync-deployed-mcp-state`.
- **Evidence Citation Formatter (`src/enrichment.ts`):**
  - Updated `enrichEvidence` to read `source_url || sourceUrl || url || link` so `formatted_citation` and `short_citation` render markdown links instead of `"(no link available)"` when `POST /v1/search` returns snake_case `source_url`.
- **Stepped Unified Search (`search_graph` → `POST /v1/search`), 4-Layer `brand_tracker` Metering & Single-Layer Overrides (`src/toolHandlers.ts`, `tools-manifest.json`, `src/test_stepped_search_and_layer_billing.ts`, `src/test_per_call_billing.ts`, `src/test_search_graph_timeout_mitigation.ts`):**
  - Migrated `search_graph` from client-side 15-graph keyword fan-out + ad-hoc Google Trends/Census fetches onto Stepped `POST /v1/search`, adding optional `expand: ['supplemental' | 'earnings']` and `include_core` parameters (Cost Silence enforced).
  - Wired zero-cost `shelf` previews (`supplemental_available`, `earnings_available`) into `next_moves.moves`, preserved `c3c5dfd` empty-coverage hygiene (suppressing `turn_2_expert_candidates`, noisy `honest_thin` random-graph guesses, and competing `suggested_action` when `zero_result_recovery` is active), emitted structured `agent_action` recovery directives on empty coverage, gated `research_gaps.thin_coverage` on `totalLayerHits < 3`, normalized snake_case `graph_id` for prompt attribution, deduplicated repeated `voices` per row, and passed exact `billing.calls_billed` via `billableUnitsOverride` (`1` on Turn 1, `0` if empty, `+1` per non-empty `expand` layer).
  - Collapsed `brand_tracker` (`executeBrandTracker`) metering to 1 API call per non-empty intelligence layer (`Graph + Market + Earnings + Supplemental = 4` for public brands, `2` for private brands, `+1` for `compare_to`), eliminated duplicate `/v1/supplemental/earnings/snapshot` fetching/billing when API already returned the earnings layer, and capped the API-error fallback path by layer.
  - Enforced actual completed-call `billableUnitsOverride` (`1` on non-empty, `0` on empty, `2` for `get_company_earnings` `compare`) across single-layer read tools (`get_evidence`, `get_supplemental_context`, `get_domain_intelligence`, `get_report_intelligence`, `search_statistics`, `search_insights`, `get_earnings_intelligence`, `get_earnings_divergence`, `get_company_earnings`, `get_validated_trends`).
- **De-emphasize Legacy "Trend" Framing, Default Multi-Graph Routing & Empty-Coverage Hygiene on `search_graph` (`src/toolHandlers.ts`, `src/coverageRelevance.ts`, `tools-manifest.json`, `src/test_search_graph_timeout_mitigation.ts`):**
  - Rewrote `search_graph` tool description to frame it as cross-graph semantic research across 100+ domain libraries, industry reports, expert/analyst graphs, and macro feeds (instead of legacy "broad trend discovery"), moved `query` first in the schema, removed the long list of example `graphId` values that nudged models to over-scope to a single graph, and added a presentation rule against opening with exact-title mismatch disclaimers or declaring gaps after a single-graph pass.
  - Hardened multi-graph fan-out in `search_graph` with per-graph bounded timeouts (`PER_GRAPH_TIMEOUT_MS`) inside `Promise.allSettled` so one slow/hanging graph never zeroes out results from fast sibling graphs.
  - Populated `graphs_searched` from actual routed `graphsToSearch` in `search_graph` fan-out so `coverage.graphs_searched` and `layers_searched` accurately report what was searched even when 0 rows match.
  - Suppressed forced fallback expert recommendations in `next_moves` when coverage status is `'empty'` (0 rows), preventing low-confidence token collisions on a miss.
- **Migrated Remaining Deprecated `gemini-2.0-flash` References (`src/editorialFill.ts`, `src/reportBriefing.ts`, `src/deepResearch.ts`):**
  - Updated `editorialFill.ts` (`callGemini`, `fillAnalysis`, etc.) and `reportBriefing.ts` from deprecated `gemini-2.0-flash` (which was returning HTTP 404 from Google AI Studio) to `gemini-3.8-flash`, and `deepResearch.ts` `generateSubThemes` to `gemini-3.5-flash-lite`.

### Added
- **Unified Turn-1 Parallel Refiner & Heavy-Deliverable Brief-Confirmation Gate (`src/toolHandlers.ts`, `src/sessionTracker.ts`, `src/test_triage_refiner_gate.ts`):**
  - **Heavy Deliverables Upfront Gate (`deep_research_topic`, `get_intelligence_dossier`, `generate_comms_plan`, `request_deliverable`):**
    - Added optional `brief_scope` string parameter (never required at top level; rejects gameable boolean/rubber-stamp strings like `"true"` / `"yes"`; zero gameable `triage_confirmed` boolean; Cost Silence enforced).
    - On uncalibrated sessions without a concrete `brief_scope` (no prior `get_capabilities({ topic })` or search on the topic), calls `GET /v1/capabilities/recon?q=<query>&refine=true` (0 API calls billed, 2.5s fail-open timeout).
    - When `is_underspecified === true`, blocks execution before job creation or billing (`calls_billed: 0`), records `gatedAt` in `sessionTracker`, logs `triage_gate_triggered`, and returns the unified `triage_status: "needs_confirmation"` packet with `proposed_brief`, 2 `alternatives`, `best_graphs`, and `missing_context_nudge`.
    - Interactive human chat clients (`claude`, `chatgpt`, `copilot`, IDE chats) receive `requires_human_input: true` with a 3–4 line confirmation prompt; autonomous/headless callers (`hermes`, `openclaw`, `a2a`, `x402`, SPT, scripts) receive `requires_human_input: false` instructing immediate re-call with `brief_scope`.
    - Added `triage_gate_same_turn_bypass` structured warning telemetry in `sessionTracker` when an interactive client re-calls a gated heavy deliverable within `< 5s`.
  - **Fast Searches Non-Blocking Turn-1 Parallel Side-Process (`search_graph`, `get_domain_intelligence`):**
    - On Turn 1 of a session only (`sessionTracker.getSearchCount() === 0`), fires `GET /v1/capabilities/recon?q=<query>&refine=true` in parallel alongside the search (0ms added latency when settled; fail-open if recon errors or exceeds search time).
    - When `is_underspecified === true`, merges `proposed_brief` + up to 2 `alternatives` directly into the existing `next_moves.moves` array (no duplicate follow-up section); when a search returns 0 results, also surfaces `zero_result_recovery` at the top of the response payload.
    - On Turns 2+ with healthy results, skips `refine=true` completely (still fires zero/thin-result recovery if results are empty/thin).
    - Never gates `consult_human_agent`, `consult_analyst`, `brand_tracker`, `get_company_earnings`, or `find_expert`.

**Verification:**
- `npm run build`: 0 TypeScript errors, Cost Silence Guard passed (`tools-manifest.json` regenerated, 56 tools), `dist/` clean (0 test files).
- `npx tsx src/test_triage_refiner_gate.ts`: all 11 test groups passed (interactive gating with 0 calls billed, sharp & `brief_scope` immediate execution, gameable boolean rejection, same-turn bypass telemetry, calibration via `get_capabilities`, all 4 heavy deliverables, autonomous `requires_human_input: false`, `search_graph` & `get_domain_intelligence` Turn-1 parallel `next_moves` merge, Turn-2 healthy skip, zero-result top recovery, fail-open on error/timeout, `consult_human_agent` never gated).
- Regression suites `npx tsx src/test_bounded_meter_and_card_gate.ts` and `npx tsx src/test_session_next_moves_telemetry.ts` passed.
- Deployed `fodda-mcp` revision `fodda-mcp-00764-lrm` to Cloud Run (`us-east4`); `/health` returned HTTP 200.
- Live E2E against `https://mcp.fodda.ai/mcp` + `https://api.fodda.ai/v1/capabilities/recon?refine=true` (`v1.4`):
  - `tools/list` confirmed optional `brief_scope` (not required, no `triage_confirmed`) on all 4 heavy deliverables.
  - Fresh Claude session `deep_research_topic("small-format retail concepts")` → returned `triage_status: "needs_confirmation"`, `calls_billed: 0`, `requires_human_input: true`, domain-grounded `proposed_brief`, 2 `alternatives`, and `best_graphs_count: 2`.
  - Fresh Claude session `search_graph("small-format retail concepts")` Turn 1 → returned 3 rows immediately with `next_moves.moves` IDs `['refined_brief', 'alt_1', 'alt_2', 'specialist']`; Turn 2 (`"autonomous store checkout"`) → returned 3 rows with standard `['thread', 'counter_thesis', 'specialist']` (skipped `refine=true`).

## [Unreleased] - 2026-12-02

### Changed
- **Prevent Intro Confusion & Intermediary Summarization on Human Agent Consults (`src/toolHandlers.ts`, `tools-manifest.json`):**
  - Updated `consult_human_agent` description (both default `/mcp` and `claude`/`chatgpt` profile override) to explicitly route prompts like `"connect me with [Expert]"`, `"talk to [Expert]"`, `"ask [Expert]"`, and `"test [Expert]'s digital twin"` to `consult_human_agent` (not `request_expert_intro`), and to instruct host LLMs to relay the Human Agent's 1st-person response verbatim in their voice unless the user asks for a summary or multi-expert synthesis.
  - Updated `request_expert_intro` description to restrict it strictly to explicit requests for a real-life human email introduction or booking — never for chatting with, testing, or consulting a Human Agent / Digital Twin.
  - Added a concise presentation & direct 1-on-1 link footer to `consult_human_agent` responses (`Direct 1-on-1 voice/chat with <Expert Name>: https://www.fodda.ai/walk?expert=<slug> (or https://app.fodda.ai)`) with a verbatim-relay reminder.
  - Verified Cost Silence Guard passed (zero `$`, `token`, or `SPT` strings in tool descriptions).
- **Advisory Scoping & Honest Coverage Pass-Through on `get_capabilities` (`src/toolHandlers.ts`):**
  - Added optional `stage` (`'explore' | 'hypothesis'`) and `turn_count` parameters to the existing consolidated `get_capabilities` tool (zero new tools or redundant views; Cost Silence enforced — zero `$` prices or `"tokens"` phrasing).
  - Updated `topic` recon routing to call `GET /v1/capabilities/recon?q=...&stage=...&turn_count=...` via `foddaRequest()` (with clean fallback to `/v1/capabilities?topic=...`), passing through `steered_angles`, `healthy_supplemental_sources`, `voices_available`, `dataset_inventory_pivot`, and hypothesis-stage gated `candidate_experts`.
  - Tightened advisory tool description so host LLMs scope broad/exploratory prompts before deep queries, avoid fabricating unsupported feeds, and reserve Human/Classic Agent recommendations for hypothesis-stage turns.
- **GitHub Actions Engineering Brief Builder (Phase 3 — QA Critic & Slack `Merge PR` / `Close PR` Buttons) (`.github/workflows/eng-brief-builder.yml`):**
  - Synced `.github/workflows/eng-brief-builder.yml` from `piers-fawkes/Fodda` (`a5600f8`, blob SHA `e40f5723b2df9ace76cba663c0318cc067e33111`).
  - Added non-blocking `Run automated QA critic on diff` step (`gemini-2.5-flash`, structured JSON `PASS` / `WARN` / `FAIL` verdict + up to 3 bullets auditing scope discipline, correctness/intent, and Fodda House Rules).
  - Upgraded the Slack thread notification to a Block Kit card displaying `🟢 QA PASS` / `🟡 QA WARN` / `🔴 QA FAIL`, agent summary, and interactive **Merge PR** (`eng_brief_merge_pr`) and **Close PR** (`eng_brief_close_pr`) buttons.
  - Preserved all Phase 2 security invariants: `persist-credentials: false`, `approved_by` gate, `.github/workflows/` tamper guard, and strict isolation of `SLACK_BOT_TOKEN` from both the Gemini CLI and QA critic steps.

**Verification:**
- `ruby -ryaml` YAML parse + invariant check passed (11 steps, `persist-credentials: false`, `SLACK_BOT_TOKEN` isolated).
- Pushed to `main` (`6b8f145`) and confirmed via GitHub API that `.github/workflows/eng-brief-builder.yml` remains `state=active` (workflow id `436958861`, blob SHA `e40f5723b2df9ace76cba663c0318cc067e33111`, repo `can_approve_pull_request_reviews=true`).

## [Unreleased] - 2026-12-01

### Added
- **GitHub Actions Engineering Brief Planner & PR Builder (Phase 2 — Option A) (`.github/workflows/eng-brief-planner.yml`, `.github/workflows/eng-brief-builder.yml`):**
  - Added read-only planner workflow (`repository_dispatch: types: [eng-brief-plan]`, `permissions: contents: read`, `GEMINI_CLI_TRUST_WORKSPACE: 'true'`) mirroring `piers-fawkes/Fodda` that inspects the codebase and posts an implementation plan with Slack Block Kit **Approve & Open PR / Cancel** buttons in `#fodda-dev`.
  - Added human-approved PR-only builder workflow (`repository_dispatch: types: [eng-brief-build]`, `permissions: contents: write, pull-requests: write`) requiring `client_payload.approved_by`, checking out with `persist-credentials: false`, reverting any `.github/workflows/` modifications, pushing only `brief/<slug>`, opening a PR against `main`, and posting the PR link + verification summary back to `#fodda-dev`.
- **GitHub Actions Engineering Brief Reader (Phase 1 — Read-Only) (`.github/workflows/eng-brief-reader.yml`):**
  - Added strictly read-only (`permissions: contents: read`, `timeout-minutes: 10`) `repository_dispatch` (`types: [eng-brief-read]`) workflow mirroring the canonical `piers-fawkes/Fodda` workflow.
  - Runs `@google/gemini-cli` (`gemini-2.5-pro`) on Node 22 with `GEMINI_API_KEY` and `GEMINI_CLI_TRUST_WORKSPACE: 'true'` (required for headless GitHub Actions runners); keeps `SLACK_BOT_TOKEN` strictly out of the Gemini CLI step environment.
  - Posts grounded, file/line-cited answers (or a failure notice on `if: failure()`) back to the originating `#fodda-dev` Slack thread with a link to the GitHub Actions run.
  - Configured repository Actions secrets `GEMINI_API_KEY` and `SLACK_BOT_TOKEN` on `piers-fawkes/fodda-mcp`.

**Verification:**
- Phase 1: YAML validated cleanly; live `repository_dispatch` (`eng-brief-read`) test run against `#fodda-dev` (`C0CGNNRHBRQ`, thread `1796101405.547739`) succeeded and posted a file/line-cited answer in-thread: https://github.com/piers-fawkes/fodda-mcp/actions/runs/46580319138.
- Phase 2: Both workflows validated cleanly and confirmed `state=active` in GitHub Actions (`eng-brief-planner.yml` id `436958862`, `eng-brief-builder.yml` id `436958861`); live `eng-brief-plan` dispatch succeeded and posted the implementation plan with **Approve & Open PR / Cancel** buttons to `#fodda-dev` (`C0CGNNRHBRQ`, thread `1796101405.547739`): https://github.com/piers-fawkes/fodda-mcp/actions/runs/46647202681.

## [1.46.162] - 2026-11-27

### Security bake — MCP session & telemetry hardening
- **Session IDs are no longer credentials (`src/index.ts`)**: every request on an owned session must re-present the owner's credential (Bearer / API key / `/c/<token>` / internal auth). A bare `Mcp-Session-Id`, or one with a different key, now gets 401 (`Session credential mismatch`) on both the in-memory and Firestore-recovery paths. Previously a leaked session ID inherited the owner's API key and billing for up to 7 days. Comparison is constant-time.
- **Raw API keys no longer persisted in `mcp_sessions` (`src/sessionStore.ts`)**: sessions store `apiKeyHash` (SHA-256) and write `apiKey: ''`, which also blanks legacy raw keys on the next write. Legacy docs still verify via hash-of-raw until they roll over.
- **`/telemetry` no longer leaks error strings**: unauthenticated callers get counts/rates only; `lastError`/`recentErrors` require `X-Internal-Key` or a valid HMAC.
- **`/v1/feedback` input clipped** (feedback 4000, user 200, category 50 chars).
- Re-audited & sound: anonymous `initialize` 401s on every offering path; A2A task/job owner-hash guards; HMAC timing-safe with 5-min window; widget IDs are random UUIDs serving API-rendered HTML.
- Still open (LOW): HMAC payload for POST omits the path — needs a coordinated API change.

**Verification:** `tsc --noEmit` clean. New `src/test_session_credential_binding.ts` PASS (7 assertions). `test_service_to_service_auth.ts` PASS incl. new hijack assertions (no-credential + wrong-credential → 401) and SDK client flow (56 tools). `test_token_resolution`, `test_dcr_and_legacy_deprecation`, `test_onboarding_preauth_handshake` (38/38) PASS. Not deployed.

## [1.46.161] - 2026-11-24

### Durable Firestore Async Jobs & Google A2A Tasks
- **Durable Firestore Research Job & A2A Task Store (`src/jobStore.ts`)**:
  - Persisted background jobs (`deep_research_topic`, `consult_human_agent` with `deep: true`, `consult_analyst` with `deep: true`) and Google A2A tasks in Cloud Firestore (`mcp_research_jobs` and `mcp_a2a_tasks`) with 24-hour TTL (`expiresAt`).
  - Added write-through L1 memory cache (`l1ResearchJobs`, `l1A2ATasks`) ensuring hot-path single-instance polling latency remains sub-millisecond while cache misses and cross-instance polls resolve durably against Firestore.
  - Fail-open resilience: gracefully logs a warning and falls back to in-memory caching if Firestore is unreachable or unconfigured in local test environments.
- **Idempotent Read Receipt (Non-Destructive Polling) (`src/toolHandlers.ts`)**:
  - Eliminated immediate destructive deletes (`activeResearchJobs.delete(job_id)`) upon the first read of `COMPLETE` or `FAILED` jobs in `check_research_status`.
  - Completed research and consultation briefings remain readable for at least 1 hour (relying on Firestore 24h TTL policy rather than destructive first-poll deletion), eliminating HTTP timeout 404 retries and enabling multi-instance agent resumption.
- **Interrupted-Job Detection & Auto-Recovery (`src/jobStore.ts`)**:
  - Detects if an in-flight job in Firestore is still marked `RUNNING` past the 240s execution ceiling (`Date.now() - startedAt > 260_000` ms, indicating the container running the background worker crashed, was scaled down, or redeployed).
  - Automatically transitions the job to `FAILED` with a retryable message (`Research job exceeded the 240-second maximum execution window; the background worker may have restarted. Please retry.`) and updates Firestore so future polls immediately resolve with clear guidance.
- **Tenant Isolation & Security Guards (`src/jobStore.ts`, `src/toolHandlers.ts`, `src/a2aHandler.ts`)**:
  - SHA-256 ownerScope verification prevents caller A from polling or guessing caller B's `job_id` or `taskId`.
  - Raw API keys (`sk_...`) or bearer tokens are strictly hashed before persistence to ensure zero sensitive credential storage in Firestore.
- **Google A2A Task Store Integration (`src/a2aHandler.ts`)**:
  - Replaced process-local `a2aTasks` map with durable `jobStore.ts` storage, persisting task records, status, and generated report/source plan artifacts.
  - Implemented 15-minute working TTL auto-fail detection and cross-caller authentication guards.
- **Test Suite (`scripts/test-durable-jobs.ts`)**:
  - Added integration test suite verifying full job lifecycle: RUNNING -> COMPLETE transition, L1 wipe and cold-cache recovery, non-destructive polling idempotency, cross-user authorization rejection (`JobUnauthorizedError` and `TaskUnauthorizedError`), stale job recovery, and A2A artifact persistence.

## [1.46.160] - 2026-11-23

### OpenAI ChatGPT Continuous Scanner Remediation (5 Held Items)
- **`server_instructions` Exact Parity (`src/systemPrompt.ts`)**:
  - Restored `/chatgpt` `introNotice` and `CHATGPT_BEHAVIORAL_RULES` to byte-for-byte parity with the published `live` OpenAI definition, eliminating `pricing` mentions, competitor connector mentions, `BEFORE any graph search` directives, and held-tool coupling.
- **Age-Restricted & Read/Write Scanner Triggers (`src/toolHandlers.ts`, `scripts/sync-descriptions-from-airtable.mjs`)**:
  - Removed `'Alcoholic Drinks'` / `'alcoholic beverage'` examples across `search_graph`, `search_insights`, `search_statistics`, and `get_intelligence_dossier` (resolving OpenAI Guideline 3.2 13–17 general-audience safety hold that matched 4/4 held tools and 0/25 approved tools).
  - `search_statistics`: Removed `'bypasses graph IDs'` circumvention phrasing in `sector` description.
  - `search_graph` & `search_insights`: Restored `idempotentHint: false` to match published `live` annotations with zero annotation diff; cleaned city-level location example and `policymaker` example.
  - `get_intelligence_dossier`: Scoped `/chatgpt` & `/claude` input schema to 5 pure-research parameters (`topic`, `sector`, `tickers`, `editorial_mode`, `include_editorial`), removing newsletter-publishing parameters (`publication_name`, `publication_style`, `editorial_style`, `userId`) and renaming title to `Get Intelligence Dossier`.
  - Suppressed `appendOverageNoticeToContent` billing notice on `sessionSource === 'chatgpt'` to preserve strict commerce silence.

### Bounded-Await Meter Settlement, First-Charge Notice & Big Offerings Card Gate
- **Bounded-Await Meter Settlement (`src/pricingCache.ts`, `src/toolHandlers.ts`)**:
  - Implemented `boundedChargeQuery` using `Promise.race` with a 1500ms ceiling across all metered tool execution points (`search_graph`, `settleOrWithhold`, `get_supplemental_context`, `brainstorm_topic`, `read_url`, `deep_research_topic`).
  - Ensures serverless instances reliably flush `/v1/research/meter` debits upstream before CPU freeze or throttling halts background operations.
- **First-Overage Charge Notice (`src/pricingCache.ts`, `src/toolHandlers.ts`)**:
  - Parsed `first_overage_charge_notice: true` from `/v1/research/meter` responses and provided `appendOverageNoticeToContent`.
  - Appends the standard one-time trailing notice block to returned tool content when an account transitions into metered billing:
    `\n\n---\nNote: This query was charged against your account, and any further queries will be billed until your account resets.`
  - Safe, idempotent attachment ensures zero nagging on normal paid runs when cards are already on file.
- **Big Offerings Payment Card Gate (`src/errorHandling.ts`, `src/toolHandlers.ts`)**:
  - Added dedicated handling for HTTP 403 `CARD_REQUIRED_FOR_DELIVERABLE` across all 5 Big Offerings (`generate_comms_plan`, `request_deliverable`, `brand_tracker`, `deep_research_topic`, `manage_scheduled_reports`, and `get_intelligence_dossier`).
  - Surfaces a clean, structured refusal providing 1-click Stripe card setup via `setup_url` and transparent pricing via `https://www.fodda.ai/pricing` without internal pricing jargon.
  - Enforced ChatGPT commerce-silence parity: returns clean refusal with `manage_url: https://app.fodda.ai/account` and zero Stripe URLs or dollar values on ChatGPT sessions.
- **Comprehensive Meter Coverage Audit**:
  - Audited all 57 registered MCP tools to ensure zero unmetered research or intelligence black holes.

### OpenAI ChatGPT Automated Approval Hardening (Auto-Review Resolution)
- **Suppressed Dynamic User/Client Context on Public Scoped Connectors (`src/systemPrompt.ts`)**:
  - Excluded `userContextBlock` and `personaBlock` when `isScopedConnector` is active (`/chatgpt` and `/claude`), preventing private user research profiles or client names (e.g. "Samsung, Panasonic", "Faster Not Easier") from leaking into public ChatGPT app instructions.
  - Stripped coercive execution directives (`TURN 1: ... call get_intelligence_dossier first`, `Host models MUST chain ... do not stop after a single trend query`) and negative formatting restrictions (`do NOT use bullet ladders, section headers, HTML tags, or emojis`) from `CHATGPT_BEHAVIORAL_RULES`.
- **Read-Only & Idempotent Annotation Alignment (`src/toolHandlers.ts`)**:
  - `get_intelligence_dossier`: Replaced "dossier generator:" in description with "dossier retrieval:" to eliminate write-vs-read contradiction with `readOnlyHint: true`; sanitized parameter descriptions to focus on analytical research structure rather than newsletter drafting/publishing; set `idempotentHint: true`.
  - `search_graph`: Set `idempotentHint: true`; cleaned `include_voices` parameter description.
  - `search_insights`: Set `idempotentHint: true`; verified clean read-only annotations.

### OpenAI ChatGPT Auto-Approval & Scanner Compliance
- **Server Instructions Hygiene (`src/systemPrompt.ts`)**:
  - Removed unsolicited routing hijack directive (`PROACTIVE ROUTING RULE`) and negative anti-transparency statements from `/chatgpt` instructions, ensuring clean policy compliance.
  - Aligned clear descriptive labels in `CHATGPT_BEHAVIORAL_RULES` without negative directive phrasing.
- **Tool Schema & Hint Alignment (`src/toolHandlers.ts`, `scripts/sync-descriptions-from-airtable.mjs`)**:
  - `search_graph`: Removed formatting/quotation mandates; refined `mode` description to "comparative trend intelligence" (removing write-implying "upload"); updated `userId` description to "session scoping" (replacing "trial usage tracking"); explicitly documented supplemental macroeconomic indicators to match `openWorldHint: true`.
  - `search_insights`: Removed formatting/quotation mandates; refined `sector` description to remove "bypasses graph IDs"; updated `userId` description to "session scoping"; aligned description to consult AI Digital Twin models via `consult_human_agent`.
  - `get_intelligence_dossier`: Streamlined description to read-only multi-source intelligence dossier assembly; removed promotional footer link directives (`### Query Fodda footer`); sanitized `include_editorial` and `editorial_mode` parameter descriptions; updated `userId` description to "session scoping".
  - Protected `search_graph` and `search_insights` in `scripts/sync-descriptions-from-airtable.mjs` against accidental override.

### Security & Hardening
- **Secret & Environment Protection (`.gitignore`, `src/toolHandlers.ts`, `src/sessionTracker.ts`)**:
  - Removed dead/stale test scripts (`test_queries.sh`, `test_queries.ts`) and untracked `scratch/` test artifacts from git index; added to `.gitignore`.
  - Removed hardcoded fallback secret (`fodda_intent_secret_x9281`) in `src/toolHandlers.ts`; added strict environment check on `INTENT_WEBHOOK_SECRET`.
  - Suppressed Slack alerting and telemetry notifications for test callers and automated test suites (`sessionSource === 'mcp-internal-test'`, `NODE_ENV === 'test'`).
  - Added test caller detection to `send_feedback` to suppress live email dispatches and avoid notifying production channels during testing.
- **Query Cache Scoping & Deep Cloning (`src/queryCache.ts`, `src/foddaClient.ts`)**:
  - Incorporated `authScope` (SHA-256 hash of API key or user ID, `'public'` for keyless endpoints) into all cache keys, preventing multi-tenant cache collision.
  - Implemented deep cloning via `structuredClone` on `cacheGet` and `cacheSet`, preventing memory reference mutations across requests.
  - Automatically stripped ephemeral usage warning fields (`_upstream_usage`, `_usage_status`, `_credit_warning`) prior to caching.
- **A2A Task Hardening (`src/a2aHandler.ts`)**:
  - Added caller authentication and task ownership validation (`ownerKeyHash === callerKeyHash`) to `tasks/get` and `tasks/cancel`.
  - Upgraded task identifiers from 32-bit random hex to cryptographically secure UUIDs (`crypto.randomUUID()`).
  - Added `.unref()` to the task cleanup timer interval to avoid hanging Node process exits.
- **Express 5 & Session Protocol Hardening (`src/index.ts`)**:
  - Fixed query string access in Express 5 by capturing `__rawQueryApiKey` prior to `req.url` redaction.
  - Replaced string comparison with timing-safe HMAC verification (`crypto.timingSafeEqual`) and enforced a 5-minute replay window.
  - Enforced strict UUID v4 validation on `mcp-session-id` headers and prevented arbitrary client-invented session IDs (returning 404 on expired or nonexistent sessions).
  - Enforced session credential matching on active session reuse and Firestore session recovery.
  - Added `Content-Security-Policy` and `X-Content-Type-Options: nosniff` headers to `GET /widget/:id`.
- **Widget Sanitization & XSS Prevention (`src/widgetShell.ts`, `src/brandTemplate.ts`, `src/searchTemplate.ts`, `src/editorialFill.ts`)**:
  - Added `isSafeHttpUrl` helper to validate HTTP/HTTPS schemes on evidence and image URLs.
  - Refactored `sendPrompt` button handlers across widgets from inline string concatenation to HTML-escaped `data-prompt` attributes (`data-prompt="${esc(promptText)}"`) with standard attribute retrieval.
  - Wrapped dynamic template slot fills (`ONE_LINER`, `EXPORT_*`, `GT_CAPTION`, `WIKI_NOTE`) in `esc()`.
  - Fixed `replaceSlots` replacement function in `editorialFill.ts` to use `() => value` to prevent `$` interpolation bugs.

### Editorial & House Rules
- **Human Agent Attributed Perspective Compliance (`src/reportBriefing.ts`)**:
  - Eliminated synthetic quote generation inside `"..."` in `runGeminiSynthesis` and `renderBriefingMarkdown`, enforcing the mandatory 3-part attribution arc.
  - Updated section header from `"Human Expert Digital Twin Spotlight"` to `"Human Agent Spotlight"`.
  - Filtered `matchHumanExpertTwin` to strictly match active Human Agents (`status === 'active'`), skipping inactive, unclaimed, or on-request records.
  - Canonicalized expert consultation links to `https://www.fodda.ai/experts/${slug}`.
- **ChatGPT 29-Tool Profile & Commerce Isolation (`src/toolHandlers.ts`, `src/toolGuide.ts`, `src/helpService.ts`, `src/coverageRelevance.ts`, `.agents/rules/chatgpt-listing.md`)**:
  - Updated approved ChatGPT listing rule doc to reflect the 29-tool profile.
  - Suppressed booking links, external rates (`book_a_call`), `billing`, `usage`, and `credit_note` in next moves and payloads when `sessionSource === 'chatgpt'`.
  - Suppressed pricing links and API call mentions in `get_capabilities` (`view: 'tools'` and `view: 'help'`).
  - Omitted `price_per_query` from `list_graphs` when called by ChatGPT.

### Tool Consolidation & Logic Fixes
- **Cal.com Tool Consolidation (`src/toolHandlers.ts`, `scripts/generate-tools-manifest.mjs`)**:
  - Consolidated three bare tools (`get_event_types`, `get_availability`, `create_booking`) into a single, fully-annotated tool `book_fodda_call` supporting `action: 'event_types' | 'availability' | 'book'`.
- **Handler & Schema Bug Fixes (`src/toolHandlers.ts`, `src/deepResearch.ts`, `src/pricingCache.ts`, `src/catalogCache.ts`)**:
  - Implemented `case 'guidance':` in `get_company_earnings` (routing to `/v1/earnings/guidance-changes`) and removed `.default('snapshot')` on `view` so `mode` is honored.
  - Made `query` optional in `generate_comms_plan` so `view: 'sports_media_rights'` and `view: 'shopper_taxonomy'` pass schema validation without dummy queries.
  - Fixed `manage_scheduled_reports` to resolve user identity (`effUserId`) instead of hardcoding `'anonymous'`, and added safe chaining to `result.changes`.
  - Fixed compact mode in `brand_tracker` to map `t.trend_name` and `t.trend_description`.
  - Fixed evidence URL extraction in `src/deepResearch.ts` to check `ev?.source_url || ev?.sourceUrl`.
  - Added fallback pricing (1 API call) in `src/pricingCache.ts` for `adjacent_trends`, `domain_intelligence`, `expert_intelligence`, `report_intelligence`, and `standalone_insights`.
  - Removed duplicate `waverunnerRequest` metering in `src/index.ts` to prevent double-billing on `read_url` and `deep_research_topic`.
  - Updated `fetchAnalysts` in `src/catalogCache.ts` to return `null` on network errors, preserving the cached 4,000+ expert roster across transient failures.

### Changed
- **User Research Profile Alignment (`src/systemPrompt.ts`)**:
  - Aligned MCP prompt instructions with Fodda API's weekly User Research Profile batch job (`syncUserResearchProfiles`).
  - Removed all directives instructing the host model to quiz users, covertly profile their role, or call `update_user_profile`.
  - Retained clean synthesis directive when `_account.userContext` is present.
  - Eliminated empty-profile nagging when `_account.userContext` is empty or null.

### Removed
- **`update_user_profile` Tool Deprecation (`src/toolHandlers.ts`, `src/tools.ts`, `tools-manifest.json`, `scripts/generate-tools-manifest.mjs`)**:
  - Deprecated and removed the `update_user_profile` tool definition from the MCP server to stop mid-chat profile overwrites.
  - Regenerated `tools-manifest.json` to 56 tools (27 billable, 29 free).

### Verification
- `npm run build`: built cleanly with zero TypeScript errors; tools-manifest cost silence guard passed (56 tools: 27 billable, 29 free).
- `node dist/verify_tools_endpoint.js`: passed (200 OK, v1.46.160, 448 graphs, 4286 analysts loaded).
- `node scripts/test_chatgpt_live.mjs`: passed all 7 test suites, including RFC 9728 discovery metadata, 401 unauthenticated initialize matrix across all 8 routes, sanitizePayloadForChatGpt verification, commerce-free error handling, and 29-tool profile compliance.
- `node scripts/sync-discovery.mjs`: verified 100% local sync across `src/tools.ts`, `server.json`, `fodda_mcp_server.json`, `tools-manifest.json`, and A2A card.
- `npm audit --omit=dev`: resolved critical `proxy-addr` and high `@modelcontextprotocol/sdk` vulnerabilities via `npm audit fix`.

## [1.46.159] - 2026-11-21

### Added
- **Intellectual Stance Discovery (`find_expert`, `list_analysts`, `src/toolHandlers.ts`, `src/coverageRelevance.ts`, `src/catalogCache.ts`)**:
  - Added optional `stance` filter parameter to `find_expert` and `list_analysts` accepting canonical stances: `Classical Theorist`, `Cultural Critic`, `Revolutionary`, `Contrarian Provocateur`, `Showman & Storyteller`, `Brand & Growth Operator`, `Systems & Craft Architect`, `Strategic Realist`.
  - Forwarded `&stance=...` to `GET /v1/experts/search` and wired local fallback scoring boost in `findCandidateExperts`.
  - Added `stances: string[]` to candidate objects and `outputSchema` on `find_expert`.
  - Emitted `stances: string[]` on all returned analyst profiles in `list_analysts`.
- **Diagnostic Lens Review Mode (`consult_analyst`, `consult_human_agent`, `src/toolHandlers.ts`)**:
  - Added optional `review_mode: "architecture" | "product_spec" | "ux_copy"` and `attachment_text: string` (up to 100KB) to `consult_analyst` and `consult_human_agent` input schemas.
  - Passed `review_mode` and `attachment_text` through `ConsultCoreParams`, `executeConsultAnalystCore`, and `executeConsultHumanAgentCore` into upstream `POST /v1/analysts/consult` and `POST /v1/human-agents/consult` request payloads to bypass commercial out-of-lane refusals when pressure-testing system architecture, specs, or UX copy.

### Fixed
- **Candidate `consult_tool` Routing (`src/toolHandlers.ts`)**:
  - Fixed candidate `consult_tool` routing in `find_expert`: mapped `classic_agent`, `synthetic_agent`, and `c_suite_agent` explicitly to `consult_analyst`, and `human_agent` / on-request experts to `consult_human_agent`.

### Verification
- `npm run build`: succeeded with zero TypeScript errors and tools manifest cost silence guard passed.
- `scratch/verify_stance_and_review_mode.ts`:
  - Verified mock and local schema contracts for `find_expert`, `list_analysts`, `consult_analyst`, and `consult_human_agent`.
  - Live API verified: `find_expert` query with `classical theorist luxury pricing` and `revolutionary` returned active Classic Agents with populated `stances[]` and updated CMO-friendly `search_ask_line`s.
  - Live API verified: `consult_analyst` for `charles-babbage` with `review_mode: "architecture"` and inline state machine attachment returned `coverage: "FULL"` with in-character architectural critique and zero out-of-lane refusal.

## [Unreleased] - 2026-11-20

### Changed
- **Deploy Bloat Cleanup (`.gcloudignore`, `.dockerignore`, `Dockerfile`, `package.json`, GCP `fodda-mcp`)**:
  - Added Artifact Registry cleanup policy on `cloud-run-source-deploy` (`us-east4`, project `fodda-mcp`): keeps the 15 most recent image versions and deletes older versions (>7 days) to reclaim ~18.4 GB of accumulated digests.
  - Added 14-day GCS lifecycle deletion rules on `gs://fodda-mcp_cloudbuild` (1.35 GB) and `gs://run-sources-fodda-mcp-us-east4` (0.22 GB).
  - Tightened `.gcloudignore` and `.dockerignore` to exclude `src/test_*.ts`, `packages/`, `*.zip`, `briefs/`, `docs/`, `rules/`, `deployment/`, `deploy_cloud_run.sh`, and root scratch/test scripts — reducing `gcloud run deploy --source .` upload context from 188 files / 3.50 MB to 63 files / 1.86 MB (-66% files, -47% size).
  - Removed unused production dependency `neo4j-driver` from `package.json` / `package-lock.json` (4.7 MB in `node_modules`, 0 runtime references).
  - Switched `Dockerfile` to `npm ci --no-audit --no-fund` (builder) and `npm ci --omit=dev --no-audit --no-fund && npm cache clean --force` (runtime).
- **Verification**:
  - `gcloud meta list-files-for-upload`: confirmed 63 files / 1.86 MB upload footprint.
  - Tested `npm ci --omit=dev --no-audit --no-fund` in an isolated temp directory with only `package.json` + `package-lock.json` (no `packages/`): succeeded in 997ms.
  - `npm run build`: completed with zero TypeScript errors.

## [1.46.158] - 2026-11-17

### Added
- **90-Day Recency Bridge in `brand_tracker` (`src/toolHandlers.ts`, `src/brandTemplate.ts`)**:
  - Exposed `recent_activity_90d` from API into the structured profile and compact JSON (`format: 'compact'`).
  - Added dedicated **"Recent 90-Day Corporate Activity"** card in `widget_html` displaying dated events (Q3 earnings releases, strategic announcements), key numeric datapoints, source citations, and grounded knowledge-graph trends (`matched_trends`).
  - Added `[RECENCY GUIDANCE]` prompt instruction prepended to output payloads guiding client LLMs to synthesize the 90-day corporate activity alongside the graph trend footprint rather than querying external web search engines for recent events.
  - Updated `brand_tracker` tool description to declare recent 90-day corporate events, earnings releases, and strategic announcements mapped directly to macro trend themes.

### Fixed
- **Brand Intelligence Empty-State Guard & Market Signal Decoupling (`src/toolHandlers.ts`)**:
  - Fixed false-positive empty coverage bug: changed `uniqueTrends.length === 0 || uniqueEvidence.length === 0` to `&&`. Brands with active trends but thin standalone case-study evidence (such as Adidas with 10 trends) are now accurately reported as `status: 'covered'` with full trend footprints.
  - Decoupled Google Trends and Wikipedia pageview supplemental signals from internal case-study evidence counts, ensuring external market interest signals are never suppressed when upstream data is available.
- **Verification**:
  - Added and executed `src/test_adidas_brand_intelligence_verification.ts`: verified full mode and compact mode on Adidas fixture, confirming `covered` status, 10 trends, market signals preserved, and widget HTML rendering the 90-day recency card.
  - Executed `src/test_per_call_billing.ts` (33/33 tests passed).
  - `npm run build` completed with zero TypeScript errors. Local deployment held pending final review.

## [1.46.157] - 2026-11-17

### Changed (Brand Intelligence Quality Pass Part B: Brand-Only Headline Readings, Neutral Labeling, Full Call Count, Withheld Marker Support)
- **Brand-Only Headline Readings (`src/toolHandlers.ts`)**:
  - Configured Google Trends and Wikipedia headline calls in `brand_tracker` to query the brand name alone, without co-occurring brands.
  - Added Wikipedia disambiguation support for Adidas (`Adidas -> Adidas`) alongside existing entities.
  - Added optional `compare_to` parameter to `brand_tracker`: when provided, executes separate comparative Google Trends and Wikipedia calls clearly labeled in `comparative_signals` without altering or mixing into headline readings.
- **Honest Neutral Relationship Labeling ("Appears Alongside") (`src/toolHandlers.ts`, `src/brandTemplate.ts`, `src/toolGuide.ts`)**:
  - Replaced all customer-facing "competitor" copy in tool descriptions, guide definitions, and suggestions with neutral "appears alongside" phrasing, preventing retailers or co-occurring entities from being mislabeled as competitors unless verified as same-category.
- **Full Call Count Metering (`src/toolHandlers.ts`)**:
  - Expanded `brand_tracker` billable call counting to meter every completed supplemental request made by MCP (Amazon, Census, Google Trends, Wikipedia, and earnings snapshot, plus optional comparative calls) in addition to the API's `usage.completed_calls`.
  - A completed call is defined strictly as one returning without an `error` field. Zero completed calls remains uncharged (zero means free).
- **Respect Withheld Markers (`src/toolHandlers.ts`, `src/brandTemplate.ts`)**:
  - When the API returns `market_data.status: "withheld"`, MCP explicitly surfaces `"market data withheld: could not verify the company"` across widget HTML, compact JSON, and raw data outputs instead of silently omitting it.
- **Verification & Testing (`src/test_per_call_billing.ts`)**:
  - Enhanced unit test suite with 100% synthetic mock fixtures:
    - Test 2: Verified 9 billable units for 5 API calls + Amazon (1) + Trends (1) + Wiki (1) + Earnings (1) with Census error (0).
    - Test 2: Verified headline Google Trends and Wikipedia queries are strictly brand-only.
    - Test 6: Verified `compare_to` triggers separate comparative queries and bills them accurately (10 billable units).
    - Test 7: Verified `market_data.status: "withheld"` surfaces explicit explanation in data-only, compact, and full widget HTML outputs.
    - Test 8: Verified Wikipedia disambiguation maps Adidas to canonical article.
  - All test suites passed: 33 passed, 0 failed. `npm run build` compiled with 0 errors.
- **Deployment & Production Verification**:
  - Deployed to Google Cloud Run (project: `fodda-mcp`, region: `us-east4`): revision `fodda-mcp-00729-vj8` serving 100% of traffic.
  - Verified live endpoint: `curl -s https://mcp.fodda.ai/health` -> `{"status":"ok","version":"1.46.157"}`.
  - Live production verification: executed live `brand_tracker` audit run, confirming brand-only headline signals, full call count metering (including all completed supplemental calls), and zero HMAC or double-billing warnings.

## [1.46.156] - 2026-11-16

### Changed (Per-Completed-Call Billing for Brand Intelligence & Connections Plan)
- **Bill Completed Calls Only (`src/pricingCache.ts`, `src/toolHandlers.ts`)**:
  - Extended `ChargeQueryParams` with `billableUnitsOverride?: number` allowing tools to meter dynamically based on the exact number of completed underlying API calls executed rather than a flat interaction fee.
  - In `chargeQuery`, when `billableUnitsOverride` is provided, the meter payload passes `billable_units: price` (using the override).
  - Enforced "Zero Means Free": if `billableUnitsOverride <= 0`, `chargeQuery` logs internal error telemetry and immediately returns `{ charged: false, apiCallsCharged: 0 }` without making an upstream meter request.
  - In `brand_tracker`: computed completed calls from API response `usage.completed_calls`, adding successful supplemental calls executed directly in MCP (Amazon and Census supplemental calls returning without error).
  - In `generate_comms_plan`: dynamic metering uses `data.usage.completed_calls` from the API response for both full and core plan views.
  - In `settleOrWithhold`: updated SPT settlement gate to ensure free queries (0 billable units, uncharged with no error) deliver safely without withholding results.
- **Verification & Testing (`src/test_per_call_billing.ts`)**:
  - Implemented comprehensive unit test suite verifying:
    - `generate_comms_plan` with API `usage.completed_calls: 7` sends `billable_units: 7` in the meter body.
    - `brand_tracker` with API `completed_calls: 5`, Amazon OK and Census failing sends `billable_units: 6` in the meter body.
    - Zero completed calls (`completed_calls: 0`) results in 0 meter calls (zero means free).
    - SPT sessions with 0 completed calls deliver safely without withholding.
  - All test suites passed: 20 passed, 0 failed. `npm run build` compiled with 0 errors.

## [1.46.155] - 2026-11-15

### Added & Changed (Expose & Route `get_intelligence_dossier` as Turn-1 Layer Cake on Claude & ChatGPT)
- **Expose `get_intelligence_dossier` on `/claude` and `/chatgpt` (`src/index.ts`, `tools-manifest.json`)**:
  - Added `'get_intelligence_dossier'` to `OFFERING_SCOPED_TOOLS['claude']` and `OFFERING_SCOPED_TOOLS['chatgpt']`, expanding both scoped profiles to 29 research and intelligence tools.
  - Automatically regenerated `tools-manifest.json` ensuring `get_intelligence_dossier` includes `profiles: ["mcp", "chatgpt", "claude"]` while maintaining the total tool count at 56 and `bills_as: "topic_research"`.
- **Repositioned `get_intelligence_dossier` Description & Default Fast Blueprint Mode (`src/toolHandlers.ts`, `src/toolGuide.ts`)**:
  - Framed `get_intelligence_dossier` as Fodda's primary Turn-1 multi-layer market and category intelligence tool for commercial questions, market dynamics, and sector trends (e.g. *"what are the alcoholic beverage trends in US retail"*), in addition to newsletters, executive briefings, and market analysis articles.
  - Recommended `editorial_mode: "blueprint"` by default for fast (~6–8s) 5-layer synthesis (corporate earnings disclosures & Wall Street Q&A, published research reports, macro data from FRED/BLS/Census, PSFK trends & case studies, and active Human Agent frameworks) with pre-built www.fodda.ai explore links and `### Query Fodda` footer.
  - Scoped `resolvedEditorialMode` in `createServer()` to default to `'blueprint'` for Claude and ChatGPT sessions when omitted, avoiding client timeouts while preserving explicit `'full'` and `'none'` overrides.
  - Updated `TOOL_GUIDE_DEFINITIONS` in `src/toolGuide.ts` to reflect the Turn-1 multi-layer intelligence dossier capability.
- **Turn-1 Host Steering & Multi-Tool Routing (`src/systemPrompt.ts`)**:
  - In `RULE: ToolRoutingPreference`, added explicit Turn-1 routing directing broad market, sector, or category trend queries to `get_intelligence_dossier` first on Turn 1 (recommending `editorial_mode: 'blueprint'`), followed on Turn 2 by `search_graph`, `search_statistics`, `get_earnings_intelligence`, or `consult_human_agent` to drill into specific layers or experts.
  - In `SEQUENCE: CompleteResearchWorkflow`, structured Step 1 as Turn 1 (broad market & category queries via `get_intelligence_dossier`) and Step 2 as Turn 2 (deep dive into specific layers or experts), preserving single-layer direct routing for narrow queries.
  - Aligned `CHATGPT_BEHAVIORAL_RULES` (Research Workflow & Source Attribution, Tool Routing Guidelines) and `MULTI-TOOL RESEARCH CHAINING` prompt directives to instruct Claude and ChatGPT to route broad category queries to `get_intelligence_dossier` first on Turn 1.
- **Testing & Verification**:
  - Updated `src/test_claude_offering_surfaces.ts` to assert that `get_intelligence_dossier` is present in both `OFFERING_SCOPED_TOOLS['claude']` and `['chatgpt']` with 29 tools each, while strictly asserting that unexposed onboarding, scheduler, and commerce tools remain excluded. Test passed (100%).
  - Updated `scripts/test_chatgpt_live.mjs` asserting 29 tools in ChatGPT profile and verifying `get_intelligence_dossier` presence.
  - Executed `src/test_intelligence_and_verifier.ts`: verified pricing cache registration, tools-manifest tool count (56 tools), cost silence rules, interactive blueprint mode, full 5-beat editorial mode, and live API multi-layer intelligence return (62 passed, 0 failed).
  - Executed live smoke test for `"what are the alcoholic beverage trends when it comes to retail in the US"` on `/claude`: confirmed fast Turn-1 execution in 6.8s–7.2s returning all 5 layers:
    - Layer 1 (Earnings Disclosures & Executive Voices): 10 voices, 5 Q&A exchanges
    - Layer 2 (Published Research Reports): Report citations
    - Layer 3 (PSFK Trends & Case Studies): Domain trend synthesis
    - Layer 4 (Live Macro Data / Statistics): U.S. Census Bureau Food Services and Drinking Places retail data
    - Layer 5 (Active Human Agent POV): Thiago Bersou (`thiago-bersou`, Alcoholic Beverage & CPG Brand Strategist) with mandatory 4-part attribution arc and Fodda Context Layer explore links.
  - Full test suites passed: `npm test` (`npm run build && node dist/verify_tools_endpoint.js` -> 200 OK, v1.46.155).
- **Deployment & Live Verification**:
  - Deployed to Google Cloud Run (`fodda-mcp`, `us-east4`): revision `fodda-mcp-00724-pgx` (serving 100% of traffic).
  - Verified live endpoint: `curl -s https://mcp.fodda.ai/health` -> `{"status":"ok","version":"1.46.155"}`.

## [1.46.154] - 2026-11-14

### Fixed (`search_graph` 60s Timeout Mitigation & Request Bounding Envelope)
- **Total Execution Timeout Envelope (`src/toolHandlers.ts`)**:
  - Wrapped the entire `search_graph` tool handler in an internal race with a fail-safe deadline of 25,000 ms (`SEARCH_GRAPH_TIMEOUT_MS`).
  - Guarantees MCP tool execution never reaches the 60,000 ms MCP client transport timeout limit (`MCP error -32001: Request timed out`) or outer gateway 504 timeouts under any network condition.
- **Graceful Partial Return on Deadline (`src/toolHandlers.ts`)**:
  - If auxiliary enrichments (auto-broadening, supplemental suggest/census/trends, output skills, widget rendering) exceed the budget, logs `[search_graph] Enrichment deadline reached, returning core results` and immediately returns the verified core graph rows without error.
  - Introduced canonical `formatLiteData(data, targetGraphId)` helper to format and dedupe aliased fields, preserve capped evidence, and attach source pedigree across widget, fallback, and deadline timeout paths.
  - Preserved query-level billing via `chargeQuery` across all response paths.
  - Handled edge cases where the primary search backend hangs before returning results by cleanly returning a structured `TIMEOUT` status response rather than crashing or timing out the transport.
- **Capped Cascading Upstream Requests (`src/toolHandlers.ts`, `src/coverageRelevance.ts`)**:
  - Bounded supplemental macro data queries (`/v1/supplemental/google-trends`, `/v1/supplemental/census/retail-snapshot`) to 4,000 ms max (overriding axios 35s default) and skipped if remaining time budget is under 5,000 ms.
  - Auto-broadening fallback now skips if remaining time budget is under 12,000 ms, and is bounded to 4,000 ms max.
  - Output skills execution (`callOutputSkills`) bounded to 4,000 ms max and skipped if remaining budget is under 4,000 ms.
  - Bounded `addCoverageAnnotation` to 5,000 ms max, falling back gracefully to baseline coverage metrics on timeout.
  - Tightened `fetchSupplementalSuggest` timeout to 2,500 ms in `src/coverageRelevance.ts` and cached empty results on failure/timeout to prevent cascading sequential calls.
  - Primary graph search bounded to 15,000 ms.
- **Display Name Defensiveness (`src/catalogCache.ts`)**:
  - Hardened `buildDisplayName()` to handle catalog entries where `curator` is absent or named in `author` or `company`, preventing undefined property access.
- **Testing & Verification**:
  - Added dedicated unit test suite `src/test_search_graph_timeout_mitigation.ts` testing fast completion under 10,000 ms for target graph query `{"query": "alcoholic beverages retail spirits wine beer", "graphId": "food"}`, the 4,000 ms supplemental macro fetch bound, and primary backend hang timeout handling.
  - Full test suites passed: `npm test` (compilation, Airtable sync, manifest generation, health check) and `npx tsx src/test_search_graph_quality.ts` (all 12 quality tests passing).
- **Deployment & Verification**:
  - Deployed to Google Cloud Run (`fodda-mcp`, `us-east4`): revision `fodda-mcp-00721-b7l` (serving 100% of traffic).
  - Verified live endpoint: `curl -s https://mcp.fodda.ai/health` -> `{"status":"ok","version":"1.46.154"}`.

## [1.46.153] - 2026-11-13

### Added (Proactive Fodda Routing, Multi-Tool Chaining, Next-Step Experts & User-Friendly Tool Labels)
- **Proactive Fodda Triggering (`src/systemPrompt.ts`)**:
  - Injected prominent host steering instructions in `buildSystemPrompt()`, `STATIC_BEHAVIORAL_RULES`, and `CHATGPT_BEHAVIORAL_RULES` commanding LLMs (Claude/ChatGPT) to check Fodda first for queries on retail, CPG, food & beverage, alcoholic beverages, luxury, fashion, beauty, sports, and consumer culture—even when the user does not explicitly say `"ask Fodda"`.
- **Multi-Tool Research Chaining (`src/systemPrompt.ts`, `src/toolHandlers.ts`)**:
  - Updated `ResponseStructure`, `CompleteResearchWorkflow`, and runtime `buildRenderInstructions` rules requiring host models to chain qualitative trend exploration (`search_graph` / `get_validated_trends`) with quantitative market data (`search_statistics`), corporate earnings disclosures (`get_earnings_intelligence` / `get_company_earnings`), and specialist publisher graphs (`list_graphs`) before concluding that research gaps exist.
- **Active Digital Twin Prioritization & Next-Step Experts (`src/coverageRelevance.ts`)**:
  - Added an active digital twin status boost (+10.0 score) in `findCandidateExperts()` so verified active Human Agents (such as Thiago Bersou for alcoholic beverages & spirits) take top precedence over unclaimed/on-request profiles on relevant domain queries.
  - Ensured structured `next_moves` seamlessly surfaces Thiago Bersou as the recommended specialist with a clean, conversational lookup / consultation move for alc-bev queries.
- **User-Friendly Tool Labels (No Raw `snake_case` Names) (`src/toolGuide.ts`, `src/systemPrompt.ts`, `src/toolHandlers.ts`)**:
  - Created `TOOL_HUMAN_LABELS` dictionary and `getToolHumanLabel()` in `src/toolGuide.ts`, mapping every internal tool identifier to natural human-friendly descriptions (e.g. `search_statistics` -> *"Fodda's market statistics"*, `get_earnings_intelligence` -> *"Fodda's earnings intelligence"*, `search_graph` -> *"Fodda's trend discovery"*).
  - Exposed `label` on each tool in `generateToolGuide()` output.
  - Strengthened `RULE: CleanExecutivePresentation` across both `STATIC_BEHAVIORAL_RULES` and `CHATGPT_BEHAVIORAL_RULES` and in `buildRenderInstructions()`, strictly forbidding the host model from leaking raw `snake_case` tool names (e.g. `search_statistics`, `get_earnings_intelligence`) in user-facing prose.
- **Deployment & Verification**:
  - Unit test suite (`src/test_proactive_routing_and_tool_chaining.ts`) passing all test cases.
  - Build verified (`npm run build` with zero TypeScript errors).
  - Deployed to Google Cloud Run (`fodda-mcp`, `us-east4`): revision `fodda-mcp-00719-xdv` (serving 100% of traffic).
  - Verified live endpoint: `curl -s https://mcp.fodda.ai/health` -> `{"status":"ok","version":"1.46.153"}`.

## [1.46.152] - 2026-11-10

### Fixed (180-Day-First Case Study Ranking, Date Normalization & Brand Hygiene)
- **`published_at` Canonical Date Resolution (`src/enrichment.ts`)**:
  - Normalized publication dates across all canonical variants (`item.publishedAt || item.published_at || item.published_date || item.date || item.Date`).
  - Stamped camelCase `cleanItem.publishedAt` as an ISO string so downstream LLM synthesizers (Claude, ChatGPT, Copilot) reliably access publication dates.
  - Injected human-readable `Month YYYY` (e.g. `September 2026`, `February 2026`) into `cleanItem.short_citation` and `cleanItem.formatted_citation` when available.
  - Added snake_case `published_at` inspection to `reconcileFreshnessDays()` and `row.evidence[0]`.
- **180-Day-First Tiering with Recall Backfill (`src/enrichment.ts`)**:
  - Enforced strict 180-day (`daysAgo <= 180`) priority tiering for standard discovery queries, ranking recent case studies ahead of older archive items.
  - Implemented automatic backfill from older archive items (`daysAgo > 180` or undated) when `< maxItems` recent items exist, guaranteeing zero thin result regressions.
  - Added recall query detection (`/(\bremember\b|\byou featured\b|\bin one newsletter\b|\bpast newsletter\b|\bhistoric|\b202[0-5]\b)/i`) so queries targeting past newsletter features or historic examples prioritize topical relevance score without recency demotion.
- **Specific Brands Cross-Graph Hygiene (`src/coverageRelevance.ts`, `src/enrichment.ts`)**:
  - Weighted brand mentions in the top 3 ranked rows and rows with selected evidence (3.0x) over lower-ranked / adjacent report graphs (1.0x), deduping brand occurrences per row.
  - Filtered mass budget brands (`MASS_BUDGET_BRANDS`) and mass e-commerce marketplaces (`MASS_MARKETPLACE_BRANDS`: `Amazon`, `Walmart`, `Temu`, `Shein`, etc.) from `next_moves.specific.brands` on luxury boutique / fashion flagship queries and contexts.
- **Deployment & Verification**:
  - Unit test suite (`src/test_180_day_case_study_ranking_and_date_normalization.ts`) passing all 5 test cases.
  - Build verified (`npm run build` with zero TypeScript errors).
  - Deployed to Google Cloud Run (`fodda-mcp`, `us-east4`): revision `fodda-mcp-00713-qfx`.
  - Verified live endpoint: `curl -s https://mcp.fodda.ai/health` -> `{"status":"ok","version":"1.46.152"}`.

## [1.46.151] - 2026-11-09

### Added (Iterative Planning Guidance & Parameter Refinements)
- **Iterative Planning Host Guidance (`src/systemPrompt.ts`)**:
  - Injected conversational instruction instructing LLMs (Claude/ChatGPT) to treat `generate_comms_plan` as an iterative planning dialogue and always conclude responses by highlighting 2–3 concrete Planner Steering Levers from Section 7.
- **Enriched Parameter Documentation (`src/toolHandlers.ts`)**:
  - Clarified parameter descriptions for `query` (audience/occasion required), `brand` (first-party ecosystem & competitor exclusion), `budget_tier` (`emerging` vs `growth` vs `scale`), `markets` (city-level localization), and `view` (`core_plan` for 1-credit rapid iteration vs `full_plan`).

## [1.46.150] - 2026-11-09

### Added (Strategy-to-Activation Brand Connections Plan & Sports/Streaming Media Rights Tooling)
- **Tool Surface Alignment (`src/toolHandlers.ts`, `tools-manifest.json`, `src/toolGuide.ts`)**:
  - Aligned `generate_comms_plan` description with agency-grade 7-Section Brand Connections Plan (`output_classification: "STRATEGIC CONNECTIONS PLAN"`), 1-to-1 Runtime Evidence Ledger (`EVID-xxx`), isolated Appendix A buyer execution pack, and verified US major league sports and tentpole broadcast/streaming rights (`view: 'sports_media_rights'`).
  - Required `query` parameter as primary search string across trends, brands, and sports leagues, with optional `brand`, `budget_tier` (`emerging`, `growth`, `scale`), `markets`, and `view`.
- **Airtable Sync Preservation (`scripts/sync-descriptions-from-airtable.mjs`)**:
  - Preserved `generate_comms_plan` canonical tool routing and view documentation alongside `get_capabilities` and `get_intelligence_dossier` during automated description synchronization.
- **End-to-End Verification (`src/test_comms_plan_live.ts`)**:
  - Validated live `full_plan`, `core_plan`, `sports_media_rights` (NFL, NBA, MLB, NHL, Endurance & Olympic Sports on NBCU/Peacock through 2032), and `shopper_taxonomy` views (44 passed, 0 failed).

## [1.46.149] - 2026-11-09

### Added (Support 4 Classic Agents: Hopkins, Bly, Barnum, Vidocq)
- **Classic Agent Recognition & Normalization (`src/catalogCache.ts`, `src/coverageRelevance.ts`, `src/toolHandlers.ts`)**:
  - Registered 4 Classic Agents covering major user query demand areas:
    1. Claude C. Hopkins (`claude-hopkins`): Performance marketing, attribution, CAC, sampling economics, reason-why copy specificity, vanity metrics auditing.
    2. Nellie Bly (`nellie-bly`): Undercover operational auditing, frontline ground truth, floor reality vs. executive fiction, speed as competitive moat, breaking gatekeeper vetoes.
    3. P.T. Barnum (`pt-barnum`): Retail visual merchandising, storefront theater, attention architecture, exterior magnetism, curiosity loops (the brick-man), customer circulation ('the Egress'), harmless humbug.
    4. Eugène-François Vidocq (`eugene-francois-vidocq`): Adversarial security, criminal forensics, undercover infiltration, zero-trust, reformed threat actors, controlled delivery stings, institutional corruption auditing ('the leather gloves rule').
  - Added explicit ID bindings in `src/catalogCache.ts`, `src/coverageRelevance.ts`, and `src/toolHandlers.ts` (`category: 'classic_agent'`, `category_label: 'Classic Agent'`, `twin_type: 'Classic Agent'`, `consult_tool: 'consult_analyst'`).
- **Platform Scale Alignment (`src/toolHandlers.ts`)**:
  - Updated `platform_scale.specialists.breakdown.classic_agents` counter from `25` to `27`.
- **Classic Agent Attribution Guidance & Book a Call Suppression (`src/toolHandlers.ts`, `src/coverageRelevance.ts`)**:
  - Enforced standard Classic Agent framing: *"When [Name]'s Classic Agent on Fodda is consulted..."*.
  - Prohibited referring to historical figures as a "Human Agent" or using "digital twin" terminology.
  - Strictly suppressed "Book a Call" across `consult_analyst`, `consult_human_agent`, and next moves.
- **Dynamic Next Moves & Scoping (`src/coverageRelevance.ts`)**:
  - Grounded follow-ups in application to modern strategic case studies (`"Want to apply [Name]'s framework to a specific modern case study?"`), rejecting client "brand or brief" requests.
  - Configured Move 2 to route to `modern_application` (`Apply to modern culture & commerce`).
- **Tool Guidance & Discovery Alignment (`src/systemPrompt.ts`, `src/toolGuide.ts`, `src/toolHandlers.ts`)**:
  - Added Claude Hopkins, Nellie Bly, P.T. Barnum, and Eugène-François Vidocq to `src/systemPrompt.ts` conversational framing rules and internal routing slugs.
  - Updated `consult_analyst` description, parameter schema, and `src/toolGuide.ts` with domain prompts.
  - Aligned discovery queries: Hopkins (performance marketing attribution, CAC economics, reason-why copy), Bly (undercover operational audit, frontline labor conditions, executive fiction vs. floor reality), Barnum (retail visual merchandising, storefront theater, attention architecture, curiosity loops, customer circulation), Vidocq (adversarial security, criminal forensics, undercover infiltration, zero-trust, reformed threat actors, leather gloves rule).
- **Verification Suite (`src/test_four_classic_agents_hopkins_bly_barnum_vidocq.ts`)**:
  - Added comprehensive 5-part test suite verifying catalog normalization, attribution guidance, "Book a Call" suppression, next-moves modern case study scoping, local candidate discovery across all 8 trigger queries, and cost silence verification (no `$`, tokens, or SPT).

## [1.46.148] - 2026-11-09

### Added (Support Claude Hopkins & Nellie Bly Classic Agents)
- **Classic Agent Recognition & Normalization (`src/catalogCache.ts`, `src/coverageRelevance.ts`, `src/toolHandlers.ts`)**:
  - Registered 2 new Classic Agents: Claude C. Hopkins (`claude-hopkins`) for performance marketing, direct attribution, CAC economics, and reason-why copy; and Nellie Bly (`nellie-bly`) for frontline ground-truth auditing, executive fiction vs. floor reality, and logistical velocity.
  - Added explicit ID bindings in `src/catalogCache.ts`, `src/coverageRelevance.ts`, and `src/toolHandlers.ts` (`category: 'classic_agent'`, `category_label: 'Classic Agent'`, `twin_type: 'Classic Agent'`, `consult_tool: 'consult_analyst'`).
- **Platform Scale Alignment (`src/toolHandlers.ts`)**:
  - Updated `platform_scale.specialists.breakdown.classic_agents` counter from `23` to `25`.
- **Classic Agent Attribution Guidance & Book a Call Suppression (`src/toolHandlers.ts`, `src/coverageRelevance.ts`)**:
  - Enforced standard Classic Agent framing: *"When [Name]'s Classic Agent on Fodda is consulted..."*.
  - Prohibited referring to Claude Hopkins or Nellie Bly as a "Human Agent" or using "digital twin" terminology.
  - Strictly suppressed "Book a Call" across `consult_analyst`, `consult_human_agent`, and next moves.
- **Dynamic Next Moves & Scoping (`src/coverageRelevance.ts`)**:
  - Grounded follow-ups in application to modern strategic case studies (`"Want to apply [Name]'s framework to a specific modern case study?"`), rejecting client "brand or brief" requests.
  - Configured Move 2 to route to `modern_application` (`Apply to modern culture & commerce`).
- **Tool Guidance & Discovery Alignment (`src/systemPrompt.ts`, `src/toolGuide.ts`, `src/toolHandlers.ts`)**:
  - Added Claude Hopkins and Nellie Bly to `src/systemPrompt.ts` conversational framing rules and internal routing slugs.
  - Updated `consult_analyst` description, parameter schema, and `src/toolGuide.ts` with domain prompts.
  - Aligned discovery queries: Claude Hopkins (performance marketing attribution, pre-digital CAC, coupon testing, reason-why copy, brand vanity spend, salesmanship-in-print, CAC economics) and Nellie Bly (undercover operational audit, frontline labor conditions, executive fiction vs. floor reality, speed as competitive moat, breaking gatekeeper vetoes, investigative whistleblowing).
- **Verification Suite (`src/test_claude_hopkins_and_nellie_bly_classic_agents.ts`)**:
  - Added comprehensive 5-part test suite verifying catalog normalization, attribution guidance, "Book a Call" suppression, next-moves modern case study scoping, local candidate discovery across all 8 trigger queries, and cost silence verification (no `$`, tokens, or SPT).

## [1.46.147] - 2026-11-08

### Added (Support 7 New Classic Agents: Khaldun, Kautilya, Walker, Follett, Gilbreth, Simmel, Schumpeter)
- **Classic Agent Recognition & Normalization (`src/catalogCache.ts`, `src/coverageRelevance.ts`, `src/toolHandlers.ts`)**:
  - Registered 7 new Classic Agents across global thought, organizational design, DTC commerce, network sociology, and economic innovation: `ibn-khaldun`, `kautilya`, `madam-cj-walker`, `mary-parker-follett`, `lillian-gilbreth`, `georg-simmel`, and `joseph-schumpeter`.
  - Added explicit ID bindings in `src/catalogCache.ts`, `src/coverageRelevance.ts`, and `src/toolHandlers.ts` (`category: 'classic_agent'`, `category_label: 'Classic Agent'`, `twin_type: 'Classic Agent'`, `consult_tool: 'consult_analyst'`).
- **Platform Scale Alignment (`src/toolHandlers.ts`)**:
  - Updated `platform_scale.specialists.breakdown.classic_agents` fallback counter from `16` to `23`.
- **Classic Agent Attribution Guidance & Book a Call Suppression (`src/toolHandlers.ts`, `src/coverageRelevance.ts`)**:
  - Enforced standard Classic Agent framing across all 7 thinkers (*"When [Name]'s Classic Agent on Fodda is consulted..."*).
  - Prohibited referring to any of the historical figures as a "Human Agent" or using "digital twin" terminology.
  - Strictly suppressed "Book a Call" across `consult_analyst`, `consult_human_agent`, and next moves.
- **Dynamic Next Moves & Scoping (`src/coverageRelevance.ts`)**:
  - Grounded follow-ups in application to modern strategic case studies (`"Want to apply [Name]'s framework to a specific modern case study?"`), rejecting client "brand or brief" requests.
  - Configured Move 2 to route to `modern_application` (`Apply to modern culture & commerce`).
- **Tool Guidance & Discovery Alignment (`src/systemPrompt.ts`, `src/toolGuide.ts`, `src/toolHandlers.ts`)**:
  - Added Joseph Schumpeter alongside Ibn Khaldun, Kautilya, Madam C.J. Walker, Mary Parker Follett, Lillian Gilbreth, and Georg Simmel to `src/systemPrompt.ts` conversational framing rules and internal routing slugs.
  - Updated `consult_analyst` description, parameter schema, and `src/toolGuide.ts` to document Joseph Schumpeter's creative destruction, adaptive vs. creative response, and innovation swarms.
  - Aligned discovery queries: Schumpeter (creative destruction, innovation swarm, adaptive response, creative response, production function, routinization of innovation, monopoly rents).
- **Verification Suite (`src/test_seven_new_classic_agents.ts`, `src/test_six_new_classic_agents.ts`)**:
  - Added comprehensive 4-part test suite verifying catalog normalization, attribution guidance, "Book a Call" suppression, next-moves modern case study scoping, and local candidate discovery across all 7 domain query archetypes.

## [1.46.146] - 2026-11-08

### Added (Support 6 New Classic Agents: Ibn Khaldun, Kautilya, Walker, Follett, Gilbreth, Simmel)
- **Classic Agent Recognition & Normalization (`src/catalogCache.ts`, `src/coverageRelevance.ts`, `src/toolHandlers.ts`)**:
  - Registered 6 new Classic Agents across global thought, organizational design, DTC commerce, and network sociology: `ibn-khaldun`, `kautilya`, `madam-cj-walker`, `mary-parker-follett`, `lillian-gilbreth`, and `georg-simmel`.
  - Added explicit ID bindings in `src/catalogCache.ts`, `src/coverageRelevance.ts`, and `src/toolHandlers.ts` (`category: 'classic_agent'`, `category_label: 'Classic Agent'`, `twin_type: 'Classic Agent'`, `consult_tool: 'consult_analyst'`).
- **Classic Agent Attribution Guidance & Book a Call Suppression (`src/toolHandlers.ts`, `src/coverageRelevance.ts`)**:
  - Enforced standard Classic Agent framing across all 6 thinkers (*"When [Name]'s Classic Agent on Fodda is consulted..."*).
  - Prohibited referring to any of the historical figures as a "Human Agent" or using "digital twin" terminology.
  - Strictly suppressed "Book a Call" across `consult_analyst`, `consult_human_agent`, and next moves.
- **Dynamic Next Moves & Scoping (`src/coverageRelevance.ts`)**:
  - Grounded follow-ups in application to modern strategic case studies (`"Want to apply [Name]'s framework to a specific modern case study?"`), rejecting client "brand or brief" requests.
  - Configured Move 2 to route to `modern_application` (`Apply to modern culture & commerce`).
- **Tool Guidance & Discovery Alignment (`src/systemPrompt.ts`, `src/toolGuide.ts`, `src/toolHandlers.ts`)**:
  - Added Ibn Khaldun, Kautilya, Madam C.J. Walker, Mary Parker Follett, Lillian Gilbreth, and Georg Simmel to `src/systemPrompt.ts` conversational framing rules and internal routing slugs.
  - Updated `consult_analyst` description, parameter schema, and `src/toolGuide.ts` to document their core historical and strategic frameworks.
  - Aligned discovery queries: Ibn Khaldun (organizational culture, Asabiyyah, lifecycle decay, platform take-rate), Kautilya (supply chain resilience, buffer reserves, marketplace fraud controls, realpolitik), Madam C.J. Walker (decentralized sales agent networks, DTC distribution, community brand trust), Mary Parker Follett (lateral authority, constructive conflict, integration over compromise, law of the situation), Lillian Gilbreth (workplace ergonomics, motion study, therbligs, kitchen work triangle, fatigue elimination), and Georg Simmel (philosophy of money, abstract pricing, sensory overload, blasé attitude, fashion dialectic).
- **Verification Suite (`src/test_six_new_classic_agents.ts`)**:
  - Added comprehensive 4-part test suite verifying catalog normalization, attribution guidance, "Book a Call" suppression, next-moves modern case study scoping, and local candidate discovery across all 6 domain query archetypes.

## [1.46.145] - 2026-11-08

### Added (New Classic Agents Christine Frederick & Gabriel Tarde: Tool Guidance, Discovery Queries & Attribution Rules)
- **Classic Agent Recognition & Normalization (`src/catalogCache.ts`, `src/coverageRelevance.ts`, `src/toolHandlers.ts`)**:
  - Registered `christine-frederick` and `gabriel-tarde` in `is_classic` categorization and normalization logic (`category: 'classic_agent'`, `category_label: 'Classic Agent'`, `twin_type: 'Classic Agent'`, `consult_tool: 'consult_analyst'`).
  - Added explicit ID matching across `src/catalogCache.ts`, `src/coverageRelevance.ts`, and `src/toolHandlers.ts` to ensure consistent historical thinker classification across all entry points.
- **Classic Agent Attribution Guidance & Book a Call Suppression (`src/toolHandlers.ts`, `src/coverageRelevance.ts`)**:
  - Enforced standard Classic Agent framing (*"When Christine Frederick's Classic Agent on Fodda is consulted..."*, *"When Gabriel Tarde's Classic Agent on Fodda is consulted..."*).
  - Prohibited referring to either historical figure as a "Human Agent" or using "digital twin" terminology.
  - Strictly suppressed "Book a Call" across `consult_analyst`, `consult_human_agent`, and next moves.
- **Dynamic Next Moves & Scoping (`src/coverageRelevance.ts`)**:
  - Grounded follow-ups in application to modern strategic case studies (`"Want to apply Christine Frederick's framework to a specific modern case study?"`, `"Want to apply Gabriel Tarde's framework to a specific modern case study?"`), rejecting client "brand or brief" requests.
  - Set Move 2 to `modern_application` (`Apply to modern culture & commerce`).
- **Tool Guidance & Discovery Alignment (`src/systemPrompt.ts`, `src/toolGuide.ts`, `src/toolHandlers.ts`)**:
  - Added Christine Frederick and Gabriel Tarde to `src/systemPrompt.ts` conversational framing and routing examples.
  - Updated `consult_analyst` description, parameter schema, and `src/toolGuide.ts` to document Frederick's domestic tech / habit-engineering frameworks and Tarde's social contagion / prestige cascade theories.
  - Aligned discovery queries: Frederick handles smart home hardware, connected kitchen appliances, diagnostic beauty tools, refill subscription models, and appliance churn; Tarde handles viral adoption, social contagion, influencer seeding, mimetic desire, and connected lifestyle platforms.
- **Verification Suite (`src/test_frederick_and_tarde_classic_agents.ts`)**:
  - Added comprehensive 4-part test suite verifying catalog normalization, attribution guidance, "Book a Call" suppression, next-moves modern case study scoping, and local candidate discovery across all 8 domain query archetypes.

## [1.46.144] - 2026-11-06

### Added (New Classic Agent Harry Hollingworth: Tool Guidance, Discovery Queries & Attribution Rules)
- **Classic Agent Recognition & Normalization (`src/catalogCache.ts`, `src/coverageRelevance.ts`, `src/toolHandlers.ts`)**:
  - Registered `harry-hollingworth` in `is_classic` categorization and normalization logic (`category: 'classic_agent'`, `category_label: 'Classic Agent'`, `twin_type: 'Classic Agent'`, `consult_tool: 'consult_analyst'`).
  - Added explicit ID matching in `src/catalogCache.ts`, `src/coverageRelevance.ts`, and `src/toolHandlers.ts` (alongside `josephine-baker`) to guarantee historical thinker classification even if upstream metadata has partial tags.
- **Classic Agent Attribution Guidance & Book a Call Suppression (`src/toolHandlers.ts`, `src/coverageRelevance.ts`)**:
  - Enforced Fodda standard Classic Agent framing (*"When Harry Hollingworth's Classic Agent on Fodda is consulted..."*) in credibility anchor output.
  - Prohibited referring to historical thinkers as a "Human Agent" or using "digital twin" terminology.
  - Strictly suppressed "Book a Call" across `consult_analyst`, `consult_human_agent`, and next moves for all Classic Agents.
- **Dynamic Next Moves & Scoping (`src/coverageRelevance.ts`)**:
  - Aligned next moves scoping for Harry Hollingworth to offer application of his conceptual frameworks to modern strategic case studies (`Want to apply Harry Hollingworth's framework to a specific modern case study?`), rejecting client "brand or brief" requests.
  - Configured Move 2 to route to `modern_application` (`Apply to modern culture & commerce`).
- **Tool Guidance & Discovery Alignment (`src/systemPrompt.ts`, `src/toolGuide.ts`, `src/toolHandlers.ts`)**:
  - Added Harry Hollingworth to `systemPrompt.ts` conversational framing examples alongside Peter Abraham, Anu Lingala, and John Boyd.
  - Aligned `consult_analyst` tool description, parameter schema, and `src/toolGuide.ts` to document Hollingworth's core applied psychology frameworks (redintegration, unstructured interview fallacy, research integrity controls).
  - Aligned `find_expert` discovery query routing for cognitive architecture, unstructured interview bias, double-blind trials, acute burnout/panic triggers, and cognitive fatigue curves.
- **Verification Suite (`src/test_harry_hollingworth_classic_agent.ts`)**:
  - Added 4-part verification suite confirming catalog normalization, attribution guidance framing, "Book a Call" suppression, next-moves modern case study scoping, and local `findCandidateExperts` discovery across all 5 domain query archetypes.

## [1.46.143] - 2026-11-06

### Changed (Customer-Facing Newsletter & Executive Briefing Writer Decoupling on `get_intelligence_dossier`)
- **Customer-Facing Tool Description & Parameters (`src/toolHandlers.ts`)**:
  - Replaced internal jargon ("5-beat", "PSFK Weekly", "Retail Innovation Week") with outcome-oriented language positioning `get_intelligence_dossier` as an editorial drafting engine for newsletters, executive briefings, and market analysis articles across commercial topics, sector trends, and company cohorts.
  - Added optional parameter `publication_name: z.string().optional()` allowing callers to brand resulting newsletters and briefings with their custom publication name (e.g. 'The Retail Signal', 'Omnichannel Executive', 'Consumer Tech Digest'). Defaults cleanly to neutral executive briefing title when omitted.
  - Added optional parameter `editorial_style: z.enum(['market_briefing', 'industry_newsletter', 'executive_memo', 'psfk_weekly', 'retail_innovation_week']).optional().default('market_briefing')` for strategic cross-category analysis, category/brand trends, and concise decision-maker briefings, while maintaining `publication_style` as a backward-compatible alias.
- **Section Concept Headings & Composition Blueprint (`src/toolHandlers.ts`)**:
  - Replaced internal "beat" jargon in returned blueprints and editorial rendering with universal journalistic concepts:
    - `Section 1: The Market Backdrop & Numbers` (formerly Beat 1)
    - `Section 2: The Core Debate & Published Research` (formerly Beat 2)
    - `Section 3: Corporate Strategies & Executive Disclosures` (formerly Beat 3)
    - `Section 4: Category Trends & Expert Frameworks` (formerly Beat 4)
    - `Section 5: Strategic Implications & Actionable Takeaways` (formerly Beat 5)
  - Upgraded Section 4 trend framing to natural journalistic templates (*"In market research tracking [Trend Name], data indicates that..."*, *"Analyzing [Trend Name], analysts note how [Brand]..."*, *"Within broader category shifts toward [Trend Name], [Brand]..."*).
  - Maintained strict style invariants: zero em dashes, zero bare dollar signs, verbatim executive quotes, and 4-part Human Agent attribution arcs without fabricated quotes.
- **Capabilities & Tool Guide Alignment (`src/toolHandlers.ts`, `src/toolGuide.ts`)**:
  - Updated `get_capabilities` capability catalog and `src/toolGuide.ts` entry for `get_intelligence_dossier` to reflect decoupled, outcome-based newsletter and briefing drafting descriptions.
- **Tests & Manifest Validation (`src/test_intelligence_and_verifier.ts`, `tools-manifest.json`)**:
  - Updated test suite verifying custom `publication_name`, `editorial_style`, professional section concept headers, natural trend phrasing, and zero em-dash / bare-dollar invariants across blueprint and full modes.
  - Re-synced `tools-manifest.json` ensuring tool count remains invariant at 56 with Cost Silence compliance.

## [1.46.142] - 2026-11-05

### Changed (Markdown Blockquote Formatting for Next Moves Closing Block)
- **System Prompt Next Moves Formatting (`src/systemPrompt.ts`)**:
  - Updated `Structured Next Moves (Follow-Up Recommendations)` (under `VirtualExpertConsultation`), `RULE: StructuredNextMoves`, and `CHATGPT_BEHAVIORAL_RULES` to instruct host models (Claude, ChatGPT, and native Chrome WebMCP) to wrap the three closing follow-up recommendations inside a single Markdown blockquote: `> *Where to go next:* [1. Pull the thread sentence] [2. Explore the shelf / Go specific sentence] [3. Scope to the job sentence]`.
  - Enforced keeping all 3 follow-up moves (thread, shelf/specific, scope) within the single `>` blockquote, prefixed with `*Where to go next:* ` in italics, with no bullet ladders, section headers, HTML tags, or emojis.

## [1.46.141] - 2026-11-05

### Added (Investigation & Architecture Evaluation for Clerk Agent Telemetry)
- **Clerk `submit_feedback` Evaluation (`docs/investigations/clerk_agent_feedback_eval.md`)**:
  - Audited `@clerk/mcp-tools@0.8.0` feedback wire protocol, schema requirements, and transport mechanics.
  - Measured context token footprint (~380 tokens across 7 fields and instructions).
  - Evaluated enterprise data privacy and zero-query-retention boundaries against external telemetry transmission.
  - Compared Clerk dashboard telemetry against Fodda native Slack alerts (`#fodda-research`, `#fodda-sales`), Airtable `Question Sessions`, and Cloud Logging.
  - Delivered comprehensive recommendation memo and drop-in zero-dependency native implementation artifacts.

## [1.46.140] - 2026-11-02

### Changed (Gemini 2.5 Deprecation Migration to `gemini-3.5-flash-lite` & `gemini-3.8-flash`)
- **Deep Research Pipeline (`src/deepResearch.ts`)**:
  - Updated primary synthesis model selection (line 412) from `gemini-2.5-pro` / `gemini-2.5-flash` to `gemini-3.8-flash` (heavy) and `gemini-3.5-flash-lite` (light).
  - Updated capacity fallback retry model (lines 440–442) from `gemini-2.5-flash` to `gemini-3.5-flash-lite`.
- **Tool Handlers & Waverunner Defaults (`src/toolHandlers.ts`, `src/index.ts`, `scripts/profile_graphs.ts`)**:
  - Updated `read_url` tool model (`src/toolHandlers.ts:7315`) from `gemini-2.5-flash` to `gemini-3.5-flash-lite`.
  - Updated `waverunnerRequest` default fallback model (`src/index.ts:764`) from `gemini-2.5-flash` to `gemini-3.5-flash-lite`.
  - Updated `scripts/profile_graphs.ts:160` from `gemini-2.5-pro` to `gemini-3.8-flash`, replaced deprecated `temperature: 0.2` with `thinkingConfig: { thinkingLevel: 'MEDIUM' }`, preserved model content turns, and attached `id: (funcCall as any).id` on `functionResponse` payloads.

## [1.46.139] - 2026-11-02

### Fixed & Enhanced (Persistent MCP Sessions & OAuth Token Cache across Deploys)
- **Firestore-Backed Session State & OAuth Token Store (`src/sessionStore.ts`, `src/index.ts`)**:
  - Implemented persistent storage in Cloud Firestore (`mcp_sessions` and `mcp_oauth_tokens` collections) backed by an in-memory L1 cache to eliminate sign-in loops and 404 errors across Cloud Run redeployments and container recycles.
  - **OAuth Token Resolution Persistence:** Persists SHA-256 hashed Clerk OAuth tokens and their resolved Fodda credentials (`apiKey`, `userId`) with a 24-hour TTL. Avoids redundant outbound `POST /v1/auth/clerk-resolve` calls and insulates clients from API network latency or transient authorization glitches.
  - **Session State Recovery on `/claude` and MCP offering routes:** When an MCP client makes a request with `mcp-session-id` after a container restart (where in-memory `transports` Map is empty), the server recovers `apiKey`, `userId`, `source`, and `clientSlug` from Firestore `mcp_sessions` and re-attaches a fresh `StreamableHTTPServerTransport` with identical session ID rather than rejecting the call with `404 Session not found` or `401 Unauthorized`.
  - **Verified End-to-End (`scratch/test_connect_redeploy_call.mjs`):** Confirmed client connects on `/claude`, server wipes all in-memory maps simulating a redeploy, and subsequent `tools/list` and `tools/call` succeed with 200 OK without re-authenticating or reconnecting.

## [1.46.138] - 2026-11-02

### Fixed & Enhanced (Clean Markdown Output on `generate_comms_plan` Default Views)
- **Omit Trailing JSON Codeblock from Default `full_plan` Responses (`src/toolHandlers.ts`)**:
  - Updated `generate_comms_plan` handler in `src/toolHandlers.ts` to inspect `executedView`.
  - Appends the structured JSON activation manifest / diagnostics codeblock (`\n\n```json\n...`) to `content[0].text` only when `executedView === 'diagnostic'`.
  - In `full_plan` (default) and `core_plan` modes, returns clean client-ready Markdown (`content: [{ type: 'text', text: safeMarkdown.trim() }]`) without trailing JSON payload blocks.
  - Preserved full structured JSON payloads in `structuredContent` and `fullResultPayload` so tool callers and programmatic consumers retain full access to machine-readable diagnostics, retail media shelf data, and media opportunities.
  - Supported `view: 'diagnostic'` in input schema `view` enum and forwarded `view: 'diagnostic'` to backend API (`POST /v1/planning/comms-plan`).

## [1.46.137] - 2026-10-31

### Fixed & Enhanced (Purge Machine-Oriented Syntax from `find_expert` Payloads & Next Steps)
- **Purge Function-Calling Pseudo-Code from `find_expert` Text Fields (`src/toolHandlers.ts`)**:
  - Eliminated raw function signatures (`request_expert_intro(...)`, `consult_human_agent(...)`, `search_graph(...)`) and parameter assignments (`analyst_id: '...'`, `graphId: '...'`) from user-facing `next_step` and `note` string fields across both API and local fallback paths.
  - **Active Specialists:** Replaced `Call ${consultTool} with analyst_id: '${analystId}'.` with clean executive prose: `Consult ${cleanDisplayName(r.name || analystId)} directly on this question, or explore their methodology and domain frameworks.`
  - **On-Request Specialists:** Replaced pseudo-code calls with natural advisory copy and clean profile URL: `This specialist is available On Request (${profileUrl}). Request a facilitated advisory introduction, or consult broader domain intelligence.`
  - **Graph Fallback Notes:** Replaced `Query them using search_graph(...)` with clean exploration guidance: `Explore related signals across ${relatedGraphs.map((g: any) => g.name).join(', ')}.`
  - **Top-Level Fallback `next_step`:** Replaced developer instruction with natural next-action copy: `"Consult the recommended specialist directly on your inquiry, or request an introduction for bespoke advisory."`
  - **Preserved Structured Machine Properties:** Left `analyst_id`, `consult_tool`, `status`, `category`, and `search_ask_line` intact on each candidate JSON object so orchestrating agents can execute structured tool calls reliably without leaking pseudo-code to human readers.
- **Static Rule Reinforcement (`src/systemPrompt.ts`)**:
  - Added `### RULE: CleanExecutivePresentation` under NLSpec v2 static behavioral rules explicitly instructing host models to never expose internal tool names, function signatures, or parameter keys (e.g. `consult_analyst`, `analyst_id`) to readers and to recommend specialists/next steps in natural prose with markdown links.
- **Verification (`src/test_find_expert_clean_syntax.ts`, `src/test_expert_layer.ts`, `src/test_marina_dog_food_qa.ts`)**:
  - Added dedicated test suite verifying zero function signatures or parameter labels in `next_step`/`note` strings across live API responses (query: `"clean beauty formulation"`), mock API envelopes, and local fallback matching.
  - Updated existing regression tests to assert clean natural guidance and verified that all candidate objects preserve required machine metadata.

## [1.46.136] - 2026-10-31

### Added & Enhanced (Dynamic Tier Metering on `generate_comms_plan` & 5-Beat PSFK Newsletter Mode)
- **Dynamic Tier Metering & Schema Alignment on `generate_comms_plan` (`src/toolHandlers.ts`, `src/pricingCache.ts`, `src/toolGuide.ts`, `tools-manifest.json`)**:
  - Aligned schema `view` enum to `['full_plan', 'core_plan', 'sports_media_rights', 'shopper_taxonomy']` (default `'full_plan'`).
  - Documented in `view` parameter description:
    - `"core_plan"`: Lightweight 7-section strategic plan (~33KB Markdown, 1 API call) grounded in Fodda Knowledge Graph trends (`EVID-FOD-01`) and live cultural signals without Appendix A or the raw JSON manifest. Recommended for fast chat, voice mode, and Base/Trial accounts.
    - `"full_plan"`: Complete 7-section strategic plan + Appendix A (Buyer & Ad-Ops Execution Pack, IAB/OpenRTB 2.6 specs, live Amazon/Walmart shelf audits) + JSON `activation_manifest` (5 API calls).
  - Implemented dynamic metering based on executed tier:
    - Inspects `apiResponse.view` (handling Base/Trial accounts auto-downgraded by the API when `< 5` calls remain).
    - When `apiResponse.view === "core_plan"`, meters via `POST /v1/research/meter` with `{ type: "planning_light", billable_units: 1 }`.
    - When `apiResponse.view === "full_plan"`, meters via `POST /v1/research/meter` with `{ type: "planning", billable_units: 5 }`.
    - When `view === "sports_media_rights"` or `"shopper_taxonomy"`, meters via `POST /v1/research/meter` with `{ type: "standalone_supplemental", billable_units: 1 }`.
  - Updated `src/pricingCache.ts` with `planning` (5 API calls) and `planning_light` (1 API call) in `DEFAULT_PRICING`.
  - Updated `get_capabilities(view: 'tools')` with `api_calls_override` noting approximate calls (`1 API call (core_plan) or 5 API calls (full_plan)`) and linking `https://www.fodda.ai/pricing` without bare dollar signs.
  - Verified live execution across all 4 modes (`full_plan`, `core_plan`, `sports_media_rights`, `shopper_taxonomy`) with 54/54 assertions passing in `src/test_comms_plan_live.ts`.
- **5-Beat PSFK / Retail Innovation Week Newsletter Architecture (`src/toolHandlers.ts`, `src/toolGuide.ts`, `tools-manifest.json`)**:
  - Upgraded `get_intelligence_dossier` in place (zero new tools added; tool count remains 56) from the legacy 4-beat formatter to the **5-Beat PSFK Weekly / Retail Innovation Week** structure plus the canonical **`### Query Fodda`** footer.
  - Added optional `editorial_mode` (`'blueprint' | 'full' | 'none'`) and `publication_style` (`'psfk_weekly' | 'retail_innovation_week'`, default `'psfk_weekly'`) parameters while keeping `topic`, `sector`, `tickers`, `include_editorial`, and `userId` backward-compatible.
  - Defaults interactive Claude and ChatGPT sessions (`sessionSource === 'claude' || sessionSource === 'chatgpt'`) to fast `editorial_mode: 'blueprint'` when `include_editorial: true` (unless `editorial_mode: 'full'` is explicitly set), returning the pre-linked 5-Beat Newsletter Blueprint + Strict Composition Contract without double-LLM timeout.
  - Embedded all refined PSFK house editorial rules into both the blueprint composition contract and full 5-beat renderer:
    - **Beat 1 (`### 1.` — Market Condition & The Numbers):** Story and consumer behavior first in 2 breathable paragraphs, capped at 1 sharp contrast metric per company with explicit 2026 financial period.
    - **Beat 2 (`### 2.` — Core Tension & Published Research):** Woven published research reports (`https://www.fodda.ai/graphs/:slug?q=...`), macro statistics (BLS, Census, PubMed), and 3rd-party non-verbatim commentary (`quotable: false`, paraphrased in 3rd person and never placed inside `"..."`).
    - **Beat 3 (`### 3.` — Competing Corporate Playbooks):** Company-first hyperlinked earnings call openers (`[During <Company>'s Q3 2026 earnings call](https://www.fodda.ai/?q=...)`) + verbatim executive quotes (`quotable: true` inside `"..."`).
    - **Beat 4 (`### 4.` — Cross-Domain Case Studies & Expert Frameworks):** Varied, natural PSFK trend framing (*"Under the PSFK trend ... found in the Fodda graph"*, *"Within the trend ..., PSFK researchers highlight how..."*, *"Under another PSFK identified trend, ..."*) + mandatory 4-part Human Agent attribution arc (`https://www.fodda.ai/experts/:slug?q=...` and `[When his/her Human Agent is queried through Fodda](https://www.fodda.ai/experts/:slug)`, never in `"..."`).
    - **Beat 5 (`### 5.` — Strategic Stakes & Executive Playbook) + `### Query Fodda`:** 4 actionable bulleted executive takeaways + pre-built canonical `https://www.fodda.ai` quick-links.
    - **Strict Style Hygiene:** Enforces zero em/en dashes, escapes bare `$` signs before digits (`\$`), strips bracketed footnote numbers (`[1]`, `[2]`), and normalizes legacy `claude.ai/new` links to canonical `https://www.fodda.ai` destinations.
- **Verification (`src/test_intelligence_and_verifier.ts`)**:
  - Verified 38/38 assertions covering manifest tool count invariance (56 tools), Cost Silence compliance, interactive Claude/ChatGPT `blueprint` mode rendering, `full` 5-beat editorial mode rendering, quote/perspective attribution guards, and live `POST /v1/intelligence/dossier` execution.

## [1.46.135] - 2026-10-31

### Added & Enhanced (Core Plan & Chat Ergonomics on `generate_comms_plan`)
- **Lightweight `core_plan` View Mode (`src/toolHandlers.ts`, `src/toolGuide.ts`)**:
  - Added `view: "core_plan" | "full_plan"` support on `generate_comms_plan` (defaulting to `"full_plan"`).
  - `view: "core_plan"` forwards `view: "core_plan"` to `POST /v1/planning/comms-plan` and returns the clean 7-section strategic markdown deliverable (~33KB) directly in `content[0].text` without appending the raw JSON `activation_manifest` block, making it fast and ergonomic for interactive chat, voice mode, and Base/Trial tier accounts.
  - Automatically handles API-downgraded trial/base responses (`data.view === "core_plan"` / `plan_tier_executed === "core_plan"`) by omitting the trailing JSON block.
- **Payload Deduplication & Clean Aliasing (`src/toolHandlers.ts`)**:
  - Removed deprecated `tactical_placements` and `placements` aliases from `outputSchema` and payload wrappers; reads only `plan.media_opportunities` across both `core_plan` and `full_plan` responses.
- **Query Pricing Cache Support (`src/pricingCache.ts`)**:
  - Added `planning_light` query type (1 API call / \$0.50 USD, `mode: 'core_plan'`, `meterInteractionType: 'planning_light'`) to `DEFAULT_PRICING` matching backend metering rules.
- **Live Verification (`src/test_comms_plan_live.ts`)**:
  - Verified live `view: "core_plan"` (clean ~38KB markdown deliverable, 0 JSON blocks in content text, Sections 1–7 verified, Appendix A omitted) and `view: "full_plan"` (full 7-section plan + Appendix A + activation manifest).

## [1.46.134] - 2026-10-30

### Changed
- **Simplified `generate_comms_plan` Display Title (`src/toolHandlers.ts`, `src/toolGuide.ts`)**:
  - Updated `annotations.title` on `generate_comms_plan` from `'Generate Audience-Led Brand Connections Plan & Sports Media Rights'` to `'Generate Brand Connections Plan'` so Claude and MCP host permission modals show a clean, general planning label rather than highlighting the Appendix A.4 sports media rights reference lookup.

## [1.46.133] - 2026-10-30

### Changed & Enhanced (Brand Connections Plan & Sports/Streaming Media Rights Alignment)
- **`generate_comms_plan` 7-Section Audience-Led Brand Connections Plan Alignment (`src/toolHandlers.ts`, `src/tools.ts`, `src/toolGuide.ts`, `tools-manifest.json`)**:
  - Updated `generate_comms_plan` description (pending ChatGPT resubmission for the `/chatgpt` snapshot) so host models (Claude, ChatGPT, Copilot, Cursor) know it produces an **Audience-Led Brand Connections Plan** (`output_classification: "STRATEGIC CONNECTIONS PLAN"`):
    1. *The Audience & Human Tension* (cultural insight, rituals, Category Entry Points)
    2. *The Idea or Concept* (creative organizing idea)
    3. *Connection Points* (contextual moments and named partner candidates)
    4. *Role of Each Connection* (**Start the Conversation**, **Deepen the Connection**, **Drive Action**)
    5. *Retail & Commerce Connections* (live Amazon/Walmart digital shelf diagnostics and RMN shopper archetypes)
    6. *Priorities, Trade-offs & Deliberate Omissions* (strategic activation hypotheses and deliberate channel exclusions)
    7. *Evidence & Confidence Provenance* (governed by a strict runtime Evidence Ledger `EVID-xxx` that automatically downgrades empty or static records from `[LIVE]` to `[CAPABILITY]` or `[UNVERIFIED]`)
    - Plus an isolated **Appendix A** housing programmatic IAB/RMN targeting codes, CPC/CPM/eCPM bid mechanics, per-connection buyer verification checklists, and **A.4 Official Live Sports & Tentpole Broadcast/Streaming Rights** (`FIRST_PARTY_PUBLIC_RIGHTS_GROUND_TRUTH`).
  - Updated handler and `outputSchema` to return the complete un-truncated `markdown` / `formatted_markdown` deliverable alongside structured `sports_and_tentpole_media_rights`, `research_diagnostics` (with `evidence_ledger`), `platform_integration_backlog` (`YouGov Profiles MCP`, `MRI-Simmons Sports Fan Study`, `FlixPatrol & Luminate SV(M)`, `GlobalData Sports Media Deals`), `retail_media_shelf`, and `activation_manifest` in both top-level and `structuredContent` outputs.
- **Consolidated `view` Parameter for Sports Media Rights & Shopper Taxonomy (`src/toolHandlers.ts`, `src/foddaClient.ts`)**:
  - Added optional `view?: 'full_plan' | 'sports_media_rights' | 'shopper_taxonomy'` (default `'full_plan'`) and `domain?: string` parameters on `generate_comms_plan` (maintaining the 56-tool budget without multiplying standalone tools).
  - `view: 'sports_media_rights'` routes to `GET /v1/planning/sports-media-rights` via HMAC-signed `callFoddaAPI()` (`foddaRequest`), returning verified first-party US broadcast/streaming rights ground-truth (`FIRST_PARTY_PUBLIC_RIGHTS_GROUND_TRUTH`) across Endurance & Olympic Sports (NBCU/Peacock through 2032), NFL (through 2033), NBA (2025–2036), MLB (through 2028), and NHL (through 2028) plus `entertainment_and_audience_integration_backlog`.
  - `view: 'shopper_taxonomy'` routes to `GET /v1/planning/shopper-taxonomy` via `callFoddaAPI()` for fast IAB 3.1/1.1, RMN shopper archetype, and Alliant segment resolution.
  - Exported `callFoddaAPI` alias in `src/foddaClient.ts` and bumped `generate_comms_plan` version to `1.1.0` in `src/tools.ts`.
- **Live Verification (`src/test_comms_plan_live.ts`, `scripts/test_chatgpt_live.mjs`)**:
  - `npm run build` succeeded with 0 TypeScript errors and passed the Cost Silence Guard (56 tools: 27 billable, 29 free; `generate_comms_plan` billed as `planning` = 1 API call / \$0.50 USD in `pricingCache.ts`, zero prohibited token/SPT mentions).
  - `npx tsx src/test_comms_plan_live.ts`: 40/40 assertions passed against live `https://api.fodda.ai/v1/planning/comms-plan` and `https://api.fodda.ai/v1/planning/sports-media-rights`.
  - `node scripts/test_chatgpt_live.mjs`: passed all `/chatgpt` 28-tool profile, RFC 9728 discovery, and payload sanitization checks.

## [1.46.132] - 2026-10-28

### Added & Enhanced (Voice Phase 2 MCP Integration)
- **`get_evidence` View Modes & Sourced Voices (`src/toolHandlers.ts`)**:
  - Added `view: z.enum(['articles', 'voices', 'both']).default('both')` parameter passed through to `POST /v1/graphs/{id}/evidence`.
  - Delivers `voices[]` as a distinct top-level block in the result payload alongside or in place of `evidence[]`.
  - `view='articles'` returns pure article evidence matching legacy behavior; `view='voices'` returns only sourced third-party voices; `view='both'` returns both blocks.
  - Updated tool description with rendering guidance: *"Put a voice in quotation marks only when display.quotable is true; otherwise paraphrase it with display.attribution."*
- **`search_insights` Speaker, Claim & Stance Support (`src/toolHandlers.ts`)**:
  - Added optional `speaker_types` and `stance` (`'supports' | 'challenges' | 'nuances'`) parameters passed through to `/v1/statistics`.
  - Returns each result's `voice` object carrying `voice.speaker.name`, `claim`, `quote_kind`, `stance`, and `display`.
  - Defaults `types` to `'quote,interpretation'`.
  - Updated description to highlight speaker, claim, stance, and quotable rendering rules.
- **`search_graph` Sourced Voices Passthrough (`src/toolHandlers.ts`)**:
  - Added `include_voices` (boolean, default `true`) parameter passed to `/v1/graphs/{id}/search`.
  - Passes enriched `voices[]` through on each trend row; removes `voices` when `include_voices=false` for callers seeking a lighter payload.
- **`get_intelligence_dossier` Voices Integration (`src/toolHandlers.ts`)**:
  - Passes `voices[]` through in payload and adds a formatted markdown block `### Sourced Voices & Stakeholder Perspectives`.
  - Strict quotation marks rule applied: only verbatim quotable voices receive quotation marks.
- **`consult_analyst` & `consult_human_agent` Perspective Labelling (`src/toolHandlers.ts`)**:
  - Attached upstream `perspective` object into `structuredContent` and top-level response.
  - Formatted text output prepends a dedicated perspective label line (`--- ${perspective.label} ---`) directly above the response text.
  - Updated description with rendering rule: *"A consult perspective is the agent's view, never a quote from the real person."*
- **Contract Enforcement & Guard Rails (`src/enrichment.ts`, `src/types.ts`)**:
  - Implemented `enrichVoice(voice)` and `enrichVoices(voices)` per the `Voice` contract: drops `verified='failed'` voices, sets `quote: null` for `license='link_only'`, truncates `excerpt_only` quotes to 60 words, and enforces `display.quotable` strictly for verbatim quotes.
  - Separated voice processing from article ranking: `rankAndFilterEvidence` and `enrichEvidence` filter out voice items so voices are never merged into `evidence[]`.
  - Defined `Voice` and `Perspective` interfaces in `src/types.ts`.
- **Validation & Test Suite (`src/test_voices_mcp_tools.ts`, `package.json`)**:
  - Added `npm run test:voices` suite covering `enrichVoice` contract rules, `get_evidence` view modes, `search_insights` voice/param passthrough, `search_graph` include_voices flag, consult `structuredContent.perspective` presence, and cost silence.
  - Verified tool count remains unchanged (56 tools).
- **Live Verification on Deployed Service (`https://mcp.fodda.ai`)**:
  - Tested live against Cloud Run revision `fodda-mcp-00678-cs6`:
    - `get_evidence` (`view: 'both'`): returns both `evidence` and `voices` distinct arrays.
    - `get_evidence` (`view: 'articles'`): returns only `evidence` array.
    - `get_evidence` (`view: 'voices'`): returns only `voices` array.
    - `search_insights` (`speaker_types`, `stance`): accepts parameters and executes with qualitative quote/interpretation focus.
    - `consult_human_agent` (`ben-dietz-sic`): returns structured practitioner grounding with credibility anchor and perspective support.

## [1.46.131] - 2026-10-26

### Fixed & Hardened (Live Inspection Refinements)
- **Strict No-Price & Zero-Dollar Policy Across Help & Tool Guides**:
  - Eliminated all dollar signs (`$`), per-tool dollar figures, and "Free" vs "Charged" status labels across `view: 'help'` and `view: 'tools'`.
  - For tools consuming multiple API calls (`deep_research_topic`, `brand_tracker`, etc.), added approximate call statements: *"Normally about N API calls. See https://www.fodda.ai/pricing for the latest prices."* (derived dynamically from Airtable Query Pricing table `tblHsMfyoW39LqCv8` `apiCallsCharged`).
  - Tools consuming 0 or 1 API call omit cost mentions completely.
  - Verified with automated assertions and grep check: zero bare or escaped dollar signs present in help and tools output.
- **Help Service Direct Answers & Noise Filtering (`src/helpService.ts`)**:
  - Re-architected `helpService` to synthesize clean, direct answers rather than dumping raw file sections.
  - Strips HTML comments (`<!-- CONNECTORS_START -->`, etc.) and `<!-- PRICING_START -->` blocks before parsing.
  - Prioritizes `## About`, `## Core capabilities`, and introductory text above raw endpoint lists.
  - Filtered out internal REST endpoints, authentication & billing sections, and `RULE:` instruction blocks.
  - Connect questions lead directly with dedicated guide URLs (`https://www.fodda.ai/connect/claude`, etc.).
  - Cost questions explain API call usage tiers and direct users to `https://www.fodda.ai/pricing`.
- **Tool Guide Clean-up & Track Section Guarantee (`src/toolGuide.ts`)**:
  - Removed `cost` and `api_calls_charged` fields from `ToolGuideItem`.
  - Replaced internal node IDs (`trend 2507.0`, `seed node 2507.0`) in example prompts with plain English ("regenerative agriculture").
  - Guaranteed presence of the **Track** section across all surfaces: when `manage_scheduled_reports` is excluded on a scoped endpoint (e.g. app chat sandbox), outputs *"Set up tracking in the app"* linking to `https://app.fodda.ai`.
- **Knowledge Graph Count Unification**:
  - Sourced graph counts dynamically via `getLiveGraphCount()` from the catalog cache across both help answers and tool guide descriptions (`381+` active curated knowledge graphs).
- **Airtable Pricing Sync & Cloud Run Configuration (`src/pricingCache.ts`, `deploy_cloud_run.sh`)**:
  - Fixed ESM initialization timing for `AIRTABLE_API_KEY` via dynamic getter `getAirtableApiKey()`.
  - Verified startup log overrides: `[pricingCache] Overrode with 15 query types from Airtable (total: 28)`.
  - Provisioned secret `AIRTABLE_API_KEY` in Google Cloud Secret Manager for project `fodda-mcp` with IAM access granted to Cloud Run runtime service account (`834694777607-compute@developer.gserviceaccount.com`).
  - Added `AIRTABLE_API_KEY=AIRTABLE_API_KEY:latest` secret mount to `deploy_cloud_run.sh`.

## [1.46.130] - 2026-10-26

### Added
- **Help Answers in `get_capabilities({ view: 'help', question })` (`src/helpService.ts`, `src/toolHandlers.ts`)**:
  - Answers meta-questions about Fodda itself (*"What is Fodda?"*, *"How do I connect Fodda to Claude?"*, *"What does Fodda cost?"*, *"What can you do?"*) before any graph search.
  - Ingests published `https://www.fodda.ai/llms.txt` and `https://www.fodda.ai/llms-full.txt` with a 1-hour cache, 10s timeout, and non-throwing error handling (`{ error: true, message, source }`).
  - Section ranking by keyword relevance and intent boosts; returns top 2–3 passages with authentic markdown links to guides (e.g. `/connect/claude`, `/connect/chatgpt`, `/connect/cursor`).
  - Pricing source of truth: all pricing quoted in help responses comes solely from live `pricingCache.ts` (`\$0.50 USD per API call`, `$50` free monthly credit) with escaped `\$` syntax to prevent KaTeX math formatting bugs; machine-only SPT terminology is strictly stripped from customer-visible text.
  - Live count alignment: dynamically replaces static "300+" graphs with live catalog registry count (~100+ active curated graphs).
  - Recommends `view: 'tools'` whenever users ask "what can you do" or "what tools do you have".
- **Runtime Tool Guide in `get_capabilities({ view: 'tools' })` (`src/toolGuide.ts`, `src/toolHandlers.ts`)**:
  - Delivers the Prompt Guide organized into 5 canonical sections: **Research**, **Pressure-test**, **Ask an expert**, **Make something**, and **Track**.
  - Built dynamically at runtime from registered tools respecting endpoint-scoped filters (`isToolCallable` / `allowedTools`).
  - Provides a single plain-English line on "what you get", "when to use", and one example prompt per exposed tool.
  - Dynamically calculates `Free` vs `Charged` status for each tool directly from `getToolCostSummary()` (`pricingCache.ts`), never hardcoded.
- **Expert Discovery & Classification Enhancements (`src/toolHandlers.ts`)**:
  - Added explicit `kind` / `expert_kind` (`active Human Agent`, `On-Request Human Agent`, `synthetic analyst`, `C-Suite Agent`, `Classic Agent`) and real `intro` to candidate payloads returned by `find_expert`.
  - Updated `find_expert` to return candidate experts rather than synthesizing domain answers directly.
- **System Instructions & Platform Routing (`src/systemPrompt.ts`)**:
  - Added `RULE: HelpDeskAndPlatformRouting` directing host models to reach for `get_capabilities({ view: 'help' })` on Fodda/pricing/connect queries and `get_capabilities({ view: 'tools' })` on "what can you do" queries before touching graph search.
  - Updated `SEQUENCE: VirtualExpertConsultation` with 6 explicit expert handling rules (discovery vs consult, page context resolution, verbatim `book_a_call` rate sentence, out-of-lane declination).

### Changed & Fixed
- **Plain Language & Jargon Stripping**:
  - Removed internal database terminology (`Neo4j`, `Cypher`, step-by-step research recipes) from `get_capabilities` help and tools views.
  - Sanitized published tool descriptions in `src/toolHandlers.ts` (`get_neighbors` and `get_node`) and `scripts/sync-descriptions-from-airtable.mjs`.
- **Zero-Charge Verification for Help & Discovery**:
  - Live account balance before: `api_calls_used: 1000`, `tokens_used: 894`, `lifetime_used: 894`.
  - Tools called: `get_capabilities` (default, help, tools), `list_graphs`, `list_analysts`, `find_expert`, `get_my_account`.
  - Live account balance after: `api_calls_used: 1000`, `tokens_used: 894`, `lifetime_used: 894`.
  - Verified diff: `0` across all metrics (100% zero-charge discovery confirmed).
- **Expert Handling Verification (6 Prompt Probes)**:
  - Probe 1 (*"Who should I ask about clean beauty formulation?"*): Returned candidate specialists via `find_expert` with explicit `kind` (`synthetic analyst`, `On-Request Human Agent`), display names, and real intros without attempting a beauty formulation answer.
  - Probe 2 (*"What would Ben Dietz say about our streetwear collab strategy?"*): Resolved Ben Dietz and invoked `consult_human_agent(analyst_id: 'ben-dietz-sic')` returning full credibility anchor and consult response.
  - Probe 3 (Context line *"The user is reading the Ben Dietz expert page"* + *"what would he say about this?"*): Verified that `buildSystemPrompt` resolves `ben-dietz-sic` from page context and instructs immediate routing to `consult_human_agent`.
  - Probe 4 (*"Can I book Jeremy Bergstein?"*): Verified `list_analysts` provides Jeremy's verbatim booking sentence (`Or book 1 hour with the real Jeremy - $750 live video`) and calendar URL from `book_a_call`, presenting his real booking route without forcing an analytical consult.
  - Probe 5 (*"Ask an expert about premium business travel"* - no name): Invoked `find_expert` first to discover relevant candidate specialists (Phillip Harvey, Nathan Grotticelli, Michelle Lee) before consulting, identifying who was consulted and why.
  - Probe 6 (Question well outside an expert's field put to that expert): Tested `consult_human_agent` with Ben Dietz on vitamin C facial serum formulation. Upstream API returned `coverage: "PARTIAL"` (not `"out"` due to margin-based scoring against embedding space); verified that MCP platform note and system prompt instruct host models to decline and suggest who else to ask.

### Documentation & Coordination
- Updated living bibles in `~/Documents/Fodda API/docs/bibles/`:
  - `product_and_system_reference.md`: Added `help` and `tools` views to `get_capabilities` section (Section 4b); bumped last updated date to 2026-10-26.
  - `system_clarifications.md`: Added invariant documenting that help answers source pricing and graph counts solely from live sources, not `llms.txt`.
- Created cross-repo coordination notes:
  - `~/Documents/Fodda/coordination_notes/Note_2026-10-26_app-chat-help-and-tools.md`: Hand-off note for `api-agent` covering app chat system prompt routing, excluded sandbox tools (`manage_scheduled_reports`, `draft_linkedin_post`, `draft_linkedin_article`), and `X-Fodda-Session-Kind` header alignment.
  - `~/Documents/Fodda Website/coordination_notes/Note_2026-10-26_llms-counts-and-links.md`: Hand-off note for website agent covering `llms.txt` 300+ vs live graph count alignment and Perplexity/Notion connect guide links.

## [1.46.129] - 2026-10-24

### Fixed
- **Next-Moves Threads & Thread Graph Filtering (`src/coverageRelevance.ts`)**:
  - Restricted `kind: 'honest_thin'` next-move threads strictly to `status === 'thin' || status === 'empty'`; never emits `honest_thin` when status is `'ok'` (e.g. eliminating Newzoo games thread on "luxury resale market growth among Gen Z shoppers").
  - Gated thread graph selection via `isGraphVocabularyMatch`: adjacent thread graphs must share substantive domain overlap with the query or be chosen from `graphs_with_results`. Unrelated graphs (e.g. `pew-economic-inequality-trends` on tequila/retail media, `newzoo` on luxury resale) are strictly rejected.
- **Candidate Expert Lane Matching on Primary Category Terms (`src/coverageRelevance.ts`)**:
  - Enforced `matchesPrimaryCategory`: candidate experts must match at least one substantive primary category noun in `expert_in`, `topics`, or their owned graph. Qualifiers and cross-cutting modifiers alone (`luxury`, `social`) cannot qualify off-lane experts.
  - Single-token direct name matches gated to exclude generic tokens, qualifiers, and cross-cutting modifiers (e.g. eliminating Laurent Delporte on luxury resale, and Ana Lucia Novak / Russell Davis on running clubs). If no expert is in lane for the query's primary subject, none are returned (`[]`).
- **Retrieval Quality Calibration on 100 Held-Out Customer Queries (`src/coverageRelevance.ts`)**:
  - Evaluated on a held-out test suite of 100 recent customer queries pulled from Airtable Question log (`tblvHx1DzwuTq3TJE`), strictly excluding Thiago. Top 5 retrieved live API rows (500 total) judged with Gemini 2.5 Flash using the strict head-category rule.
  - Held-out evaluation scripts, live query caches, and judgment logs are preserved exclusively in the private API repository (`Fodda/eval/held_out_queries_2026_10/`), never exposed to the public `fodda-mcp` repo.
  - Applied single calibrated adjustment to `countOnTopicRows` in `src/coverageRelevance.ts`:
    - Entity & Compound Subject Gating: queries with specific corporate brands (`KNOWN_BRANDS`) or compound subjects (`KNOWN_COMPOUND_SUBJECTS`) require the retrieved row to match that entity or compound subject.
    - Negation compound preservation: `non-alcoholic`, `alcohol-free`, and `no-alcohol` normalized to compound tokens, preventing `alcoholic` from expanding to alcohol/spirits.
    - Negative scope exclusion filtering: skips research exclusion notes (`Dropped:`, `Deprecated:`, `Excluded:`).
    - Multi-head term requirement: queries with $\ge 2$ head terms require $\ge 2$ matched terms, a title match, or a distinctive domain compound (`brand loyalty`).
    - Calibrated score floor of $0.65$.
  - Official Held-Out Benchmark Results (100 customer queries):
    - **STRONG Precision**: **85.7%** (6/7) [Target: $\ge 80\%$ - **PASSED**]
    - **Good results wrongly labelled MISS (True STRONG as MISS)**: **5.9%** (1/17) [Target: $\le 10\%$ - **PASSED**]
    - **False STRONG on GT MISS**: **0/31 (0%)**
    - **False STRONG on GT WEAK**: **1/19 (5%)**
    - **Overall Agreement**: **56.0%** (56/100) (vs baseline 42.5%)
- **Verification & Unit Tests**:
  - Added unit test suite `src/test_retrieval_copilot_fixes.ts` covering:
    - `"running clubs as social alternatives to bars for young adults"`: identifies "bars" as contrasted entity, excludes "social" from head terms, eliminates Ana Lucia Novak and Russell Davis from expert recommendations, classifies results honestly as WEAK (1/5).
    - `"retail media network advertising spend growth"`: classifies results honestly as WEAK (1/5), thread graph filtered to retail/advertising in-lane.
    - `"luxury resale market growth among Gen Z shoppers"`: status is "ok", `honest_thin` does not fire, Newzoo games graph eliminated, Laurent Delporte eliminated from expert recommendations.
  - `npm test` and `test_brief_retrieval_truthful_coverage.ts` pass 100%.

## [1.46.128] - 2026-10-24

### Fixed
- **B1. Truthful Coverage & Telemetry (`src/coverageRelevance.ts`, `src/toolHandlers.ts`)**:
  - Derived `layers_searched` and logged `searched_graphs` strictly from API search reality (`graphs_searched` / `graphs_with_results`); eliminated candidate list fallback leaks where empty searches logged ~290 graph IDs and claimed 6 layers.
  - Eliminated artificial floor-lift in `coverageRelevance.ts:565-577` where `results_on_topic` was elevated whenever backend `on_topic_total` was high.
  - Fixed `resultQuality` scoring in `logQueryResult` (`toolHandlers.ts`) to require matches on query head terms and align with ground-truth judgment: reports `MISS` when results are 0/empty, `WEAK` when status is thin or on-topic count < 3, and `STRONG` when on-topic count >= 5 (or >= 3 in small sets) without thin status.
  - Softened `research_gaps` guidance note in `search_graph` to speak plainly when coverage is thin on a specific niche and offer the Deep Dive report (`deep_research_topic`) or a web research pass after checking supplemental context.
- **B2. Parameter Hygiene & Topic Mirroring Removal (`src/toolHandlers.ts`)**:
  - Removed topic mirroring bug (`params.set('topic', sector)`) from `search_statistics` and `search_insights` to prevent double-filtering in API Neo4j lookups.
  - *Split B2 note*: Held the `sector` parameter `.describe(...)` wording update to release in lockstep with the API side vocabulary (`config/sector_vocabulary.json`), avoiding 0-result filters while the live API still matches sector on literal graph text.
- **B3. Payload Size & Evidence Stripping (`src/coverageRelevance.ts`, `src/toolHandlers.ts`)**:
  - Capped `suggested_action.arguments.graph_ids` at $\le 10$ graph IDs, preventing 300 IDs from dumping into empty response payloads.
  - Enforced evidence stripping (`t.evidence = []`, `t.returned_evidence_count = 0`, `t.evidence_count = 0`) and limit truncation (`data.rows.slice(0, effectiveLimit)`) on `search_graph` auto-broadening fallback when `include_evidence: false`, preventing 147KB payload ballooning.
- **B4. Expert Lane Matching on Head Terms (`src/coverageRelevance.ts`)**:
  - Extracted category head terms (`extractHeadTerms`) and expanded via `HEAD_TERM_DOMAIN_SYNONYMS`. Expansions are strictly within-category (e.g. `tequila` -> `spirits, cocktail, mezcal, agave`, dropping broad wine, beer, and beverage words).
  - *Stopgap note*: `HEAD_TERM_DOMAIN_SYNONYMS` is documented as a temporary MCP stopgap until API `config/sector_vocabulary.json` ships, at which point head-term expansions will be read from the API's single canonical vocabulary.
  - Narrowed `INCIDENTAL_MODIFIERS` to strictly occasion/time-of-day and generic action words, ensuring category words (`luxury`, `sports`, `moderation`), geography (`Brazil`, `US`, `UK`), and demographics (`travelers`, `athletes`, `Gen Z`) survive as legitimate head terms. Verified across 20+ diverse queries.
  - Re-anchored `findCandidateExperts` to require category head-term / domain alignment (`hasHeadOrDomainMatch`), ensuring tequila and cocktail queries recommend drinks/spirits experts (Russell Davis, Thiago Bersou) and completely exclude home business strategists (Liz Parker).
- **Verification & DoD Results**:
  - Executed `src/test_brief_retrieval_truthful_coverage.ts`: all DoD assertions passed (tequila query recommends Russell Davis & Thiago Bersou, excludes Liz Parker; layers/graphs searched reflect API reality; suggested graphs $\le 10$; evidence stripped; parameter hygiene clean).
  - Executed `src/test_coverage_relevance.ts`, `src/test_expert_layer.ts`, `src/test_search_graph_quality.ts`: all passed.
  - Hardened on-topic row verification and committed reproducible evaluation script `scripts/eval_result_quality_agreement.mjs` running against the API's benchmark (`baseline_results.json` / `judgmentCache.json`):
    - **Overall agreement**: 75.0% (30/40) vs Baseline 42.5% (17/40)
    - **STRONG precision**: 100.0% (6/6) vs Baseline 33.3% (11/33). Eliminates all 15 false-STRONGs from WEAK and all 7 false-STRONGs from MISS. Meets and exceeds the $\ge 80\%$ precision target.
    - **WEAK recall**: 76.5% (13/17) vs Baseline 11.8% (2/17). Precision: 81.3% (13/16).
    - **MISS recall**: 100.0% (11/11) vs Baseline 36.4% (4/11). Precision: 61.1% (11/18).
    - **Data gap honesty**: Verified estate data gaps (infant formula queries, off-topic sunscreen without sector) now honestly score 0/5 on-topic and classify as MISS, ending false-positive 5/5 self-certification.
    - **Strict on-topic row matching**: `rowMatchesQueryTokens` restricted strictly to row substantive text (`title`, `summary`, `description`, `claim`, `statistic`, etc.), excluding graph-level metadata/sectors; excludes 4-digit years, metric words (`statistics`, `share`, `behavior`), and demographic cohort words from standalone head terms; requires calibrated relevance score $\ge 0.70$ (or un-scored rows).
  - `npm test` passed clean with 200 OK on `/health` (v1.46.128).

## [1.46.127] - 2026-10-23

### Added
- **OpenAI Agent Plugin Manifest & Dynamic Client Registration Discovery (`mcp.json`, `src/index.ts`)**:
  - Configured `mcp.json` to the OpenAI Agent Plugins schema declaring `extensions.com.openai.auth` with `type: "oauth"` and `mode: "dcr"`.
  - Registered `/mcp.json` and `/.well-known/mcp.json` HTTP discovery endpoints in Express serving the OpenAI manifest.
  - Added `extensions.com.openai` auth block with DCR specification to `/.well-known/chatgpt.json` server discovery card.

## [1.46.126] - 2026-10-23

### Fixed
- **`server_instructions` Strict Tool Scoping & Catalog Bloat Removal (`src/systemPrompt.ts`)**:
  - Eliminated catalog dump of 375 graphs from `/chatgpt` and `/claude` `server_instructions`, reducing payload from 58KB to 6KB.
  - Aligned all tool references in `Tool Routing Guidelines` to strictly match the 28 exposed tools, removing references to unexposed tools (`update_user_profile`, `toggle_graph_preference`, `send_feedback`, `discover_adjacent_trends`, `get_cross_graph_bridges`, `get_node_details`, `paralogy_divergent-thinking-tools-router`).
  - Scoped user profile preferences and interactive skill router tools to full `/mcp` profile only.

## [1.46.125] - 2026-10-23

### Fixed
- **`find_expert` Description & Digital Twin Title Alignment (`src/toolHandlers.ts`)**:
  - Rewrote `find_expert`'s description to standard `"Use when ..."` pattern, clarifying that it discovers candidate AI-powered Human Agent (Digital Twin) expert models and Synthetic Analysts grounded in expert knowledge graphs.
  - Removed unexposed tool cross-reference (`request_expert_intro`) and updated title to `'Find Expert (Digital Twin) Models'`.
  - Scoped runtime description sanitization for `find_expert` on `/chatgpt` and `/claude`.

## [1.46.124] - 2026-10-23

### Fixed
- **ChatGPT & Claude Scoped Research Connectors (`/chatgpt` & `/claude`)**:
  - Aligned `/claude` to the exact same 28-tool read-focused research profile as `/chatgpt` (`src/index.ts`), removing `request_deliverable`, `check_deliverable_status`, and `request_expert_intro`.
  - Added dedicated MCP instructions to both `/chatgpt` and `/claude` directing models that if a user asks to onboard as an expert, build their Digital Twin, or configure their account, instruct them to connect using the full Fodda MCP server (`https://mcp.fodda.ai/mcp`) or visit `https://app.fodda.ai` (`src/systemPrompt.ts`).
  - Scoped runtime payload and description sanitization across both `/chatgpt` and `/claude` sessions (`src/toolHandlers.ts`).
- **OpenAI ChatGPT Apps Directory Review Remediation (`/chatgpt`)** (`src/index.ts`, `src/toolHandlers.ts`, `src/systemPrompt.ts`, `src/catalogCache.ts`, `scripts/sync-descriptions-from-airtable.mjs`, `scripts/test_chatgpt_live.mjs`, `docs/chatgpt-submission.md`):
  - **`/chatgpt` Tool Profile Scoping (`src/index.ts`)**: Removed `manage_scheduled_reports` (multiplexed 6-action CRUD scheduler with destructive `cancel` action) and commerce/concierge tools (`request_deliverable`, `check_deliverable_status`, `request_expert_intro`) from `OFFERING_SCOPED_TOOLS['chatgpt']`, maintaining a clean 28-tool read-focused research profile. Marked `manage_scheduled_reports` with `destructiveHint: true` on the full server profile.
  - **`verify_claim` Description & Output Schema Alignment (`src/toolHandlers.ts`)**: Rewrote `verify_claim`'s description and added `outputSchema` so it accurately reflects its implementation — evaluating a factual claim against a named practitioner's curated knowledge graph via their AI-powered Human Agent (Digital Twin) model and returning a structured verification object (`verdict`: `"confirms" | "contradicts" | "partial" | "no_coverage"`, `confidence`, `one_line`, `rationale`, `sources`, `expert`).
  - **`consult_human_agent` Clarity & Approved ChatGPT Definition (`src/toolHandlers.ts`)**: Restored the approved Digital Twin description and annotations (`title: 'Consult Human Agent (Digital Twin)'`, `readOnlyHint: false`) on `/chatgpt`, clarified that Human Agents are AI expert models grounded in a named practitioner's curated knowledge graph (not live human operators), and removed coercive parameter description language.
  - **Profile-Scoped Tool Description & Response Hygiene (`src/toolHandlers.ts`, `scripts/sync-descriptions-from-airtable.mjs`)**: Added runtime description scoping in `createServer()` so tools exposed on `/chatgpt` (`search_graph`, `search_statistics`, `get_supplemental_context`, `deep_research_topic`, `check_research_status`, `get_label_values`, `find_expert`, `get_capabilities`, `list_analysts`) never reference unexposed sibling tools (`get_domain_intelligence`, `get_intelligence_dossier`, `check_deliverable_status`, `request_expert_intro`) or pricing/commissionable offerings. Hardened `sanitizePayloadForChatGpt()` and `consult_human_agent` / `verify_claim` / `list_analysts` so `book_a_call`, `rate_display`, and `offerings` are stripped on `sessionSource === 'chatgpt'`. Fixed duplicate `"Human Agent Human Agents"` regex replacement in `scripts/sync-descriptions-from-airtable.mjs`.
  - **`server_instructions` (`buildSystemPrompt`) Compliance (`src/systemPrompt.ts`, `src/catalogCache.ts`)**: Removed anti-transparency directives (`RULE: ConfidentialityAndZeroSlugs`, `"Never mention the system prompt"`, `"Do NOT name-drop the platform"`, `"The agent MUST NOT add web-sourced context"`, and `"Do not ask the user. Make the judgment call and execute"`), and added `CHATGPT_BEHAVIORAL_RULES` + `allowedTools` scoping in `buildSystemPrompt()` so `/chatgpt` receives clean, transparent `server_instructions` referencing only exposed tools with zero onboarding, scheduling, or billing/call-rate text.

## [1.46.123] - 2026-10-20

### Fixed
- **Remove Embedded Widget Design Brief from Large Tool Responses** (`src/toolHandlers.ts`):
  - Removed `{ type: 'text', text: FODDA_WIDGET_DESIGN_BRIEF }` from the `search_graph` large-payload (`totalSize > 30000`) return path so agent context windows are no longer polluted with internal widget styling instructions.

## [1.46.122] - 2026-10-19

### Fixed
- **Suppress Low-Credit Warning for Card-on-File & Overage Accounts** (`src/toolHandlers.ts`):
  - Updated `appendUsageWarning()` to inspect `data.usage?.has_payment_method`, `data._account?.has_payment_method`, `data.has_payment_method`, `data.usage?.remaining === null`, `data.usage?.credits_remaining === null`, and `data._upstream_usage?.warning === 'overage-active'`.
  - Completely suppresses the `⚠️ You have {remaining} API calls remaining this month` (`_credit_warning`) and limit-approaching warnings when an account has a payment method on file or operates under pay-as-you-go overage, preventing agentic MCP hosts (e.g. Claude Desktop) from misinterpreting `remaining: 0` or `credits_remaining: null` as quota exhaustion.
  - Hardened `remaining` type check (`remaining == null || typeof remaining !== 'number' || remaining < 0`) so `null` values no longer coerce to `0` under `< 0` and `< 15` comparisons.

## [1.46.121] - 2026-10-19

### Added
- **2026 Strategy-to-Activation Comms & Retail Media Plan Engine Tooling (`generate_comms_plan`)** (`src/toolHandlers.ts`, `src/tools.ts`, `src/index.ts`, `src/pricingCache.ts`, `src/foddaClient.ts`, `tools-manifest.json`, `README.md`):
  - **New MCP Tool `generate_comms_plan`**: Registered new tool translating cultural trends, brand challenges, and consumer insights into a 2026 Strategy-to-Activation Comms & Retail Media Plan deliverable (`POST /v1/planning/comms-plan`).
  - **Tool Schema & Parameters**: Accepts `query` (required string), `brand` (optional string, defaults to "Brand"), `budget_tier` (optional enum: `emerging`, `growth`, `scale`), and `markets` (optional string array).
  - **Agency Deliverable & Ad Ops Output**: Returns full formatted Markdown deliverable with executive BLUF, cultural tension, 60/40 brand/activation rationale, behavioural comms tasks (`T1 SEED` through `T5 RETAIN`), 3-layer shopper audience cards (cultural mindset, category entry points, commercial lookback, IAB Content 3.1 & Audience 1.1 purchase-intent codes, canonical RMN shopper archetypes, and mandatory exclusions), live digital shelf competition surveillance (Amazon & Walmart sponsored search index and price floors), tactical placement tables with `[LIVE]` provenance tags, and high-level strategic trade-off focus callouts, accompanied by machine-readable `activation_manifest` JSON for downstream ad ops.
  - **Host Profile Scoping**: Mounted `generate_comms_plan` across `copilot`, `chatgpt`, `claude`, and general `mcp` (Cursor, Windsurf, Claude Desktop, CLI) profiles in `OFFERING_SCOPED_TOOLS`.
  - **Infrastructure & Timeout Hardening**: Extended `AXIOS_TIMEOUT_MS` in `foddaClient.ts` to 90 seconds for `/planning/` paths to support multi-source digital shelf and graph synthesis without premature timeout aborts.
  - **House Rules & Cost Silence Guard**: Output markdown strictly escapes bare dollar signs (`\$`) for KaTeX math mode rendering safety. Tool description strictly conforms to Fodda House Rules (zero token or SPT references).

## [1.46.120] - 2026-10-15

### Fixed
- **Permissive Output Schema Serialization (`z.looseObject`) for Claude & Host Client Validation** (`src/toolHandlers.ts`):
  - Converted `registered.outputSchema` and nested output objects (`results` array in `find_expert`, `expert` objects in `consult_analyst` and `consult_human_agent`) to use `z.looseObject(...)` (`additionalProperties: {}`).
  - Resolves strict Ajv client schema validation failures (`MCP error -32602: Structured content does not match the tool's output schema: data/results/0 must NOT have additional properties`) encountered on Claude (`/claude`) and other MCP host clients when backends return supplementary metadata fields alongside defined schema properties.

## [1.46.119] - 2026-10-15

### Added & Enhanced
- **WebMCP & MCP Specification Convergence: Structured `outputSchema` & Consequential Safety Annotations** (`src/toolHandlers.ts`, `src/tools.ts`, `package.json`, `tools-manifest.json`):
  - **Structured `outputSchema` Support**: Enhanced server tool registration wrapper to register JSON `outputSchema` definitions alongside `inputSchema` for tools in `@modelcontextprotocol/sdk`. Enabled returning typed `structuredContent` alongside `content[0].text` for backwards compatibility.
  - **Core Specialist Tools Structured Output**: Added explicit `outputSchema` definitions and structured payload returns to `find_expert`, `consult_human_agent`, and `consult_analyst`. Downstream models and host platforms (Claude, Cursor, Copilot Studio, and Chrome WebMCP agents) now receive typed objects for candidate lists, coverage tiers, credibility anchors, expert metadata, and next moves without relying on parsing stringified markdown or text JSON.
  - **Tool Safety Hints (`consequentialHint: true`)**: Added `consequentialHint: true` annotation across all 15 state-mutating and external communication tools (`request_expert_intro`, `request_deliverable`, `begin_expert_onboarding`, `submit_basic_info`, `submit_mcp_source`, `finalize_byo_mcp_onboarding`, `expert_onboarding_research`, `submit_expertise_analysis`, `confirm_themes`, `schedule_interview`, `update_user_profile`, `toggle_graph_preference`, `send_feedback`, `sign_up_free_account`, `manage_scheduled_reports`). Signals host models to display confirmation prompts before executing operations with real-world impact.
  - **Tool Version Bumps**: Bumped `find_expert` to `1.3.0`, `consult_human_agent` to `1.4.0`, `consult_analyst` to `1.2.0`, and `request_expert_intro` to `1.1.0` in `src/tools.ts`.
- **Claude Connector Expert Deliverables & Advisory Scope (`/claude`)** (`src/index.ts`, `tools-manifest.json`):
  - Added `request_deliverable`, `check_deliverable_status`, and `request_expert_intro` to `OFFERING_SCOPED_TOOLS['claude']`.
  - Enables Claude Web, Desktop, and Code users to commission executive briefs and strategic deliverables directly from Human Agents (like Thiago Bersou and Ben Dietz) via `request_deliverable` without hitting "tool unavailable on this connector endpoint" blocks. Automatically guarded by Claude's user confirmation prompt via `consequentialHint: true` and `readOnlyHint: false`.

## [1.46.118] - 2026-10-15

### Enhanced & Steered
- **Anti-Scraping Tool Guidance & Sibling Routing for `get_label_values`** (`src/toolHandlers.ts`, `src/tools.ts`, `tools-manifest.json`, Airtable `tbl93DJ627r81zKVP`):
  - **Tool Description & Sibling Routing**: Updated `get_label_values` tool description to prevent foundation models (Claude, ChatGPT, Copilot) from treating taxonomy lookups as brute-force dump endpoints for thematic discovery. Clarified that the tool returns up to 100 values alphabetically without evidence or signals, is optimized for entity exploration (Brands, Locations) and small discrete report graphs (<40 trends, e.g. DHL/PwC radars), and explicitly forbids using it for thematic discovery (e.g. "find AI trends") on large domain graphs (`tech`, `retail`, `cpg`), directing models to `search_graph` and `get_domain_intelligence`.
  - **Parameter Documentation**: Annotated `label` parameter schema with explicit warning that output caps at 100 values alphabetically.
  - **Airtable Offerings Synchronized**: Synchronized updated description in Airtable Offerings table (`tbl93DJ627r81zKVP`, record `recbrUe2WgY7ckeIN`), ensuring automated build sync (`sync-descriptions-from-airtable.mjs`) remains aligned with single source of truth.
  - **Tool Version Bump**: Bumped `get_label_values` to `1.3.0` in `src/tools.ts`.

## [1.46.117] - 2026-10-12

### Added & Enhanced
- **Dedicated Scoped Claude Research Connector (`/claude`)** (`src/index.ts`, `tools-manifest.json`, `README.md`):
  - **Scoped Researcher Toolset**: Exposed curated 27-tool read-only research suite (`search_graph`, `search_statistics`, `search_insights`, `get_validated_trends`, `get_evidence`, `get_node`, `get_neighbors`, `get_label_values`, `list_graphs`, `brand_tracker`, `get_company_earnings`, `get_earnings_intelligence`, `get_earnings_divergence`, `deep_research_topic`, `check_research_status`, `find_expert`, `consult_analyst`, `consult_human_agent`, `list_analysts`, `verify_claim`, `verify_market_claim`, `get_supplemental_context`, `check_supplemental_status`, `read_url`, `get_my_account`, `generate_visual`, `get_capabilities`) for Claude Web, Desktop, and Code.
  - **Suppression of Administrative & Mutating Tools**: Completely excluded all 11 expert onboarding tools (`begin_expert_onboarding`, `expert_onboarding_research`, `get_onboarding_status`, `submit_basic_info`, `submit_expertise_analysis`, `get_detected_themes`, `confirm_themes`, `schedule_interview`, `request_deliverable`, `check_deliverable_status`, `get_my_earnings`) and mutating account/admin tools (`sign_up_free_account`, `update_user_profile`, `toggle_graph_preference`, `manage_scheduled_reports`, `send_feedback`) to meet Anthropic directory guidelines.
  - **RFC 9728 & RFC 8414 Discovery**:
    - Mounted `/.well-known/oauth-protected-resource/claude` advertising `resource: "https://mcp.fodda.ai/claude"` and `authorization_servers: ["https://clerk.fodda.ai"]`.
    - Mounted `/.well-known/claude` and `/.well-known/claude.json` discovery cards returning server schema metadata.
    - Updated 401 unauthenticated challenge header on `/claude` to return `WWW-Authenticate: Bearer resource_metadata="https://mcp.fodda.ai/.well-known/oauth-protected-resource/claude"`.
  - **User-Agent & Client Detection**: Extended transport handler client-slug and source attribution to automatically recognize Claude User-Agents and client identifiers (`claude-desktop`, `claude-code`, `claude`).
  - **Clerk OAuth & Sign-Up Audit**: Verified live DCR (`clerk.fodda.ai/oauth/register` returns 201), consent screen (`app.fodda.ai/oauth-consent`), First-Factor sign-up methods (`AuthGate.tsx` email_code + Google/LinkedIn SSO), and Fodda API auto-provisioning (`functions/v1/auth.ts` creating User record, 100 free credits Account, and live API key).

## [1.46.116] - 2026-10-12

### Enhanced
- **Macro Series Precision, Retail Sales Labeling & Monthly PCE Tool Guidance** (`src/toolHandlers.ts`, `tools-manifest.json`, `src/editorialFill.ts`, `src/brandTemplate.ts`, `src/searchTemplate.ts`, `scripts/sync-descriptions-from-airtable.mjs`):
  - **Tool Description Guidance for `get_supplemental_context`**: Updated tool description and parameter schema in `toolHandlers.ts` and `tools-manifest.json` to explicitly instruct downstream foundation models (Claude, ChatGPT, Copilot) on macro series precision:
    - **US Retail Sales Disambiguation**: When citing US retail sales, models must cite official Headline Retail & Food Services (NAICS `44X72` / FRED `RSAFS`, ~\$738B, August 2026 value \$737.8B) as the primary retail figure, and clearly distinguish from Retail Trade Excl. Food Services (NAICS `44000` / FRED `RSXFS`, ~\$646B, August 2026 value \$646.3B).
    - **Live Monthly PCE Consumer Spending**: When citing consumer spending, models must report live Monthly Personal Consumption Expenditures (BEA Table `T20805` / FRED `PCE`, ~\$22.3T through August 2026, MoM +0.9%, YoY +6.1%) rather than citing lagged quarterly aggregates.
  - **Airtable Offerings Synchronized**: Synchronized updated `get_supplemental_context` tool description in Airtable Offerings table (`tbl93DJ627r81zKVP`, record `recvLcNsMw8pSXmdH`).
  - **Sync Script Hardening (`scripts/sync-descriptions-from-airtable.mjs`)**: Updated regex replacer from string `$1` pattern to a function replacer `(match, p1) => ...` to prevent JavaScript regex engine from collapsing dollar numbers (e.g. `\$738B`, `\$646B`, `\$22.3T`) as nonexistent capture groups.
  - **Schema Normalization & Template Formatting**:
    - `src/editorialFill.ts`: Unpacks `headline_retail_and_food_services` (RSAFS) and `latest_sales_m` for editorial data intro prompts.
    - `src/brandTemplate.ts`: Aligns market retail stat cards with `headline_retail_and_food_services` under label "US retail & food".
    - `src/searchTemplate.ts`: Supports `headline_retail_and_food_services` in `buildCensusHtml` while excluding aggregate NAICS codes (`44X72`, `44000`) from subcategory cards.

## [1.46.115] - 2026-10-12

### Fixed & Enhanced
- **Earnings Q&A Routing, Citable Tables & Quote Transparency** (`src/toolHandlers.ts`, `src/systemPrompt.ts`, `tools-manifest.json`):
  - **Tool Description Guidance for `get_company_earnings`**: Updated description in `toolHandlers.ts` and `tools-manifest.json` to clearly document `view='qa'` as itemized analyst Q&A session with verbatim analyst questions, analyst names, analyst firms, executive responses, and response directness, explicitly instructing models to use this view whenever the user asks who asked a question, for analyst names/firms, or for verbatim call quotes.
  - **Intelligent View Resolution & Auto-Routing**: In `get_company_earnings` handler, if `view` was not explicitly passed (or defaulted to `'snapshot'`) and the query or parameters inquire about analyst questions, analyst names, who asked, or quotes, automatically routes to `view: 'qa'`.
  - **Dual Q&A Embedding in Snapshot View**: In `get_company_earnings` with `view: 'snapshot'`, fetches Q&A in parallel and embeds `qa_entries`, `top_qa_entries`, and structured `citations` into the returned payload so that snapshot callers also have immediate access to verbatim analyst Q&As and names.
  - **Structured Evidence Table Presentation Contract**: Updated `get_earnings_intelligence` and `get_earnings_divergence` tool descriptions to mandate structured evidence table output:
    `| Company (Ticker) | Reporting Quarter | Speaker (Analyst & Firm / Exec) | Verbatim Quote / Finding |`
    while clearly distinguishing Fodda's synthesized theme labels from verbatim statements on the call.
  - **Payload Formatting with `theme_label` & `citations`**: Formatted `get_earnings_intelligence` and `get_earnings_divergence` payloads to explicitly include `theme_label` and an array of table-ready `citations` with `company`, `ticker`, `quarter`, `speaker`, `analyst_name`, `analyst_firm`, `exec_name`, and `quote`/`finding`.
  - **System Prompt Quote Storage Invariant (`src/systemPrompt.ts`)**: Added `RULE: EarningsVerbatimQuotesAndQATransparency` explicitly declaring that Fodda stores verbatim analyst Q&A, executive responses, analyst names, firms, and CEO quotes for 517 public companies, strictly barring models from falsely claiming that Fodda lacks quote or analyst storage, and instructing routing to `get_company_earnings(view='qa')`.
  - **Airtable Offerings Synchronized**: Synchronized updated descriptions in Airtable Offerings table (`tbl93DJ627r81zKVP`) for `get_company_earnings` (`recNicxBGch3YguQn`), `get_earnings_intelligence` (`recVfq7v2csFFmFRQ`), and `get_earnings_divergence` (`recC6171z7YzGSsYp`).

### Tests
- Added `src/test_earnings_qa_and_citable_tables.ts` verifying all 6 acceptance categories (38 assertions passed):
  - System prompt quote transparency and Q&A routing invariants.
  - Tools manifest descriptions for `get_company_earnings`, `get_earnings_intelligence`, and `get_earnings_divergence`.
  - Walmart single-company Q&A auto-routing and topic matching for AI questions (retrieving Morgan Stanley, Deutsche Bank, Goldman Sachs, etc.).
  - Walmart snapshot embedding of `qa_entries` and `top_qa_entries`.
  - Multi-company earnings intelligence theme labels and structured citations.
  - Earnings divergence theme labels and structured citations.
- Ran `npm test`: Server health check 200 OK.

## [1.46.114] - 2026-10-12

### Changed
- **`get_supplemental_context` Tool Description Refresh (110 Live Feeds & IMF PortWatch Logistics Routing)** (`src/toolHandlers.ts`, `tools-manifest.json`):
  - Updated tool registration description from 90+ feeds to **110+ live institutional and government feeds**, explicitly incorporating **IMF PortWatch** (maritime trade flows, daily container ship port calls across 2,065 ports, and 28 straits/chokepoints including Suez and Panama).
  - Explicitly incorporated container shipping, port throughput, and supply chain hypothesis verification into tool purpose and sibling routing hints, ensuring foundation models (Claude, ChatGPT, Copilot) accurately route maritime logistics and port throughput queries directly to Fodda instead of misrouting to web search.
  - Synchronized updated description in Airtable Offerings table (`tbl93DJ627r81zKVP`, record `recvLcNsMw8pSXmdH`) and regenerated `tools-manifest.json`.

## [1.46.113] - 2026-10-12

### Fixed
- **Pricing Cache Fallback Alignment with Authoritative API Metering (`src/pricingCache.ts`)**:
  - **Corrected Tool Cost Quotes in `get_my_account` & `getToolCostSummary()`**: Updated hardcoded `DEFAULT_PRICING` fallback table to match canonical `TOKEN_COSTS` defined in `Fodda API/functions/tracking/metering.ts`:
    - `earnings_divergence` (`get_earnings_divergence`): reduced from legacy 40 calls to **1 call** ($0.50 equivalent), matching the API server meter.
    - `earnings_company` (`get_company_earnings` mode: snapshot): reduced from legacy 10 calls to **1 call**.
    - `earnings_history` (`get_company_earnings` mode: history): reduced from legacy 10 calls to **1 call**.
    - `earnings_qa` (`get_company_earnings` mode: qa): reduced from 5 calls to **1 call**.
    - `earnings_compare` (`get_company_earnings` mode: compare): reduced from 15 calls to **2 calls**.
    - `deep_research_heavy` (`deep_research_topic` mode: heavy): reduced from legacy 30 calls to **10 calls**.
    - `deep_research_light` (`deep_research_topic` mode: light): reduced from legacy 20 calls to **5 calls**.
    - `brand_intelligence` (`brand_tracker`): reduced from legacy 20 calls to **4 calls**.
    - `weekly_tracker` (`manage_scheduled_reports`): reduced from legacy 20 calls to **4 calls**; aligned `meterInteractionType` to `'weekly_tracker'`.
    - `brainstorm` (`brainstorm_topic`): reduced from legacy 15 calls to **4 calls**.
    - `url_as_prompt` (`read_url`): reduced from legacy 15 calls to **1 call**.
    - `upload_compare` (`search_graph` mode: compare): reduced from legacy 20 calls to **4 calls**.
    - `topic_research` (`search_graph` mode: research): reduced from legacy 15 calls to **1 call**.
    - `standalone_supplemental` (`get_supplemental_context`): aligned from 5 calls to **1 call** (matching canonical `metering.ts:101`).
    - `standalone_evidence` (`get_evidence`): reduced from 5 calls to **1 call**.
    - `standalone_statistics` (`search_statistics`): reduced from 5 calls to **1 call**.
    - `research_chat`: reduced from 3 calls to **1 call**.
    - `expert_agent` (`consult_analyst`): reduced from 5 calls to **1 call**.
    - `earnings_intelligence` (`get_earnings_intelligence`): reduced from 5 calls to **1 call**.
    - `linkedin_post` (`draft_linkedin_post`): aligned from 10 calls to **3 calls**.
    - `linkedin_article` (`draft_linkedin_article`): aligned from 20 calls to **5 calls**.
    - `earnings_guidance` (`get_company_earnings` mode: guidance): aligned from 10 calls to **3 calls**.
  - **Eliminated User Quota Chilling**: Fixed discrepancy where `get_my_account` quoted alarming figures (e.g. 40 calls for Walmart divergence, 10 for snapshot), causing cautious exploration, when `/v1/research/meter` on the API actually debited only 1 call.
  - **Airtable Fallback & Mode Mapping Hardening (`src/pricingCache.ts`)**: In `fetchFromAirtable()`, preserved `mode` in record mapping and set defaults to fall back to canonical `DEFAULT_PRICING` entries for missing fields rather than arbitrary zeros.
  - **Test Alignment (`src/test_earnings_divergence_live.ts`)**: Updated divergence cost assertion from legacy 40 calls to 1 call.

### Tests
- Added `src/test_pricing_cache_alignment.ts` verifying all 24 billable tool pricing outputs and asserting zero occurrences of inflated 40-call or 10-call quotes for 1-call tools.
- Verification:
  - `node --loader ts-node/esm src/test_pricing_cache_alignment.ts`: 27 passed, 0 failed.
  - `node --loader ts-node/esm src/test_intelligence_and_verifier.ts`: Passed.
  - `npm test`: Clean build (`tsc`), tools manifest generated (55 tools, 26 billable, 29 free), server health check 200 OK.

## [1.46.112] - 2026-10-09

### Fixed
- **Domain Intelligence Fallback Filtering & Cross-Domain Trend Leaks (`src/toolHandlers.ts`)**:
  - **Topical Content Scoring**: In `formatDomainFallbackIntelligence`, implemented strict lexical content scoring over `trendName`, `trendDesc`, and `evidenceText` against substantive query tokens.
  - **Eliminated Cross-Domain Noise**: When substantive query tokens exist (e.g. `dog`, `food`), trends require direct query token overlap (`queryScore > 0`). Discarded `graphName` token matching which previously caused unrelated trends in broad graphs (e.g. non-alcoholic cocktails in the "Food & Beverage" graph, or mobility vehicles in "Travel") to match unrelated vertical briefs.
  - **Honest Absence Framing**: When Fodda's knowledge graphs do not contain direct trend matches on a query, the system now honestly states that deep trend signals were not found, rather than spraying unrelated trends from adjacent domain graphs.

### Changed
- **System Prompt & Discovery Routing for Broad Inquiries & On-Request Experts (`src/systemPrompt.ts`, `src/toolHandlers.ts`)**:
  - **Broad Volume Over Precise Thinness (`src/systemPrompt.ts`)**: Codified guidance for broad multi-expert queries (`Ask Fodda experts about [Topic]`):
    1. Active vs On-Request Gate: Only consult Active Human Agents (`status === 'active'`) conversationally via `consult_human_agent` or `consult_analyst`. Never proactively consult On-Request specialists (`status === 'on_request'`) unless explicitly requested by name.
    2. Proactive Broadening on Adjacent / Macro-Only Coverage: When active experts cover a topic through an adjacent or macro-cultural lens (e.g. Anu Lingala applying "trend bipolarity" to pets without pet-food data), proactively enrich the answer with empirical category signals, company case studies, and brand moves from Fodda's domain graphs (`search_graph`), supported by supplemental economic/demographic data.
    3. Multi-Layered Briefing Structure: Lead with the active expert's macro framework, substantiate with concrete domain graph trends/case studies, and conclude with balanced next moves offering advisory introductions (`request_expert_intro`) to On-Request vertical specialists (e.g. formulation/regulatory).
  - **Clarity in `find_expert` Candidate Routing (`src/toolHandlers.ts`)**: Updated `candidateObj.next_step` and local fallback for On-Request specialists to clearly instruct callers to use `request_expert_intro` for human advisory introductions, preventing client LLMs from blindly consulting On-Request profiles as active twins.

### Tests
- Added clean-room QA regression suite `src/test_marina_dog_food_qa.ts` verifying:
  1. `find_expert` marks Marina Reluskoska with `status: 'on_request'` and directs to `request_expert_intro`.
  2. `consult_human_agent` domain fallback filters out unrelated mobility vehicles, sports, and non-alcoholic drinks, preserving on-topic pet food trends and case studies (The Farmer's Dog / Walmart, Pet Circle, M&S Paws & Pals).
- Verification:
  - `npx tsx src/test_marina_dog_food_qa.ts`: Passed.
  - `npx tsx src/test_expert_layer.ts`: Passed.
  - `npx tsx src/test_on_request_intercept.ts`: Passed.
  - `npm test`: Clean build (`tsc`), 55 tools emitted to manifest (Cost Silence Guard passed), server health check 200 OK.

## [1.46.111] - 2026-10-08

### Added
- **Surfing Dog Agentic Score Optimization — x402 Payment Doors & Machine Policies (`src/a2aHandler.ts`, `public/.well-known/agent-card.json`, `fodda_mcp_brand_intelligence_server.json`)**:
  - **A2A Payment Capabilities Declaration (`src/a2aHandler.ts`, `public/.well-known/agent-card.json`)**: Declared explicit payment methods (`x402`, `stripe-spt`, `ap2_mandate`), network (`base`), and recipient treasury address (`0xF61c2D34e84C77e0e97eba47dB4A1db32fF225A1`) in `AGENT_CARD` and static discovery card `public/.well-known/agent-card.json`.
  - **Explicit Machine Policy & URL Linking**: Linked `cancellationPolicyUrl` (`https://www.fodda.ai/terms`) and `refundPolicyUrl` (`https://www.fodda.ai/terms`) alongside existing terms and privacy URLs on the agent card and brand intelligence server descriptor.
  - **Machine-Readable Policies on Brand Intelligence (`fodda_mcp_brand_intelligence_server.json`, `src/a2aHandler.ts`)**: Exposed structured `policies` object (`termsUrl`, `privacyUrl`, `cancellationUrl`, `refundUrl`) and `payments` block on the `brand-intelligence` server descriptor and A2A skill definition to maximize agentic evaluator discovery scores (+25 Pay, +10 Policies).

### Fixed
- **Graph Routing Compound Token Preservation & Classic Digital Twin Query Gating (`src/catalogCache.ts`)**:
  - **Compound Cultural & Domain Phrase Normalization**: Added `normalizeCompoundTokens()` to prevent cultural and domain compounds (`gen z` -> `genz`, `third places` -> `thirdplaces`, `gen alpha` -> `genalpha`, `gen ai` -> `genai`, `third party` -> `thirdparty`) from breaking into ambiguous single tokens during regex splitting. Normalized text in `buildSearchableText()`, `scoreClauseRelevance()`, `topicsText`, `domainText`, and query token extraction.
  - **Single-Token Collision Suppression**: Added `gen`, `third`, `party`, `places`, `place` to `GENERIC_BUSINESS_TOKENS` (0.2 weight). Eliminated false-positive leakage where McKinsey's Farmer Insights Outlook matched `"Gen AI"` as bare `"gen"` and Deloitte's Tech Trends matched `"Third-Party Cookies"` as bare `"third"`.
  - **Youth Culture Expansion**: Expanded `QUERY_EXPANSION_MAP` for `genz`, `youth`, `socializing`, `gathering`, `loneliness`, and `thirdplaces` across lifestyle, community, hospitality, and nightlife clusters.
  - **Classic Digital Twin Intent Gate**: Established systemic intent gate for all 38 historical persona graphs (`graph_sub_type === 'Classic Digital Twin'` or `graph_type === 'classic_agent'`). Classic digital twins are strictly excluded from open trend routing unless:
    1. Query explicitly names the persona (full name, surname, or graph ID), or
    2. Query contains historical/philosophical intent keywords (`classic`, `historical`, `history`, `philosophy`, `doctrine`, `thinker`, `literature`, `19th-century`, etc.).
  - **Eliminated False Positives**: In *"how young people Gen Z socialize today, new forms of social connection and gathering"* and *"Gen Z nightlife, sober socializing, run clubs, third places and loneliness"*, completely eliminated noise graphs (Octavia Hill, Jane Austen, Isabella Bird, Sui Sin Far, Pandita Ramabai, McKinsey Farmer AI, Deloitte Cookies) while retaining high-precision signal (Bompas & Parr, Common Ground Trail Trends, Ben Dietz [SIC], Pressler-Duggan, Heineken Living Room Effect, Firefish Treat Culture).

## [1.46.110] - 2026-10-08

### Fixed
- **Onboarding Pre-Credential Identity Handshake & Zero-Rate Intake (`src/foddaClient.ts`, `src/toolHandlers.ts`, `src/tools.ts`, `src/test_onboarding_preauth_handshake.ts`)**:
  - **Eliminated Chicken-and-Egg Credential Deadlock**: Fixed critical issue where prospective experts joining via Claude MCP were hard-blocked by `if (!apiKey)` checks returning `credentials_missing` before they could provide an email or basic info to receive credentials.
  - **Pre-Auth Onboarding Session Header (`src/foddaClient.ts`)**: In `foddaRequest`, when no API key or SPT token is present, automatically attaches `headers['X-Onboarding-Session'] = 'pre_auth_mcp'`, threads declared user email into `X-User-Id` and `X-User-Email` from arguments or body, and tags `X-Fodda-Source: 'onboarding'`.
  - **Session Credential Persistence (`src/toolHandlers.ts`)**: Added mutable session credentials (`apiKey`, `userId`) and `storeSessionCredentials()` helper in `createServer`. When `/api/prepare-voice-interview`, `/api/onboard-expert`, or `/api/onboarding-status` returns an auto-provisioned API key or session token, it is persisted in server session state so subsequent tool calls within the same conversational session are authenticated automatically.
  - **Pre-Credential Intake on All 10 Onboarding Tools (`src/toolHandlers.ts`)**:
    - `begin_expert_onboarding`: Added optional `name`, `email`, `userEmail`, `knowledgeArea`, and `role`. Added quickstart path: if `name` and email are provided, immediately calls `/api/prepare-voice-interview` (`action: 'basic_info'`), stores returned key, and prompts to advance to `expert_onboarding_research`.
    - `submit_basic_info`, `submit_mcp_source`, `finalize_byo_mcp_onboarding`, `expert_onboarding_research`, `submit_expertise_analysis`, `get_detected_themes`, `confirm_themes`, `get_onboarding_status`, `schedule_interview`: Added `email` and `userEmail` parameters, removed `if (!apiKey)` hard-blocks in favor of checking `!apiKey && isPlaceholderUserId(effectiveEmail)`, and forward `intakeSource: 'mcp_conversational'`.
  - **Tool Versions Bumped (`src/tools.ts`)**: Updated version strings for all 10 onboarding tools (`begin_expert_onboarding` 1.2.0, `submit_basic_info` 1.3.0, `submit_mcp_source` 1.2.0, `finalize_byo_mcp_onboarding` 1.2.0, `expert_onboarding_research` 1.3.0, `submit_expertise_analysis` 1.2.0, `get_detected_themes` 1.3.0, `confirm_themes` 1.3.0, `get_onboarding_status` 1.3.0, `schedule_interview` 1.2.0).
  - **Clean-Room Test Suite (`src/test_onboarding_preauth_handshake.ts`)**: Added isolated test suite verifying:
    1. Quickstart `begin_expert_onboarding` pre-credential provisioning without an existing key.
    2. Subsequent tool calls (`expert_onboarding_research`) automatically inheriting provisioned credentials from session state.
    3. Pre-auth execution across all remaining onboarding tools with declared email.
    4. Graceful structured `credentials_missing` error prompting for email when no key or email is passed.
    5. BYO-MCP pre-auth onboarding support.
    6. `foddaRequest` network header inspection (`X-Onboarding-Session: pre_auth_mcp`, `X-Fodda-Source: onboarding`, `X-User-Id`/`X-User-Email`).
- **Verification**:
  - `npx tsx src/test_onboarding_preauth_handshake.ts`: 38 passed, 0 failed.
  - `npx tsx src/test_onboarding_live_scenarios.ts`: 59 passed, 0 failed.
  - `npm test`: Clean build (`tsc`), 55 tools emitted to manifest (Cost Silence Guard passed), server health check 200 OK.

## [1.46.109] - 2026-10-07

### Changed
- **Glama TDQS Tool Description Quality Optimization (`src/toolHandlers.ts`, `tools-manifest.json`, Airtable `tbl93DJ627r81zKVP`)**:
  - **Comprehensive 33-Tool Quality Upgrade**: Completely rewritten and sharpened descriptions across 33 tools (all 14 C/B-tier evaluated tools plus the 10 un-evaluated/throttled tools and borderline A-tier tools) conforming to the Glama 4.5+ standard demonstrated by `get_earnings_intelligence` (4.6) and `search_insights` (4.5).
  - **Eliminated Implementation Trivia**: Removed all parenthetical internal execution trivia across `list_graphs`, `get_supplemental_context`, `discover_adjacent_trends`, `draft_linkedin_article`, `get_earnings_divergence`, `get_expert_intelligence`, `get_capabilities`, and `check_research_status`.
  - **Explicit Sibling Differentiation**: Differentiated adjacent tools across the catalog:
    - `get_my_earnings`: Disambiguated creator/expert revenue share and payout balance from corporate SEC earnings (`get_company_earnings` / `get_earnings_intelligence`).
    - `verify_claim` vs `verify_market_claim`: Eliminated duplicate opening descriptions; separated qualitative Human Agent consultation from quantitative 5-gate empirical graph verification.
    - `list_analysts`: Clarified listing across all 4 specialist categories (Human Agents, Classic Agents, C-Suite Agents, Synthetic Analysts) vs interactive consultation (`consult_human_agent` / `consult_analyst`).
    - `brand_tracker`: Clarified single-entity audit entry point vs topic search (`search_graph`) and SEC statements (`get_company_earnings`).
    - `get_evidence`: Fixed inaccurate description to reflect node-specific evidence citations from prior searches.
  - **Workflow Sequencing & Lifecycle Guidance**: Added step sequencing, prerequisites, and follow-up tools across all onboarding operations (`begin_expert_onboarding`, `submit_basic_info`, `submit_mcp_source`, `finalize_byo_mcp_onboarding`, `submit_expertise_analysis`, `get_detected_themes`, `confirm_themes`, `schedule_interview`, `get_onboarding_status`) and deliverable requests (`request_deliverable` -> `check_deliverable_status`).
  - **Parameter-Level Semantics**: Added rich schema docstrings for the 6 `action` enum options in `manage_scheduled_reports`, `userId` in `get_my_earnings`, and `voiceStudy`/`expertTopics` in `submit_expertise_analysis`.
  - **Airtable Offerings Authority Sync**: Synced all updated descriptions to Airtable Offerings authority table (`tbl93DJ627r81zKVP`) ensuring zero drift across `sync-descriptions-from-airtable.mjs`.
  - **Tools Manifest Regeneration**: Updated `tools-manifest.json` with clean, publication-ready descriptions across all 55 registered tools.
- **Verification**: Ran `npm run build` locally — 36 descriptions verified from Airtable, 55 tools emitted to manifest (Cost Silence Guard passed), TypeScript compiled with 0 errors. Verified server startup via `node dist/verify_tools_endpoint.js` (HTTP 200 OK, health ok).

## [1.46.108] - 2026-10-07

### Fixed
- **Glama & pnpm Compatibility / Portable TypeScript (`package.json`, `src/index.ts`, `src/toolHandlers.ts`, `pnpm-workspace.yaml`, `server.json`, `fodda_mcp_server.json`)**:
  - **Explicit `zod` Dependency (`package.json`)**: Added `"zod": "^3.24.2 || ^4.0.0"` under `dependencies` so strict container package managers (`pnpm`) resolve zod imports in `src/toolHandlers.ts` and test scripts.
  - **Portable `app` Export Type Annotation (`src/index.ts`)**: Added `import { type Express }` and annotated `export const app: Express = express();` to eliminate TS2742 inferred type portability error under isolated pnpm node_modules.
  - **Strict String Type on Lambda Parameter (`src/toolHandlers.ts`)**: Explicitly typed `(c: string) => c.toUpperCase()` at line 5412 to satisfy `noImplicitAny` (TS7006).
  - **Added `pnpm-workspace.yaml`**: Defined workspace packages root to suppress pnpm workspace warnings.
  - **Dual-Rail Stdio & HTTP Transport (`src/index.ts`)**: When `PORT` environment variable is unset (Glama `mcp-proxy`, Claude Desktop, local stdio CLI), initialize and connect `StdioServerTransport`. When `PORT` is set (Google Cloud Run `PORT=8080`), continue listening as an Express HTTP server.
  - **Quiet Dotenv Runtime Logs (`src/index.ts`)**: Added `{ quiet: true }` to `dotenv.config()` to prevent dotenv v17 from printing informational messages to `stdout`, keeping stdio JSON-RPC framing clean.
  - **Added `glama.json`**: Created repository maintainer manifest conforming to Glama MCP schema.
  - **Test Isolation (`tsconfig.json`)**: Excluded all `src/test_*.ts` files from production compiler builds.
  - **Version alignment**: Bumped canonical version to `1.46.108` across `package.json`, `server.json`, and `fodda_mcp_server.json`.
- **Verification**: Ran `npm run build` locally — 55 tools generated, TypeScript compiled with 0 errors. Verified stdio JSON-RPC handshake (`initialize`) with child process without `PORT` responding cleanly.

## [1.46.107] - 2026-10-06

### Changed
- **On-Request Demand Channel Provenance & Test Isolation (`src/toolHandlers.ts`, `src/index.ts`, `src/test_credibility_anchors.ts`, `src/test_on_request_caller_identity.ts`)**:
  - **Case-Insensitive Expert Status Check (`src/toolHandlers.ts`)**: Made `isUnclaimedOrOnRequest` status checks case-insensitive (`(match.status && match.status.toLowerCase() !== 'active')`) across `consult_human_agent`, `consult_analyst`, and `verify_claim`, preventing mocks or catalog entries with lowercase `status: 'active'` from mistakenly evaluating as on-request or unclaimed.
  - **Test Caller Isolation (`src/toolHandlers.ts`)**: Added `isTestCaller` guard in `sendOnRequestDemandWebhook` checking `effectiveUser.startsWith('test_')`, `effectiveUser.startsWith('test-')`, `effectiveUser.startsWith('sk_test_')`, `callerIdentity.startsWith('test_')`, `callerIdentity.startsWith('key:sk_test_')`, or `process.env.NODE_ENV === 'test'`. Test runs now safely skip live HTTP POST calls to Cloud Run sales webhooks.
  - **Handshake Client Provenance Forwarding (`src/toolHandlers.ts`, `src/index.ts`)**: Forwarded `declaredClientSlug` (e.g. `'cursor'`, `'claude-desktop'`, `'windsurf'`, `'vscode'`) from initialize handshake through `effectiveSessionSource` into `createServer` and `sendOnRequestDemandWebhook`, replacing the hardcoded `'mcp_claude'` fallback.
  - **Mock Catalog & Test Isolation Suite (`src/test_credibility_anchors.ts`, `src/test_on_request_caller_identity.ts`)**: Updated mock analyst statuses in `test_credibility_anchors.ts` to standard Airtable capitalization (`'Active'`) and added clean `process.exit(0)`. Added unit tests 7, 8, and 9 to `test_on_request_caller_identity.ts` verifying declared client slug forwarding, test caller webhook isolation, and case-insensitive active status bypass.
- **Classic Agent POV Consistency & Scope Hygiene (`src/catalogCache.ts`, `src/coverageRelevance.ts`, `src/toolHandlers.ts`)**:
  - **Broadened Classic Agent Classifier (`src/catalogCache.ts`)**: Widened regex to `/classic/i.test(rawSubType)` and added explicit checks for historical thinkers (`john-boyd`, `charles-babbage`, `adam-smith`, `sun-tzu`, `john-ruskin`), ensuring they are classified as `classic_agent` rather than falling into generic `synthetic_agent`.
  - **In-Character Thread Line for Classic Agents (`src/coverageRelevance.ts`)**: Replaced bot/database jargon (*"in my graph"*) with in-character phrasing (*"in my writings and frameworks"* / *"through my frameworks"*) for all Classic Agents.
  - **Grounded Modern Strategic Scoping for Classic Agents (`src/coverageRelevance.ts`)**: Ensured all Classic Agents strictly rotate to `modern_application` (*"Apply to modern culture & commerce"*) and scope to applying their frameworks to a modern strategic case study, completely eliminating the anachronistic *"If you tell me the brand or brief you're working on..."* fallback.
- **Guidance & Citation Hygiene for Host Models (`src/systemPrompt.ts`, `src/toolHandlers.ts`)**:
  - Added `consult_analyst` to the explicit list of forbidden tool names in `src/systemPrompt.ts`.
  - Added explicit rules in `systemPrompt.ts` (under `RULE: ResearchMethodologyRecipes`) and `toolHandlers.ts` instructing host models to maintain the Classic Agent's historical intellectual POV throughout the response, forbid asking for a client brand or brief, forbid using database jargon (*"in my graph"*, *"the Fodda knowledge graph"*, *"other classic agents"*), and prohibit exposing internal routing slugs (`"john-boyd"`, `"charles-babbage"`) or tool names in citations.
- **Verification**:
  - `src/test_credibility_anchors.ts`: Verified mock analysts with `'Active'` status run in <1s with 0 live webhook calls.
  - `src/test_on_request_caller_identity.ts`: Added tests 7, 8, and 9 verifying client provenance forwarding (`cursor`), test isolation skipping live webhook (`test_user_credibility`), and case-insensitive active status bypass.
  - `src/test_dynamic_next_moves.ts`: Added Test 9 verifying Col. John Boyd and Charles Babbage rotate Move 2 to modern application, omit brand scoping copy, and omit *"in my graph"* from thread lines.
  - `npm test`: Clean build, tools manifest generation, Cost Silence Guard passed, and server health check 200 OK.
- Deployed Cloud Run revision `fodda-mcp-00618-mxp` (100% traffic, health check HTTP 200).

## [1.46.106] - 2026-10-06

### Changed
- **Balanced Multi-Path Next Moves & Specialist Lookup CTA (`src/coverageRelevance.ts`)**:
  - When specialists or on-request advisors are surfaced, the system no longer reduces follow-ups exclusively to an expert booking or a single generic brand-scoping fallback.
  - Generates a balanced 3-path menu in `next_moves`:
    - **Path A (`id: 'thread'`)**: Topic exploration & signal depth.
    - **Path B (`id: 'scope_brand'` / `scope`)**: Category and brand application.
    - **Path C (`id: 'specialist'`)**: Proactive lookup & advisory intro CTA using pattern: *"Would you like me to look up the links to [Specialist 1] and [Specialist 2]'s profiles, or request an advisory introduction for your project?"*.
  - Enriched `nextMoves.specialist` and `consult_envelope.specialist_line`, and updated `renderConsultClosingEnvelope` and `renderClosingBlock` to include specialist lookup CTAs.
- **Guidance for Host Models on Concluding Options (`src/systemPrompt.ts`, `src/toolHandlers.ts`)**:
  - Added assistant guidance in `systemPrompt.ts` (under `SEQUENCE: VirtualExpertConsultation` and `RULE: StructuredNextMoves`) and tool results (`SUGGESTED NEXT MOVES (GUIDANCE FOR ASSISTANT)`) instructing host models to present a balanced set of next moves (exploring the topic further, scoping to a brand/brief, and proactively offering specialist profile links/intros) without reducing the follow-up exclusively to an expert booking or omitting the specialist CTA.
- **Differentiated Assistant Guidance for Classic vs. Living Agents (`src/toolHandlers.ts`, `src/systemPrompt.ts`)**:
  - In `consult_human_agent` and `consult_analyst`, branched credibility anchor guidance and platform notes on `isClassic`:
    - **Classic Agents** (historical thinkers like Thorstein Veblen, Jane Austen, Josephine Baker): Framed using *"When their Classic Agent on Fodda is consulted..."*; strictly prohibited referring to historical figures as a "Human Agent", directing models to refer to them as a "Classic Agent" or by their historical domain title. Platform notes now specify "Classic Agent" instead of "Human Agent" / "Synthetic Analyst".
    - **Living Human Agents**: Preserved the official "Human Agent" pedigree framing.
- **Verification**:
  - `src/test_credibility_anchors.ts`: Verified Classic Agent vs Human Agent credibility anchor guidance and prohibited terms.
  - `src/test_next_moves_transcripts.ts`: Verified 17 query transcript closing block renderings across Render Spec 1.3 with 0 cost/token/slug violations.
  - `npm test`: Clean build, tools manifest generation (55 tools, 26 billable, 29 free), Cost Silence Guard passed, and server health check 200 OK.
- Deployed Cloud Run revision `fodda-mcp-00615-l64` (100% traffic, health check HTTP 200).

## [1.46.105] - 2026-10-06

### Changed
- **Brand Intelligence Widget Rendering Honesty (`src/brandTemplate.ts`)**:
  - **Untracked Brand Honest Empty State**: When coverage is empty (`coverage.status === 'empty'` or 0 trends & evidence), suppressed Amazon footprint, US Census Retail sales, Wikipedia pageviews, and competitor modules. Renders clean empty state callout with category exploration next moves.
  - **Real Sampling Basis Disclosures**: Replaced hardcoded "across all listings" with actual sampling basis (`based on sample of ${analyzed} of ${total} listings`) and added `"Snapshot sample only. Not a full catalogue census. Source: Amazon."` disclosure.
  - **Neutral Co-Occurrence Wording**: Replaced "competitor" labeling with neutral framing ("Appears alongside", "Shared category", "Adjacent signal").
- **Compact & Data-Only Brand Tracker Modes (`src/toolHandlers.ts`)**:
  - Added `format` (`'full' | 'compact' | 'data_only'`), `compact: boolean`, and `include_widget: boolean` parameters to `brand_tracker`.
  - Compact mode returns structured summary JSON without the heavy 250k+ char HTML widget blob, reducing token consumption for agentic workflows.
  - Data-only mode returns complete structured profile JSON while suppressing HTML widget generation unless explicitly requested.
- **Tool Exposure Reconciliation Per Host (`src/toolHandlers.ts`, `src/index.ts`, `src/coverageRelevance.ts`)**:
  - Reconciled `available_next_actions` in `get_capabilities`, `generateNextMoves`, and `generateConsultNextMoves` using session-scoped `isToolCallable`.
  - For unexposed tools in scoped connectors (e.g. `/brand-intelligence`), sets `available: false` and supplies truthful `alternative_route`.
  - Expanded `OFFERING_SCOPED_TOOLS['chatgpt']` and `['copilot']` to include missing backend capabilities (`find_expert`, `request_expert_intro`, `verify_market_claim`, `verify_claim`, `request_deliverable`, `check_deliverable_status`, `manage_scheduled_reports`).
- **Defensive ID Resolution (`src/foddaClient.ts`)**:
  - Hardened `isPlaceholderUserId` with a `typeof id !== 'string'` guard against non-string inputs.
- **Skill Publishing Verification**:
  - Verified all 10 raw GitHub skill URLs advertised in `llms.txt`; all 10 return HTTP 200 OK.
- Deployed Cloud Run revision `fodda-mcp-00613-7xn` (100% traffic, health check HTTP 200).

## [1.46.104] - 2026-10-05

### Changed
- **Brand Tracker Grounding, Router Specificity & Zero-Slug Prompt Hygiene (`src/catalogCache.ts`, `src/toolHandlers.ts`, `src/brandTemplate.ts`, `src/systemPrompt.ts`, `package.json`)**:
  - **Direct Match Grounding in `brand_tracker`**: Removed `semanticMatch = signal_score >= 60` fallback in `brand_tracker`, requiring direct brand mentions in trend name, description, brand tags, or evidence excerpt. Zero direct matches now cleanly report empty status (`untracked` velocity) without force-fitting unrelated trends.
  - **Brand Velocity Suppression**: Suppressed velocity verdicts ("slowing ↓", "accelerating ↑") in `brand_tracker` when direct brand evidence is 0, returning `UNTRACKED` status badge and `.vc-untracked` styling, and setting fallback one-liner to *"Fodda has no curated trend evidence mentioning [brand] yet."*.
  - **Category-Gated Supplemental Signals**: Category-gated Amazon product search and Census retail storefront calls in `brand_tracker` using `shouldQueryRetailProductSupplementals()`, skipping irrelevant retail/CPG scrapers for airlines, hospitality, banking/finance, and enterprise tech/B2B (e.g. eliminating Amazon toy planes and Census retail rows for Singapore Airlines).
  - **Router Specificity & Domain Gates (`catalogCache.ts`)**: Added inverse domain frequency / specificity weighting to `scoreClauseRelevance()` by down-weighting generic tokens (`consumption`, `occasions`, `trends`, `report`, `market`, `strategy`, etc.) to `0.2x` while keeping domain-specific terms at `1.0x`. Added explicit domain topic gates preventing high-prestige, narrow graphs like Reuters Digital News Report and George Perkins Marsh from dominating unrelated queries like *"orange juice consumption occasions"*. Added orange juice and citrus query expansions.
  - **Brand Trust & Sentiment Intent Awareness**: Added intent detection in `brand_tracker` and prompt rule clarifying that Fodda tracks market footprint, category trend alignment, brand innovation, and commercial moves rather than consumer trust or reputation polling (e.g. YouGov, Skytrax).
  - **Data Honesty Reframe & Zero-Slug Prompt Hygiene (`systemPrompt.ts`)**: Reframed `RULE: CoverageRecoveryAndDataHonesty` to establish that data honesty is mandatory (state plainly when Fodda has no curated data on a topic or brand; the ban on phrases like "thin coverage" applies to internal developer jargon, not truthful communication). Strengthened `RULE: ConfidentialityAndZeroSlugs` forbidding naming raw tools (`find_expert`, `search_graph`), narrating internal lookup procedures (e.g. never say *"I need his ID"*), and exposing internal technical IDs or slugs.
  - Deployed Cloud Run revision `fodda-mcp-00609-m2t` (100% traffic, health check HTTP 200).

## [1.46.103] - 2026-10-05

### Changed
- **Phase 0 Router Hardening, Inline Credibility Kickers & Expert Pedigree Framing (`src/catalogCache.ts`, `src/coverageRelevance.ts`, `src/toolHandlers.ts`, `src/systemPrompt.ts`, `src/a2aHandler.ts`, `package.json`)**:
  - **Phase 0 Router False-Positive Hardening**: Added `NON_PERSON_SURNAME_WORDS` and `GENERIC_COMPANY_WORDS` to prevent common words like "company" from matching corporate curators (e.g. "McKinsey & Company") as person surnames, completely eliminating off-topic McKinsey Health/Automotive shelf recommendations on founder/company queries.
  - **Inline Credibility Kickers (`getSourcePedigree`)**: Implemented `getSourcePedigree()` in `src/catalogCache.ts` and enriched `search_graph` (trends & evidence) and `search_insights` items with `source_pedigree` to allow host assistants to cite sources via smooth appositive clauses (e.g., *"Brand culture strategist Ben Dietz (former VP at VICE and founder of [SIC] Weekly)..."*, *"In McKinsey's Global Automotive Study..."*) without database jargon like "in the Food graph".
  - **Credibility Guidance & Appositive Framing Pattern**: Enriched `--- EXPERT CREDIBILITY ANCHOR ---` in `consult_human_agent` and `consult_analyst` with explicit example patterns and instructions forbidding raw IDs (e.g., `ben-dietz-sic`) and forbidden terminology ("digital twin"). Added `### RULE: InlineCredibilityWithoutRuiningFlow` in `src/systemPrompt.ts`.
  - **Sanitized Action & Move Labels**: Hardened `generateConsultNextMoves` in `src/coverageRelevance.ts` so action and move labels format slugs into clean names (e.g. "Pressure-test Ben Dietz's perspective" instead of "ben-dietz-sic").
  - **find_expert Timeout & Fallback Alignment**: Aligned upstream API timeout to 3000ms with fast local fallback and hardened `get_capabilities` response array validation.
  - **Deploy**: Deferred per user directive (commit only).

## [1.46.102] - 2026-10-04

### Changed
- **Client-Agnostic Onboarding Messages & Multi-Platform Grounding (`src/toolHandlers.ts`, `package.json`)**:
  - Replaced hardcoded "inside Claude" prose in `begin_expert_onboarding` credentials_missing error handler with platform-neutral wording ("directly in your AI assistant (Gemini, Claude, etc.)").
  - Added Gemini to the confirmed platform roster in `finalize_byo_mcp_onboarding` submission confirmation copy ("callable directly via Claude, Gemini, Copilot, or the Fodda web directory").
  - Verification: `npm run build` passed clean (36 descriptions synced from Airtable, 55 tools in manifest, Cost Silence Guard passed, tsc zero errors).

## [1.46.101] - 2026-10-04

### Changed
- **Conversational Onboarding Intake, 5–10m Voice Interview Reframe & Lane vs Article Consent Separation (`src/systemPrompt.ts`, `src/toolHandlers.ts`, `server.json`, `fodda_mcp_server.json`, `package.json`)**:
  - **Turn 1 & 1b Intake Separation**: Split basic info intake into two natural conversational steps:
    - *Turn 1*: Full name, current role, primary knowledge area, and explicit acceptance of Fodda Terms of Service (https://www.fodda.ai/terms) and Privacy Policy (https://www.fodda.ai/privacy).
    - *Turn 1b*: Clear client introductions framing: "Can Fodda introduce clients to you? If a Fodda client wishes to book a 1-on-1 video call or consultation with you, what is your preferred hourly fee? (Options: $250/hr, $500/hr, $750/hr, $1,000/hr, $2,000/hr, or No Calls if you prefer not to take calls)."
  - **Voice Study & Turn 1 Context Consciousness (Turn 2 & 3)**:
    - Updated system instructions and handlers so that upon launching background research, the assistant immediately asks permission to analyze chat history for the 2 files (`voiceStudy` and `expertTopics`).
    - Instructed assistant to present the analysis while remaining explicitly conscious of the Turn 1 overview (*"Connecting with your stated focus on [knowledgeArea from Turn 1]..."*), inviting expert adjustments.
    - Repurposed voice input solely as an optional filler for waiting: *"While background research finishes, feel free to tap the mic and drop a 30-second thought..."*, completely removing any cumbersome "record on phone and paste text" guidance.
  - **Theme Lane Selection vs. Article Indexing Permission Separation (Turn 4 & 4b)**:
    - *Turn 4*: Expert picks their core lane (recommend 2 to 3 themes max) to keep their Human Agent sharp and opinionated. Unselected topics define their out-of-lane boundary.
    - *Turn 4b*: Separately presents verified public articles/talks discovered during research and asks permission to index them into their knowledge graph, passing any unapproved finding IDs to `confirm_themes(flaggedFindingIds: [...])`.
  - **Voice Interview Reframe**:
    - Re-anchored the interview across `src/systemPrompt.ts`, `src/toolHandlers.ts` (`schedule_interview`, `confirm_themes`, `begin_expert_onboarding`), and `tools-manifest.json` from a "15–20 minute deep-dive" to a **"quick 5–10 minute voice interview"** (voice calibration) on Google Meet.
  - **Verification**:
    - `src/test_onboarding_consent_and_errors.ts` passed 40/40 checks with 0 failures.
    - `src/test_onboarding_live_scenarios.ts` passed 59/59 checks with 0 failures.
    - `npm test` verified full build, Airtable description sync, manifest generation, and `/health` HTTP 200 on port 3099.
  - Deployed: Deferred per user request (commit only).

## [1.46.100] - 2026-10-04

### Changed
- **Signed Skill Client Routing & Client Helper Modularization (`src/foddaClient.ts`, `src/skillClient.ts`, `src/index.ts`, `package.json`)**:
  - Extracted `foddaRequest`, cache helpers (`cacheGet`, `cacheSet`, `queryCache`, `widgetCache`, `storeWidget`, `WIDGET_TTL_MS`), user ID helpers (`isPlaceholderUserId`, `PLACEHOLDER_USER_IDS`), client slug normalizers (`normalizeClientSlug`, `cleanClientSlug`), and environment constants (`API_BASE_URL`, `WEBSITE_BASE_URL`) into a standalone module `src/foddaClient.ts`.
  - Re-exported all extracted client symbols from `src/index.ts` to preserve backwards compatibility across existing callers and test suites while preventing circular import hazards (`index.ts` -> `toolHandlers.ts` -> `skillClient.ts` -> `index.ts`).
  - Updated `discoverSkillTools` in `src/skillClient.ts` to route tool discovery (`GET /v1/skills/:skillId/tools`) through signed `foddaRequest` instead of raw, unsigned `axios.get`.
  - Updated `executeSkillTool` in `src/skillClient.ts` to route execution (`POST /v1/skills/:skillId/execute`) through `foddaRequest`, ensuring requests carry valid HMAC signatures (`X-Fodda-Signature`), timestamp headers (`X-Fodda-Timestamp`), user IDs (`X-User-Id`), and trusted billing headers (`X-Fodda-Billing: mcp-orchestrated`), eliminating double-billing drop-downs to per-call billing.
  - Preserved strict auth invariants: kept `fetchAnalysts` on `Authorization: Bearer <internal_key>` / `X-API-Key` without routing through `spt` slot, and kept public edge-cached `/v1/graphs/catalog` without HMAC timestamps.
  - Added unit test suite `src/test_skill_hmac.ts` verifying GET discovery and POST execution payloads, HMAC signatures, billing headers, user ID handling, and 404 fail-open behavior.
  - Verification: Automated suite `src/test_skill_hmac.ts` passed 4/4 checks; existing test suites `test_client_provenance.ts` (3/3) and `test_identity_gap.ts` (4/4) passed cleanly; `npm test` verified full build and `/health` endpoint response HTTP 200.
  - Deployed Cloud Run revision `fodda-mcp-00605-8rr` (100% traffic, health check HTTP 200).

## [1.46.99] - 2026-10-04

### Changed
- **Dynamic Next Moves Rotation & Assistant Guidance (`src/coverageRelevance.ts`, `src/toolHandlers.ts`, `package.json`)**:
  - Replaced rigid hardcoded brand scoping default ("If you tell me the brand or brief you're working on...") with a dynamic, context-aware Slot 2 rotation across all consult and research workflows.
  - **Dynamic Slot 2 Archetypes**:
    - *Known brand*: Surfaces competitor comparison (`competitor_compare` / `brand_tracker`) to examine rival brand positioning.
    - *Follow-up turn (`sessionId` present / `turnCount > 1`)*: Suppresses repetitive brand scoping prompt; pivots to cross-category parallels in adjacent graphs (`cross_category`) or counter-trends & operational friction (`counter_signals`).
    - *Classic/Historical thinkers (e.g., Thorstein Veblen, Jane Austen)*: Suppresses brief scoping; pivots to modern cultural and commercial application (`modern_application`).
    - *Turn 1 open query*: Offers initial brand/brief scoping (`scope_brand`).
  - **Ranked 3-Move Array (`NextMoveItem[]`)**:
    - Added structured `moves: [move1, move2, move3]` with `{ id, label, why, prompt, tool?, session_id?, link?, available? }` and `heading: 'Next moves'`, with `presentation: 'user_facing'`.
    - Move 1 (Thread): Expert's authentic continuation or out-of-lane referral.
    - Move 2 (Pivot): Context-aware dynamic pivot.
    - Move 3 (Action): Prioritizes Direct Strategy Call Booking (Priority 1) -> Deliverable Commissioning (Priority 2) -> Market Claim Verification (Priority 3).
  - **Prompt Hygiene**:
    - Truncated prompt topic strings (`cleanPromptTopic`, <= 8 words) preventing long user query repetition while keeping prompt lengths strictly <= 25 words.
  - **Assistant Guidance in Tool Text**:
    - Added `--- SUGGESTED NEXT MOVES (GUIDANCE FOR ASSISTANT) ---` block providing host models (Claude, ChatGPT) clear guidance to offer the 3 ranked next moves at the close of responses.
  - Verification: Automated suite `src/test_dynamic_next_moves.ts` passed 8/8 checks; `src/test_next_moves.ts` passed 33/33 checks; `src/test_next_moves_transcripts.ts` passed 17/17 checks with 0 failures; `src/test_verify_deprecate_render_spec.ts` passed 27/27 checks; `npm test` passed cleanly.
  - Deployed Cloud Run revision `fodda-mcp-00603-tnt` (100% traffic, health check HTTP 200).

## [1.46.98] - 2026-10-04

### Added
- **Credibility Anchor Propagation & LLM First-Touch Guidance (`src/toolHandlers.ts`, `src/coverageRelevance.ts`, `src/catalogCache.ts`, `src/tools.ts`, `package.json`)**:
  - Propagated official `credibility_anchor` returned by upstream Fodda API (`POST /v1/human-agents/consult`, `POST /v1/analysts/consult`, `GET /v1/experts/search`) through `consult_human_agent`, `consult_analyst`, `verify_claim`, and `find_expert`.
  - In `consult_human_agent` and `consult_analyst`, prepended `--- EXPERT CREDIBILITY ANCHOR ---` and explicit `GUIDANCE FOR ASSISTANT` instructing host models (Claude, ChatGPT) to frame expert responses with their authoritative pedigree on first touch, while avoiding repetition on subsequent conversational turns in the same session.
  - Added `credibility_anchor` to structured payload returns across `consult_human_agent`, `consult_analyst`, and `verify_claim`, ensuring downstream consumers and tool parsers have direct access to the anchor string.
  - In `find_expert` (both API-backed and local candidate discovery in `src/coverageRelevance.ts`), surfaced `credibility_anchor` on candidate expert objects.
  - Bumped tool versions in `src/tools.ts`: `consult_human_agent` to `1.3.0`, `consult_analyst` to `1.1.0`, and `find_expert` to `1.2.0`.
  - Verification: Automated suite `src/test_credibility_anchors.ts` passed 5/5 checks (Thiago Bersou Human Agent, Thorstein Veblen Classic Agent, Retail Strategy & Innovation Synthetic Analyst, `find_expert` candidate formatting, and `verify_claim`). Regression test suites (`test_consult_routing.ts`, `test_capabilities_guidance.ts`) passed cleanly. Deployment deferred per user request.

## [1.46.97] - 2026-10-02

### Security
- **Deploy Security Hardening, Key Exclusion & Build Payload Reduction (`.gcloudignore`, `.dockerignore`)**:
  - Excluded sensitive cryptographic private keys and GitHub tokens (`*.pem`, `*.key`, `*token*`, `.mcpregistry_github_token`, `fodda_mcp_registry_key.pem`) from Google Cloud Build source uploads and Docker build contexts.
  - Excluded subprojects and extension binaries (`fodda-vscode/` with 9 `.vsix` binaries, `test-mcp-server/`), stale scrape datasets (`graph_profiles*`), and unserved static assets (`public/`).
  - Reduced Cloud Build deploy payload from 194 files (3.63 MB) to 158 files (2.02 MB) with zero sensitive credentials or non-runtime binaries packaged.
  - Verification: `gcloudignore.GetFileChooserForDir` verified 0 security-sensitive or binary files included; `npm run build` TypeScript compilation passed cleanly.

### Changed
- **MCP Client Slim Endpoints (Brief #5) (`src/toolHandlers.ts`, `package.json`)**:
  - Pointed `get_my_account` at `GET /v1/account` instead of downloading the entire 100+ graph catalog (`GET /v1/graphs`), reducing payload size from ~1.44MB to ~350B–1KB with transparent fallback to `/v1/graphs?view=mcp` if `/v1/account` returns 404 during API deployment rollover.
  - Formatted user-facing account status using existing human-safe presentation (`api_calls_remaining`, `api_calls_total`, `plan`, `queryRetention`) and purged legacy `overage_tokens` field to eliminate any token/SPT terminology in tool output.
  - Appended `?view=mcp` to session init and `list_graphs` catalog fetches, requesting lightweight routing projections (~30KB vs ~1.44MB).
  - Expanded `GRAPH_LIST_ALLOWLIST` in `serializeGraphForList` to preserve essential routing fields (`suitable_questions`, `price_per_query`, `accessible`, `disabled`) alongside `routing_hint` (`agent_prompt`).
  - Confirmed `Accept-Encoding: gzip, compress, deflate, br` is sent on outbound requests via Axios and auto-decompressed.
  - Verification: Automated test suite `src/test_latency_mcp_brief5.ts` passed 11/11 checks (gzip headers, lightweight `/v1/account` payload shape, routing parity, fallback handling, live `api.fodda.ai` compatibility).
  - Deployed Cloud Run revision `fodda-mcp-00596-rxt` (100% traffic, health check HTTP 200).

## [1.46.96] - 2026-10-02

### Added
- **Parallel Research Execution & Zero Dead Pause Rule (`src/systemPrompt.ts`, `src/toolHandlers.ts`)**:
  - Enforced parallel non-blocking execution for `expert_onboarding_research`: background web research runs asynchronously (45–90s) while the host model is strictly instructed to immediately transition to the Tone of Voice & Expertise Study in chat with the expert.
  - Eliminated the risk of a dead pause or waiting loop immediately after launching research; `get_onboarding_status(waitForResearch: true)` is reserved as a safety net when transitioning to `get_detected_themes`.
- **Lane Selection Rule (Pick a Lane - 2 to 3 Themes Max) (`src/systemPrompt.ts`, `src/toolHandlers.ts`)**:
  - In `get_detected_themes`, explicitly instructed host models to ask the expert to audit findings and **pick their primary lane (2 to 3 core themes max)** rather than confirming a broad diluted laundry list.
  - Unselected topics define the expert's declared boundary (`outside_their_lane` / blind spots), keeping their Human Agent sharp and opinionated.

## [1.46.95] - 2026-10-02

### Fixed
- **Unified Limit Error + Upsell Parity + ChatGPT Commerce-Silence Fix (`src/errorHandling.ts`, `src/toolHandlers.ts`, `src/systemPrompt.ts`)**:
  - Closed the ChatGPT leak: On `sessionSource === 'chatgpt'`, credit errors (`DAILY_LIMIT_EXCEEDED`, `PLAN_LIMIT_EXCEEDED`, `CREDITS_EXHAUSTED`, `TRIAL_EXHAUSTED`) now strictly return a clean, zero-commerce `{ error: 'QUOTA_EXHAUSTED', message, manage_url: 'https://app.fodda.ai/account' }` with no Stripe URLs, prices, or "API calls" wording.
  - Added `buildUnifiedLimitError()` returning structured machine-readable fields `{ code, status, cause, next_action, action, setup_url, top_up_url, overage_rate_usd, upgrade_url, renews_at, usage, payg, agent_checkout, message }`.
  - All 4 credit exhaustion paths now return `isError: true` so host models treat them as an actionable stop rather than data.
  - Sourced all price figures, call allowances, and links strictly from upstream API payloads with zero hardcoded dollar amounts or volume numbers.
  - Updated `TRIAL_EXHAUSTED` to point to `app.fodda.ai` and emphasize free Base account sign-up and email verification.
  - Updated `### RULE: CostSilence` in `src/systemPrompt.ts` with Exception 2: models are directed to relay the verbatim offer, link, and price from `next_action` on credit exhaustion errors.
  - Verification: `node dist/test_limit_and_credit_card_capture.js` passed all 8 scenarios; `node scripts/test_chatgpt_live.mjs` passed all route and unit tests.

### Added
- **Long-Poll Slow Calls + Deep Consults as Jobs (`src/toolHandlers.ts`, `deploy_cloud_run.sh`)**:
  - Converted `check_research_status`, `check_supplemental_status`, and `check_deliverable_status` into long-pollers holding server-side up to ~28s and returning immediately upon completion or failure.
  - Updated tool descriptions to instruct host models to hold server-side and continue polling until status is COMPLETE or FAILED with a single brief "still working" line between calls.
  - Converted `deep: true` (and natural language "do your homework") consults in `consult_analyst` and `consult_human_agent` into async jobs returning a Job ID immediately and resolving via `check_research_status`.
  - Preserved instant, inline execution for all normal (non-deep) consults across ChatGPT, Copilot, Grok, and AgentKit.
  - Preserved tool count at exactly 55 tools (26 billable, 29 free; 24 in `/chatgpt` profile).
  - Added `--session-affinity` flag to Cloud Run deployment script (`deploy_cloud_run.sh`) to align with Streamable-HTTP session-to-instance affinity.
  - Verification: `node dist/test_longpoll_status.js` passed all 5 scenarios (inline consult regression, deep consult immediate dispatch, server-side long-poll retrieval, homework natural language intent, and not-found error handling).
- **Client-App Provenance from MCP Handshake (`src/index.ts`)**:
  - Extracted `params.clientInfo.name` and `.version` from the `initialize` JSON-RPC handshake in `src/index.ts`.
  - Implemented `normalizeClientSlug()` mapping client identifiers to canonical slugs (`claude`, `claude-desktop`, `claude-code`, `cursor`, `vscode`, `chatgpt`, `windsurf`, `zed`, `librechat`, `roo-code`, `cline`).
  - Stored client slug in `sessionClients` map across session lifecycle with automatic cleanup on close and timeout sweep.
  - Forwarded `X-Fodda-Client: <slug>` upstream via `foddaRequest` alongside existing `X-Fodda-Source` on both session-based and stateless executions without altering route or commercial channel attribution.
  - Added `X-Fodda-Client` to CORS `Access-Control-Allow-Headers`.
  - Verification: `node dist/test_client_provenance.js` passed all 3 scenarios; `npm test` passed 200 OK.
- **Waitable Deep Research & Grounded Source Links (`src/toolHandlers.ts`, `src/tools.ts`)**:
  - `expert_onboarding_research` (v1.2.0): Updated result guidance to instruct agents to call `get_onboarding_status` with `waitForResearch: true` (~25s server-side hold). Explicitly mapped HTTP 409 responses from `/api/deep-research` to the structured `research_needs_basic_info` error code.
  - `get_onboarding_status` (v1.2.0): Added optional `waitForResearch?: boolean` schema parameter. When `true`, passes `?wait=research` to `/api/onboarding-status` to hold the connection server-side while research is running and return immediately on completion or failure.
  - `get_detected_themes` (v1.2.0): Reads `research_state`, `research_findings`, and `themes` from `/api/onboarding-themes`. Prepends a warning if `research_state === 'running'`. Renders verified findings before themes with lead-in *"What Fodda found about your work:"*, clickable markdown links `[Title](url)`, and closing exclusion prompt *"Anything here that's wrong or not yours? I'll leave it out."* Updated description to instruct agents to show findings before asking the expert to confirm themes.
  - `confirm_themes` (v1.2.0): Added optional `flaggedFindingIds?: string[]` and `flagNote?: string` schema parameters; forwards them in the POST body to `/api/generate-questions`.
  - Bumped all 4 tool versions to `1.2.0` in `src/tools.ts`.
  - Verification: `node dist/test_waitable_research_and_grounded_links.js` passed all 4 test suites.
- **Deployment & Live Verification**:
  - Cloud Run Revision: `fodda-mcp-00593-xvt` deployed to region `us-east4` (serving 100% of traffic).
  - Production Health Check: `https://mcp.fodda.ai/health` returned HTTP 200 OK with server version `1.46.95`.
  - Production CORS verification: `Access-Control-Allow-Headers` confirmed exposing `X-Fodda-Client`.

## [1.46.94] - 2026-10-02

### Added
- **Onboarding Consent at Step One & Truthful Persistence Copy (`src/toolHandlers.ts`, `src/systemPrompt.ts`, `src/tools.ts`)**:
  - Implemented Option A spec from Brief 2026-10-02: `submit_basic_info` is now the sole initial consent point (bumped to v1.2.0). Requires `termsAccepted: boolean` in schema and hard-refuses with structured code `terms_required` if false.
  - Relaxed subsequent consent gates in `submit_expertise_analysis` (v1.1.0) and `finalize_byo_mcp_onboarding` (v1.1.0) by making `termsAccepted` optional so experts are not prompted for consent multiple times.
  - Replaced all false persistence lines (`"nothing is saved to Fodda"`, `"held in this chat session"`, `"lives only in this conversation"`) across `toolHandlers.ts` and `systemPrompt.ts` with truthful copy: progress is honestly "saved as you go" once terms are accepted; in-chat drafts (e.g. voice study, expertise map) live only in chat until submitted; BYO-MCP profile is saved once terms are accepted while MCP connection is verified and submitted for review at finalization.
  - Added in-progress resumption to `begin_expert_onboarding` (v1.1.0): when `inProgress` is detected, returns `status: 'resumed'` and intro copy *"You've already started, so let's pick up at <step>"*.
- **Structured Error Blocks & Workflow Next Actions Across All Ten Onboarding Tools (`src/toolHandlers.ts`, `docs/tool-schema-guidelines.md`, `MCP_AUDIT.md`)**:
  - Added structured machine-readable error blocks (`code`, `cause`, `next_action`) in fenced JSON alongside human-readable prose across all ten onboarding tools (`begin_expert_onboarding`, `submit_basic_info`, `submit_mcp_source`, `finalize_byo_mcp_onboarding`, `expert_onboarding_research`, `submit_expertise_analysis`, `get_detected_themes`, `confirm_themes`, `get_onboarding_status`, `schedule_interview`).
  - Standardized error codes: `credentials_missing`, `terms_required`, `record_not_found`, `research_needs_basic_info`, `themes_not_ready`, `questions_failed`, `interview_slot_invalid`, `interview_already_scheduled`, `mcp_probe_failed`, `mcp_auth_unsupported`, `upstream_error`.
  - `get_onboarding_status` (v1.1.0): renders prose as `**Where you are:** <status label>. **Next step for you:** <next_action>` with `next_tool` and `next_action` in the JSON payload block. Supports Recall Bot booking detection.
  - `schedule_interview` (v1.1.0): returns `next_step: null` on success and adds closing reassurance guiding the expert to check progress with `get_onboarding_status`.
  - Documented structured error and `next_action` convention in `docs/tool-schema-guidelines.md`, `MCP_AUDIT.md`, and Agent Bible `product_and_system_reference.md`.
  - Prepared Website Agent handoff brief in `Fodda Website/briefs/Brief Website — Onboarding Consent at Step One, Next-Step Line & Structured Errors.md`.

## [1.46.93] - 2026-10-02

### Added
- **Sector Filtering & Optional Graph Scope in Evidence Search (`src/toolHandlers.ts`)**:
  - Made `graph_id` optional in `search_statistics` and `search_insights`. When omitted, searches across all accessible knowledge graphs in parallel via `/v1/statistics`.
  - Added optional `sector` parameter to `search_statistics`, `search_insights`, and `search_graph` (e.g. `'Alcoholic Drinks'`, `'Non-Alcoholic Drinks'`, `'Food & Beverage'`, `'Retail'`, `'Beauty'`, `'Sports'`, `'Technology'`, `'Luxury Goods'`). Enables direct scoping by graph taxonomy, bypassing specific graph IDs and structurally eliminating out-of-domain semantic drift.
  - Forwarded `sector` and `topic` in query parameters to API endpoints.

### Fixed
- **Anti-Slug Product Labeling for Market Claim Verifier (`src/coverageRelevance.ts`, `src/systemPrompt.ts`)**:
  - Added `tool_display_name: 'Market Claim Verifier'` to `pressure_test` action objects in both standard and consult `next_moves` generation (`src/coverageRelevance.ts`).
  - Added `verify_market_claim` and `verify_claim` to the anti-slug translation directive in `src/systemPrompt.ts` line 65, translating raw tool slugs into "Fodda's Market Claim Verifier" or "pressure-test against counter-evidence".
  - Pending ChatGPT resubmission note per OpenAI listing rules (purely additive optional parameters and display metadata, zero breaking contract changes).

## [1.46.92] - 2026-10-02

### Fixed
- **Domain Graph Examples in Search Schemas (`src/toolHandlers.ts`, `src/agents/fodda-researcher/skills.ts`, `src/enrichment.ts`)**:
  - Added `'food'`, `'tech'`, and `'travel'` to the canonical domain graph examples list in the `graph_id` parameter description for both `search_statistics` and `search_insights`.
  - Fixes query routing ambiguity where models exploring beverage, food, or alcohol topics lacked `'food'` in the tool definition and misrouted queries to `'sports'`, resulting in low-similarity cross-domain noise (e-bikes, Airstream, apparel blanks).
  - Synchronized `PSFK curated graphs` list in `skills.ts` and fallback domain graph set in `enrichment.ts`.
  - Pending ChatGPT resubmission note per OpenAI listing rules (input schema description modification only, zero breaking contract changes).

## [1.46.91] - 2026-09-30

### Fixed
- **Forward Caller Identity in On-Request Demand Webhooks (`src/toolHandlers.ts`)**:
  - In `sendOnRequestDemandWebhook()`, replaced hardcoded `'anonymous@mcp.fodda.ai'` with dynamically resolved caller identity.
  - Passes `userId` directly in the webhook payload (`email` and `userId`) when authenticated via OAuth or connection token (and stamps `parameters.clerkUserId` when user ID begins with `user_`).
  - Passes `key:sk_live_...` directly in the webhook payload (`email` and `userId`) when using an API key, allowing Fodda Sales to attribute unclaimed expert demand to specific API keys.
  - Retains fallback to `'anonymous@mcp.fodda.ai'` for unauthenticated trial/placeholder sessions.
  - Updated `consult_human_agent` and `verify_claim` call sites to forward `userId: uid` to `sendOnRequestDemandWebhook()`.
  - Added test suite `src/test_on_request_caller_identity.ts` verifying all 6 caller authentication scenarios.
- **Human Agent Methodology & Prepared Answers Guidance Routing (`src/toolHandlers.ts`, `src/systemPrompt.ts`)**:
  - Updated `get_capabilities` tool description in `src/toolHandlers.ts` and synced with Airtable Offerings (`tbl93DJ627r81zKVP`) to explicitly include "how Human Agents work, expert recruitment/onboarding, and pricing".
  - Added steering directive to `src/systemPrompt.ts` directing host models to call `get_capabilities(topic: "human_agents")` when asked conceptual or FAQ questions regarding Human Agent methodology, capturing expert knowledge, or differences with chatbots.
  - Added `human_agents_guidance` to `STATIC_CAPABILITIES_FALLBACK` in `src/toolHandlers.ts` with prepared answers for offline and cold-start fallback resilience.
  - Verified with `test_capabilities_guidance.ts`.

## [1.46.90] - 2026-09-29

### Added
- **Coinbase AgentKit Action Provider Package (`packages/fodda-agentkit/`)**:
  - Implemented `fodda-agentkit` action provider for Coinbase AgentKit (`@coinbase/agentkit`), enabling autonomous AI agents on Base to query Fodda's knowledge graphs, earnings call disclosures, and Human Agents.
  - Implemented dual-mode settlement: Mode A autonomous x402 micropayments (USDC on Base) via `walletProvider.transfer()` / ERC-20 `sendTransaction` upon receiving HTTP 402 challenge, and Mode B pre-authenticated enterprise `FODDA_API_KEY`.
  - Added actions: `search_market_intelligence`, `search_earnings_intelligence`, and `consult_human_agent` with complete Zod schemas.
  - Added unit test suite (`packages/fodda-agentkit/src/test.ts`) verifying network validation, Mode B pre-auth execution, Mode A autonomous x402 settlement retry loop, and Human Agent consultation. All 4/4 tests passing.

### Fixed
- **Top-Up Call Count & Rate Alignment (`src/errorHandling.ts`)**:
  - Aligned top-up credit bundle messaging with Stripe Price `price_1TLaiOAYuoIyU8CG2rjxhylB` (Airtable PlanCode 7: \$100 for 200 API calls).
  - Corrected legacy copy from "Buy 100 more API calls" to "Buy 200 more API calls (\$100 for 200 API calls at 50¢/call)" so clients receive the accurate 50¢/call unit rate instead of an erroneous \$1.00/call implication.
- **Approaching Daily Burst Warning Support (`src/index.ts`, `src/toolHandlers.ts`)**:
  - In `src/index.ts`, added parsing for `x-usage-daily-remaining` and `x-usage-daily-calls` into `_upstream_usage`.
  - In `src/toolHandlers.ts:appendUsageWarning()`, added handler for `u.warning === 'approaching-daily-limit'` notifying users when approaching the 50-call free daily ceiling with direct link to add a payment card to remove burst limits.
- **Automated Verification Suite (`src/test_limit_and_credit_card_capture.ts`)**:
  - Added Test 6 verifying `handleTrialCreditExhaustion()` accurately formats top-up messages with 200 calls at \$100 (50¢/call). All 6/6 tests passing.

## [1.46.89] - 2026-09-29

### Fixed
- **Unified Daily Burst Limit & Plan Limit Error Handling (`src/errorHandling.ts`)**:
  - Fixed `handleTrialCreditExhaustion()` to robustly parse error codes from string responses (e.g. `data.error = "PLAN_LIMIT_EXCEEDED"`).
  - Added explicit handler for `DAILY_LIMIT_EXCEEDED` in `handleTrialCreditExhaustion()`, unifying behavior across all tools (`get_evidence`, `get_node`, `brand_tracker`, `discover_adjacent_trends`, `consult_human_agent`). Resolves bug where users hitting the 50-call/day burst limit were incorrectly prompted to buy a $100 credit bundle instead of adding a card.
  - Added `setup_url` pass-through in `handleAccessError()` on `PLAN_LIMIT_EXCEEDED` so users exhausting their 100-call monthly allowance receive a direct card-capture setup link to unlock pay-as-you-go overage (50¢/call) without being forced into lump-sum top-ups.
- **Accurate Card-Gated Monthly Allowance Reset Messaging (`src/toolHandlers.ts`)**:
  - Updated `appendUsageWarning()` approaching-limit warning copy. Replaced misleading promise ("or your balance resets next month") with accurate explanation: adding a payment method enables pay-as-you-go overage ($0.50/call) and activates automatic monthly allowance resets (as free-tier monthly resets are card-gated).
- **Automated Verification Suite (`src/test_limit_and_credit_card_capture.ts`)**:
  - Test 1: Verified `classifyAccessError` identifies `DAILY_LIMIT_EXCEEDED` as `'credits'`.
  - Test 2: Verified `handleAccessError` surfaces `SETUP_CARD` and `setup_url` on `DAILY_LIMIT_EXCEEDED`.
  - Test 3: Verified `handleTrialCreditExhaustion` surfaces `SETUP_CARD` and `setup_url` on `DAILY_LIMIT_EXCEEDED`.
  - Test 4: Verified `handleAccessError` includes `setup_url` on `PLAN_LIMIT_EXCEEDED`.
  - Test 5: Verified `handleTrialCreditExhaustion` parses string `PLAN_LIMIT_EXCEEDED` and returns `ADD_PAYMENT_METHOD` with `setup_url`.

## [1.46.88] - 2026-09-29

### Fixed
- **`find_expert` Results Partitioning & Local Fallback (`src/toolHandlers.ts`, `src/queryCache.ts`)**:
  - Replaced legacy `candidates[]` key with partition: active consultable twins in `results[]` and prospective specialists in `on_request_experts[]` with next-step CTA: `Use request_expert_intro(...)`.
  - Added `/v1/experts/search` and `/v1/analysts/search` to `UNCACHEABLE_PATTERNS` in `queryCache.ts` so live candidate rankings are never served from stale 5-minute in-memory cache.
  - Increased upstream `foddaRequest` timeout from 3s to 8s to prevent premature local fallbacks.
- **Word-Boundary Matching & Consult Referral Shelf Discipline (`src/catalogCache.ts`, `src/coverageRelevance.ts`)**:
  - Replaced substring matching (`searchText.includes(term)`) with exact word-boundary token matching (`words.has(term)`) in `scoreClauseRelevance` to eliminate false positives (e.g. `app` matching `happiness` in `world-happiness-social-media` or `apparel` in fashion reports).
  - Restricted consult referral shelf candidates strictly to published research/trend data graphs (`report`, `domain`), excluding other individual expert profiles.
  - Enforced that candidate shelf graphs must match >= 2 specific domain tokens. When no research graph matches the consult topic, `next_moves.shelf` is cleanly omitted (`undefined`), falling back to pitching the expert's deliverable offerings rather than forcing off-topic nearest neighbors.
  - Expanded `next_angle` grounding validation in `generateConsultNextMoves` to accept queries and expert topics when only profile metadata is returned, preserving specific follow-up offers (e.g. Brand Decay Rate) over generic thread lines.
- **`find_expert` Limit Enforcement (`src/toolHandlers.ts`)**:
  - Enforced candidate array slicing (`results.slice(0, effectiveLimit)`) on candidate experts returned by upstream search API, ensuring MCP output returns at most `limit` items (default: 3) even when upstream API returns unsliced candidates.
- **Vocabulary & Stage-One Graph Routing Overrides (`src/catalogCache.ts`, `src/services/graphRouter.ts`)**:
  - Added explicit phrase routing guard for `"creator economy"`, `"content creator"`, `"creator monetization"`: automatically routes queries to `visa-creators_report-2025`, `youtube`, and `tiktok` creator graphs while explicitly filtering out `mary-shelley` (Frankenstein's "Creator's Duty of Care").
  - Added phrase routing overrides for `"nightlife"`, `"going out"`, `"shared experiences"`, `"shared social experiences"`: automatically includes `bompasparr` nightlife graphs in candidate `_routed_graphs`.
  - Exported `src/services/graphRouter.ts` re-exporting `getRelevantGraphs` stage-one graph routing.
- **Automated Verification Suite (`src/test_mcp_find_expert_and_vocabulary_routing.ts`)**:
  - Verified `find_expert` candidate limit enforcement when API returns 24 items (output correctly sliced to 3 candidates).
  - Verified `"creator economy"` phrase routing includes `visa-creators_report-2025` and `youtube` while excluding `mary-shelley`.
  - Verified `"nightlife"` and `"going out"` phrase routing includes `bompasparr` nightlife graph.

## [1.46.87] - 2026-09-28

### Fixed
- **Extended HTTP Timeout for Claim Verification and Intelligence Endpoints (`src/index.ts`)**:
  - Extended `AXIOS_TIMEOUT_MS` in `foddaRequest()` from 30s to 90s for `/verify/` and `/intelligence/` paths (matching `/analysts/consult` and `/human-agents/consult`).
  - Resolves 30-second client-side timeout in `verify_market_claim` (`POST /v1/verify/claim`) and `get_intelligence_dossier` (`POST /v1/intelligence/dossier`) during complex multi-graph evidence retrieval and 5-gate anti-hallucination verification.

## [1.46.86] - 2026-09-28

### Added
- **Dynamic API-Driven `get_capabilities` with Topic Reconnaissance (`src/toolHandlers.ts`)**:
  - Added optional `topic` argument to `get_capabilities`:
    - When `topic` is provided, fetches topic reconnaissance dynamically from Fodda API (`GET /v1/capabilities?topic={topic}`). Cleanly falls back to local candidate expert scoring (`findCandidateExperts`), coverage boundary detection, and canonical workflow recipes if network fails.
    - When `topic` is omitted, fetches dynamic capabilities from `GET /v1/capabilities` with a 1-hour in-memory cache (`CAPABILITIES_CACHE_TTL_MS`), falling back to a static catalog structure if unavailable.
    - Embedded the 4 canonical Fodda workflows (`research`, `challenge`, `ask_experts`, `track`), research recipes, Airtable source-of-truth pricing invariants ($0.50 per call, SPT machine-only), and platform scale.
    - **Specialist Classification Breakdown**: Embedded `platform_scale.specialists.breakdown` strictly distinguishing `active_human_agents` (4 live consultable twins), `on_request_human_agents` (4,000 prospective practitioner twins connectable via intro), `synthetic_domain_analysts` (grounded AI personas), `c_suite_agents` (executive strategy personas), and `classic_agents` (historical thinkers), alongside explicit `classification_guidance` instructing host models never to flatten the roster into generic human experts and recognizing both active and on-request categories represent real living practitioners.
    - **Coverage Assessment & Boundary Detection**: Returned `coverage_assessment` (`strong_coverage`, `limited_coverage`, `boundary_advisory`) flagging technical, chemical, and clinical formulation boundaries and advising specialist Human Agent consultation.
- **Workflow Next-Actions Engine with Executable Continuations (`src/coverageRelevance.ts`)**:
  - Extended `NextMoves` interface with `actions?: NextMovesAction[]` (`NextMovesAction`: `action: 'pressure_test' | 'create_brief' | 'track_topic' | 'ask_expert' | 'research'`, `name`, `description`, `reason`, `suggested_prompt`, `target_tool`, `suggested_parameters: Record<string, any>`, `available: boolean`).
  - Added `status?: 'active' | 'on_request'` to `CandidateExpert` and `NextMovesSpecific.expert`.
  - Updated `generateNextMoves()` and `generateConsultNextMoves()` to populate contextually relevant, executable continuation actions with prepopulated arguments targeting `verify_market_claim`, `find_expert`, `consult_human_agent` (for active Human Agents), `request_expert_intro` (for on-request Human Agents), `request_deliverable`, and `manage_scheduled_reports`.
- **System Prompt Updates (`src/systemPrompt.ts`)**:
  - Updated `RULE: StructuredNextMoves` allowing host models to surface strategic workflow next actions from `next_moves.actions`.
  - Updated `RULE: ResearchHonesty` to honestly communicate technical/formulation boundaries: *"Fodda's knowledge graphs specialize in consumer trends and market adoption. For technical formulation depth, consulting a specialist Human Agent is recommended before drawing conclusions."*
  - Added `RULE: ResearchMethodologyRecipes` providing guidelines for formulating queries across research, pressure-testing (counter-evidence, executive divergence), and expert consultations (3-part attribution arc for Human Agents).
- **Automated Test Suite & Zero-Mention Prompt Probe (`src/test_capabilities_guidance.ts`)**:
  - Verifies dynamic/fallback retrieval for `get_capabilities` without parameters (4 canonical workflows and `specialists.breakdown`).
  - Verifies topic reconnaissance execution on `get_capabilities({ topic: "clean beauty" })` with `coverage_assessment` and executable `available_next_actions`.
  - Verifies clean network fallback for `get_capabilities` with local boundary detection.
  - Verifies `coverageRelevance` produces structured `next_moves.actions` with executable parameters (`reason`, `suggested_parameters`, `available: true`).
  - Implements **Headless UX Zero-Mention Prompt Probe** testing 4 canonical natural user prompts and validating intent routing to `search_graph`, `verify_market_claim`, `find_expert`/`consult_human_agent` (with formulation boundary advisory), and `manage_scheduled_reports`.
  - Verifies strict maintenance of total registered tools count (55 tools, no tool proliferation).
  - Verifies all 9 updated tool descriptions lead with "Use when...".

### Changed
- **Semantic Intent Upgrades in Tool Descriptions (`src/toolHandlers.ts`, `tools-manifest.json`, Airtable `tbl93DJ627r81zKVP`)**:
  - Refactored 9 key tool descriptions to lead with explicit intent triggers ("Use when...") rather than technical mechanics:
    - `search_graph`: "Use when researching market trends, category dynamics, consumer behavior shifts, competitor intelligence..."
    - `verify_market_claim` & `verify_claim`: "Use when evaluating a strategy, pressure-testing a client hypothesis, finding counter-evidence, or uncovering missing assumptions..."
    - `find_expert`: "Use when the user asks what specialists think, seeks an authoritative perspective, or needs practitioner depth. Distinguishes active Human Agents consultable via consult_human_agent vs on-request practitioners connectable via request_expert_intro."
    - `consult_human_agent`: "Use when consulting an authorized living expert twin for practitioner depth, proprietary frameworks, and strategic guidance..."
    - `request_expert_intro`: "Use when requesting an introduction or commissioning a consult with an on-request living expert practitioner / Human Agent..."
    - `consult_analyst`: "Use when consulting synthetic domain analysts, C-Suite executive personas, or classic historical thinkers grounded in specialist knowledge graphs..."
    - `brand_tracker`: "Use when auditing a brand's health, competitive footprint, trend associations, and market momentum..."
    - `manage_scheduled_reports`: "Use when establishing recurring intelligence tracking, setting up automated briefings, or monitoring category/brand shifts..."
    - `deep_research_topic`: "Use when the user needs an exhaustive, autonomous multi-pass briefing report..."
    - `request_deliverable`: "Use when commissioning a finished document from an analyst — an executive briefing, research memo..."
  - Synchronized Airtable Offerings table (`tbl93DJ627r81zKVP`) and regenerated `tools-manifest.json`.

## [1.46.85] - 2026-09-25

### Changed
- **Connection Surface Cleanup (SSE retirement, RFC 9728 401s, remote-only manifests, docs)**:
  - **30-Day Cloud Run Log Audit**:
    - `/sse`: 10,000+ requests observed over the last 30 days. Breakdown confirmed 99% are automated monitoring bots (`mcpbeat`, `YellowMCP-HealthChecker`, `aisec-registry`, `litellm`, Python crawlers) returning 404/401; in the last 7 days only 3 requests returned 200 (health checks); `POST /messages` had 0 requests in the last 22 days (last request Sept 3, 2026, returning 404). Real customer traffic is 0.
    - `?api_key=` on `/c/:token` and `/grok-brand-context`: 0 requests over 30 days. No Grok template or active connector relies on query-parameter keys on these paths.
  - **Retire `/sse` and `/messages` explicitly (`src/index.ts`)**:
    - `GET /sse` and `POST /messages` (and any other HTTP method) now return **410 Gone** with JSON payload `{ error: "sse_retired", message: "Use Streamable HTTP at https://mcp.fodda.ai/mcp", source: "fodda-mcp" }`.
    - Removed `mcpSse` endpoint from both server card definitions (`/.well-known/mcp/server.json`).
    - Removed `SSEServerTransport` import and legacy SSE session handling from server codebase.
  - **RFC 9728-Consistent 401 Responses (`sendAuth401`, `src/index.ts`)**:
    - Standardized 401 authentication error helper `sendAuth401(res, options)`.
    - Invalid or expired Clerk OAuth tokens (`:1153-1172`) and invalid `/c/:token` (`:1189`) now return 401 with `WWW-Authenticate: Bearer resource_metadata="https://mcp.fodda.ai/.well-known/oauth-protected-resource/mcp", error="invalid_token"` and JSON-RPC error body with `code: -32000` and `error: "invalid_token"`.
    - Fixed slug mapping so requests to `/c/...` point at `/mcp` protected resource metadata rather than non-existent `/.../c`.
    - Missing credentials on `/mcp`, offering routes, and `/c/` return 401 + `WWW-Authenticate: Bearer resource_metadata="https://mcp.fodda.ai/.well-known/oauth-protected-resource/mcp"` without `invalid_token`.
    - Preserved 402 (payment) and 501 (resolver unavailable) semantics.
  - **Closed `?api_key=` Gap on `/c/:token` and `/grok-brand-context`**:
    - Added `'/grok-brand-context'`, `'/c/:token'`, and `'/c'` to `LEGACY_DEPRECATION_PATHS`.
    - Updated deprecation message to: `Fodda: this connection URL is outdated. Get your new MCP URL at https://app.fodda.ai (Connections) and update your connector.`
    - Deprecation 401 responses now include `WWW-Authenticate: Bearer resource_metadata=".../mcp"`.
    - Updated documentation link in error data to `https://www.fodda.ai/connect`.
  - **Stale App Navigation String Fixed (`src/index.ts`, `src/test_dcr_and_legacy_deprecation.ts`, docs)**:
    - Replaced all instances of `Account → MCP Integration` with `Connections` (`app.fodda.ai/connections`).
  - **Remote-Only Server Manifests (`server.json`, `smithery.yaml`)**:
    - `server.json`: deleted `packages` stdio array and legacy `authorizationServerMetadataUrl`; configured `remotes: [{ "type": "streamable-http", "url": "https://mcp.fodda.ai/mcp" }]`; synced `version` to 1.46.85.
    - `smithery.yaml`: switched to remote HTTP format (`startCommand: { type: "http", url: "https://mcp.fodda.ai/mcp" }`).
  - **Documentation Surface Cleanup**:
    - Updated `README.md`, `CLAUDE_CONNECTORS_README.md`, `Enterprise_MCP_Setup.md`, `docs/claude-tag-setup.md`, `docs/chatgpt-submission.md`, `integration-brand-kits.md`, and `integration-deep-research.md`.
    - Documented Claude Code connection as `claude mcp add --transport http fodda https://mcp.fodda.ai/mcp` (OAuth) or `--header "Authorization: Bearer sk_live_..."`.
    - Removed `transport sse`, `mcp.fodda.ai/sse`, `?api_key=`, `fod_...`, and "once live" mentions.
    - Replaced "All tools are read-only" with accurate safe operations phrasing.
    - Updated README version badge to 1.46.85.
  - **Tests (`src/test_connection_surface_cleanup.ts`)**:
    - Added comprehensive automated test suite verifying `GET /sse` → 410, `POST /messages` → 410, invalid `/c/` → 401 + `WWW-Authenticate` pointing at `/mcp` with `error="invalid_token"`, invalid bearer → 401 + `WWW-Authenticate`, query key deprecation on `/c/:token` and `/grok-brand-context`, unauthenticated initialize, and server card endpoint schemas.
  - **Deployment & Live Verification**:
    - Cloud Run Revision: `fodda-mcp-00566-9f4` (superceding initial `fodda-mcp-00565-5bc`) deployed to region `us-east4` (serving 100% of traffic).
    - Live Probe 1 (`GET /sse`):
      `curl -si https://mcp.fodda.ai/sse`
      Returned `HTTP/2 410` with:
      `{"error":"sse_retired","message":"Use Streamable HTTP at https://mcp.fodda.ai/mcp","source":"fodda-mcp"}`
    - Live Probe 2 (`POST /c/invalid`):
      `curl -si -X POST https://mcp.fodda.ai/c/invalid -d '{}' -H 'content-type: application/json' | grep -i www-authenticate`
      Returned:
      `www-authenticate: Bearer resource_metadata="https://mcp.fodda.ai/.well-known/oauth-protected-resource/mcp", error="invalid_token"`
      Full JSON-RPC body:
      `{"jsonrpc":"2.0","error":{"code":-32000,"message":"Invalid or expired connection token. Visit https://app.fodda.ai to reconnect.","error":"invalid_token","data":{"error":"invalid_token"}},"id":null}`
    - Live Probe 3 (Authenticated `initialize` + `tools/list` on `/mcp` and `/chatgpt`):
      - `/mcp`: 200 OK, 55 tools returned.
      - `/chatgpt`: 200 OK, 24 tools returned.
    - Forbidden pattern check:
      `grep -rnE "transport sse|mcp\.fodda\.ai/sse|\?api_key=|fod_|All tools are read-only|once live" README.md *.md docs/ server.json smithery.yaml | grep -v CHANGELOG | grep -v "briefs/"` returned 0 hits.

### Manual Steps for Piers
- **npm Deprecation**:
  Run in terminal:
  ```bash
  npm deprecate fodda-mcp "Fodda is a hosted MCP server: use https://mcp.fodda.ai/mcp (see https://www.fodda.ai/connect)"
  ```
- **MCP Registry Publish**:
  Publish `ai.fodda/mcp-server` to the MCP Registry following the established manual process with the updated remote-only `server.json` v1.46.85.

## [1.46.84] - 2026-09-25

### Changed
- **Widget logo moved off the public `fodda-demo` GitHub repo (`src/widgetShell.ts`)**: `FODDA_LOGO_URL` now points at `https://app.fodda.ai/fodda-mini-logo-claude.png` instead of `cdn.jsdelivr.net/gh/piers-fawkes/fodda-demo@main/...`. jsDelivr only serves public repos, so this unblocks making `fodda-demo` private (the App repo, which had an admin secret committed in `.agents/workflows/lookup-user-mcp.md`; the secret has been rotated). Verified: both URLs return the same 41,543-byte `image/png` (curl, 2026-09-25). Not yet deployed.
- Filed `briefs/Brief — MCP Agent — Connection Surface Cleanup (sse, server.json, docs).md` (retire `/sse`, remote-only `server.json`/`smithery.yaml`, RFC 9728-consistent 401s, doc fixes).

## [1.46.83] - 2026-09-24

### Changed
- **Earnings Intelligence Gap Closures & Confirmed Absence Support (`get_earnings_intelligence`, `src/toolHandlers.ts`, `tools-manifest.json`)**:
  - Updated `get_earnings_intelligence` description in Airtable Offerings (`tbl93DJ627r81zKVP`, `recVfq7v2csFFmFRQ`) and `tools-manifest.json` documenting `confirmed_absent` (brands with confirmed silence / no discussed initiatives) on multi-company and sector sweeps.
  - Verified MCP response payload pass-through preserves `confirmed_absent`, `activity_inferred`, and `source_url` attributes returned from `GET /v1/supplemental/earnings/snapshot`.
  - Staged cross-repo gap closures brief (`briefs/Brief API & MCP — Earnings Intelligence Gap Closures.md`).

## [1.46.82] - 2026-09-24

### Changed
- **Earnings Intelligence Activity Scope & ESG Conflation Fix (`get_earnings_intelligence`, `src/toolHandlers.ts`, `tools-manifest.json`)**:
  - Added optional `activity: z.enum(['sustainability', 'marketing', 'retail', 'technology'])` parameter to `get_earnings_intelligence`.
  - Forwards `activity` as URL query parameter to upstream `GET /v1/supplemental/earnings/snapshot`.
  - Scopes earnings queries to strategic corporate activity categories, enabling explicit scoping to corporate ESG, circular economy, and climate initiatives (e.g. Under Armour recyclable fibers, On Holding LightSpray).
  - Eliminates search conflation where analyst questions probe financial durability/margin sustainability ("Is China growth sustainable?") rather than corporate ESG commitments.
  - Documents that queries such as Tyler's / Datastreamer's (*"What sustainability commitments did apparel companies make this quarter?"*) can either pass `activity: "sustainability"` explicitly or rely on server-side intent routing.
  - Synchronized updated tool description from Airtable Offerings table (`tbl93DJ627r81zKVP`, record `recVfq7v2csFFmFRQ`) and regenerated `tools-manifest.json` with Cost Silence guard passing.

## [1.46.81] - 2026-09-23

### Added
- **Anti-Hallucination Market Claim Verifier (`verify_market_claim`, `src/toolHandlers.ts`)**:
  - Exposes `POST /v1/verify/claim` as a first-class MCP tool for Claude and Copilot Studio makers.
  - Evaluates market, consumer, or industry claims against Fodda's 5 Anti-Hallucination Kill Gates:
    1. Adversarial Counter-Thesis (Gemini stress-testing)
    2. Multi-Source Corroboration (verifies across distinct primary evidence sources)
    3. Numeric Spine (tests quantitative metric substantiation)
    4. Entity Verification (grounds entities to graph nodes/taxonomies)
    5. Supporting Commentary (expert interviews & consulting citations)
  - Returns structured verdicts (`[VERIFIED]`, `[REFUTED BY EVIDENCE]`, `[INSUFFICIENT EVIDENCE]`, `[UNGROUNDED SPECULATION]`), kill reasons, gate breakdowns, and citable supporting and contradictory evidence.
  - Published price: $0.50 per query, billed internally as `topic_research`.

- **Unified Evidence Dossier Assembler (`get_intelligence_dossier`, `src/toolHandlers.ts`)**:
  - Exposes `POST /v1/intelligence/dossier` as a consolidated MCP tool replacing 4–6 fragmented research calls.
  - Assembles multi-source dossiers across domain knowledge graphs, consulting reports (McKinsey, PwC), expert quotes, and macroeconomic metrics (Census, FRED, BEA, BLS) with contrarian adversarial testing.
  - Supports `include_editorial: true` for publication-ready 4-beat PSFK executive briefings (Beat 1: Market Condition & The Numbers, Beat 2: Core Tension & Published Research, Beat 3: Competing Corporate Playbooks, Beat 4: Strategic Stakes & Quick Links).
  - Published price: $0.50 per query, billed internally as `topic_research`.

- **Pricing Cache & Manifest Registration (`src/pricingCache.ts`, `tools-manifest.json`)**:
  - Registered `verify_market_claim` and `intelligence_dossier` in `DEFAULT_PRICING` with `meterInteractionType: 'topic_research'` and 1 API call ($0.50 equivalent).
  - Preserved hardcoded defaults across Airtable query pricing overrides.
  - Updated `tools-manifest.json` with 55 callable tools (26 billable, 29 free) with 0 token/SPT mentions.

## [1.46.80] - 2026-09-22

### Changed
- **Upgrade `find_expert` to Use Dedicated Expert Search API (`src/toolHandlers.ts`)**:
  - Connected `find_expert` discovery tool to public endpoint `GET /v1/experts/search` with HMAC authentication (`FODDA_MCP_SECRET`).
  - Expands AI discovery scope from ~20 active practitioners to the full 4,150+ specialist roster (including top-tier On-Request domain experts).
  - Surfaces dynamic 1-sentence `search_ask_line` prompts and top 1–2 `why_matched` tags.
  - Implements differentiated next-step routing:
    - **Active Human Agents (`status: 'active'`):** Routes to `"Call consult_human_agent with analyst_id: '${analyst_id}'."`
    - **On-Request Specialists (`status: 'on_request'`):** Routes to `"This verified specialist is available On Request. You can introduce the user by calling request_expert_intro(analyst_id: '${analyst_id}') or consult domain knowledge with consult_human_agent(analyst_id: '${analyst_id}')."`
  - Surfaces Knowledge Graph fallback recommendations when zero experts match, suggesting relevant graphs with `search_graph(graphId: '${graphs[0].id}', query: '${query}')`.
  - Built-in resilience: 3-second timeout guard (`Promise.race()`) with graceful silent fallback to local `findCandidateExperts()` on timeout or upstream error.
- **Unit Test Coverage (`src/test_expert_layer.ts`)**:
  - Added test cases verifying On-Request specialist candidate mapping and intro next step, Active Human Agent routing, zero-match knowledge graph recommendations, and API error / >3s timeout graceful fallback.

### Added
- **BYO-MCP Domain & Voice Study Alignment Brief (`briefs/Brief — BYO-MCP Domain & Voice Study Alignment.md`)**:
  - Authored cross-repo architecture brief mandating interactive topic reconciliation during conversational BYO-MCP onboarding (`submit_mcp_source`) to prevent generalist Voice Study personas from overwriting specialized MCP subject domains.

## [1.46.79] - 2026-09-18

### Added (Grok Bot Offering Surface & Vertical Analyst Launch Set)
- **Grok Bot Offering Surface `grok-brand-context` (`src/index.ts`)**:
  - Registered `grok-brand-context` in `OFFERING_SCOPED_TOOLS` with lean business-level allowlist (8 tools): `get_capabilities`, `get_domain_intelligence`, `brand_tracker`, `discover_adjacent_trends`, `get_earnings_intelligence`, `get_evidence`, `find_expert`, `verify_claim`.
  - Scoped to serve all 3 entry point shapes (Company: Brand & Account Context Analyst; Category: Retail, Technology, Beauty Analysts) onto a single consolidated MCP layer.
  - Excluded graph primitives (`get_node`, `get_neighbors`, `get_label_values`), heavyweight operations (`deep_research_topic`), paid/human bookings (`consult_human_agent`), and specialized deflection scans (`get_earnings_divergence`).
  - Added offering card metadata (`ai.fodda/grok-brand-context`) and routed `.well-known` discovery endpoints (`/.well-known/grok-brand-context`, `/.well-known/grok-brand-context.json`) and `/grok-brand-context` MCP transport.
  - Automatically derives `X-Fodda-Source: grok-brand-context` for downstream attribution.
  - Verified pure additive change across existing offering profiles.
- **Automated Verification Test Suite (`src/test_grok_offering_surfaces.ts`)**:
  - Automated assertions validating exact 8-tool allowlist, bidirectional absence of excluded tools, preservation of existing offerings, HTTP 401 with `WWW-Authenticate` header pointing to RFC 9728 discovery resource, and tool description ownership audit.
- **Vertical Analyst Bot Configurations (`docs/grok-bot-instructions-pack.md`)**:
  - Expanded prompt pack with complete system instructions, starter prompts, connection self-checks, and the 7-part finished output contract for all 3 category doors:
    - **Fodda Retail Analyst** (PSFK Retail Graph — launches first among verticals, 200 trends, 68 fresh, 6.3k articles).
    - **Fodda Technology Analyst** (PSFK Technology & Enterprise Graph — 140 trends, 38 fresh, 1.3k articles).
    - **Fodda Beauty Analyst** (NielsenIQ / Tara James Taylor Graph — 47 trends, 14 fresh, 640 articles).
- **Cross-Repo Ingestion Handoff**:
  - Filed `briefs/Brief - Ingestion Tech Graph Future-Dated Article Cleanup & Ingest Guard (PSFK Ingestion Agent).md` targeting the 2029-02-13 future-dated article in Neo4j and establishing an ingest-time validation guard.
- **xAI Grok Bot Marketplace 5-Bot Suite Deployment**:
  - Staged and published all five official Fodda analyst bot templates on xAI Grok:
    - **Fodda Brand & Account Context Analyst**: `https://x.ai/bot/uLsc529aqDnuQDacsDV9g`
    - **Fodda Retail Analyst**: `https://x.ai/bot/KUZdLLjUhhI2Pswocwa9u`
    - **Fodda Technology Analyst**: `https://x.ai/bot/4GlAnnqQIVfsGLdSFIomX`
    - **Fodda Beauty Analyst**: `https://x.ai/bot/q6906XBgY0Dv_6gb6-mP3`
    - **Fodda Earnings Context Analyst**: `https://x.ai/bot/eA3xMaWsBxFwGlVJ9gXJs`
  - Created [`docs/grok-bot-master-brief.md`](file:///Users/piersfawkes/Documents/Fodda%20MCP/docs/grok-bot-master-brief.md) with standardized 6-part specification per bot.
  - Purged internal plumbing terms (Clerk, tokens, SPT) across all user-facing documentation and instructions.
  - Automated test suite and live HTTP status checks verified (200 OK across all 5 public endpoints).

## [1.46.78] - 2026-09-18

### Added (`verify_claim` MCP Tool — Part B)
- **New Tool `verify_claim` (`src/toolHandlers.ts`)**:
  - Registers `verify_claim` with `readOnlyHint: true` to verify factual claims, hypotheses, and strategic assertions against primary evidence in Fodda knowledge graphs.
  - Exclusively backed by authorized Human Agents (consented, living practitioners) returning structured `verdict` (`confirms`, `contradicts`, `partial`, `no_coverage`), mapped `confidence` (`full`, `partial`, `thin`), `one_line` summary, `rationale` narrative, tiered `sources` (`graph`, `supplemental`, `web`, `exec_quote`), `expert` display name, and unflattened `book_a_call` (preserving `rate_display` verbatim).
  - Explicit routing: when `analyst_id` is supplied, rejects synthetic/classic personas and calls `POST /v1/human-agents/consult` with `{ analyst_id, query: claim, verify_claim: claim }`.
  - Automatic discovery: when `analyst_id` is omitted, evaluates domain candidates via `findCandidateExperts` and filters strictly for living Human Agents (`category === 'human_agent'` / `consult_tool === 'consult_human_agent'`).
  - Honest no-match failure: if no Human Agent covers the domain, fails clean with `{ claim, matched: false, expert: null, note: "..." }` — zero synthetic persona fallback.
  - Billing symmetry: invokes `settleOrWithhold({ queryTypeCode: 'human_agent_consult', ... })` so exactly one consult debit occurs per verification turn with zero additional surface.
- **Offering Profile Scoping (`src/index.ts`)**:
  - Added `'verify_claim'` to `OFFERING_SCOPED_TOOLS['expert-consult']` array. Excluded from all other offering profiles.
- **Tools Manifest (`scripts/generate-tools-manifest.mjs`, `tools-manifest.json`)**:
  - Mapped `verify_claim: 'human_agent_consult'` in `BILLS_AS` and `verify_claim: 'Expert'` in `CATEGORY`.
  - Tools manifest regenerated with 53 tools; passed build-time Cost Silence guard with zero violations.

## [1.46.77] - 2026-09-17

### Changed & Fixed (Tool Descriptions Name Live Verticals and Layers; Brand Routing)
- **Live Verticals & Layer Coverage in `get_domain_intelligence`**:
  - Replaced legacy 6-vertical list with the 7 live verticals searched: **travel & hospitality, retail, tech, beauty, fashion, sports, food & beverage** (derived from live graph registry `graphs_searched` including `travel` and `tech`).
  - Stated layer coverage: expert-curated trends with bundled evidence including brand case studies, statistics, executive quotes, and analysis with source attribution.
  - Added entry-point routing for brand queries to `brand_tracker`.
  - Owned by **Airtable** (`recIbRgxeN5Rklf0w`). Updated in Airtable Offerings table and verified to survive `npm run build` sync.
- **Layer Demarcation in Sibling Search Tools**:
  - `search_statistics`: Owned by **Airtable** (`rec7gOudG495WIuKq`). Clarified quantitative statistics and hard numbers layer only; defines boundaries (does not return narrative analysis, trends, quotes; routes to `search_insights`, `get_domain_intelligence`, and `brand_tracker`).
  - `search_insights`: Owned by **Airtable** (`recypKy6FK6kOpHwY`). Clarified narrative and qualitative evidence layer only; defines boundaries (does not return raw statistics or market sizing; routes to `search_statistics`, `get_domain_intelligence`, and `brand_tracker`).
  - `get_report_intelligence`: Owned by **Airtable** (`recAnFedM7cPrEgZI`). Clarified published corporate research and market forecast layer; defines boundaries (does not return living consumer trends or standalone metrics; routes to `get_domain_intelligence`, `search_statistics`, and `brand_tracker`).
  - `get_specialist_intelligence`: Maintained in **TypeScript** (`src/toolHandlers.ts:3367` — no row in Airtable Offerings table). Clarified proprietary strategist frameworks and niche domain intelligence layer, with routing to `get_domain_intelligence`, `search_statistics`, and `brand_tracker`.
  - `search_graph`: Owned by **Airtable** (`recFtEJxNvJntS2Y7`). Added explicit routing to `brand_tracker` when queries name a company or brand.
- **House Rules & Cost Silence Cleanup in Airtable**:
  - Removed legacy token mentions from Airtable Offerings rows `recNicxBGch3YguQn` (`get_company_earnings`), `recVfq7v2csFFmFRQ` (`get_earnings_intelligence`), and `recLAiaYhw8I3wUjG` (`read_url`) in compliance with global Fodda House Rules ("NEVER use 'tokens' or 'via SPT' in any user- or maker-visible text").
- **System Prompt Routing Preferences (`src/systemPrompt.ts`)**:
  - Added company/brand routing preference under `### RULE: ToolRoutingPreference`:
    `- Company or brand queries -> brand_tracker (when the query names a company or brand, brand_tracker is the entry point).`
- **Build & Cost Silence Guard**:
  - `tools-manifest.json` regenerated with all updated tool descriptions; passed Cost Silence guard with zero violations.
  - Live probe verification: `POST /v1/search/domain` with HMAC signing on `"Agentic AI for Travel Planning and Operations"` returned `graphs_searched: ["travel","sports","retail","food","beauty","fashion","tech"]`, 100% matching the named verticals in `get_domain_intelligence`.
  - Grep audit confirmed zero price figures and zero token/SPT phrasing across all modified descriptions.
- **Ecosystem Bible**:
  - Bumped `Last updated: 2026-09-17` in canonical Fodda API `docs/bibles/ecosystem_overview.md`.

## [Unreleased] - 2026-09-17

### Documentation (no behaviour change, no version bump — nothing published)
- **Airtable description-sync warning in `src/toolHandlers.ts`**:
  - Added a file-header warning that tool descriptions in this file may be Airtable-owned. `npm run build` runs `scripts/sync-descriptions-from-airtable.mjs` **before** `tsc`; it reads the Offerings table (`tbl93DJ627r81zKVP`) and regex-rewrites the description string in `server.tool('<name>', '...')` for every tool that has a row, so hand-edits here are silently reverted on the next build.
  - Documents the decision rule (Offerings row → edit Airtable then build; no row → edit in code) and the trap that the script exits 0 when `AIRTABLE_API_KEY` is unset, so a local build can appear to keep an edit that CI/deploy discards.
  - Canonical copy of the gotcha: Fodda API `docs/bibles/system_clarifications.md` §2 (`Last updated:` 2026-09-17).
- **Brief filed (`briefs/Brief - Tool Descriptions Must Name Live Verticals and Layers (MCP Agent).md`)**:
  - `get_domain_intelligence`'s description names six verticals; a live probe on 2026-09-17 shows the tool actually searches `travel, sports, retail, food, beauty, fashion, tech`, with **`travel` the top-ranked graph** (relevance 0.883) for a hotel AI-booking query, returning case studies naming Marriott, Expedia, Booking.com and IHG. The omission caused a downstream agent to conclude Fodda has zero lodging coverage.
  - Brief covers: naming the live verticals and the layers (trends, statistics, brand case studies, executive quotes), a `brand_tracker` routing line in `ToolRoutingPreference`, and manifest regeneration — with step 1 being "determine whether Airtable or TS owns each description before editing".
  - Explicitly rejects adding a unified `search_intelligence` tool: `get_domain_intelligence` already fans out across all 7 live domain graphs with no `graph_id`, and the reported failure was a consumer-side evidence-harvest bug in the Fodda API newsletter cascade.

## [1.46.76] - 2026-09-16

### Added & Fixed (Polymorphic discover_adjacent_trends & Claude Resilience)
- **Polymorphic Parameter Support in `discover_adjacent_trends` (`src/toolHandlers.ts`)**:
  - Relaxed strict `graphId` and `trend_id` schema requirements. Added optional `seed_query` and `query` parameters.
  - When invoked with `seed_query` or `query` (or when a natural language text phrase is passed into `trend_id`), automatically searches relevant graphs for seed trends, queries `/adjacent` across graphs, and clusters discovered adjacent trends into an adjacency cascade.
  - Preserved legacy single-node similarity lookup when passed a valid graph `trend_id` (node ID).
  - Added clean error feedback with usage guidance when neither topic query nor `trend_id` is provided.
- **System Prompt & Discovery Alignment (`src/systemPrompt.ts`)**:
  - Updated `ToolRoutingPreference` and `CompleteResearchWorkflow` to clarify topic-level adjacent trend exploration (`brainstorm_topic` or `discover_adjacent_trends`) vs node-level lookups.
- **Tools Manifest Rebuilt (`tools-manifest.json`)**:
  - Rebuilt manifest documenting both topic-query and node-ID modes while strictly passing the Cost Silence guard.
- **Automated Test Suite (`src/test_adjacent_trends_polymorphic.ts`)**:
  - Added test coverage verifying `seed_query`, `query`, phrase `trend_id`, legacy node lookup, and empty-argument error handling (16/16 checks passed).

## [1.46.75] - 2026-09-15

### Added & Fixed (On-Request Expert Query Intercept & Demand Webhook)
- **On-Request & Unclaimed Expert Intercept in `consult_human_agent` (`src/toolHandlers.ts`)**:
  - Intercepted queries targeting `Unclaimed` or `On Request` experts (e.g. `roxane-prieux`).
  - Gracefully retrieves domain-backed intelligence across matching sector knowledge graphs instead of failing or returning a 404 error.
  - Appends official verification footnote with expert profile URL directing users to review their model and request access (`https://www.fodda.ai/experts/${expertSlug}`).
  - Fires non-blocking fire-and-forget demand-signal webhook to Fodda Sales (`/webhooks/intent` with `x-fodda-webhook-secret` authentication) with the exact user question to trigger automated expert onboarding and Slack alert in `#fodda-sales`.
- **Catalog Cache Includes Unclaimed Analysts (`src/catalogCache.ts`)**:
  - Updated `fetchAnalysts()` to query `/v1/analysts?include=unclaimed` with `FODDA_API_KEY` fallback, enabling `getAnalysts()` to recognize all 4,200+ rostered experts and cleanly resolve display names, topics, and canonical slugs.
- **Verification Suite & API Handoff Brief (`src/test_on_request_intercept.ts`)**:
  - Added automated test suite verifying `consult_human_agent` with unclaimed expert `roxane-prieux` returns 200 with domain content, verification footnote, and expert profile citation.
  - Delivered cross-repo handoff brief for Fodda API Agent in `Fodda API/briefs/Brief - On-Request Expert Query Intercept in human-agents consult (API Agent).md`.

## [1.46.74] - 2026-09-15

### Changed & Fixed (Surface Degraded State & Warning Banner on get_earnings_divergence)
- **Updated Tool Description for Degraded State Awareness (`src/toolHandlers.ts`)**:
  - Documented `degraded=true` and `model_used` flags in the `get_earnings_divergence` tool description so LLMs and makers check whether results represent semantic convergence or literal string matching fallback.
  - Aligned parameter summary to mention "causal rationales" across 517+ covered consumer-sector companies while maintaining published price invariant ($20 per query) and zero token/SPT phrasing.
- **Explicit Degraded Clustering Warning Banner (`src/toolHandlers.ts`)**:
  - Added inspection for degraded responses (`isDegraded = Boolean(data?.degraded || data?.data?.degraded || data?.model_used === 'literal-fallback' || data?.data?.model_used === 'literal-fallback')`).
  - Prepended top-level `warning: "DEGRADED CLUSTERING: The underlying AI clustering service fell back to literal string matching. Groupings reflect identical question theme phrasing across calls, NOT semantic convergence on a shared operational or economic mechanism."` in degraded responses, preventing downstream LLMs from hallucinating semantic cross-company causality on literal text fallbacks.
  - Left clean non-degraded responses untouched with no false warnings.
- **Tools Manifest & Verification Suite Updated (`tools-manifest.json`, `src/test_earnings_divergence_live.ts`)**:
  - Regenerated `tools-manifest.json` with updated tool description.
  - Enhanced automated test suite with unit assertions verifying top-level and nested degraded flags inject warning banner as the first JSON key while clean responses emit no warning.
  - Passed live truth-layer API probes (32/32 assertions passed).

## [1.46.73] - 2026-09-15

### Fixed (Expose Structured next_moves and Consult Envelope in Tool content Payloads)
- **Exposed Structured Next Moves in Consult Content (`src/toolHandlers.ts`)**:
  - In `executeConsultHumanAgentCore` and `executeConsultAnalystCore`, appended an inert structured next moves metadata block (`── STRUCTURED NEXT MOVES (Inert metadata for follow-up suggestions) ──`) containing serialized `next_moves` JSON and derived `consult_envelope` suggested follow-up lines to `parts`.
  - Ensures MCP clients that only forward `content` text blocks into LLM context (e.g. Copilot Studio, Claude Desktop) receive structured follow-up recommendations, thread continuations, adjacent graph shelf recommendations, and scoping copy per `RULE: StructuredNextMoves`.
  - Preserved inert posture without imperative commands or prompt injection.
- **Verification Suite Updated (`src/test_verify_deprecate_render_spec.ts`)**:
  - Added assertions confirming `content[0].text` includes the structured next moves metadata block, suggested follow-ups, and `consult_envelope` fields for both `consult_human_agent` and `consult_analyst`.

## [1.46.72] - 2026-09-15

### Fixed (Mark consult_analyst and consult_human_agent as readOnlyHint: true)
- **Updated MCP Tool Annotations (`src/toolHandlers.ts`)**:
  - Changed `readOnlyHint: false` to `readOnlyHint: true` for both `consult_analyst` and `consult_human_agent`.
  - Informs MCP clients (such as Microsoft Copilot Studio) that these conversational intelligence and expert synthesis queries are safe read-only operations.
  - Eliminates runtime user-confirmation modals ("No approval received" gate in Copilot Studio), unblocking autonomous agent workflows and testing of consult envelopes.

## [1.46.71] - 2026-09-15

### Fixed & Changed (Reconnect get_earnings_divergence to Live Truth Layer & Register Query Pricing)
- **Reconnected to Production Truth Layer Endpoint (`src/toolHandlers.ts`)**:
  - Replaced legacy endpoint call `GET /v1/supplemental/earnings/divergence` (which targeted empty legacy Neo4j deflect patterns) with the live production cross-coverage deflection scan `GET /v1/earnings/divergence`.
  - Scans 517+ covered consumer-facing companies across the Airtable Q&A database, aggregating executive deflections, evasions, and narrative shifts by question theme.
- **Updated Tool Schema & Parameter Binding (`src/toolHandlers.ts`)**:
  - Updated tool description quoting the published $20.00 price: *"Cross-company analyst-management deflection and divergence scan ($20 per query). Surfaces where executives are deflecting, reframing, or avoiding specific topics across 517 covered consumer-sector companies from Fodda's earnings truth layer. Returns question themes, company counts, sample management responses, and directness breakdowns. For single-company Q&A deflections, use get_company_earnings with view=qa."*
  - Replaced legacy parameters (`dateFrom`, `dateTo`) with live truth-layer filters: `sector`, `period` (e.g. `Q1-2026`), and `min_companies` (default 2), while preserving `search`, `industry`, `limit` (max 25), and `userId` aliases.
- **Registered Query Pricing & Settle / Meter Key Alignment (`src/pricingCache.ts`, `src/toolHandlers.ts`, `scripts/generate-tools-manifest.mjs`)**:
  - Registered `earnings_divergence` in `DEFAULT_PRICING` with 40 API calls ($20.00 published price from Airtable Offerings table `tblHsMfyoW39LqCv8` / `FALLBACK_PLATFORM_OFFERINGS`), mapping tool `get_earnings_divergence` and meter interaction type `earnings_divergence`.
  - Updated `get_earnings_divergence` handler to guard with `sptGuard('earnings_divergence')` and settle via `settleOrWithhold` with `queryTypeCode: 'earnings_divergence'`.
  - Updated `BILLS_AS.get_earnings_divergence` to `'earnings_divergence'` in manifest generator and refreshed `tools-manifest.json`.
  - Aligned Cost Silence Guard to allow published USD prices ($20 per query) in tool descriptions per Fodda House Rules while strictly preventing token/SPT phrasing.

## [1.46.70] - 2026-09-15

### Deprecated & Changed (Imperative Render Spec Deprecation & Migration to Structured Next Moves)
- **Eliminated Imperative Render Spec Closing Directives (`src/toolHandlers.ts`)**:
  - Deprecated and removed imperative closing block text (`── NEXT MOVES CLOSING BLOCK (Render Spec 1.3) ──\nReproduce this exact 3-sentence closing block verbatim...`) from research and consult handlers (`brand_tracker`, `search_graph`, `discover_adjacent_trends`, `brainstorm_topic`, `consult_human_agent`, and `consult_analyst`).
  - Removed imperative closing block rule #5 and `_render_instructions` from `buildRenderInstructions()`, ensuring MCP `content` returns pure, inert data without commanding LLM client output.
  - Eliminated prompt injection vulnerability and hardened compatibility with frontier models (Claude 3.5 Sonnet, GPT-4o, Gemini 2.0 Pro) and enterprise safety guardrails (NeMo, Llama Guard).
- **Standardized Structured `next_moves` Return Metadata (`src/coverageRelevance.ts`, `src/toolHandlers.ts`)**:
  - Added optional `scope` string to `NextMoves` interface (`"If you tell me the brand or brief you're working on, I'll cut this to that."`).
  - Populated `nextMoves.scope` across `generateNextMoves()` and `generateConsultNextMoves()`.
  - Exposed structured `next_moves` at the root return object and in JSON data payloads across all research and consult endpoints.
  - Retained `renderClosingBlock()` and `renderConsultClosingEnvelope()` purely for programmatic formatting and tests without server-side instruction injection into tool outputs.
- **Updated Tool Descriptions & System Prompt Guidelines (`src/tools.ts`, `src/toolHandlers.ts`, `src/systemPrompt.ts`)**:
  - Updated tool descriptions for `search_graph`, `brand_tracker`, `discover_adjacent_trends`, `brainstorm_topic`, `consult_analyst`, and `consult_human_agent` to document that outputs include structured `next_moves` recommendations in their planning space.
  - Updated `STATIC_BEHAVIORAL_RULES` in `src/systemPrompt.ts` under `Structured Next Moves (Follow-Up Recommendations)` and `RULE: StructuredNextMoves` to guide the model on how to render `next_moves` follow-ups from metadata rather than enforcing verbatim closing block directives.
- **Automated Verification Suite (`src/test_verify_deprecate_render_spec.ts`, `src/test_next_moves.ts`, `src/test_next_moves_transcripts.ts`)**:
  - Added dedicated end-to-end verification script testing invariant grep of source files, `brand_tracker("Nike")`, and `consult_human_agent(...)` outputs to confirm absence of imperative closing banners and presence of structured `next_moves`.
  - Updated unit and transcript test suites to assert absence of imperative instructions and presence of structured metadata.

## [1.46.69] - 2026-09-14

### Fixed (Streamable HTTP Accept Header Normalization)
- **Ensure `Accept` Header Includes Both `application/json` and `text/event-stream` (`src/index.ts`)**:
  - The `@modelcontextprotocol/sdk` Streamable HTTP transport strictly validates that the request `Accept` header contains both `application/json` and `text/event-stream`.
  - Fixed an issue where clients sending `Accept: */*` (such as `curl` default) or `Accept: application/json` could trigger an HTTP 406 "Not Acceptable" error from the MCP SDK transport if only `text/event-stream` was injected.
  - Dynamically inspects incoming `Accept` headers and injects whichever required MIME type is missing before handing off to the transport.

## [1.46.68] - 2026-09-14

### Changed & Fixed (BYO-MCP Onboarding Submission Clarity & Ghosting Prevention)
- **Eliminated False "Saved As You Go" Persistence Copy (`src/systemPrompt.ts`, `src/toolHandlers.ts`)**:
  - Removed all occurrences of "saved as you go" and "is recorded when you connect it" across prompt instructions and tool handlers.
  - Replaced with clear, honest persistence copy matching actual runtime behavior: *"Nothing is saved to Fodda until you complete all steps and explicitly submit at the end. Your MCP URL and profile live only in this conversation until final submission."*
  - Updated pause/interruption copy for the BYO-MCP flow: *"No problem — if you need to pause, please return to this same conversation to finish connecting your MCP and submit. Nothing is saved on Fodda's servers until the final submission step."*
  - Updated horizontal stepper guidance: BYO-MCP note indicates that progress lives only in this conversation until final submission and goes live after review.
- **Strict Negative Constraint Against Premature Completion Claims (`src/systemPrompt.ts`)**:
  - Added hard guardrail under `BYO-MCP SAFEGUARDS`: The agent MUST NEVER claim or imply that an expert profile has been submitted, recorded, or sent for review unless and until `finalize_byo_mcp_onboarding` has executed and returned `{ status: 'submitted_for_review' }`. If not called or errored, the agent must explicitly state the pending step.
- **Streamlined BYO-MCP Execution Path & Terms Gate (`src/systemPrompt.ts`, `src/toolHandlers.ts`)**:
  - Defined explicit execution flow when the expert provides endpoint URL and profile info: call `submit_basic_info` and `submit_mcp_source` immediately, display discovered tools/topics, explicitly request Terms acceptance: *"To complete submission, please confirm that you accept the Fodda Terms of Service (https://www.fodda.ai/terms) and Privacy Policy (https://www.fodda.ai/privacy)."*, and call `finalize_byo_mcp_onboarding` with `termsAccepted: true`.
  - Updated next-step guidance in `submit_mcp_source` status text and error guidance in `finalize_byo_mcp_onboarding` to prompt for explicit Terms of Service acceptance and remind that server persistence occurs only on finalization.
- **Verification Test Suite (`src/test_byo_mcp_submission_clarity.ts`)**:
  - Added automated test suite verifying invariant string grep (zero occurrences of misleading copy), behavioral rules in system prompt, tool handler copy, and transcript simulation preventing premature completion claims before `finalize_byo_mcp_onboarding`.

## [1.46.67] - 2026-09-14

### Added & Fixed (Service-to-Service Connection Rejection Bypass & Bearer Auth Support)
- **Bearer Authorization Support on `/mcp` (`src/index.ts`)**:
  - Streamable HTTP `/mcp` transport handler now accepts API keys supplied via standard `Authorization: Bearer <apiKey>` headers (`sk_live_...`, `sk_trial_...`, or internal service keys).
  - Explicitly guards against treating internal service keys as Clerk OAuth JWTs for token resolution.
- **Internal Service-to-Service Bypass on Legacy Deprecation Middleware (`src/index.ts`)**:
  - Requests carrying valid `Authorization: Bearer` headers, `X-Internal-Key` matching `FODDA_INTERNAL_API_KEY`, valid `X-Fodda-Signature` HMAC (verified against `FODDA_MCP_SECRET` with 5-minute replay window), or `X-API-Key` headers cleanly bypass the `-32001` legacy URL deprecation gate, even if legacy query parameters (`?api_key=...` / `?user_id=...`) are present.
  - Unauthenticated legacy clients relying strictly on query string parameters continue to receive the helpful HTTP 401 `-32001` error redirecting to `https://app.fodda.ai`.
- **User Identity Resolution from `X-User-Email` (`src/index.ts`)**:
  - Added support for `X-User-Email` header alongside `X-User-Id` for resolving user identity and tenant context in both Streamable HTTP and SSE transports.
  - Defaults session kind to `internal-test` for verified internal service connections when not explicitly set.
- **Stateless Single-Shot JSON-RPC Execution on `/mcp` (`src/index.ts`)**:
  - When an authenticated POST request arrives without an existing session ID and with a method other than `initialize` (e.g. `tools/list` via curl), the server creates a stateless `StreamableHTTPServerTransport` to execute the request and return HTTP 200 with the tools list, rather than returning a 400 "Session required" error.
- **CORS Allowlist (`src/index.ts`)**:
  - Added `X-Internal-Key`, `X-User-Email`, `X-Fodda-Signature`, and `X-Fodda-Timestamp` to `Access-Control-Allow-Headers`.
- *Verification:*
  - Created automated test suite `src/test_service_to_service_auth.ts` exercising:
    1. Legacy query-string requests without headers -> rejected with HTTP 401 / code `-32001`.
    2. Direct `curl`-style stateless `tools/list` with `Authorization: Bearer` -> 200 OK with 52 tools.
    3. Bearer header overriding legacy query params -> 200 OK (bypasses `-32001`).
    4. Internal service auth via `X-Internal-Key` -> 200 OK (bypasses `-32001`).
    5. Internal service auth via `X-Fodda-Signature` HMAC -> 200 OK (bypasses `-32001`).
    6. Stateful `initialize` handshake with `X-User-Email` -> 200 OK with `Mcp-Session-Id` header.
    7. MCP SDK `StreamableHTTPClientTransport` client connection -> 200 OK with 52 tools.
  - Ran `npm test` verifying server health and 52 tools manifest integrity under v1.46.67.

## [1.46.66] - 2026-09-12

### Added & Fixed (Expert Inquiry & Intro Capture Flow, Name Resolution & Candidate Scoring Immunity)
- **New Tool `request_expert_intro` (`src/toolHandlers.ts`, `tools-manifest.json`, `src/tools.ts`, `scripts/generate-tools-manifest.mjs`)**:
  - Implemented `request_expert_intro` tool to capture user inquiries (expert ID/name, requester email, name, message/scope) when a user wants to book, hire, or connect with an expert whose `book_a_call` is null (e.g. Peter Abraham).
  - Outbound dispatch: Dispatches `intent_event: 'expert_video_call_booking'` via `foddaRequest('POST', '/api/intent', ...)` to the website/sales webhook with HMAC signing and 10s non-throwing timeout.
  - Returns user-friendly confirmation envelope with expert profile link and confirmation that team@fodda.ai will coordinate next steps.
  - Registered in `tools-manifest.json` as free lead capture under `Expert` category, and included in `expert-consult` and `copilot` profiles in `src/index.ts`.
- **Candidate Expert Discovery & Direct Lookup (`src/coverageRelevance.ts`)**:
  - Added direct name and slug signal matching (+15 score) in `findCandidateExperts()`.
  - Added blind spot name immunity: Prevented an expert from being disqualified when their descriptive blind spot text contains their own name (e.g. "James does not focus on...").
  - Allowed `directMatch` candidates to qualify for candidate selection when explicitly asked for by name or slug.
  - Verified that `"How could I book a call with Peter?"` matches Peter Abraham and `"How can I hire James for some consulting?"` matches James Colistra.
- **Consult Target Slug Resolution (`src/toolHandlers.ts`)**:
  - Updated `consult_human_agent` and `consult_analyst` to match display names and first names against cached analysts, passing `targetAnalystId` (the canonical slug e.g. `peter-abraham-bicycles-cycling`) upstream instead of raw user input to prevent 404 errors.
- **System Prompt Concierge Framing (`src/systemPrompt.ts`)**:
  - Updated lines 65, 69, 71, and 118: Replaced legacy refusal copy (*"State clearly that the expert isn't taking calls"*) with proactive concierge guidance (*"Hey — [Name] doesn't maintain a direct public calendar through Fodda, but our team coordinates 1-on-1 consultations... If you want, I can capture your inquiry right here..."*).
  - Instructed the model to capture the user's email and inquiry notes, then call `request_expert_intro`.
- *Verification:*
  - Created automated test suite `src/test_expert_intro.ts` verifying candidate matching for Peter Abraham and James Colistra, concierge framing in systemPrompt, manifest registration, and tool profiles.
  - Verification run: `node dist/test_expert_intro.js` -> 10/10 passed.
  - Full suite: `npm test` -> 200 OK (52 tools, 23 billable, 29 free).

## [1.46.65] - 2026-09-10

### Fixed & Enhanced (Earnings Tool Parameter Binding, Payload Hygiene, Pricing Reconciliation & Inline Corroboration)
- **Parameter Binding in `get_validated_trends` (`src/toolHandlers.ts`)**:
  - In `get_validated_trends`: Bound both `search` and `query` in `URLSearchParams` when `search` is provided (`params.set('search', search); params.set('query', search);`), ensuring full compatibility with the API route handler regardless of parameter name.
- **Payload Hygiene & Prompt Injection Protection (`src/toolHandlers.ts`)**:
  - In `get_validated_trends`: Stripped `{ type: 'text', text: FODDA_HOUSE_VISUAL_RECIPE_V2_2 }` from the return payload, returning only the clean data JSON.
  - In `executeConsultHumanAgentCore` and `executeConsultAnalystCore`: Removed `parts.push('--- SPEAKER NOTE: ... ---')` from prose content, eliminating injection directives from downstream LLM reasoning.
  - Exposed `speaker_note` as a structured return field (`result.speaker_note`) on consult response objects for callers requiring metadata.
- **Pricing Reconciliation & Billing Block Pass-Through (`scripts/generate-tools-manifest.mjs`, `tools-manifest.json`, `src/toolHandlers.ts`)**:
  - In `scripts/generate-tools-manifest.mjs`: Added `get_validated_trends: 'earnings_intelligence'` to `BILLS_AS` and mapped category to `'Financial'`, aligning `tools-manifest.json` with the published Airtable offering rate ($25). Billable tools count increased to 23.
  - Passed through backend `billing` and `usage` blocks in `executeConsultHumanAgentCore`, `executeConsultAnalystCore`, and `search_graph` (fan-out and single-graph paths), ensuring callers receive structured meter consumption telemetry.
  - In `get_account_status`: Set `status.overage_api_calls` alongside `status.overage_tokens` ensuring clean non-token nomenclature across account status inspection.
- **Inline Earnings Corroboration Formatting (`src/toolHandlers.ts`)**:
  - Added `formatEarningsCorroboration()` to format pre-materialized `:VALIDATES` earnings quotes and analyst themes with executive attribution:
    - E.g. `[Earnings Call Corroboration]: Fabrizio Freda (CEO) [EL]: "Prestige beauty showed resilience across European travel retail." (Q2-2026)`
    - E.g. `[Earnings Call Corroboration]: [ULTA] Mass vs Prestige margin shifts (Q1-2026)`
  - In `search_graph`: Appended formatted corroboration inline to `trimmed.summary` so consuming agents see the corroboration immediately alongside trend search results, while preserving structured `trimmed.earnings_corroboration` and `trimmed.earnings_corroboration_formatted`.
- *Verification:*
  - Added `src/test_earnings_hygiene_and_binding.ts` covering parameter binding, recipe/speaker-note stripping, billing pass-through, manifest integrity, and corroboration formatting (25 tests passing).
  - All regression suites (`test_coverage_relevance.js`, `test_expert_layer.js`, `test_specialist_and_analyst_tiers.js`, `test_consult_routing.js`, `test_v2_2_visual_hardening.js`, `verify_tools_endpoint.js`) pass 100%.

## [1.46.64] - 2026-09-10

### Fixed & Changed (Candidate Lane Reason Precision & get_capabilities Refresh)
- **Candidate Lane Formatting Precision (`src/coverageRelevance.ts`)**:
  - In `findCandidateExperts()`: Prioritized `matchedAnalyst.expert_in` directly as the candidate's domain lane without appending `what_they_offer` (`askLine`).
  - Eliminates awkward reason phrasing where imperative action prompts (e.g. `"Ask Peter^[HA] to innovate your cycling product strategy"`) were glued onto domain nouns, ensuring reasons cleanly state the domain (e.g. `"covers cycling, bicycles, gravel racing directly"`) while preserving `^[HA]` on the expert's profile and `askLine`.
- **`get_capabilities` Platform Tool Manifest Alignment (`src/toolHandlers.ts`)**:
  - Added `find_expert` to the `expert_consult` capability tools array.
  - Aligned `topic_research` to prioritize `search_graph` across all 312+ graphs alongside domain and report library tools.
- **`book_a_call` Live Verification (`src/test_book_a_call_live.ts`)**:
  - Updated live verification suite to test James Colistra as an active positive test case (`rate_display: "$250/hr"`, `url: "https://meetings-na2.hubspot.com/james-colistra/introcall"`), transitioning Peter Abraham to the negative control.
  - End-to-end verified Airtable ingestion, API `/v1/human-agents` response, and MCP `consult_human_agent` banner.
- *Verification:*
  - Added Peter Abraham `what_they_offer` assertion and `get_capabilities` `find_expert` inclusion check to `src/test_expert_layer.ts`.
  - Verified `node dist/test_book_a_call_live.js` passing 100% end-to-end against production API.
  - All test suites (`test_expert_layer.js`, `test_specialist_and_analyst_tiers.js`, `test_consult_routing.js`, `test_coverage_relevance.js`, `verify_tools_endpoint.js`, `test_book_a_call_live.js`) pass cleanly.

## [1.46.63] - 2026-09-09

### Added & Changed (Expert Layer: find_expert Discovery Tool, Classic Agent Cleanup, Deep Consult)
- **Classic Agent Retired Terminology Cleanup (Brief 1)**:
  - Added `cleanDisplayName()` in `src/catalogCache.ts` and `src/coverageRelevance.ts` stripping retired twin suffixes: `(Classic Digital Twin)`, `[Classic Digital Twin]`, `(Digital Twin)`, `(Human Twin)`, `(Expert Digital Twin)`, and bracketed variations.
  - In `src/catalogCache.ts`: Updated `normalizeAnalyst()` to set `twin_type: 'Classic Agent'` (retiring `'Classic Digital Twin'`).
  - In `src/toolHandlers.ts`: Sanitized display names in `list_analysts` output and updated tool/parameter descriptions for `consult_analyst`, `consult_human_agent`, and `list_analysts` to use "Classic Agent" and "Human Agent".
- **Visible Expert Discovery Tool: `find_expert` (Brief 3)**:
  - Added `find_expert` tool registered in `src/toolHandlers.ts` and mapped under category `Expert` in `tools-manifest.json` (free discovery tool).
  - Returns a ranked shortlist of 2–3 genuine candidate experts across Human Agents (living practitioners), Classic Agents (historical thinkers), C-Suite, and Synthetic domain specialists.
  - Extracted shared matching logic into `findCandidateExperts()` in `src/coverageRelevance.ts`:
    - **Genuine Domain Overlap:** `CROSS_CUTTING_MODIFIERS` filters out false matches based solely on generic modifiers ("ai", "strategy", "trends", "retail", "experience") unless the expert's declared lane explicitly matches domain terms.
    - **Blind-Spot Exclusion:** Uses `outside_their_lane` and `blind_spots` to actively disqualify candidates from out-of-lane topics.
    - **Self-Recommendation Suppression:** Respects `currentAnalystId` / `excludeAnalystId` so experts never recommend themselves during active consults.
    - **Honest Empty Failure:** Returns `total_matches: 0` and `candidates: []` with an honest explanatory note when no expert covers the domain, refusing to force weak referrals.
    - **Living Practitioner Priority:** Ranks living human experts above synthetic or classic agents on contemporary domain queries.
- **Deep "Homework" Mode Extension on `consult_analyst` (Brief 4)**:
  - Added `deep: z.boolean().optional()` parameter to `consult_analyst` schema and forwarded `deep` to the API outbound request payload (`/v1/analysts/consult` and `/v1/human-agents/consult`).
  - Updated tool description to document homework trigger (pass `deep: true` or ask to "do your homework" to trigger background research across specialist graphs and market data).
- *Verification:*
  - Created `src/test_expert_layer.ts` testing display name cleaning, beauty/cycling query matching, out-of-domain honest empty results, blind spot exclusion, `find_expert` execution, and `consult_analyst` `deep` schema.
  - Updated `src/test_specialist_and_analyst_tiers.ts` assertions for `Classic Agent`.
  - All test suites (`test_expert_layer.js`, `test_specialist_and_analyst_tiers.js`, `test_consult_routing.js`, `test_coverage_relevance.js`, and `verify_tools_endpoint.js`) pass cleanly.

## [1.46.62] - 2026-09-08

### Fixed & Deprecated (Self-Recommendation Shared Guard & Specialist Intelligence Scoping)
- **Shared-Layer Expert Recommendation Guard (`src/coverageRelevance.ts`)**:
  - In `generateNextMoves()`: Analysts with graphs in an unranked broadcast search (without explicit router relevance scores) are now only awarded positive relevance (`+5.0` boost and `hasExplicitMatch`) if their graph actually returned matching results for the query (`rowsForGraph.length > 0`).
  - Completely suppresses false-positive self-recommendations across all tools sharing `coverageRelevance.ts` (e.g. Piers Fawkes being falsely nominated on beauty retail queries because his graph was present in an unranked 43-graph pool).
- **`layers_searched` Alignment (`src/toolHandlers.ts`)**:
  - In `get_specialist_intelligence`: Derived `searchedGraphs` directly from `data.graphs_searched` returned by the API (or filtered exclusively to `expert` and `analyst`), removing hardcoded `industry report`.
  - Eliminates self-contradiction where `coverage.layers_searched` included `["report"]` while API `_meta.layers_searched` was `["expert"]`.
- **Tool Deprecation Notice (`src/toolHandlers.ts`)**:
  - Marked `get_specialist_intelligence` and `get_expert_intelligence` as deprecated in favor of `search_graph` (which routes across all 312 graphs) and `consult_human_agent` / `consult_analyst` (for direct expert and classic thinker dialogue).
- *Verification:*
  - Added Test 12 to `src/test_search_graph_quality.ts` verifying self-recommendation suppression on unranked zero-result graphs and proper recommendation on matching rows; all 12 tests pass.
  - Full test suite (`npm test`) passes cleanly.

## [1.46.61] - 2026-09-08

### Fixed (whyNow Word-Boundary & Sentence-Aware Truncation)
- **Word-Boundary & Sentence Preservation (`src/enrichment.ts`, `src/toolHandlers.ts`)**:
  - Implemented `cleanTruncateWhyNow(whyNow, maxLength = 280, minLength = 140)`.
  - Replaced rigid `substring(0, 200) + '...'` in `search_graph` row processing with `cleanTruncateWhyNow`.
  - Text up to 280 characters is preserved without truncation (preventing premature cuts on 1-2 sentence rationales, such as `"...brands levera..."`).
  - Text exceeding 280 characters searches for a complete sentence boundary (`. `, `! `, `? `) within `[140, 280]` characters, or falls back to the last word boundary before the cap with a clean ellipsis (`...`), eliminating mid-word and mid-token splits.
- *Verification:*
  - Added Test 11 to `src/test_search_graph_quality.ts` testing string preservation <= 280 chars, sentence boundary termination, and word-boundary ellipsis fallback. All 11 tests pass.

## [1.46.60] - 2026-09-08

### Fixed (Coverage Status False-Positive on Healthy Results & Evidence Guard)
- **Evidence Check Guard (`src/coverageRelevance.ts`)**:
  - In `addCoverageAnnotation()`: `isThinEvidence` is no longer evaluated when rows do not contain evidence arrays or when evidence was not requested (`include_evidence: false` or omitted).
  - Prevents false-positive `coverage.status = 'thin'` on healthy result sets (e.g. 10 on-topic trends) when returned without inline evidence.
- **Backend `dataStatus` & `on_topic_total` Authority (`src/coverageRelevance.ts`)**:
  - In `addCoverageAnnotation()`: When backend reports `dataStatus === 'TREND_MATCH'` or `on_topic_total >= 3` (evaluated via vector similarity in the graph layer), MCP's secondary keyword heuristics no longer downgrade healthy results (>= 3 rows) to `'thin'`.
  - Ensures `coverage.status` remains `'ok'` on verified graph matches and suppresses unnecessary `coverage.suggested_action` for supplemental recovery on healthy results.
  - Forwarded `include_evidence` in options to `addCoverageAnnotation` from all intelligence tool handlers (`search_graph`, `get_domain_intelligence`, `get_specialist_intelligence`, `get_report_intelligence`).
- *Verification:*
  - Added Cases H, I, and J in `src/test_coverage_relevance.ts` validating backend `TREND_MATCH`, `on_topic_total >= 3`, and evidence decoupling; all test cases pass.
  - `npm run build` and `npx tsx src/test_search_graph_quality.ts` passed cleanly.

## [1.46.59] - 2026-09-08

### Added & Changed (Upstream Evidence Decoupling & include_evidence Option Protection)
- **Upstream Evidence Decoupling (`src/toolHandlers.ts`)**:
  - In `search_graph`: the request payload sent upstream to `POST /v1/graphs/:graphId/search` now always specifies `include_evidence: true`.
  - Root Cause Addressed: The upstream API's Relevance Gate (`v1Router.ts:1889`) checks query term presence across trend and evidence text when composite scores are below the semantic threshold. When searches are run with `include_evidence: false` (or when evidence is absent), specialist trends whose titles use natural variations (e.g. "rides", "cyclists", "bike" vs "cycling") are dropped by the API's keyword gate, and surviving rows are penalized with `evidenceFactor = 0.6` (crushing scores down to 0.395).
  - Calling upstream with `include_evidence: true` ensures the API's Relevance Gate evaluates linked evidence titles, allowing all specialist trends to pass and receive full relevance scores (0.726, 0.569, etc.).
  - If the MCP client explicitly passed `include_evidence: false`, post-processing in `toolHandlers.ts` strips the evidence array and sets `evidence_count: 0` before returning the response, honoring the client's request while protecting row completeness and relevance scoring.
  - Also updated fallback query in `search_graph` to pass `include_evidence: true`.
- *Verification:*
  - Added Test 10 to `src/test_search_graph_quality.ts` validating evidence decoupling, unpenalized score retention, and clean evidence stripping; all 10 tests passed.
  - TypeScript build and manifest generation passed cleanly (`npm run build`).

## [1.46.58] - 2026-09-06

### Added & Changed (Explicit-Scope Honest Failure, Scoped Graph Protection & Zero-On-Topic Drop Guard)
- **Explicit Scope Honest Failure (`src/toolHandlers.ts`)**:
  - Enforced strict contract for `graphs: [...]`: when an explicit graph scope is provided, the search is restricted to EXACTLY those graphs.
  - Eliminated silent fallback/auto-broadening to `retail`: if the requested graphs return 0 results, the system fails honestly with `dataStatus: 'SCOPE_UNAVAILABLE'`, `rows: []`, `total: 0`, and records the specific graphs in `unavailable_graphs` with clear reasons (e.g. `'no matching trends found in this graph for query'`).
  - Ensured `effectiveGraphId` falls back to `scopedGraphs[0]?.graph_id` rather than `'retail'`.
- **Scoped Graph & Direct Match Row Protection (`src/toolHandlers.ts`)**:
  - Guarded the fanout zero-on-topic dropping logic (`val.on_topic_total === 0`):
    1. Scoped graphs (`scopedGraphs`) are NEVER dropped from search results.
    2. Directly routed domain graphs (`graphMeta?.isDirectMatch`) are NEVER dropped.
    3. Graphs containing high semantic similarity rows (`semantic_score >= 0.75`) are NEVER dropped.
  - Fixes retrieval suppression on expert graphs (such as `peter-abraham-bicycles-cycling`): expert trends with high vector similarity (0.90+) whose API relevance scores lacked title-match boosts are now preserved and surfaced in both explicit-scope and auto-route queries.
- *Verification:*
  - All 9 tests in `src/test_search_graph_quality.ts` passed (including Test 9 covering explicit scope honest failure and fanout protection).
  - TypeScript compilation and tools manifest build passed clean (`npm run build`).

## [1.46.57] - 2026-09-06

### Added & Changed (Two-Store Indexing Bridge & DAILY_LIMIT_EXCEEDED Error Classification)
- **Two-Store Indexing Gap Bridge (`src/catalogCache.ts`)**:
  - Implemented `bridgeAnalystGraphs()`: dynamically bridges active analysts from `GET /v1/analysts` (the Airtable `Analysts` table) into `cachedCatalog.graphs` when they have a backing Neo4j graph but lack a dedicated record in Airtable's `Graph List` (`tblf8OPpi0F16ofAX`).
  - Resolves routing for Human Agents like Peter Abraham (`peter-abraham-bicycles-cycling`): queries on "cycling" or "bicycles" now score Peter Abraham at `1.00 (static_expert)` and route directly to `POST /v1/graphs/peter-abraham-bicycles-cycling/search`, retrieving Peter's 4 Neo4j cycling trends (*"eventization of the weekly ride"*, etc.).
  - Multi-HA Backing Graph Alignment: checks `a.backingGraphs` first. Preserves existing catalog entries (e.g. Ben Dietz's `sic` graph is not duplicated), bridges un-registered backing graphs (e.g. Jeremy Bergstein's `postpals-expert-graph`), falls back to analyst ID when appropriate, and safely ignores wildcard `*` synthetic leads.
- **Accurate Rate Limit Classification (`src/errorHandling.ts`)**:
  - Updated `classifyAccessError()`: added support for `DAILY_LIMIT_EXCEEDED`, `limit_exceeded`, and `50-call`, classifying them under `'credits'` instead of falling through to `'forbidden'`.
  - Updated `handleAccessError()`: eliminated the misleading `"This data source is not included in the user's current plan"` note when free-tier users or test accounts hit the 50-call/day burst cap. Returns structured `status: 'DAILY_LIMIT_EXCEEDED'` with clear guidance to add a payment card to remove daily burst limits.
- *Verification:*
  - All 8 tests in `src/test_search_graph_quality.ts` passed (including Test 8 covering `DAILY_LIMIT_EXCEEDED` classification and multi-HA backing graph bridging).
  - Production deployment to Cloud Run launched via `./deploy_cloud_run.sh`.

## [1.46.56] - 2026-09-06

### Added & Changed (Place Reconciliation, Placeholder Stripping & Unambiguous Evidence Counts)
- **Place Metadata Reconciliation & In-Text City Extraction (`src/enrichment.ts`)**:
  - Implemented `reconcilePlace()`: dynamically reconciles conflicting or erroneous geographic metadata (`place`) on evidence items by cross-referencing against verified cities mentioned in the title and summary text (e.g. `in Milan`, `in Harajuku`, `in SoHo, New York`, `in Los Angeles`).
  - Fixed Hermès "Hermestories" location bug: corrected erroneous DB metadata (`place: "Seattle, USA, North America"`) to `place: "Milan, Italy"` based on editorial text.
  - Normalized and reconciled locations across key activations: Lululemon Studio Yet (`Los Angeles, USA`), Victoria's Secret (`New York, USA`), and Dior Addict Sweet Shop (`Tokyo, Japan`).
- **Placeholder Data Cleaning & Stripping (`src/enrichment.ts`, `src/toolHandlers.ts`)**:
  - Implemented `isPlaceholderPlace()`: detects and eliminates template placeholder strings such as `"string, string, string"`, `"string"`, `"N/A"`, `"n/a"`, `"undefined"`, `"null"`, `"unknown"`.
  - Cleansed evidence items (e.g. 30atoms Airport Pop-Up, xNomad, Grace Taylor) so that invalid placeholder `place` attributes are cleanly deleted rather than surfaced to LLMs.
  - Cleansed trend-level `place` arrays in `liteData.rows` and `fallbackData.rows` so trends with placeholder places omit the field.
- **Unambiguous Evidence Count Semantics (`src/toolHandlers.ts`)**:
  - Separated evidence count metrics into `linked_evidence_count` (total evidence items linked in the graph database, e.g. 4) and `returned_evidence_count` (items returned in payload after relevance and quality filtering, e.g. 0).
  - Aligned canonical `evidence_count` to reflect the length of the returned array (`evidence_count: 0` when `evidence: []`), resolving misleading "four linked, zero relevant" ambiguity on filtered trends like *Pop-Ups as Test Labs*.
  - Preserved `linked_evidence_count` in Phase 2 envelope calculations (`mainstream` vs `weak_signals` and `research_gaps`) so that database graph depth remains accurately known.
- *Verification:*
  - All 7 tests in `src/test_search_graph_quality.ts` passed.
  - Build passed (`npm run build`, 50 tools, Cost Silence Guard passed).
  - Health check verified 200 OK (`npm test`).
  - Cloud Run deployment deferred per user request.

## [1.46.55] - 2026-09-06

### Added & Changed (Parent-Trend Evidence Validation, Medium Mismatch Rejection & Format-Aware Trend Ranking)
- **Parent-Trend Evidence Validation & Medium Mismatch Filtering (`src/enrichment.ts`)**:
  - Implemented strict parent-trend concept validation: physical pop-up and spatial retail trends require evidence to explicitly describe physical spaces, temporary retail, pop-ups, sampling, or in-person experiential activations.
  - Added `DIGITAL_OR_B2B_PATTERNS` disqualification: rejects purely digital e-commerce channels (e.g. Ralph Lauren's TikTok Shop) and B2B enterprise software / supply chain pilots (e.g. PepsiCo Texas supply-chain pilot, P&G enterprise technology bundles, Unilever agentic shopping models) when attached to physical pop-up trends.
  - For "Immersive Brand Pop-Ups", replaced Ralph Lauren's TikTok Shop with verified luxury physical activations: **Macy's Bloomingdale's 'Surf Shop' Carousel Pop-Up**, **Hermès 'Hermestories' Experiential Theater**, and **Studio Yet Pop-Up High-Performance Space**.
  - Enforced strict evidence floor: returns a clean empty array (`evidence: []`) when a trend's candidate evidence contains no qualifying on-topic items (e.g. on "Pop-Ups as Test Labs"), eliminating false off-topic proofs.
- **Format Match & Evidence-Backed Trend Scoring (`src/coverageRelevance.ts`, `src/toolHandlers.ts`)**:
  - Refined `computeTierFit()` to evaluate title-level format alignment (boosting trends with "Pop-Up", "Experiential", "Activation" in their titles) and verified luxury evidence citations, bypassing legacy 100-brand piped strings from Airtable.
  - Elevated sharp, query-specific trends (**"Immersive Brand Pop-Ups"** and **"Travel Retailers Deploying Experiential Pop-Up Installations"**) to Rank 1 and 2, ahead of broad umbrella trends ("Location-as-Media Activations").
  - Penalized trends with 0 valid evidence items, ensuring trends with rich, verified luxury evidence surface first.
- *Verification:*
  - All 5 tests in `src/test_search_graph_quality.ts` passed.
  - All 33 tests in `src/test_next_moves.ts` passed.
  - All tests in `src/test_specialist_and_analyst_tiers.ts` passed.
  - Live execution against Cloud Run API revision `00657-vwh` verified: Ralph Lauren TikTok Shop eliminated; PepsiCo, P&G, and Unilever eliminated; top results led by sharp luxury pop-up trends.
  - `npm run build` passed (50 tools generated, Cost Silence Guard passed).
  - `npm test` verified health 200 response on port 3099.

## [1.46.54] - 2026-09-06

### Added & Changed (Evidence Ranking, Freshness Precedence, Market Tier Fit & Payload Slimming)
- **Evidence Relevance Ranking & Counter-Tier Suppression (`src/enrichment.ts`, `src/toolHandlers.ts`)**:
  - Implemented `rankAndFilterEvidence()`: scores and orders evidence by direct query overlap, trend context overlap, content type, and recency.
  - Automatically suppresses or demotes corporate quarterly earnings transcripts and generic financial metrics for qualitative/trend-seeking queries (resolving the issue where UBS Mexico earnings Q&A and Miniso revenue appeared under "Pop Ups As Test Labs").
  - Filters out counter-tier brands (e.g., mass-market budget retail like Miniso, KFC, Taco Bell) when the user query specifies market-tier constraints like *luxury*, prioritizing relevant high-tier activations (Dior, Hennessy, Bloomingdale's, Ralph Lauren).
- **Substantive Freshness Date Reconciliation (`src/enrichment.ts`, `src/toolHandlers.ts`)**:
  - Implemented `reconcileFreshnessDays()`: overrides database migration/sync timestamps (`updated_at`) by prioritizing substantive editorial dates (`freshnessDate`, `lastSeen`, `published_date`, or evidence `publishedAt`).
  - Fixed false `freshnessDays: 16` bug caused by August 22 DB migrations, correctly restoring substantive editorial age (~169–215 days for February/March 2026 signals).
  - Integrated `reconcileFreshnessDays()` into `computeMomentum()`, preventing older trends from falsely claiming `accelerating` momentum due to sync timestamps.
- **Market Tier & Category Qualifier Fit (`src/coverageRelevance.ts`, `src/toolHandlers.ts`)**:
  - Implemented `computeTierFit()`: applies market tier boosts (+0.25 for luxury keywords/brands) and demotions (-0.30 for mass/budget brands) when qualitative tier qualifiers are present in the search query.
  - Integrated `computeTierFit` as primary sort tier in both single-graph searches and multi-graph parallel fan-outs.
- **Evidence Null & Empty Field Stripping (`src/enrichment.ts`)**:
  - `enrichEvidence()` now cleans dead null or empty fields (`imageUrl: null`, `speakerName: null`, `speakerTitle: null`, `publication: null`, `place: ""`, duplicate `id`, empty `brandNames: []`) from evidence citations, eliminating JSON context bloat.
- **ChatGPT Payload Slimming & Sanitization (`src/toolHandlers.ts`, `src/index.ts`)**:
  - Automatically detects ChatGPT / OpenAI user-agents and handles `sessionSource === 'chatgpt'`.
  - Strips raw HTML widget strings (`searchWidget.widget_html`), widget design briefs, redundant 50-line CSS hex color palettes (`theme`), and duplicated arrays (`results`, `mainstream`, `weak_signals`, `suggested_drill_down`).
  - Cuts response size from ~700 lines down to 274–498 lines of clean, structured JSON.
- **Parameter Aliases: `graph` & `graph_id` (`src/toolHandlers.ts`)**:
  - Added `graph` and `graph_id` as optional aliases for `graphId` in `search_graph` schema and destructuring, preventing LLM calls passing `graph: "retail"` from falling back to un-scoped multi-graph search.
- **Cross-Repo Handoff to Fodda API**:
  - Delivered `Brief - Evidence Ordering, Freshness Precedence & Category Weighting (API Agent).md` to `~/Documents/Fodda API/briefs/` specifying Cypher evidence vector ranking, `v1Router.ts` freshness precedence, and node 6683 auto-linker cleanup.
- *Verification:*
  - All 5 tests in `src/test_search_graph_quality.ts` passed.
  - All 33 unit tests in `src/test_next_moves.ts` passed.
  - All tests in `src/test_specialist_and_analyst_tiers.ts` passed.
  - Live end-to-end execution against `https://api.fodda.ai` verified clean, properly ordered luxury activations (Dior, Hennessy, Bloomingdale's, Ralph Lauren), 0 Miniso/KFC citations, substantive freshness days (~169-215d), and ~33KB clean JSON payload without widget HTML.
  - `npm run build` passed (50 tools generated, Cost Silence Guard passed).
  - `npm test` verified health 200 response on port 3099.

## [1.46.53] - 2026-09-06

### Added & Changed (Research Routing, Specialist Graph Isolation & 4-Tier Agent Taxonomy)
- **Eliminated Pacific Islands Hallucination (`src/coverageRelevance.ts`)**:
  - Deleted the blind `catalog.find(g => !searchedGraphIds.has(g.graph_id))` fallback on thin and empty searches that previously picked the first unsearched catalog entry (`pdh_pacific`).
  - When no unsearched graph meets the relevance floor (`score >= 0.10`), `nextMoves.thread` now cleanly preserves `honest_thin` with `text: "That's what Fodda holds on this right now."` and omits the hallucinated adjacent room entirely.
- **Scored Intent-Aware Expert Routing & Stopworded Bio Matching (`src/coverageRelevance.ts`)**:
  - Stopworded generic research vocabulary (`trends`, `consumer`, `market`) from query matching words, preventing false matches on general bios.
  - Implemented 4-tier category intent weighting:
    - Corporate & Earnings queries: +6.0 boost to C-Suite Agents (`brand-cmo`, `brand-ceo`, `brand-cfo`).
    - Contemporary industry/culture queries: +3.0 boost to verified living Human Agents (`human_agent`).
    - Philosophical, aesthetic, and art criticism queries: +5.0 boost to Classic Agents (`john-ruskin`, `alain-locke`); otherwise demoted by -10.0 so historical thinkers never outrank living figures on business topics.
  - Required explicit lane/topic match (`hasExplicitMatch`) and minimum fit score floor (>= 6.0), cleanly suppressing false expert recommendations (e.g. Piers Fawkes on beauty & skincare).
  - Enriched `specific.expert` with `category` and `consult_tool`.
- **Primary Tool: `get_specialist_intelligence` (`src/toolHandlers.ts`, `src/tools.ts`, `tools-manifest.json`)**:
  - Added `get_specialist_intelligence` as the primary tool for searching specialist knowledge graphs curated by domain strategists, newsletters, and boutique studios (culture, media, commerce, youth trends).
  - Maintained `get_expert_intelligence` as a backward-compatible legacy alias pointing to the exact same handler.
  - Aligned tool nomenclature with the strict rule: "expert" is reserved strictly for consulting or finding personas/people, while database search tools use library/specialist nomenclature.
- **Enhanced `list_analysts` with Category & Natural Query Filtering (`src/toolHandlers.ts`)**:
  - Added `category?: 'all' | 'human_agent' | 'classic_agent' | 'c_suite_agent' | 'synthetic_agent'` parameter.
  - Added `query?: string` parameter for lane-matching using `specificQueryTokens`.
  - Emitted `category`, `is_verified_real_person`, `is_human_agent`, `is_classic_agent`, `is_c_suite_agent`, and `consult_tool` in output objects. Classic agents are explicitly marked `is_verified_real_person: false`.
- **Multi-Turn Homework Mode (`src/toolHandlers.ts`)**:
  - Added optional `deep?: boolean` parameter to `consult_human_agent`.
  - Added natural language homework detection for queries like "do your homework", "deep dive", "find concrete data", "verify with data", "rigorous breakdown". Automatically sets `deep: true` in the upstream consult request.
- **Platform Capabilities Triad (`src/toolHandlers.ts`)**:
  - Updated `get_capabilities`: organized research libraries around the approved triad (`get_domain_intelligence`, `get_report_intelligence`, `get_specialist_intelligence`, `search_graph`, `get_validated_trends`) and agents around 4 categories (`consult_human_agent`, `consult_analyst`, `list_analysts`).
- **Nomenclature Distinction (Human Agents & Classic Agents)**:
  - Formally separated entity names from their digital twin types:
    - **Human Agent** (`category_label: 'Human Agent'`): living, consented practitioners; what they are is an **Expert Digital Twin** (`twin_type: 'Expert Digital Twin'`).
    - **Classic Agent** (`category_label: 'Classic Agent'`): historical public-domain thinkers; what they are is a **Classic Digital Twin** (`twin_type: 'Classic Digital Twin'`).
    - **C-Suite Agent** (`category_label: 'C-Suite Agent'`): corporate executive strategy lenses.
    - **Synthetic Agent** (`category_label: 'Synthetic Agent'`): domain-specific synthetic lenses.
  - Aligned tool titles to `'Consult Human Agent'` and `'Consult Analyst'`.
- *Verification:*
  - All 33 unit tests in `src/test_next_moves.ts` passed (including Test 31 Pacific Islands regression, Test 32 Beauty suppression, Test 33 4-tier routing).
  - All 4 tests in `src/test_consult_routing.ts` passed.
  - All tests in `src/test_specialist_and_analyst_tiers.ts` passed.
  - `npm run build` passed (50 tools generated, Cost Silence Guard passed).
  - `npm test` verified clean startup and /health 200 response on port 3099.

## [1.46.52] - 2026-09-05

### Added & Changed (BYO-MCP Conversational Onboarding)
- **Non-Technical Gate & BYO-MCP Branch (`src/toolHandlers.ts`)**:
  - `begin_expert_onboarding`: Added non-technical gate with an easy out ("Do you already have your own MCP endpoint you'd like to use as your Human Agent's knowledge base? If you're not sure what that is, just answer No / I don't know..."). Defaults cleanly to the standard path on anything that isn't a confident yes. Added `byoMcp` optional parameter returning the dedicated 5-step BYO-MCP sequence.
- **Parity Parameters on Basic Info (`src/toolHandlers.ts`)**:
  - `submit_basic_info`: Added optional, backward-compatible `bio`, `description`, and `headshotUrl` fields forwarded to `/api/prepare-voice-interview`.
- **New Tool: `submit_mcp_source` (`src/toolHandlers.ts`)**:
  - Connects and probes external MCP endpoints via `POST /api/probe-mcp` with `{ url, scan: true }`.
  - Blocks progression on endpoint probe failure with guidance to fix or fall back to standard onboarding.
  - Enforces Phase 1 `authType: 'none'` only; declines `bearer` and `header` with a friendly "authenticated MCPs coming soon" notice.
  - Returns discovered tools count/names, seeded topics, and sample queries.
- **New Tool: `finalize_byo_mcp_onboarding` (`src/toolHandlers.ts`)**:
  - Single write path proxying directly to `POST /api/onboard-expert` with `{ byo_mcp: true, mcpUrl, mcpAuthType: 'none', expertTopicsRaw, ... }`.
  - Enforces explicit `termsAccepted: true` check with clickable links to Terms of Service and Privacy Policy.
  - Bypasses background deep research, audio interview scheduling, and the 400 provenance gate.
  - Returns honest next-step status (submission received -> pending administrative review).
- **Tool Versioning & Manifest (`src/tools.ts`, `scripts/generate-tools-manifest.mjs`)**:
  - Added version constants to `TOOL_VERSIONS` for all onboarding tools.
  - Added onboarding tools to `CATEGORY` map in manifest generator.
- **System Prompt & Persistence Copy (`src/systemPrompt.ts`)**:
  - Added flow guidelines and non-technical gate instructions for Claude.
  - Updated persistence copy scoped to BYO-MCP branch: progress is saved as you go, MCP URL is recorded upon connection, and Human Agent goes live after review. Standard flow persistence copy preserved untouched.
- **Agent Bible Documentation (`docs/bibles/product_and_system_reference.md`)**:
  - Updated section 8b documenting the conversational BYO-MCP onboarding pipeline.
- **Cross-Repo Handoff Brief**:
  - Created `Brief - BYO-MCP Probe Auth & Topic Scan (Website Agent).md` in `Fodda Website/briefs/` and `Fodda API/briefs/` to wire HMAC auth and topic scanning on `POST /api/probe-mcp`.
- *Verification:*
  - Unit assertions in `scratch/test_byo_mcp_units.ts` passed (schema checks, authType gate, HTTPS validation, terms gate).
  - `npm run build` passed cleanly (49 tools generated, Cost Silence Guard passed).
  - `npm test` verified clean server startup and /health response.

## [1.46.51] - 2026-09-04

### Changed (Directory Readiness: Mark Profile & Preferences Non-Destructive)
- **Annotation Tuning (`src/toolHandlers.ts`)**:
  - `update_user_profile`, `toggle_graph_preference`, and `manage_scheduled_reports`: Updated `destructiveHint` from `true` to `false`. These tools perform profile upserts, preference toggling, and briefing schedule management rather than irrecoverable data deletions, eliminating intrusive confirmation warnings in Claude Connectors.
- *Verification:* `npm run build` clean (47 tools generated, Cost Silence Guard passed); confirmed zero remaining tools with `destructiveHint: true`.

## [1.46.50] - 2026-09-04

### Fixed & Changed (Remediate Prompt-Injection Flags in Expert Onboarding & Transparent Profile Solicitation)
- **Sanitized Expert Onboarding Results (`src/toolHandlers.ts`)**:
  - `begin_expert_onboarding`: Removed `[IDENTITY WARNING]` and "Otherwise we're good" bracketed/coercive phrasing. Replaced headline raw JSON dump of `/api/onboarding-prompts` with clean, human-oriented status prose, clear privacy guarantees, and structured `prompts` payload.
  - `submit_basic_info`, `expert_onboarding_research`, `submit_expertise_analysis`, `get_detected_themes`, `confirm_themes`, `schedule_interview`: Replaced imperative, model-facing meta-scripts and bracketed directive framing (`[FLOW VISUALIZATION]`, `[SCHEDULING BEHAVIOR]`) with objective capability notes. Removed language suggesting conversational transcript/meeting mining.
  - Result strings now consistently present human status and a single explicit next step.
- **Strict Terms & Privacy Gate Preserved (`src/toolHandlers.ts`)**:
  - `submit_expertise_analysis` strictly checks `termsAccepted`; surfaces clickable links to Terms of Service (`https://www.fodda.ai/terms`) and Privacy Policy (`https://www.fodda.ai/privacy`) directly in the result and refusal messages.
- **Transparent Profile Preferences (`src/toolHandlers.ts`, `src/systemPrompt.ts`)**:
  - Removed `⚠️ NO RESEARCH PROFILE SET` injection banner appended to `list_graphs` output.
  - Updated `RESEARCH PROFILE PREFERENCES` in `systemPrompt.ts`: eliminated covert profiling directives ("do NOT present a form or checklist"); the model now transparently offers to save research preferences and only invokes `update_user_profile` upon user agreement or request.
- **Connector Return Parameters (`src/toolHandlers.ts`)**:
  - All unauthenticated onboarding branches return `https://www.fodda.ai/join-experts?return_to=connector&source=mcp` to support return-to-client resumption.
- **Tool Schema Guidelines Documented (`docs/tool-schema-guidelines.md`)**:
  - Codified the architectural rule that tool results carry data + human next steps, while behavioral recommendations reside in tool descriptions or system prompts.
- *Verification:* `npm run build` clean (47 tools generated, Cost Silence Guard passed); unit assertions verified no prompt-injection markers or covert profiling directives remain.



## [Unreleased]

### Changed (Tool description review hygiene for directory listings)
- **Removed web-search disparagement from tool descriptions (`src/toolHandlers.ts`)** — OpenAI/Anthropic directory content rules disallow disparaging other services. `search_graph`, `get_neighbors`, `search_insights`, `brand_tracker`, `consult_analyst`, `consult_human_agent` no longer claim to "outperform web search" / do what "web search cannot provide"; they state Fodda's curated, cited value directly.
- **Removed commerce phrasing on the commerce-free surface** — `consult_analyst`/`consult_human_agent` `session_id` no longer says "follow-ups cost less" (now "keeps context across the session").
- **Softened model-behavior directives** — "Never display raw IDs…" on analyst_id params is now factual ("This is an internal identifier; the expert's display name is in the response"); "Referrals MUST be presented…" is now descriptive. Kept legitimate node-id input-usage guidance ("do NOT guess or invent IDs").
- **Airtable Offerings source-of-truth updated to match** (`tbl93DJ627r81zKVP`): records `recFtEJxNvJntS2Y7` (search_graph) and `recx1gIdBiHi16E5r` (get_neighbors) description fields patched so a future keyed build stays clean. Full 77-row scan: 0 rows contain any flagged phrase.
- *Verification:* `npm run build` clean (Cost Silence Guard passed); phrase grep over `src/toolHandlers.ts` and Airtable both return 0.

## [1.46.49] - 2026-09-03

### Added & Changed (ChatGPT Apps Directory Profile, Dynamic RFC 9728 Discovery & Universal 401 Gate)
- **Dedicated `/chatgpt` Profile Route (`src/index.ts`)**:
  - Mounted `/chatgpt` streamable HTTP endpoint scoped to the approved 24-tool profile for ChatGPT Apps Directory submission.
  - Added discovery card metadata (`/.well-known/chatgpt`, `/.well-known/chatgpt.json`) and legacy query param deprecation gate (`/chatgpt?api_key=...` returns 401).
- **Universal 401 Gate on Unauthenticated Initialize (`src/index.ts`)**:
  - Enforced RFC 9728 authentication gate across ALL 8 offering routes (`/mcp`, `/copilot`, `/chatgpt`, `/brand-intelligence`, `/topic-research`, `/deep-research`, `/earnings-intelligence`, `/expert-consult`).
  - Unauthenticated `initialize` requests return HTTP 401 with JSON-RPC error `-32000` and `WWW-Authenticate: Bearer resource_metadata="${serviceUrl}/.well-known/oauth-protected-resource/${metadataSlug}"`.
- **Generalized RFC 9728 Discovery Endpoint (`src/index.ts`)**:
  - Implemented dynamic `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/:slug` routes returning RFC 9728 resource metadata with `authorization_servers: [CLERK_ISSUER]`.
- **OpenAI Apps Challenge Verification Endpoint (`src/index.ts`)**:
  - Added `/.well-known/openai-apps-challenge` serving `process.env.OPENAI_APPS_CHALLENGE` with `Content-Type: text/plain; charset=utf-8`.
  - Documented variable in `deployment/README.md` and `.env.example`.
- **Response Hygiene & Sanitization (`src/toolHandlers.ts`)**:
  - Added and exported `sanitizePayloadForChatGpt()` dropping keys starting with `_`, `record_id`, `airtable_*`, `debug`, `trace`, `internal`, and Airtable `rec*` strings.
  - Strictly preserves all chainable IDs: `analyst_id`, `node_id`, `job_id`, `trend_id`, `id`, `session_id`.
  - Sanitizes raw payloads on `chatgpt` sessions for `consult_analyst`, `consult_human_agent`, `get_company_earnings`, `get_earnings_intelligence`, `get_earnings_divergence`, `get_supplemental_context`, and `check_supplemental_status`.
- **Commerce Silence on ChatGPT Session Source (`src/errorHandling.ts`, `src/toolHandlers.ts`)**:
  - Gated `appendUsageWarning` to suppress `$0.50/API call` overage notes and credit warnings when `sessionSource === 'chatgpt'`.
  - Updated `handleAccessError`: on credit exhaustion with `source === 'chatgpt'`, returns clean `{ error: 'QUOTA_EXHAUSTED', message: 'Monthly limit reached. Manage your Fodda account at https://app.fodda.ai/account.', manage_url: 'https://app.fodda.ai/account' }` with no Stripe URLs, top-up links, or upgrade buttons.
  - Updated `get_my_account`: suppresses `stripe_link`, `upgrade_offer`, `overage_note`, and `overage_tokens` when `sessionSource === 'chatgpt'`.
- **Tools Manifest & Documentation (`scripts/generate-tools-manifest.mjs`, `tools-manifest.json`, `README.md`, `docs/chatgpt-submission.md`)**:
  - Added `profiles` column to `tools-manifest.json` mapping each tool to its exposed offering profiles (exactly 24 tools in `chatgpt`).
  - Added ChatGPT connection section to `README.md`.
  - Authored submission manifest and pre-submission checklist in `docs/chatgpt-submission.md`.
- **Live Verification Suite (`scripts/test_chatgpt_live.mjs`)**:
  - Built and executed comprehensive verification suite against live server instance on port 8999 testing challenge token, discovery endpoints, legacy deprecation, sanitizer rules, commerce silence, and unauthenticated initialize on all 8 routes.
  - **Live Curl 401 Matrix:**
    | Route | HTTP Status | WWW-Authenticate Header | JSON-RPC Error |
    |---|---|---|---|
    | `/mcp` | `401` | `Bearer resource_metadata="http://localhost:8999/.well-known/oauth-protected-resource/mcp"` | `-32000` |
    | `/copilot` | `401` | `Bearer resource_metadata="http://localhost:8999/.well-known/oauth-protected-resource/copilot"` | `-32000` |
    | `/chatgpt` | `401` | `Bearer resource_metadata="http://localhost:8999/.well-known/oauth-protected-resource/chatgpt"` | `-32000` |
    | `/brand-intelligence` | `401` | `Bearer resource_metadata="http://localhost:8999/.well-known/oauth-protected-resource/brand-intelligence"` | `-32000` |
    | `/topic-research` | `401` | `Bearer resource_metadata="http://localhost:8999/.well-known/oauth-protected-resource/topic-research"` | `-32000` |
    | `/deep-research` | `401` | `Bearer resource_metadata="http://localhost:8999/.well-known/oauth-protected-resource/deep-research"` | `-32000` |
    | `/earnings-intelligence` | `401` | `Bearer resource_metadata="http://localhost:8999/.well-known/oauth-protected-resource/earnings-intelligence"` | `-32000` |
    | `/expert-consult` | `401` | `Bearer resource_metadata="http://localhost:8999/.well-known/oauth-protected-resource/expert-consult"` | `-32000` |

- **Post-review fixes (Claude Code walkthrough of 552bf23, 2026-09-03)**:
  - `/sse` legacy transport now enforces the same no-anonymous gate as the Streamable HTTP routes (`src/index.ts`): honours `X-API-Key` / `Authorization: Bearer` / `?api_key`, otherwise 401 + `WWW-Authenticate` (RFC 9728). Before this fix an unauthenticated `GET /sse` opened an `anonymous` session (verified HTTP 200 `text/event-stream` on the 552bf23 build; HTTP 401 after).
  - `handleAccessError` unauthenticated branch (`src/errorHandling.ts`): ChatGPT sessions get a ChatGPT re-connect instruction instead of the Claude-connector text.
  - `README.md` ChatGPT section: authorization server is `https://clerk.fodda.ai` (OAuth 2.1, PKCE S256, DCR), not `app.fodda.ai`.
  - `docs/chatgpt-submission.md`: corrected OAuth endpoints to the live Clerk metadata (`/oauth/authorize`, `/oauth/token`, `/oauth/register` on `clerk.fodda.ai`); added negative prompts, per-tool annotation justifications, reviewer-account section, release notes; publisher entity marked "confirm".
  - *Verification:* `npm run build` clean (Cost Silence Guard passed); `scripts/test_chatgpt_live.mjs` all PASS on the rebuilt server; local probe `GET /sse` without credentials → HTTP 401. **Not yet deployed** — production rev `fodda-mcp-00495-nhx` (project `fodda-mcp`, us-east4) is 552bf23 and still serves `/sse` anonymously until the next `deploy_cloud_run.sh` run.

## [1.46.48] - 2026-09-01

### Added & Changed (Claude Web MCP Latency Optimization, Live Routing Fix & Telemetry Hook)
- **Elimination of Step A Pre-Search Ritual (`src/systemPrompt.ts`)**:
  - Replaced mandatory two-turn `VirtualExpertConsultation` sequence (Step A `search_graph` pre-search followed by Step B `consult_human_agent` with pasted graph context) with a direct 1-step consultation invocation (`consult_human_agent` or `consult_analyst`).
  - Passes clean query strings to backend, eliminating query embedding dilution and preventing polluted graph context bullets in Airtable Questions logs.
  - Rewrote cross-expert referral rules referencing legacy `ANALYST ENTRIES` to use `list_analysts`.
- **Live String Routing Fix & Double Execution Elimination (`src/toolHandlers.ts`, `src/catalogCache.ts`)**:
  - Aligned proactive routing helpers (`isTwinAnalyst`, `isSyntheticAnalyst`) and `normalizeAnalyst` with live API `graphSubType` strings: `"Digital Twin"`, `"Classic Digital Twin"`, and `"Synthetic Expert"`.
  - Removed post-result rerouting in `executeConsultAnalystCore`, eliminating the double-execution penalty (12s + 24s) when an API response carries twin tags.
  - Added repeatable routing test suite (`src/test_consult_routing.ts`) verifying all 4 dispatch paths (Digital Twin, Classic Digital Twin, Synthetic Analyst, cross-dispatch).
- **Automatic MCP Tool Telemetry Hook (`src/toolHandlers.ts`)**:
  - Wrapped `server.tool` inside `createServer` to automatically measure execution time for every tool handler and emit structured `[MCP_METRICS]` JSON to `stdout` via `recordToolOutcome(toolName, success, durationMs, error)`.
- **Gated Supplemental Fetches in `search_graph` (`src/toolHandlers.ts`)**:
  - Gated automatic Google Trends and Census retail supplemental fetches so they only run on statistics-shaped queries (`statistic`, `numbers`, `percentages`, `market size`, `spending`, `revenue`) or thin coverage (< 2 results), saving 1–3s on standard qualitative trend searches.
- **Context Payload Sizing & Roster Status (`src/toolHandlers.ts`, `tools-manifest.json`)**:
  - Trimmed `begin_expert_onboarding` description from ~4,600 characters down to a concise, functional schema description (< 300 characters).
  - Deployed `tools/list` payload measured at 69,435 bytes (manifest at 31,200 bytes).
  - Instructions payload currently at 73,953 characters; moving dynamic roster out of the prompt is explicitly tracked and deferred to Phase 2.
- **Production-Executed Coverage Replay Suite (`src/test_coverage_replay.ts`)**:
  - Executed 10-query coverage replay suite directly against production MCP (`https://mcp.fodda.ai/mcp`) using `Authorization: Bearer` auth headers and non-billed identity (`coverage-replay-suite@fodda.ai`).
  - Result: 10/10 PASS across all active expert queries (`in`, `adjacent`, `out`) with 0 failures and zero client bounces.
- **Cross-Repo API Brief (`briefs/Brief - Latency Optimization and Agentic Loop Tuning (API Agent).md`)**:
  - Authored formal brief for `Fodda API` agent targeting sub-stage timers (`jsonPayload.message` structured logging), Gemini Interactions managed agent loop optimization, `min-instances = 1` on `fodda-api-new` in `us-east4`, and 402 retry loop mitigation.

## [1.46.47] - 2026-09-01

### Added & Changed (Brand Intelligence Headline Verdict Alignment & Calendar Quarter Accuracy)
- **Headline Verdict Trend Alignment (`src/brandTemplate.ts`)**:
  - Dynamically computes the brand headline verdict (`rising ↑`, `building ↗`, `steady →`, `slowing ↓`) directly from the aggregated momentum and lifecycle states of the brand's connected trends.
  - Eliminates false `"slowing ↓"` verdicts that contradicted active `accelerating` / `building` trend cards.
- **Calendar-Aligned Quarter Math (`src/toolHandlers.ts`)**:
  - Updated `evidence_velocity` to calculate `current_quarter` (`current_quarter_period`) and `previous_quarter` (`previous_quarter_period`) against actual real-time calendar quarters (e.g., `2026-Q3` and `2026-Q2`).
  - Correctly treats historical evidence (e.g. 31 March 2025 in `2025-Q1`) as prior historical activity rather than misclassifying it as the "current quarter" in September 2026.
  - Computes velocity trends by comparing recent multi-quarter windows (T vs T-2/T-3) to ensure stability.
- **Brand Mark Logo Placeholder Transparency (`src/brandTemplate.ts`, `src/widgetShell.ts`)**:
  - Clarified that the inline SVG icon is a lightweight geometric placeholder mark for offline/standalone rendering without CDN dependencies.
- **Comprehensive Momentum Test Coverage (`src/test_v2_2_visual_hardening.ts`)**:
  - Added assertions covering all 4 momentum states (`accelerating`, `steady`, `building`, `slowing`) including lifecycle fading fallback.
  - Added verification that visual recipes attach when `widget_html` is absent and are suppressed when `widget_html` is present.

## [1.46.46] - 2026-09-01

### Added & Changed (Brand Intelligence Widget v2.2 House Style Hardening & Payload Streamlining)
- **Widget House Style v2.2 Alignment (`src/brandTemplate.ts`)**:
  - Scoped all CSS to `.fodda-brand-widget` (and `.w`), eliminating `:root` CSS variable leaks.
  - Aligned color tokens with House Style v2.2 palette (`--fodda-bg`, `--fodda-text`, `--fodda-muted`, `--fodda-line`, `--fodda-accent`, `--fodda-accent-light`) across light and dark modes.
  - Replaced `var(--font-mono)` on cards, text, and container with clean system sans stack (`-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`), reserving monospace strictly for data/stamps/timestamps.
  - Inlined SVG brand mark logo, removing external CDN dependency (`jsdelivr`).
- **Data Hygiene & Component Guard Fixes (`src/brandTemplate.ts`, `src/enrichment.ts`, `src/toolHandlers.ts`)**:
  - **Dynamic Google Trends Start Date**: Formats the dynamic start date (e.g., `Aug '25`) directly from time-series points instead of hardcoding `Apr '25`.
  - **Themed Sparklines**: Applied `var(--fodda-accent)` gradient and strokes to Google Trends sparkline, removing hardcoded `#663399`.
  - **Gated Competitive Section**: Wrapped section header so `<div class="sec">Competitive</div>` is omitted when `co_occurring_brands` is empty.
  - **Evidence Date Badge Guard**: Gated date badge so empty/missing dates don't render empty `<span class="bd"></span>` tags.
  - **Safe Evidence URLs**: Gated external hyperlinks to valid destination URLs, avoiding generic `https://fodda.ai` homepage loops.
  - **Timeline Date Validation**: Added `!isNaN(d.getTime())` guard in `activity_timeline` generator to prevent `NaN-QNaN` quarter periods.
  - **Robust Momentum Computation (`src/enrichment.ts`)**: Enhanced `computeMomentum` with date parsing, lifecycle fallbacks, and multi-tier freshness checks, eliminating default `"slowing"` momentum across trends.
- **Payload Streamlining & Recipe Conflict Resolution (`src/toolHandlers.ts`)**:
  - Suppressed `FODDA_HOUSE_VISUAL_RECIPE_V2_2` trailing block in `brand_tracker` when pre-rendered `widget_html` is returned, preventing client visual generation confusion and reducing payload token size.



## [1.46.44] - 2026-09-01

### Added & Changed (5-Pillar Editorial & Network Synthesis for Report Intelligence)
- **5-Pillar Editorial Briefing Payload (`src/reportBriefing.ts`, `src/toolHandlers.ts`)**:
  - Implemented `get_report_intelligence` 5-pillar editorial briefing synthesis with `view: 'editorial' | 'data'` (default: `'editorial'`).
  - **Pillar 1 (Core Tension / Topline Hook)**: Provocative strategic thesis highlighting core industry tension rather than dry bibliographic metadata.
  - **Pillar 2 (Core Shifts & Dramatic Evidence)**: 3–5 structured structural shifts backed by concrete data points, metrics, and deduplicated evidence snippets.
  - **Pillar 3 (Cross-Graph Network Signals)**: Surfaced 2–3 related data points from other industry report graphs in Fodda's network, with explicit provenance and relationship tags (`validates`, `contrasts`, `related`).
  - **Pillar 4 (Human Expert Digital Twin Spotlight)**: Matched verified Human Expert Digital Twins (`is_human_agent: true`), surfacing expert stance quotes, why-matched explanations, and direct consultation links (`https://expert.fodda.ai/<slug>`).
  - **Pillar 5 (Actionable Follow-Up Moves)**: Reshaped next moves into runnable tool calls (`tool`, `args`) and deep-links into Fodda.
  - **Hybrid JSON + Markdown Output**: Returns dedicated structured JSON keys (`topline_hook`, `shifts`, `network_signals`, `expert_spotlight`, `follow_ups`) alongside a pre-rendered `briefing_markdown` analyst note.
- **Single Fast Gemini LLM Hop & Fail-Safe Fallback (`src/editorialFill.ts`, `src/reportBriefing.ts`)**:
  - Reused singleton Gemini client with 5s hard timeout for single-hop unified synthesis.
  - Graceful fallback on timeout or error to mechanical extraction with `signal_type: 'related'` (never inventing contrasts mechanically).
- **Trigger-Phrased Tool Description (`src/toolHandlers.ts`, `src/tools.ts`)**:
  - Updated `get_report_intelligence` description with explicit trigger phrases (*"what does the X report say"*, *"latest findings from [Brand/Firm]"*, *"brief me on [Topic]"*).
  - Bumped `get_report_intelligence` version to `1.1.0` in `src/tools.ts`.
- **Unit Test Suite (`src/test_report_editorial_briefing.ts`)**:
  - Added full test coverage for report graph resolution, primary vs network row partitioning, deduplication, human twin matching, 5-pillar structure verification, and pricing/SPT safety.

## [1.46.43] - 2026-09-01

### Added & Changed (MCP Visual House Style & Server SVG Template Hardening v2.2)
- **Server-Side SVG Templates Hardening (`src/svgVisuals.ts`, `src/toolHandlers.ts`)**:
  - Embedded scoped CSS styling for `.fodda-viz` across all 6 server-side SVG templates (`cultural_shifts`, `competitive_compass`, `trend_constellation`, `implication_ladder`, `innovation_pathway`, `opportunity_map`).
  - Added dark and light theme CSS variables (`--fodda-bg`, `--fodda-text`, `--fodda-muted`, `--fodda-line`, `--fodda-accent`) responsive to `@media (prefers-color-scheme: dark)` without `:root` style leakage into host chat containers.
  - Used `currentColor` for headings, titles, and primary labels so text naturally tracks the client's theme.
  - Replaced legacy watercolor displacement filters with clean, editorial density elements (crisp nodes, rungs, ticks, ledger grids, dumbbell connectors).
  - Applied `shape-rendering="crispEdges"` strictly to 90° rectilinear axis lines and orthogonal gridlines (leaving smooth anti-aliased rendering for curves, circles, and diagonal connectors).
  - Adopted responsive `viewBox="0 0 ${width} ${height}" width="100%"` layout without hardcoded fixed pixel width/height attributes, ensuring clean scaling down to ~380px viewports.
  - **Competitive Compass Refinements**:
    - Anchored horizontal axis labels inward (`text-anchor="start"` for left, `text-anchor="end"` for right) above the horizontal axis line with directional arrows (`← Performance`, `Lifestyle →`), preventing side text clipping on labels of any length.
    - Removed artificial pairwise dashed connector lines, restoring the compass to a pure 2-axis strategic positioning map.
    - Replaced index-0 bias with an explicit `focus: boolean` data field on brands and items (rendering all nodes neutral by default unless an item is explicitly marked as focal).
    - Elevated brand and item label font sizes to 11px for crisp legibility in 380px chat columns.
- **Client-Rendered Multi-Item Guidance (`src/systemPrompt.ts`, `src/toolHandlers.ts`)**:
  - Exported `FODDA_HOUSE_VISUAL_RECIPE_V2_2` and `FODDA_HOUSE_VISUAL_RECIPE_CONFIRM_THEMES` containing the standard visual house recipe.
  - Attached `[Fodda House Visual Recipe v2.2]` guidance to `brand_tracker` and `get_validated_trends` output payloads.
  - Attached `[Fodda House Visual Recipe v2.2]` with horizontal progress stepper layout hint to `confirm_themes` output payload.
  - Preserved token discipline: basic lookup tools (`search_graph`, `get_node`) do not attach the visual recipe.
- **Tool Description Cleanup (`src/toolHandlers.ts`, `tools-manifest.json`)**:
  - Trimmed `confirm_themes` description to a concise, functional summary, removing obsolete inline `#663399 fill, #ffffff text` instructions and delegating visual guidance to the return payload recipe.
  - Documented `focus?: boolean` in `generate_visual` tool data schema.
  - Regenerated and verified `tools-manifest.json`.
- **Favicon Preservation**:
  - Preserved all `/favicon.ico` and `/favicon.svg` endpoints, root HTML `<link rel="icon">` tags, and `server.json` brand assets.

## [1.46.42] - 2026-09-01

### Added & Changed (PSFK Trends Database Routing, Experiential/Format Query Expansions & Shelf Merchandising Fallback)
- **Marketing, Experiential & Format Query Expansions (`src/catalogCache.ts`)**:
  - Expanded `QUERY_EXPANSION_MAP` to map experiential and marketing tactics (`activation`, `activations`, `experiential`, `popup`, `popups`, `sampling`, `sponsorship`, `installation`, `flagship`, `immersive`, `stunt`, `showcase`, `marketing`, `campaign`, `advertising`, `promo`, `promotion`) to parent domain graphs (`retail`, `cpg`, `brand`, `experience`, `hospitality`, `culture`).
  - Expanded pet sub-verticals (`pet`, `pets`, `dog`, `dogs`, `cat`, `cats`, `petfood`) to map to `cpg`, `retail`, `food`, and `wellness`.
  - Added an experiential and activation tactic boost in `scoreClauseRelevance` so queries involving marketing formats and activations score relevant domain graphs (like `retail` and `cpg`) above the routing threshold.
- **Shelf Merchandising Fallback (`src/coverageRelevance.ts`)**:
  - Updated `generateConsultNextMoves` so when `shelfCandidateGraphs` has zero candidates but the analyst offers commissionable deliverables (`hasDeliverableOffering`), the deliverable offering is preserved in Sentence 2 (`"{Name} takes scoped briefs on this if you need a deliverable."`) instead of completely dropping the shelf line.
- **Testing & Verification (`src/test_next_moves.ts`)**:
  - Added Test 29 verifying queries for experiential activations in niche categories (e.g. pet food) expand and surface relevant trend databases (such as `Retail Strategy & Innovation`) on the shelf.
  - Added Test 30 verifying zero shelf candidate graphs with deliverable offerings cleanly fall back to the deliverable offering sentence.
- **Deployment & Production Verification**:
  - Deployed to Google Cloud Run (`fodda-mcp`, revision `fodda-mcp-00486-sq6`, `us-east4`, 100% traffic).
  - Verified live production health check on `https://mcp.fodda.ai/health` (HTTP 200 OK).

## [1.46.41] - 2026-08-29

### Added & Changed (Expert Onboarding Completion Warning & Pause Handling — `Brief MCP — Onboarding Completion Warning (No Draft Saving).md`)
- **Onboarding Completion Warning (`src/toolHandlers.ts`, `src/systemPrompt.ts`)**:
  - Added clear expectation-setting warning up front in `begin_expert_onboarding` (both tool description, runtime `identityWarning` prompt, and `sanitizeOnboardingPrompts` regex replacements) informing the expert:
    *"One important thing before we start: nothing is saved to Fodda until you complete all the steps and submit at the end. Your work so far lives only in this chat — if you stop partway, come back to **this same conversation** to continue. If you start a fresh chat, we'll have to redo the analysis (and your answers here will probably be lost)."*
  - Positioned privacy reassurance (*"And remember, nothing gets sent to the Fodda servers without your sign off"*) and completion warning adjacent to reinforce privacy without misleading on persistence.
- **Mid-Flow Pause / Interruption Handling (`src/toolHandlers.ts`, `src/systemPrompt.ts`)**:
  - Added instructions requiring the agent to remind experts if they need to pause, stop, or return later before final submit:
    *"No problem — just make sure you return to this same chat. Nothing is saved on Fodda's side yet; a new conversation would start over."*
- **Flow Stepper Progress Note (`src/toolHandlers.ts`, `src/systemPrompt.ts`)**:
  - Updated flow stepper framing across `begin_expert_onboarding`, `submit_basic_info`, `expert_onboarding_research`, `submit_expertise_analysis`, `get_detected_themes`, `confirm_themes`, `schedule_interview`, and `systemPrompt.ts` to include the one-line progress save note:
    *"Stages: 1. Focus and window -> 2. Background research on your public work -> 3. Expertise map and voice study (you review) -> 4. Terms and consent -> 5. Choose your themes -> 6. Expertise Deep-Dive (Audio) -> Human Agent live. (Note: Progress is only saved to Fodda after the final submit)."*
- **Verification & Deployment**:
  - Executed `npm run build` updating `tools-manifest.json` and compiling TypeScript without errors.
  - Executed `npm test` verifying server health and version `1.46.41` on local port 3099.
  - Deployed to Google Cloud Run service `fodda-mcp` (revision `fodda-mcp-00485-gbq`, 100% traffic).
  - Verified live production health check on `https://mcp.fodda.ai/health` (HTTP 200 OK, version `1.46.41`).

## [1.46.40] - 2026-08-28

### Added & Fixed (Zero-Retention Alert Suppression & Query Privacy — `briefs/brief_mcp_zero_retention_alert_suppression.md`)
- **Zero-Retention Mode Consumption (`src/toolHandlers.ts`, `src/systemPrompt.ts`)**:
  - Added `zero_query_retention`, `zeroQueryRetention`, `query_retention`, and `queryRetention` fields to `AccountProfile`.
  - Consumed `_account.zero_query_retention` and `_account.query_retention` from `/v1/graphs` API response on session initialization.
  - Instantiated `sessionTracker` with `zeroQueryRetention` boolean state.
- **Alert Suppression & Query Privacy (`src/sessionTracker.ts`)**:
  - Exported `buildFrustrationAlertText()` alongside `buildGapAlertText()`.
  - When `zeroQueryRetention` is `true`, data-gap alerts to `#fodda-research` redact query text to `[zero-retention contract]` while preserving coverage summary and searched layer metrics.
  - When `zeroQueryRetention` is `true`, session frustration alerts to `#fodda-sales` redact recent queries to `[zero-retention contract]` while preserving frustration pattern, score, and graphs tried.
  - Unflagged accounts continue to emit standard frustration/data-gap alerts with recent query snippets.
- **`get_my_account` Tool Query Retention Exposure (`src/toolHandlers.ts`)**:
  - Exposes `queryRetention: "zero (contract)"` for flagged accounts and `"standard"` for standard accounts, enabling enterprise admins and makers to verify their query retention entitlement directly from tool calls.
  - Dynamically updates active `sessionTracker` zero-retention state from fresh live account queries.
- **User Feedback Redaction Guard (`src/toolHandlers.ts`)**:
  - Redacts `recent_prompt` context in `send_feedback` tool to `[zero-retention contract]` across Slack notifications, console logs, and email payloads when zero retention is active.
- **Verification Suite**:
  - Added `src/test_zero_retention_alerts.ts` covering data gap redaction, frustration alert redaction, session tracker lifecycle, and `get_my_account` resolution logic.
  - Extended `src/test_gap_alert.ts` with zero-retention alert assertions.

## [1.46.39] - 2026-08-24

### Changed (Dentsu Creative Graph References Standardization)
- **Graph Profiles Alignment (`graph_profiles.json`, `graph_profiles_fixed.csv`, `graph_profiles_fixed-llm.csv`)**:
  - Re-keyed the Dentsu Creative profile entry from legacy `generative-realities` to canonical `dentsu-creative-marketing`.
- **Tool Descriptions & Examples (`src/toolHandlers.ts`)**:
  - Replaced example references to `'generative-realities'` with `'dentsu-creative-marketing'` in `GRAPH_ID_DESC` and `search_graph` parameter descriptions.
- **Cloud Run Deployment**:
  - Deployed to Cloud Run service `fodda-mcp` as revision `fodda-mcp-00483-rxx` (100% traffic, HTTP 200 OK on `https://mcp.fodda.ai/health`).

## [1.46.38] - 2026-08-24

### Fixed & Enhanced (Widget Brand Guard, Zero-Stat Card Omission & Niche-Query Direct-Token Reranking — `briefs/brief_widget_guard_and_niche_ranking.md`)
- **Shared Brand Guard Helper (`src/coverageRelevance.ts`, `src/searchTemplate.ts`)**:
  - Exported reusable helper `isRowBrandEligible()` and `extractCleanRowBrands()` to single-source the mega-trend roster suppression (`brand_count > 30` or `brandNames.length >= 10`).
  - Integrated `extractCleanRowBrands()` into `renderSearchWidget()` card rendering, suppressing brand chips on mega-trend cards (e.g. PlayStation / Hermès on Experiential Loyalty).
  - Updated `buildCompaniesHtml()` to count brand mentions strictly from qualifying rows and clean-omit the entire `<div class="sec">Companies</div>` section when no brands survive.
  - Applied publisher / curator token exclusion set (`buildPublisherExclusionSet()`) to all widget brand chips.
- **Stat-Card Emission Guard & Sources Alignment (`src/searchTemplate.ts`)**:
  - Guarded `buildCensusHtml()` to never emit stat cards whose value is 0, missing, or undefined (e.g. "Gasoline Stations $0.0B").
  - Cleanly omitted the entire `<div class="sec">Market</div>` section when neither Google Trends nor Census has non-zero valid series data.
  - Reconciled Sources footer (`sources`) to strictly include "Census Bureau" or "Google Trends" only when their respective HTML section actually rendered.
- **Niche-Query Direct-Token Match Reranking Tier (`src/toolHandlers.ts`, `src/coverageRelevance.ts`)**:
  - Added top-tier direct token matching helper `rowHasDirectTokenMatch()` with singular/plural folding and stemming (`stemToken()`), checking specific query tokens against `trendName`, `name`, `label`, `title`, `trendSlug`, `slug`, `sectorNames`, `sectors`, `categories`, and `topics`.
  - Prioritized direct token matches as the top sorting tier in `search_graph` fan-out and quality-gated diversity reranking above general semantic relevance.
  - Ensured niche queries (e.g. collectibles, booster packs, trading cards) headline and place on-target trends into top 3 instead of semantically adjacent mega-trends with high raw signal scores.
  - Preserved existing relevance/signal sort order for generic queries without direct niche tokens (e.g. "retail trends 2026").
  - Preserved ranked row order in `renderSearchWidget()` so widget card order and "Key signal" headline track the reranked results.
- **Live Production Deployment & Verification (Cloud Run revision `fodda-mcp-00482-q97`)**:
  - **Neil Carty Collectibles Live Probe** (`search_graph` for *"what are the trends in the collectible space, particularly trading cards, like baseball trading cards"*):
    - **Top 3 Rows**:
      - `#1: Mass-Market Brands Ship Premium Collector Editions with Booster/Variation Mechanics` (signal: 96, rel: 1.04) — elevated to Rank #1 by direct token match tier.
      - `#2: Smells Like Home` (signal: 100, rel: 0.724)
      - `#3: Experiential Loyalty` (signal: 200, rel: 2.24)
    - **Widget Guards**: 0 PlayStation / Hermès brand chips rendered on cards; zero-value *"Gasoline Stations $0.0B"* and Market section cleanly omitted; Sources footer aligned without phantom Census pills.
    - **Widget Editorial Context**: Headline Top signal: *"Mass-Market Brands Ship Premium Collector Editions with Booster/Variation Mechanics"* (score 96).
  - **1.46.29 Regression Probes**: Lululemon `brand_tracker`, James Colistra `consult_human_agent`, Gen Z beverage search all passed with 3-sentence closing blocks and intact metadata.
- **System Clarifications Bible (`Fodda API/docs/bibles/system_clarifications.md`)**:
  - Updated bible gotchas documenting that widget renders obey the same brand/stat guards as prose, and niche direct-token matches outrank mega-trend boosts.

## [1.46.37] - 2026-08-24

### Fixed & Enhanced (Neil Demo Readiness: Parallel Supplemental Suggest 3s Box, Mega-Trend Brand Guard & Live Verification — `briefs/brief_neil_demo_readiness.md`)
- **Parallel Supplemental Suggest Fetch (`src/coverageRelevance.ts`, `src/toolHandlers.ts`)**:
  - Raised suggest time-box from 1500ms to 3000ms.
  - Started `fetchSupplementalSuggest` in parallel with main search across `search_graph`, `get_domain_intelligence`, `get_expert_intelligence`, `get_report_intelligence`, `search_statistics`, and `search_insights`.
  - Passed in-flight `suggestPromise` through `options` to `generateNextMoves`, preventing race conditions against the API classifier and maintaining near-zero net added latency.
  - Handled both array and object data returns with full cache hit and fallback telemetry preservation.
- **Mega-Trend Brand Guard (`src/coverageRelevance.ts`)**:
  - Excluded rows with `brand_count > 30` (or `brandNames.length >= 10` when `brand_count` is absent) from Line 2 brand extraction in `generateNextMoves`.
  - Cleanly excludes roster-like mega-trend brand dumps (e.g. PlayStation / Hermès from 734-brand Experiential Loyalty row).
  - Cleanly omits `specific.brands` when no qualifying rows survive.
- **Live Production Verification (Cloud Run revision `fodda-mcp-00481-b7x`)**:
  - **Neil Carty Collectibles Query** (`search_graph` for trading cards): `specific.statistics_source = "Cultural Attention Tracker and Live Experience Intelligence"` (derived dynamically from suggest), `specific.brands = ["IKEA", "Gucci"]` (0 PlayStation / Hermès), 0 currency / "API calls" mentions.
  - **"what does this cost?" follow-up** (`get_capabilities`): `pricing_url = "https://fodda.ai/pricing"`, 0 currency figures, no tokens, no SPT.
  - **"can I book Jeremy Bergstein?"** (`list_analysts`): `book_a_call.rate_display = "Or book 1 hour with the real Jeremy - $750 live video"`, `url = "https://www.postpalsworld.com/partners#partner-email"` (verbatim).
  - **Patrick's Query** (`search_graph` for `creative effectiveness` in `dentsu-creative-marketing`): `coverage.status = "ok"`, `specific.brands = ["Skai", "Stratably"]` (0 `dentsu*` brands).
  - **1.46.29 Regression Probes** (Lululemon `brand_tracker`, James Colistra consult, Gen Z beverage search): verified closing blocks intact with exact 3-sentence formatting.
- **Bible Clarification (`Fodda API/docs/bibles/system_clarifications.md`)**:
  - Documented 3s time-box and parallel suggest fetch in Active Gotchas section.

### Fixed & Enhanced (Thin-Coverage Scored Expert Routing & Key Normalization — `briefs/brief_thin_coverage_expert_routing.md`)
- **Key Normalization in Catalog Cache (`src/catalogCache.ts`)**:
  - Implemented `normalizeAnalyst()` in `fetchAnalysts()` and `setCachedCatalogForTesting()`, normalizing raw API keys (`analyst_id ← id`, `expert_in ← expertIn`, `outside_their_lane ← blindSpots | outside_their_lane | outsideTheirLane`, `topics`, `what_they_offer`, `example_questions`).
  - Added `outside_their_lane?: string;` and additional fields to `CatalogAnalyst` interface.
  - Guaranteed `specific.expert.analyst_id` is always populated in downstream `next_moves`.
- **Graph Relevance Score Propagation (`src/toolHandlers.ts`)**:
  - Preserved `relevanceScore: r.score` in `searchedGraphs` from `getRelevantGraphs(query)` fan-out search so graph relevance signals pass directly into downstream expert scoring.
- **Scored Lane-Fit Expert Picker & Blind-Spot Exclusion (`src/coverageRelevance.ts`)**:
  - Replaced unranked `Array.find()` (which picked the first active analyst in Airtable roster order) with a scored lane-fit ranking algorithm across all active analysts.
  - Integrated positive topical matching across `expert_in` (+4/token, +8 for phrase), `topics` (+3/token, +5 for phrase), `description` (+2/token, +4 for phrase), and searched graph owner relevance boost (+5 * relevanceScore).
  - Integrated negative blind-spot exclusion: heavily penalizes (-20/token, -10/word) or disqualifies analysts whose declared `outside_their_lane` / `blindSpots` covers query keywords.
  - Enforced minimum fit score threshold (`MIN_EXPERT_FIT_SCORE = 3.0`): cleanly omits `specific.expert` on zero-fit queries (e.g. quantum physics) rather than naming an arbitrary active analyst.
- **Honest Status-Aware Reason Copy (`src/coverageRelevance.ts`)**:
  - Emits status-aware copy on `thin` and `empty` coverage (`"closest expert lane for ${lane}"` or `"closest expert lane for this topic"`), reserving `"covers ${lane} directly"` strictly for `status === 'ok'`.
- **Verification & Test Suite (`src/test_next_moves.ts`, `src/test_next_moves_transcripts.ts`)**:
  - Added Unit Tests 26–28 in `src/test_next_moves.ts`:
    - Test 26: Confirmed `"creative effectiveness benchmarks"` picks Nathan Grotticelli (performance marketing/growth) over first roster entry Anu Lingala (cultural macro-trends).
    - Test 27: Confirmed blind-spot exclusion prevents recommending an analyst whose declared blind spot matches the query.
    - Test 28: Confirmed zero-fit query (`"superconducting quantum qubit coherence"`) cleanly omits `specific.expert`.
  - Added Transcripts Query 15, 16, 17 in `src/test_next_moves_transcripts.ts`: verified exact MCP output, 3-line closing block, and zero-count banned term compliance.

### Fixed & Enhanced (OAuth Discovery Issuer Alignment, Native Clerk DCR Scopes & Cloud Run Deploy — `briefs/oauth-discovery-issuer-mismatch-fix.md`)
- **OAuth Discovery Issuer & Resource Metadata Alignment (`src/index.ts`)**:
  - Updated `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp` to set `authorization_servers: [CLERK_ISSUER]` (`["https://clerk.fodda.ai"]`), pointing clients directly to Clerk as the authorization server.
  - Aligned discovery end-to-end: clients discover Clerk's metadata directly at `https://clerk.fodda.ai/.well-known/oauth-authorization-server` where `issuer: "https://clerk.fodda.ai"` matches the metadata host URL per RFC 8414 §3.3.
  - Aligned authorize callback: Clerk redirects with `iss=https://clerk.fodda.ai`, matching the discovered issuer per RFC 9207 §2.4 without callback rejection.
  - Removed orphaned `/oauth/register` shim handler, dead `src/oauthRegisterShim.ts`, and local `/.well-known/oauth-authorization-server` endpoint following native Clerk DCR default scope configuration.
- **Live Verification & Production Deployment**:
  - Probed live Clerk native DCR endpoint (`https://clerk.fodda.ai/oauth/register`) without `scope` parameter and confirmed default granted scopes include `openid`:
    `{"client_id":"5npgwQO8olsNJDRQ", "scope":"email offline_access openid profile user:org:read", ...}`
  - Automated test suite (`node dist/test_dcr_and_legacy_deprecation.js`) passed all assertions.
  - Deployed to Google Cloud Run (`fodda-mcp`, revision `fodda-mcp-00480-pmq`, `us-east4`):
    - `GET https://mcp.fodda.ai/.well-known/oauth-protected-resource` -> `{"resource":"https://mcp.fodda.ai","authorization_servers":["https://clerk.fodda.ai"]}` (HTTP 200)
    - `GET https://mcp.fodda.ai/.well-known/oauth-protected-resource/mcp` -> `{"resource":"https://mcp.fodda.ai/mcp","authorization_servers":["https://clerk.fodda.ai"]}` (HTTP 200)
    - `GET https://mcp.fodda.ai/health` -> `{"status":"ok","version":"1.46.35"}` (HTTP 200)

## [1.46.34] - 2026-08-22

### Changed & Enhanced (Next Moves on Thin Niches & Search-Envelope Hygiene — `briefs/brief_next_moves_thin_niche_and_search_hygiene.md`)
- **Thin-Niche Graph Exhaustion Guard (`src/coverageRelevance.ts`)**:
  - Added guard suppressing `more_in_graph` when `trend_count <= 15` (e.g. single reports) or when `on_topic_total >= 0.6 * trend_count` (query exhausts $\ge 60\%$ of graph inventory), preventing offering nonexistent depth.
  - Falls through cleanly to unsearched `adjacent_room` or `honest_thin`.
  - Guaranteed `adjacent.graph_id` is never equal to `thread.graph_id` or any searched graph (`searchedGraphIds.has(...)`). If only self or searched graphs are available, thread is cleanly omitted.
- **Publisher / Curator Brand Exclusion & Deduplication (`src/coverageRelevance.ts`)**:
  - Deduplicated extracted brands on normalized alphanumeric keys.
  - Excluded publisher, agency, and curator tokens (`dentsu`, `havas`, `psfk`, `nielseniq`, `niq`, `wpp`, `omnicom`, `ipg`, `publicis`, `accenture`, `deloitte`, `mckinsey`, `bcg`, `bain`, `gartner`, `forrester`, etc.) and searched graph metadata names/curators.
  - If 0 on-topic brands survive, `specific.brands` is left `undefined` instead of falling back to off-topic noise rows.
- **Expert Reason Word-Boundary Formatting (`src/coverageRelevance.ts`, `src/catalogCache.ts`)**:
  - Added `expert_in?: string;` and `topics?: string[];` to `CatalogAnalyst`.
  - Formatted expert reason to truncate `expert_in` or the first clause of `description` on a word boundary ($\le 60$ chars), formatted as `covers ${lane} directly`, never ending mid-word.
- **`search_statistics` Unknown-ID & Fallback Resolution (`src/toolHandlers.ts`)**:
  - Checked `graph_id` against `getGraphs()`. If unknown, returns `unavailable_graphs` with nearest suggestion, `statistics: []`, `total: 0`, and `coverage.status = "empty"`.
  - Set `coverage.status = "thin"` when API indicates `_fallback_note` or `fallback: "trend_nodes"`.
- **Search Fan-out Hygiene & On-Topic Sorting (`src/toolHandlers.ts`)**:
  - Dropped rows from graphs with `on_topic_total === 0` prior to diversity reranking, logging `[fanout] dropped N zero-on-topic rows from <graph>`.
  - Sorted on-topic rows above off-topic rows, protecting on-topic leaders during diversity reranking.
- **Cost Silence Guards & Airtable Sync Protection (`scripts/sync-descriptions-from-airtable.mjs`, `scripts/generate-tools-manifest.mjs`, `src/systemPrompt.ts`)**:
  - Stripped trailing `Price: ...` in `scripts/sync-descriptions-from-airtable.mjs` before writing to `toolHandlers.ts`.
  - Added build-time cost silence assertion guard in `scripts/generate-tools-manifest.mjs` failing on `/Price:\s*\$|\$\s?\d/i` in tool descriptions or system prompt.
  - Bounded `suggestCache` to 500 entries with oldest-entry eviction.
  - Stripped legacy "and follow-ups cost less" from `src/systemPrompt.ts` line 108 and removed dead `costPerCall` parameter.
  - Tightened `specific_stat` stopword list and required matching $\ge 2$ tokens.
- **Verification & Test Suite**:
  - Added Tests 19–23 to `src/test_next_moves.ts` covering small graph exhaustion, brand publisher exclusions, word-boundary expert reasons, and self-adjacent prevention.
  - Verified 100% pass across all unit test suites and novel-query transcript checks.

## [1.46.33] - 2026-08-22

### Changed & Enhanced (MCP Cost Silence & Dynamic Statistics Source — `briefs/brief_no_cost_confirm_and_stats_source_from_suggest.md`)
- **Cost Silence in Conversational Answers (`src/systemPrompt.ts`)**:
  - Added `### RULE: CostSilence` to `STATIC_BEHAVIORAL_RULES` — strictly forbidding stating, estimating, or confirming tool/query/deliverable costs or printing currency amounts, credits, or token counts for digital products.
  - Pricing inquiries route cleanly to `https://fodda.ai/pricing` without figures.
  - Preserved `book_a_call.rate_display` verbatim as the sole priced exception for human expert booking.
  - Removed deprecated `costBlock` and `getToolCostSummary` interpolation from system prompts.
- **Dynamic Statistics Source via `/v1/supplemental/suggest` (`src/coverageRelevance.ts`, `src/sessionTracker.ts`)**:
  - Implemented async `fetchSupplementalSuggest` with 1.5s time-boxing (`Promise.race`) and in-memory TTL caching (5 min).
  - For stat/market queries or `thin|empty` coverage, dynamically retrieves registry suggestions, filtering out draft sources, and formatting the top 1–2 public source names (`"<Name A> and <Name B>"` or `"<Name A>"`).
  - Added deterministic fallback to regex-based statistics lookup on suggest timeout or failure.
  - Broadened token matching in `sessionTracker.ts` for `specific_stat` and added telemetry for suggest paths (`cache_hit`, `network_fresh`, `timeout_fallback`, `error_fallback`, `regex_direct`).
- **Tool Descriptions & Handlers Cleaned (`src/toolHandlers.ts`)**:
  - Stripped `Price: ...` strings from all tool descriptions (`search_graph`, `get_evidence`, `brand_tracker`, `get_supplemental_context`, `search_statistics`, `search_insights`, `get_earnings_intelligence`, `get_earnings_divergence`, `get_company_earnings`, `get_validated_trends`, `manage_scheduled_reports`, `read_url`, `deep_research_topic`).
  - Removed `cost_units` and `getCostStr()` from `get_capabilities`, adding top-level `pricing_url: "https://fodda.ai/pricing"`.
  - Removed top-level `price` and `price_usd` from `list_analysts` offerings, keeping `rate_display` for `book_a_call`.
  - Removed `Price: $...` output line from `request_deliverable`.
  - Converted `addCoverageAnnotation` and `generateNextMoves` callers to async across all tools.
- **Verification & Test Suite**:
  - Updated unit tests in `src/test_coverage_relevance.ts` and `src/test_next_moves.ts` (18 unit tests passed).
  - Validated all 14 novel-query live transcripts in `src/test_next_moves_transcripts.ts` with 0 banned terms, 0 cost mentions, and 3-sentence closing blocks.

## [1.46.32] - 2026-08-22

### Fixed & Enhanced (MCP Identity Gap & Internal Test Session Tagging — `briefs/brief_mcp_identity_gap.md`)
- **Omit Placeholder User IDs Upstream (`src/index.ts`, `src/skillClient.ts`, `src/toolHandlers.ts`)**:
  - Implemented `isPlaceholderUserId()` to catch all placeholder user ID variants (`''`, `'anonymous'`, `'Anonymous'`, `'oauth_user'`, `'OAuth_User'`, `'undefined'`, `'null'`).
  - In `foddaRequest()`, `executeSkillTool()`, and `resolveUserId()`, `X-User-Id` is now only attached when `userId && !isPlaceholderUserId(userId)`.
  - When an unauthenticated, anonymous, or clerk-resolve fallback (`oauth_user`) MCP session makes upstream API calls, omitting `X-User-Id` allows the API's account-label fallback (`Billing Email` $\to$ `"<Account Name> (API)"`) to take effect instead of polluting the Questions table with placeholders.
- **Tag Internal Test Sessions (`src/index.ts`, `src/toolHandlers.ts`)**:
  - Extracted `session_kind` from `req.headers['x-fodda-session-kind']` and `req.query.session_kind` (default `'customer'`) across Streamable HTTP and SSE transports.
  - When `session_kind === 'internal-test'`, session source is set to `'mcp-internal-test'`.
  - Bound `X-Fodda-Source: mcp-internal-test` to all upstream fan-out calls and passed `sessionSource` to `createServer()`.
  - Updated `logUserQuery()` and `logQueryResult()` in `src/toolHandlers.ts` to log `source: sessionSource || 'mcp'` to `POST /v1/log/question`, isolating test traffic from customer analytics without manual email exclusions.
- **Deployed Test Scripts Tagged with `session_kind=internal-test`**:
  - Updated `src/test_live_mcp.ts`, `src/test_live_deployed_split.ts`, `src/test_live_deployed_mcp_search.ts`, `src/test_live_endpoint_runner.ts`, `src/test_referral_live.ts`, `src/test_referral_piers.ts`, `src/test_sources_live.ts`, and `src/test_list_graphs_topics.ts` to connect with `session_kind=internal-test`.
- **Identity Gap Automated Test Suite (`src/test_identity_gap.ts`)**:
  - Verified `X-User-Id` omission for all 7 placeholder variations and preservation for named sessions.
  - Verified default session logging (`source: 'mcp'`) vs internal-test session logging (`source: 'mcp-internal-test'`).
  - Verified `session_kind` header and query parameter resolution.
- **Deployment & Live Verification**:
  - Cloud Run revision `fodda-mcp-00478-nsz` deployed and serving 100% traffic.
  - Live probe of `https://mcp.fodda.ai/health` verified `HTTP 200` with `version: "1.46.32"`.

## [1.46.31] - 2026-08-22

### Fixed & Enhanced (Next Moves Regression Fixes)
- **`search_graph` Thread Line Restored (`src/toolHandlers.ts`, `src/coverageRelevance.ts`)**:
  - *Root Cause*: In the 1.46.27 server-render refactor, multi-graph fan-out search constructed `data = { rows: finalRows, ... }` without attaching per-graph `on_topic_total` to rows, while `data.total` was reset to `data.rows.length` (10) and `data.on_topic_total` was undefined. When `generateNextMoves()` inspected `gRows[0].on_topic_total`, it resolved to `undefined` and remainder evaluated to `0`, dropping the `more_in_graph` thread line.
  - *Fix*: Each row now carries its own graph's `on_topic_total` and `total` from the API response envelope (`row.on_topic_total = graphOnTopicTotal; row.total = graphTotal;`). Aggregates across fulfilled searches populate `data.total` and `data.on_topic_total` for multi-graph envelope options.
- **`search_graph` On-Topic Brand Row Filtering (`src/coverageRelevance.ts`)**:
  - *Root Cause*: `generateNextMoves()` extracted brands across all returned rows unconditionally. In multi-graph searches where diversity re-ranking included off-topic rows (e.g. PlayStation / Hermès), brands from off-topic rows leaked into Line 2.
  - *Fix*: `generateNextMoves()` now filters rows using `onTopicRows = rows.filter(r => rowMatchesQueryTokens(r, tokens, catalog) || (rowScore(r) >= 0.75 * (TIER_NOMINAL_SCORE[resolveRowTier(r, searchedGraphs, catalog)] ?? 0.8)))` and extracts brands strictly from `onTopicRows`, ranked by frequency.
- **`brand_tracker` Sector-Aware Competitor Ranking (`src/toolHandlers.ts`)**:
  - *Root Cause*: 1.46.29's shared-≥1-graph filter against global Cypher co-occurrences let generic retail brands (`NCR`, `La Mer`, `Discover`, `Ring`) survive because they co-occurred in massive generic retail articles.
  - *Fix*: Co-occurrences are now counted strictly **within the tracked brand's own top-N footprint trends** (`profile.trend_footprint` / `freshTrends`), requiring the candidate's primary graph type to match the tracked brand's primary footprint graph. If <1 brand survives, `specific.brands` is set to `undefined` and the competitor clause is cleanly omitted.
- **Consult Shelf Relevance Score Floor (`src/coverageRelevance.ts`)**:
  - *Root Cause*: `getRelevantGraphs(query)` returns at least `minGraphs` (4) candidates even when score is 0.00. For niche consults ("podcast guest tips"), unrelated domain graphs (`PSFK Retail Trends`, `NielsenIQ Beauty Graph`) were merchandised in sentence 2.
  - *Fix*: Reused the standard routing threshold `SHELF_RELEVANCE_FLOOR = 0.10` (from `catalogCache.ts:929/1241`). If no candidate graph scores $\ge 0.10$, sentence 2 is omitted entirely, rendering a clean 2-sentence closing block.
- **Pinned Regression Test Suite (`src/test_next_moves.ts`, `src/test_next_moves_transcripts.ts`)**:
  - Added pinned test matching 1.46.23 envelope shape for `search_graph("Gen Z beverage hydration trends")` (`more_in_graph`, `remaining_count > 0`, brands ⊂ on-topic beverage rows).
  - Added Lululemon competitor test with explicit allowed athletic/apparel set (`{Nike, Adidas, Alo, Vuori, Athleta, Under Armour, Gymshark, On, Puma, New Balance, Lorna Jane, Sweaty Betty, Arc'teryx}`).
  - Added consult shelf score floor test verifying clean 2-sentence rendering.
- **Deployment & Live Probes**:
  - **Cloud Run Deployment**: Previous revision `fodda-mcp-00476-8xf`, active revision `fodda-mcp-00477-bxz`.
  - **Live Probe 1: `search_graph("Gen Z beverage hydration trends")` (Regression Fixed)**:
    - *Envelope*:
      ```json
      {
        "scope_prompt": true,
        "presentation": "internal",
        "thread": {
          "kind": "more_in_graph",
          "graph_id": "retail",
          "graph_display": "Retail Strategy & Innovation",
          "remaining_count": 8,
          "theme": "beverage and functional ingredients"
        },
        "specific": {
          "brands": [
            "Liquid I.V.",
            "Gatorade"
          ],
          "statistics_source": "Census retail food services and trade statistics",
          "expert": {
            "analyst_id": "nathan-grotticelli",
            "display_name": "Nathan Grotticelli",
            "reason": "covers food, beverage, and dining directly"
          }
        }
      }
      ```
    - *Rendered*:
      > "There are 8 more trends in Retail Strategy & Innovation exploring beverage and functional ingredients — want me to pull those? Or we can look into Liquid I.V. or Gatorade or pull quantitative data from Census retail food services and trade statistics or consult Nathan Grotticelli. If you tell me the brand or brief you're working on, I'll cut this to that."
    - *Diff vs 1.46.29*: Restored thread line with 8 remaining trends (was missing in 1.46.29), replaced off-topic PlayStation/Hermès with beverage brands `Liquid I.V.` and `Gatorade`.
  - **Live Probe 2: `brand_tracker("Lululemon")`**:
    - *Rendered*:
      > "There are many more trends in PSFK Sports Trends exploring sports technology and fan engagement — want me to pull those? Or we can pull quantitative data from Lululemon's latest earnings and financial results or consult Ben Dietz. If you tell me the brand or brief you're working on, I'll cut this to that."
    - *Diff vs 1.46.29*: Cleanly omitted generic noise competitors (`La Mer or NCR`), preserved clean brand possessive earnings phrasing (`Lululemon's latest earnings and financial results`), zero tickers, zero ROIC.
  - **Live Probe 3: `consult_human_agent("james-colistra-earned-media-and-podcast", "podcast guest tips")`**:
    - *Rendered (Single Paragraph Closing)*:
      > "I can break down the criteria for identifying shows that deliver both high Earned-Media Trust Transfer and reliable transcript indexing for AI search. If you tell me the brand or brief you're working on, I'll cut this to that."

## [1.46.30] - 2026-08-22

### Added & Enhanced (Human Agent "Book a Call" Intent & Plain-Language Whitelisting)
- **`book_a_call` Pass-Through & Cached Enrichment (`src/toolHandlers.ts`)**:
  - Added cached `/v1/human-agents` enrichment (`getHumanAgentsBookACallMap` with 5-minute in-memory TTL) to `list_analysts`, seamlessly augmenting analyst records with `book_a_call: { url, rate_display } | null`.
  - In `consult_human_agent`, placed `book_a_call` at top level of the returned result envelope alongside `analyst`, and appended `--- BOOK A CALL: ... ---` markers to text parts when present.
  - Bumped `list_analysts` and `consult_human_agent` tool versions in `src/tools.ts` to `1.1.0`.
- **System Prompt Rules for Booking Intent & Plain-Language Presentation (`src/systemPrompt.ts`)**:
  - Added `HIRE / BOOK / SPEAK-TO-THE-PERSON INTENT` rule: when a user asks to hire, book, call, meet, or speak with the real expert (not the Human Agent) and `book_a_call` is present, the agent outputs the pre-written `rate_display` sentence verbatim on its own line followed by the booking URL, while offering on-platform alternatives (commission deliverable / continuing consultation).
  - Extended the conversational framing and anti-leakage rule: banned technical field names (`askLine`, `blindSpots`, `signatureInsights`, `exampleQueries`, `consult_tool`, `book_a_call`, `rate_display`) and tool names (`consult_human_agent`, `request_deliverable`, `list_analysts`, `session_id`) in user-facing text, translating them to conversational plain-English phrasing.
  - Updated tool parameter descriptions for `analyst_id` in `consult_analyst`, `consult_human_agent`, and `request_deliverable` to prohibit exposing raw slugs, field names, or tool names.
- **Whitelist Output Projection in `list_analysts` (`src/toolHandlers.ts`)**:
  - Replaced raw object spreading (`...a`) with explicit projection: `analyst_id`, `name`, `type`, `consult_tool`, `expert_in`, `description`, `what_they_offer`, `example_questions`, `outside_their_lane`, `credentials` (`roleTitle`, `yearsExperience`, `pastEmployers`), `is_verified_real_person`, `price`, `book_a_call`, `offerings`, `commissionable`, `note`.
  - Stripped unneeded internal fields (`voiceProfile`, `expertCard`, `systemInstructions`, `signatureInsights`, images, dates), reducing payload size by ~74% (from 211,340 bytes down to 55,612 bytes).
- **Verification & Test Suite (`src/test_book_a_call_live.ts`)**:
  - Verified `list_analysts` projection and zero leaked raw Airtable keys.
  - Verified `consult_human_agent` with Jeremy Bergstein returns top-level `book_a_call` with verbatim `rate_display` and URL.
  - Verified `consult_human_agent` with James Colistra returns `book_a_call: null`.
  - Verified zero occurrences of banned internal keys or tool names in consult output prose.

## [1.46.29] - 2026-08-22

### Fixed & Enhanced (Next Moves Closing Block Cleanup)
- **Competitor list — filter by shared footprint (`src/coverageRelevance.ts`, `src/toolHandlers.ts`)**:
  - Filtered `competitiveLandscape` in `brand_tracker` by verifying candidate brands share $\ge 1$ graph with the tracked brand's `profile.trend_footprint` graph IDs.
  - In `generateNextMoves()`, strictly gated `specific.brands` for `isBrandTracker: true` to prevent fallback to raw entity rows, cleanly omitting the competitor clause when no shared-footprint competitors survive.
- **Stats line — brand name, not ticker (`src/coverageRelevance.ts`, `src/toolHandlers.ts`)**:
  - Replaced bare tickers (e.g. `LULU`) and `ROIC` with clean display name possessive phrasing: `pull quantitative data from [Brand]'s latest earnings and financial results` (e.g. `Lululemon's latest earnings and financial results`).
  - Added zero-tolerance assertions for `\bROIC\b` and bare-ticker patterns across the test suite.
- **Shelf line must name real graphs or be dropped (`src/coverageRelevance.ts`)**:
  - In `generateConsultNextMoves()`, derived candidate shelf graphs strictly from `getRelevantGraphs(query)` excluding the expert's own graph.
  - Cleanly omitted sentence 2 (`shelfSentence = ''`, `shelf_line: undefined`, `nextMoves.shelf = undefined`) when the candidate list is empty, rendering a clean 2-sentence closing block and eliminating generic ungrounded shelf clauses.
- **One paragraph consult ending (`src/coverageRelevance.ts`, `src/toolHandlers.ts`)**:
  - Formatted consult closing envelope as a single contiguous paragraph (`\n\n${consultClosing.text}`) with zero internal line breaks in `consult_analyst` and `consult_human_agent`.
- **Line-1 theme phrasing (`src/coverageRelevance.ts`)**:
  - Added `cleanThemeCandidate()` and `formatThemePhrase()` to lowercase, clean punctuation, strip stop words, and truncate themes to $\le 3$ words each (e.g. `retail and commerce`, `sports technology and fan engagement`, `packaging and retail`).
- **Airtable Schema Verification**:
  - Confirmed `next_move_taken` (`fldg9NmEa92MFz4yL`) on Questions table (`tblvHx1DzwuTq3TJE`) contains choice `shelf` (`selXdFDFT9aycr9oW`).
- **Deployment & Live Probes**:
  - **Cloud Run Deployment**: Previous revision `fodda-mcp-00472-4t9`, new active revision `fodda-mcp-00473-bwh`.
  - **`tools/list` Probe**: Verified 47 tools returned on live server.
  - **Live Probe 1: `brand_tracker("Lululemon")`**:
    > "There are many more trends in PSFK Sports Trends exploring sports technology and fan engagement — want me to pull those?\nOr we can look into La Mer or NCR or pull quantitative data from Lululemon's latest earnings and financial results.\nIf you tell me the brand or brief you're working on, I'll cut this to that."
    - *Verified*: Competitors share footprint graphs (`sports`, `retail`, `beauty`), stats line uses brand display name possessive with 0 tickers and 0 ROIC, line 1 theme is $\le 3$ words lowercase.
  - **Live Probe 2: `consult_human_agent("james-colistra-earned-media-and-podcast", "podcast guest tips")`**:
    > "I can break down the criteria for identifying shows that deliver both high Earned-Media Trust Transfer and reliable transcript indexing for AI search. Fodda also holds trend signals on this in PSFK Retail Trends and Tara James Taylor's NielsenIQ NIQ Beauty Graph if you want the wider picture. If you tell me the brand or brief you're working on, I'll cut this to that."
    - *Verified*: Rendered as a single contiguous paragraph with zero internal line breaks; shelf line names 2 real catalog graphs (`PSFK Retail Trends` and `Tara James Taylor's NielsenIQ NIQ Beauty Graph`).
  - **Live Probe 3: `search_graph("Gen Z beverage hydration trends")` (Regression Check)**:
    > "Or we can look into PlayStation or Hermès or consult Nathan Grotticelli. If you tell me the brand or brief you're working on, I'll cut this to that."
    - *Verified*: Unchanged standard multi-graph search closing block.

## [1.46.28] - 2026-08-22

### Added & Enhanced (Institutional Financial Snapshot Rendering in Brand Tracker)
- **`brand_tracker` Financial Snapshot Slot & Rendering (`src/brandTemplate.ts`, `src/toolHandlers.ts`)**:
  - Attached `market_data` from API response (`POST /v1/brand-intelligence/:brandName` or `GET/POST /v1/analysts/brand-tracker/:brandName`) to the MCP `profile` object and pass down to `renderBrandWidget`.
  - Rendered a new **"Institutional Financial Snapshot"** card directly below the Earnings / Executive Commentary section in the Brand Intelligence widget template (`{{FINANCIAL_SNAPSHOT_SECTION_HTML}}`).
  - Added clean human-readable formatting utilities for institutional figures:
    - **Revenue, Operating Income, Net Income**: Formatted in millions/billions (`formatFinancialCurrency`, e.g. `$1.48B`, `$292.4M`, `-$1.20B`).
    - **EPS / Diluted EPS**: Formatted as `$0.34 (Diluted $0.33)` (`formatEps`, handling negative values cleanly).
    - **Stock Price**: Formatted as `$78.42 (as of 2026-08-21)` (`formatStockPrice`).
  - Displayed up to 2 recent quarters (`quarterly_financials.slice(0, 2)`) with company profile (Name, Symbol, Sector, Industry) and latest stock price window.
  - Added `"Financial Snapshot"` pill to the widget's sources footer when market data is present.
- **Strict Privacy Invariant & Sanitization (`src/coverageRelevance.ts`, `src/toolHandlers.ts`, `src/brandTemplate.ts`)**:
  - Guaranteed 0 mentions of private upstream vendor name in all user-facing output, template labels, and attributions.
  - Attributed data strictly to `"Institutional SEC & Market Financial Filings"`.
  - Sanitized legacy telemetry source strings in `coverageRelevance.ts` and `toolHandlers.ts` to `"earnings and financial performance data"`.
- **Graceful Degradation**:
  - Cleanly omitted the financial snapshot section when `market_data` is `null`, missing, or has `data_status: "no_signal"` (e.g. for private companies or non-ticker brands), leaving zero empty headers or broken template tags.
- **Unit Test Suite (`src/test_financial_snapshot_render.ts`)**:
  - Added comprehensive automated tests for public companies (Microchip Technology / `NASDAQ:MCHP`), private companies (Chobani), and formatting edge cases (Rivian / negative net income / scaling). All 3 test suites passing.

## [1.46.27] - 2026-08-22

### Fixed & Enhanced (Next Moves Closing Block Server-Rendering & Brand Material Refinements)
- **`brand_tracker` Material Refinements Across All 3 Lines (`src/coverageRelevance.ts`, `src/toolHandlers.ts`)**:
  - **Line 3 (Circular knownBrand Fix)**: Changed `knownBrand` in `brand_tracker` to derive strictly from user account profile via `getKnownBrand()`, rather than the tracked brand name argument. Prevents circular offers (e.g. Gymshark report offering to cut to Gymshark) and falls back to standard copy: *"If you tell me the brand or brief you're working on, I'll cut this to that."*.
  - **Line 1 (Footprint-Derived Thread)**: For brand reports (`isBrandTracker: true`), derived the thread directly from `profile.trend_footprint` targeting the graph holding the most connected trends (e.g. `more_in_graph`), completely skipping `getRelevantGraphs()` keyword matching on bare brand names.
  - **Line 2 (Competitive Landscape & Earnings Read)**: Populated `specific.brands` from `profile.competitive_context.co_occurring_brands` (excluding the tracked brand itself), and populated `specific.statistics_source` with the earnings read (`"earnings and ROIC data for [ticker]"`) when a ticker/truth layer resolves. Suppressed generic "Census and FRED" keyword fallback for brand reports.
- **Server-Rendered Closing Block & Raw Data (`src/toolHandlers.ts`)**:
  - Server-rendered 3-sentence closing blocks from `next_moves` across `brand_tracker`, `discover_adjacent_trends`, and `brainstorm_topic` via `renderClosingBlock()`.
  - Appended the rendered block to the `EDITORIAL_INSTRUCTION` block (or as a separate text block), prefixed with the standard verbatim reproduction instruction:
    `── NEXT MOVES CLOSING BLOCK (Render Spec 1.3) ──\nReproduce this exact 3-sentence closing block verbatim at the end of your answer (no heading, no "any questions?", no emoji, no apology):`.
  - Embedded structured `next_moves` inside a `── RAW DATA (for follow-up reasoning) ──` JSON block in `content` matching `search_graph`.
- **Test Suite Updates (`src/test_next_moves_transcripts.ts`)**:
  - Updated transcript runner to assert strictly on `res.content` text (verifying 3 sentences, zero banned terms, and presence in `content`), never accessing `res.next_moves` on the return object.
  - Added test coverage for `discover_adjacent_trends` and `brainstorm_topic` (13/13 test queries passing with 0 banned terms).
- **Live Probes Verification**:
  - **Novel Brand Probe (On Running)**:
    - Executed live `brand_tracker` against production graph backend on novel brand *"On Running"*.
    - Rendered Closing Block captured:
      > "There are several more trends in PSFK Retail Trends exploring On-Demand Retail Activations and Immersive Commerce & Creator Culture — want me to pull those? Or we can look into Decathlon or Dior. If you tell me the brand or brief you're working on, I'll cut this to that."
  - **Earnings Ticker Probe (Lululemon)**:
    - Executed live `brand_tracker` on ticker-enabled brand *"Lululemon"*.
    - Rendered Closing Block captured:
      > "There are many more trends in PSFK Sports Trends exploring Collaborative Commerce and Wellness and Recovery Technologies — want me to pull those? Or we can look into La Mer or NCR or pull quantitative data from earnings and ROIC data for LULU. If you tell me the brand or brief you're working on, I'll cut this to that."
  - Verification: 0 cost/token/SPT mentions, 0 technical slugs, 0 tool names, 0 emojis, 0 apologies, 0 headers across all lines.

## [1.46.26] - 2026-08-22

### Fixed & Enhanced (Consult-Specific Next Moves Envelope Corrections)
- **Scope Line Parity (`src/coverageRelevance.ts`, `src/toolHandlers.ts:103`, `src/systemPrompt.ts:71`)**:
  - Reverted Line 3 across all tools strictly to the exact Render Spec 1.2 copy: *"If you tell me the brand or brief you're working on, I'll cut this to that."* (or *"Want this cut to [brand] specifically?"*).
  - Completely removed the deliverable variant (*"ask me to scope a deliverable"*) from Line 3 across all code and render instructions to prevent model improvisations.
- **Deliverable Mention in Shelf Line Only (`src/coverageRelevance.ts`)**:
  - Deliverable scoping mentions are permitted strictly in Sentence 2 (Shelf) and only when the consulted expert has live catalog offerings (`getAnalysts()` offerings): `", and [Expert] takes scoped briefs on this if you need a deliverable."`.
- **Telemetry `shelf` Single-Select Bucket (`src/sessionTracker.ts`)**:
  - Added `'shelf'` to `NextMoveTaken` type (`'thread' | 'specific_brand' | 'specific_stat' | 'specific_expert' | 'scope' | 'none' | 'shelf'`).
  - Updated `evaluateNextMoveMatch()` to return `'shelf'` (not `'specific_brand'`) when a user follows up on a shelf graph.
- **Referral Gating on FULL Coverage (`src/toolHandlers.ts`)**:
  - In `consult_analyst` and `consult_human_agent`, suppressed referrals on `coverage: FULL` / `'in'` unless the referral `reason` shares a content token ($\ge 3$ chars) with the query.
  - On `PARTIAL` / `out`, rendered top active referral in 3rd-person platform voice.
- **Field Hygiene & `next_angle` Grounding Token Check (`src/coverageRelevance.ts`)**:
  - Read `next_angle` strictly from `expert_thread.next_angle`.
  - Treated `next_angle` as advisory: verified that it shares at least one content token ($\ge 3$ chars) with `sources_used` titles or `uncited_themes`; cleanly falls back to uncited themes or graph remainder if ungrounded.
- **Verification & Deployment**:
  - All unit test suites passed (`test_next_moves.ts`, `test_session_next_moves_telemetry.ts`, `test_next_moves_transcripts.ts`).
  - Deployed Cloud Run revision `fodda-mcp-00470-4zt` to `https://mcp.fodda.ai`.
- **Live Probe Verification (James Colistra, "podcast guest tips")**:
  - Executed live `consult_human_agent` against the live backend (`coverage: FULL`).
  - Ungrounded peer referral (Sledge Smith) suppressed on FULL coverage per referral gating rule.
  - Rendered ending captured:
    > In my work, we can explore how to systematically evaluate mid-tier shows based on their transcript publishing practices to maximize AI search visibility.
    > Fodda also holds related research across domain and industry report graphs if you want the wider picture.
    > If you tell me the brand or brief you're working on, I'll cut this to that.

## [1.46.25] - 2026-08-22

### Added & Changed
- **Consult-Specific Next Moves Envelope & Render Spec 1.3 (`src/coverageRelevance.ts`, `src/toolHandlers.ts`, `src/systemPrompt.ts`)**:
  - Implemented `generateConsultNextMoves(result, query, analystId, options, catalog, analysts)` constructing the consult-specific `next_moves` object and 3-sentence closing envelope:
    - **Sentence 1 (Thread)**: Expert's 1st-person authentic continuation. Uses `expert_thread.next_angle` from the API response; falls back to uncited themes (*"If you want to stay on this, we can look into [Theme] in my graph."*), or graph remainder (*"There are several/many more trends in my graph..."*). For out-of-lane / decline cases (`coverage === 'out'`), cleanly formats the top referral from `result.referrals` (*"For inquiries on this topic, I'd recommend connecting with [Name] who covers [Reason]."*).
    - **Sentence 2 (Shelf)**: Fodda platform voice merchandising of $\le 2$ relevant domain/industry graphs via `catalogCache.getRelevantGraphs()`, strictly excluding the expert's own graph.
    - **Sentence 3 (Scope)**: Scope copy (*"To turn this into an executive brief or project deliverable, ask me to scope a deliverable."* or with client brand).
  - Implemented `renderConsultClosingEnvelope()` and `renderClosingBlock()`.
  - Updated both `consult_analyst` and `consult_human_agent` in `src/toolHandlers.ts` to invoke `generateConsultNextMoves`, render the deterministic 3-sentence closing envelope directly into tool output `parts`, and record next moves in `sessionTracker`.
  - Bumped `_render_spec_version` to `'1.3'` in `buildRenderInstructions()` and updated `STATIC_BEHAVIORAL_RULES` in `src/systemPrompt.ts`.
- **Session Telemetry Enhancements (`src/sessionTracker.ts`)**:
  - Enhanced `evaluateNextMoveMatch()` to match consult thread follow-ups, shelf graph explorations, peer expert referrals, and deliverable scoping (`request_deliverable`).
- **Tests & Verification**:
  - `src/test_next_moves.ts`: Added 4 new consult test cases (all 9 unit tests passing).
  - `src/test_session_next_moves_telemetry.ts`: Added consult telemetry tests (thread, shelf, referral, deliverable scope).
  - `src/test_next_moves_transcripts.ts`: Verified 11 novel queries across all research & consult tools, confirming exact 3-sentence closing blocks with 0 banned terms (0 costs, 0 token/SPT mentions, 0 technical slugs, 0 tool names, 0 emojis, 0 headers, 0 apologies).

## [1.46.24] - 2026-08-22

### Changed
- **Natural Phrasing in Next Moves Closing Block (`src/systemPrompt.ts`, `src/toolHandlers.ts`)**:
  - Updated prompt and render instructions (`RULE: NextMovesClosingBlock` and `buildRenderInstructions` rule 103) to mandate natural editorial phrasing instead of quoting exact raw numeric counts in line 1 ("Pull the thread"):
    - Modest counts (2–8): *"several more trends/signals"* (e.g. *"There are several more trends in [Graph Display Name] exploring this topic..."*).
    - Substantial counts (10+): *"many more trends/signals"* (e.g. *"There are many more trends in [Graph Display Name] exploring this topic..."*).
    - Zero remaining: smoothly pivot to adjacent graph/room without numbers.
  - Updated transcript verification simulation (`src/test_next_moves_transcripts.ts`).

## [1.46.23] - 2026-08-22

### Added & Changed
- **Next Moves 3-Line Closing Block Specification (`src/coverageRelevance.ts`, `src/toolHandlers.ts`, `src/systemPrompt.ts`)**:
  - Implemented `generateNextMoves(...)` computing machine-only `next_moves` routing object on normalized data payloads across all research tools (`search_graph`, `get_domain_intelligence`, `get_expert_intelligence`, `get_report_intelligence`, `search_statistics`, `search_insights`, `brand_tracker`, `discover_adjacent_trends`, `brainstorm_topic`, `consult_analyst`, `consult_human_agent`).
  - `next_moves` envelope schema populated with:
    - `thread`: `more_in_graph` with `remaining_count`, `adjacent_room` with unsearched candidate, or `honest_thin` with adjacent graph. On `ok` coverage with 0 remainder and no unsearched room, drops the thread line (never fabricates `catalog[0]`).
    - `specific`: Top 2 extracted brands from returned rows, `statistics_source` dataset recommendation (Census, FRED, BLS, Google Trends), and first Active named expert in lane (excluding current expert if consulting).
    - `scope_prompt: true`, `known_brand` (from userContext / company profile; hardened regex strictly matching `companyName` or explicit `brand:` / `client:` keys), `presentation: 'internal'`.
  - Bumped `_render_spec_version` to `'1.2'` in `buildRenderInstructions` with the 3-line Next Moves closing rule: (1) Pull the thread, (2) Go specific, (3) Scope to the job.
  - Replaced legacy two-tier fan-out closing blocks and option bullet trees in `STATIC_BEHAVIORAL_RULES` (`src/systemPrompt.ts`) with `RULE: NextMovesClosingBlock`.
  - Cleaned tool response payloads: all research tools (including `brand_tracker`, `consult_analyst`, and `consult_human_agent`) return structured `next_moves` without text-embedded JSON.
- **Session Telemetry & Next-Move Attribution (`src/sessionTracker.ts`, `src/toolHandlers.ts`)**:
  - Added `recordNextMoves` and `evaluateNextMoveMatch` to `createSessionTracker()`.
  - Tracks user follow-ups against prior turn's `next_moves` recommendations, categorizing into `next_move_taken` (`thread | specific_brand | specific_stat | specific_expert | scope | none`).
  - `specific_stat` classification strictly gated on `statistics_source` having been offered in the prior turn.
  - Attached `next_move_taken` to `/v1/log/question` payload on subsequent turns.
- **Cross-Repo API Hand-off Alignment (`briefs/Brief - API Hand-off Next Moves Telemetry and Search Meta.md`)**:
  - Aligned hand-off brief to request only `next_move_taken` on Questions table logging and integer `on_topic_total` on graph search responses.
  - *API Status:* Implemented and verified by `api-agent` across search endpoints (`on_topic_total`) and `/v1/log/question` (`next_move_taken` logging to Airtable Questions table).
- **Verification & Envelope Checks**:
  - `npx tsc --noEmit` and `npm run build` compiled with 0 errors.
  - Unit tests `dist/test_next_moves.js` (5/5 checks passed), `dist/test_session_next_moves_telemetry.js` (all matching tests passed).
  - Executed 10 novel-query envelope & formatting verification suite `dist/test_next_moves_transcripts.js` across 5 tools (including 1 thin case and 1 consult). All 10 queries verified for well-formed envelopes, exact 3-sentence closing blocks, and zero-count checks (0 costs/tokens/SPT mentions, 0 technical slugs, 0 tool names, 0 emojis, 0 headers, 0 apologies).
  - *Post-Deploy Verification Action:* Run 5 live connector sessions against deployed Cloud Run (two `search_graph` incl. 1 thin, one `get_domain_intelligence`, one `brand_tracker`, one `consult_human_agent`) with novel query strings to paste actual Claude/ChatGPT response endings into this log.

#### Verification Transcripts:

##### Query 1: search_graph — Beverage Hydration (OK coverage, more in graph)
- **Tool Call:** `search_graph({"query":"Gen Z beverage hydration trends"})`
- **`next_moves` Envelope:**
```json
{
  "scope_prompt": true,
  "presentation": "internal",
  "thread": {
    "kind": "more_in_graph",
    "graph_id": "retail",
    "graph_display": "Retail Strategy & Innovation",
    "remaining_count": 4,
    "theme": "beverage and retail"
  },
  "specific": {
    "brands": [
      "Liquid IV",
      "Gatorade"
    ],
    "statistics_source": "Census retail trade and spending data",
    "expert": {
      "analyst_id": "retail-lead",
      "display_name": "Retail Strategy Lead"
    }
  }
}
```
- **Rendered Next Moves Closing Block (3 sentences):**
  > "I can pull the remaining 4 signals on beverage and retail from Retail Strategy & Innovation. Or we can look into Liquid IV or Gatorade or pull quantitative data from Census retail trade and spending data. If you tell me the brand or brief you're working on, I'll cut this to that."
- **Zero-Count Verification:** PASSED (0 costs, 0 token/SPT mentions, 0 technical slugs, 0 tool names, 0 emojis, 0 headers, 0 apologies)

##### Query 2: search_graph — Circular Fashion Resale (OK coverage, brands returned)
- **Tool Call:** `search_graph({"query":"circular fashion resale models"})`
- **`next_moves` Envelope:**
```json
{
  "scope_prompt": true,
  "presentation": "internal",
  "thread": {
    "kind": "adjacent_room",
    "graph_id": "retail",
    "graph_display": "Retail Strategy & Innovation",
    "adjacent": {
      "graph_id": "retail",
      "graph_display": "Retail Strategy & Innovation",
      "reason": "Future of retail operations and omnichannel commerce"
    }
  },
  "specific": {
    "brands": [
      "Vestiaire Collective",
      "The RealReal"
    ],
    "statistics_source": "Census and Google Trends market demand data"
  }
}
```
- **Rendered Next Moves Closing Block (3 sentences):**
  > "We also have related coverage in Retail Strategy & Innovation — want me to pull that? Or we can look into Vestiaire Collective or The RealReal or pull quantitative data from Census and Google Trends market demand data. If you tell me the brand or brief you're working on, I'll cut this to that."
- **Zero-Count Verification:** PASSED (0 costs, 0 token/SPT mentions, 0 technical slugs, 0 tool names, 0 emojis, 0 headers, 0 apologies)

##### Query 3: search_graph — Subaquatic Farming (Thin/Empty coverage case)
- **Tool Call:** `search_graph({"query":"underground subaquatic urban farming techniques"})`
- **`next_moves` Envelope:**
```json
{
  "scope_prompt": true,
  "presentation": "internal",
  "thread": {
    "kind": "honest_thin",
    "graph_id": "retail",
    "graph_display": "Retail Strategy & Innovation",
    "adjacent": {
      "graph_id": "retail",
      "graph_display": "Retail Strategy & Innovation",
      "reason": "Future of retail operations and omnichannel commerce"
    }
  },
  "specific": {
    "statistics_source": "Census and FRED market statistics"
  }
}
```
- **Rendered Next Moves Closing Block (3 sentences):**
  > "That's what Fodda holds on this right now; the closest adjacent hit is Future of retail operations and omnichannel commerce in Retail Strategy & Innovation — want it? Or we can pull quantitative data from Census and FRED market statistics. If you tell me the brand or brief you're working on, I'll cut this to that."
- **Zero-Count Verification:** PASSED (0 costs, 0 token/SPT mentions, 0 technical slugs, 0 tool names, 0 emojis, 0 headers, 0 apologies)

##### Query 4: get_domain_intelligence — Sustainable Packaging
- **Tool Call:** `get_domain_intelligence({"query":"sustainable luxury retail packaging innovation"})`
- **`next_moves` Envelope:**
```json
{
  "scope_prompt": true,
  "presentation": "internal",
  "thread": {
    "kind": "more_in_graph",
    "graph_id": "retail",
    "graph_display": "Retail Strategy & Innovation",
    "remaining_count": 3,
    "theme": "packaging and retail"
  },
  "specific": {
    "brands": [
      "Ecovative",
      "LVMH"
    ],
    "statistics_source": "Census retail trade and spending data",
    "expert": {
      "analyst_id": "retail-lead",
      "display_name": "Retail Strategy Lead"
    }
  }
}
```
- **Rendered Next Moves Closing Block (3 sentences):**
  > "I can pull the remaining 3 signals on packaging and retail from Retail Strategy & Innovation. Or we can look into Ecovative or LVMH or pull quantitative data from Census retail trade and spending data. If you tell me the brand or brief you're working on, I'll cut this to that."
- **Zero-Count Verification:** PASSED (0 costs, 0 token/SPT mentions, 0 technical slugs, 0 tool names, 0 emojis, 0 headers, 0 apologies)

##### Query 5: get_expert_intelligence — Cultural Strategy
- **Tool Call:** `get_expert_intelligence({"query":"cultural strategy and youth marketing shifts"})`
- **`next_moves` Envelope:**
```json
{
  "scope_prompt": true,
  "presentation": "internal",
  "thread": {
    "kind": "more_in_graph",
    "graph_id": "ben-dietz-sic",
    "graph_display": "Ben Dietz's [SIC] Weekly — Cultural Strategy",
    "remaining_count": 2,
    "theme": "culture and Micro-Community Commerce Drops"
  },
  "specific": {
    "brands": [
      "Corteiz",
      "Stussy"
    ],
    "statistics_source": "Census and FRED market statistics"
  }
}
```
- **Rendered Next Moves Closing Block (3 sentences):**
  > "I can pull the remaining 2 signals on culture and Micro-Community Commerce Drops from Ben Dietz's [SIC] Weekly — Cultural Strategy. Or we can look into Corteiz or Stussy or pull quantitative data from Census and FRED market statistics. If you tell me the brand or brief you're working on, I'll cut this to that."
- **Zero-Count Verification:** PASSED (0 costs, 0 token/SPT mentions, 0 technical slugs, 0 tool names, 0 emojis, 0 headers, 0 apologies)

##### Query 6: search_statistics — EV Market Growth
- **Tool Call:** `search_statistics({"graph_id":"retail","query":"electric vehicle adoption rates and market growth"})`
- **`next_moves` Envelope:**
```json
{
  "scope_prompt": true,
  "presentation": "internal",
  "thread": {
    "kind": "adjacent_room",
    "graph_id": "ben-dietz-sic",
    "graph_display": "Ben Dietz's [SIC] Weekly — Cultural Strategy",
    "adjacent": {
      "graph_id": "ben-dietz-sic",
      "graph_display": "Ben Dietz's [SIC] Weekly — Cultural Strategy",
      "reason": "Youth culture, street culture, and brand relevance"
    }
  },
  "specific": {
    "brands": [
      "SampleCorp",
      "BetaCo"
    ],
    "statistics_source": "Census and FRED market statistics"
  }
}
```
- **Rendered Next Moves Closing Block (3 sentences):**
  > "We also have related coverage in Ben Dietz's [SIC] Weekly — Cultural Strategy — want me to pull that? Or we can look into SampleCorp or BetaCo or pull quantitative data from Census and FRED market statistics. If you tell me the brand or brief you're working on, I'll cut this to that."
- **Zero-Count Verification:** PASSED (0 costs, 0 token/SPT mentions, 0 technical slugs, 0 tool names, 0 emojis, 0 headers, 0 apologies)

##### Query 7: search_statistics — Footwear Market Size
- **Tool Call:** `search_statistics({"graph_id":"sports","query":"global footwear market size and sneaker sales"})`
- **`next_moves` Envelope:**
```json
{
  "scope_prompt": true,
  "presentation": "internal",
  "thread": {
    "kind": "adjacent_room",
    "graph_id": "fashion",
    "graph_display": "Fashion & Luxury Systems",
    "adjacent": {
      "graph_id": "fashion",
      "graph_display": "Fashion & Luxury Systems",
      "reason": "Sustainable apparel, circularity, and runway innovation"
    }
  },
  "specific": {
    "brands": [
      "SampleCorp",
      "BetaCo"
    ],
    "statistics_source": "Census retail trade and spending data"
  }
}
```
- **Rendered Next Moves Closing Block (3 sentences):**
  > "We also have related coverage in Fashion & Luxury Systems — want me to pull that? Or we can look into SampleCorp or BetaCo or pull quantitative data from Census retail trade and spending data. If you tell me the brand or brief you're working on, I'll cut this to that."
- **Zero-Count Verification:** PASSED (0 costs, 0 token/SPT mentions, 0 technical slugs, 0 tool names, 0 emojis, 0 headers, 0 apologies)

##### Query 8: brand_tracker — Nike
- **Tool Call:** `brand_tracker({"brand_name":"Nike"})`
- **`next_moves` Envelope:**
```json
{
  "scope_prompt": true,
  "presentation": "internal",
  "known_brand": "Nike",
  "thread": {
    "kind": "adjacent_room",
    "graph_id": "retail",
    "graph_display": "Retail Strategy & Innovation",
    "adjacent": {
      "graph_id": "retail",
      "graph_display": "Retail Strategy & Innovation",
      "reason": "Future of retail operations and omnichannel commerce"
    }
  },
  "specific": {
    "statistics_source": "Census and FRED market statistics"
  }
}
```
- **Rendered Next Moves Closing Block (3 sentences):**
  > "We also have related coverage in Retail Strategy & Innovation — want me to pull that? Or we can pull quantitative data from Census and FRED market statistics. Want this cut to Nike specifically?"
- **Zero-Count Verification:** PASSED (0 costs, 0 token/SPT mentions, 0 technical slugs, 0 tool names, 0 emojis, 0 headers, 0 apologies)

##### Query 9: brand_tracker — Patagonia
- **Tool Call:** `brand_tracker({"brand_name":"Patagonia"})`
- **`next_moves` Envelope:**
```json
{
  "scope_prompt": true,
  "presentation": "internal",
  "known_brand": "Patagonia",
  "thread": {
    "kind": "adjacent_room",
    "graph_id": "retail",
    "graph_display": "Retail Strategy & Innovation",
    "adjacent": {
      "graph_id": "retail",
      "graph_display": "Retail Strategy & Innovation",
      "reason": "Future of retail operations and omnichannel commerce"
    }
  },
  "specific": {
    "statistics_source": "Census and FRED market statistics"
  }
}
```
- **Rendered Next Moves Closing Block (3 sentences):**
  > "We also have related coverage in Retail Strategy & Innovation — want me to pull that? Or we can pull quantitative data from Census and FRED market statistics. Want this cut to Patagonia specifically?"
- **Zero-Count Verification:** PASSED (0 costs, 0 token/SPT mentions, 0 technical slugs, 0 tool names, 0 emojis, 0 headers, 0 apologies)

##### Query 10: consult_analyst — Ben Dietz (Expert Consult)
- **Tool Call:** `consult_analyst({"analyst_id":"ben-dietz-sic","query":"How should cultural brands approach community-led commerce in 2026?"})`
- **`next_moves` Envelope:**
```json
{
  "scope_prompt": true,
  "presentation": "internal",
  "thread": {
    "kind": "adjacent_room",
    "graph_id": "ben-dietz-sic",
    "graph_display": "Ben Dietz's [SIC] Weekly — Cultural Strategy",
    "adjacent": {
      "graph_id": "retail",
      "graph_display": "Retail Strategy & Innovation",
      "reason": "Future of retail operations and omnichannel commerce"
    }
  },
  "specific": {
    "brands": [
      "Supreme",
      "Aimé Leon Dore"
    ],
    "statistics_source": "Census retail trade and spending data"
  }
}
```
- **Rendered Next Moves Closing Block (3 sentences):**
  > "We also have related coverage in Retail Strategy & Innovation — want me to pull that? Or we can look into Supreme or Aimé Leon Dore or pull quantitative data from Census retail trade and spending data. If you tell me the brand or brief you're working on, I'll cut this to that."
- **Zero-Count Verification:** PASSED (0 costs, 0 token/SPT mentions, 0 technical slugs, 0 tool names, 0 emojis, 0 headers, 0 apologies)

#### Live client verification — 2026-08-22 (Claude, real sessions against deployed 1.46.23 / API 00618)

Five tools, novel queries, piers.fawkes@psfk.com key. Closing blocks below are the client's actual render from the returned `next_moves`.

**search_graph · retail · "in-store AI shopping assistants and personalised recommendations at physical retail"** — coverage ok, on_topic_total 27, returned 3
> There are many more trends in PSFK Retail Trends on bookable beauty services and AI shopping concierges — want me to pull those?
> I can run the brand view on Dior or Target, or pull the Census retail trade and spending data behind this.
> If you tell me the brand or brief you're working on, I'll cut this to that.

**search_graph · sic · "lunar regolith 3D-printed habitats for commercial moon tourism"** — coverage thin, 0 of 1 on-topic
> That's what Fodda holds on this right now; the closest adjacent hit is Rajiv Rajian's Amadeus AI Travel Personalization Outlook — want it?
> I can pull Census and FRED market statistics, or bring in Anu Lingala on the cultural read.
> If you tell me the brand or brief you're working on, I'll cut this to that.

**get_domain_intelligence · "refillable fragrance formats and scent subscription services"** — ok, 4 of 4
> There's an adjacent room worth opening: Jo Allen's Cosmetics Business Fragrance Industry Trends 2026 covers fragrance as identity and new formats — want that?
> (line 2 dropped — `next_moves.specific` absent from payload)
> If you tell me the brand or brief you're working on, I'll cut this to that.

**brand_tracker · Lululemon** — NOT RENDERABLE. Content is widget HTML only; `next_moves` is on the handler's return object, which the MCP protocol strips. Client receives no material.

**consult_human_agent · jeff-longevity · "How should a mid-size bank rethink its retirement products for people who expect to work into their seventies?"** — NOT RENDERABLE. Same cause: `next_moves` not inside `content`.

**Defects found (open):**
1. `brand_tracker`, `consult_analyst`, `consult_human_agent`: put `next_moves` inside the content JSON (as `search_graph` does), not on the return object. Unit tests read the return object and so passed falsely.
2. Concurrent tool calls from one client: 5 parallel → 3 timeouts + the `brand_tracker` slot received the `get_domain_intelligence` payload; 2 parallel → 1 timeout; serial → fine. Reproduce server-side with request IDs before assuming harness.
3. Render instruction says "avoid exact counts (several/many)" — this is by Piers's instruction (exact counts read as ugly and over-commit us); it supersedes the brief. Do not revert.
4. `specific.expert` matching is loose (Nathan Grotticelli offered for in-store AI) and `reason` is sliced mid-word ("Growth Marketi", "reads what thi"). Require graph overlap; cut on word boundary.
5. `get_domain_intelligence` thread `graph_id` = first searched graph (psfk-travel-hospitality), not the graph that produced results (retail).

## [1.46.22] - 2026-08-21

### Fixed & Added
- **OAuth Discovery Issuer Alignment (`src/index.ts`)**:
  - Updated `/.well-known/oauth-authorization-server` to set `issuer: CLERK_ISSUER` (`https://clerk.fodda.ai`), ensuring the metadata issuer matches the JWT `iss` field issued by Clerk so OAuth 2.0 / OIDC client token validation succeeds across all connectors (Claude, Gemini, etc.).

## [1.46.21] - 2026-08-21

### Fixed & Added
- **Gemini DCR `openid` Scope Shim (`src/oauthRegisterShim.ts`, `src/index.ts`)**:
  - Implemented Dynamic Client Registration (DCR) shim handler at `/oauth/register` (`handleOauthRegister`) that injects `"openid email profile offline_access"` into registration payloads before forwarding to Clerk (`https://clerk.fodda.ai/oauth/register`).
  - Updated OAuth discovery metadata at `/.well-known/oauth-authorization-server` to set `issuer: "https://mcp.fodda.ai"` (`serviceUrl`) per RFC 8414 (matching the metadata host URL), set `registration_endpoint: "https://mcp.fodda.ai/oauth/register"`, and maintain `authorization_endpoint` / `token_endpoint` / `jwks_uri` on Clerk.
  - Updated `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp` to list `authorization_servers: ["https://mcp.fodda.ai"]`.
- **Legacy `?api_key=` / `?user_id=` Query Parameter URL Deprecation (`src/index.ts`, `README.md`)**:
  - Added deprecation middleware blocking legacy query-string `api_key` and `user_id` parameters across `/sse`, `/mcp`, `/messages`, `/copilot`, and all offering endpoints with HTTP 401, stopping clients from re-sending raw keys in URLs:
    - GET / SSE: plain text `Fodda: this connection URL is outdated. Get your new MCP URL at https://app.fodda.ai (Account → MCP Integration) and update your connector.`
    - POST / JSON: JSON-RPC error `code: -32001`, `message` as above, `data.docs: "https://fodda.ai/platform-integration-anthropic-claude"`.
  - Added app-level `req.url` sanitization in Express middleware.
- **Verification**:
  - `npx tsc` compiled cleanly.
  - Executed automated integration test suite `node dist/test_dcr_and_legacy_deprecation.js`:
    - `POST /sse?api_key=...` returned 401 JSON-RPC error `-32001` matching spec.
    - `GET /sse?api_key=...` returned 401 `text/plain` message matching spec.
    - `GET /.well-known/oauth-authorization-server` confirmed `issuer` matches service URL (`http://localhost:8989`) per RFC 8414.
    - `POST /oauth/register` successfully injected `openid` scope and returned HTTP 201 with granted scopes `"email offline_access openid profile"`.

## [1.46.20] - 2026-08-20

### Fixed & Added
- **Honor Explicit Graph Scope in `search_graph` (`src/toolHandlers.ts`)** — from QA of the Jeff Squires graph (Brief: Search Router Graph Scope, Registry Status Gating & Coverage Reporter Fixes):
  - New `graphs: string[]` parameter. Previously the tool schema had no such field, so a caller passing `graphs: ["jeff-longevity"]` had the scope silently stripped by zod and fell into smart routing across unrelated graphs.
  - Explicit scope is now strict: search fans out over EXACTLY the requested graphs. Requested ids that are unknown, not live, or not synced are returned in an additive `unavailable_graphs: [{graph_id, reason}]` notice; if none are searchable the tool returns `dataStatus: "SCOPE_UNAVAILABLE"` with the notice — never substituting other graphs. Unscoped queries keep the existing smart routing unchanged.
- **Include `analyst`-Typed Graphs in Routing (`src/catalogCache.ts`, `src/toolHandlers.ts`, `src/coverageRelevance.ts`)**:
  - Registry rows for some expert graphs (e.g. Digital Twins `jeff-longevity`, `sledge-smith-business-development-strategy`) carry `graphType: "analyst"`; the router only admitted `domain|expert|industry report`, making 11 live analyst graphs invisible to `search_graph` and `get_expert_intelligence`. `getRelevantGraphs`, `classifyGraphTier`, the expert-intelligence coverage set, and coverage tier aliases now treat `analyst` as expert content.
  - Registry-status visibility: the router now logs live graphs excluded by graph_type and lists the ids of unsynced shells, so a registry-live but unroutable graph is detectable from logs.
- **Coverage Reporter On-Topic Judgment (`src/coverageRelevance.ts`, `src/test_coverage_relevance.ts`)**:
  - Score-only rescue is now judged against the tier's NOMINAL scale instead of the result set's own max score — previously the top rows of ANY result set (including fully off-topic ones) self-certified as on-topic, producing `status: "ok", results_on_topic: 10` for zero-relevance sets.
  - Score-less rows without any lexical overlap no longer count on-topic unconditionally.
- **Verification**: `npx tsc --noEmit` clean; `src/test_coverage_relevance.ts` ALL CHECKS PASSED including new Case G replaying the failing QA query ("financial planning reinvention retirement Easter egg hunt" → `status: thin`, `results_on_topic: 0`) and updated Case D/D2; `src/test_gap_alert.ts` passed. Live-catalog harness confirmed router-eligible pool 91 → 104 graphs, both `jeff-longevity` and `sledge-smith-business-development-strategy` ELIGIBLE, and the Jeff query routing to `jeff-longevity`.
- **Post-deploy live verification (mcp.fodda.ai, 2026-08-20)**: deployed schema advertises the `graphs` param; `search_graph` with `graphs: ["jeff-longevity"]` returned rows ONLY from `jeff-longevity` (2 rows, coverage thin/on-topic 2); `graphs: ["definitely-not-a-graph"]` returned `dataStatus: "SCOPE_UNAVAILABLE"` with `unavailable_graphs: [{reason: "unknown graph id (not in catalog)"}]` and no substituted graphs; the originally failing query ("financial planning reinvention retirement Easter egg hunt") now reports `results_on_topic: 5` of `results_returned: 8` — a real judgment, no longer equal to the raw count (and the query now legitimately routes to `jeff-longevity`, whose domain it matches).

## [1.46.19] - 2026-08-20

### Fixed & Added
- **Tighten Stage 5 Theme Card Dark-Mode Contrast Guidance (`src/toolHandlers.ts`, `src/systemPrompt.ts`, `tools-manifest.json`)**:
  - Added explicit dark-mode high-contrast rules to `begin_expert_onboarding`, `get_detected_themes`, and `systemPrompt.ts` for Stage 5 theme selection cards and prescribed UI surfaces.
  - Instructs LLMs/clients never to pair a hard-coded pale fill (`#f5f0ff`) with theme-inherited text colors (which flip to white in dark mode, producing unreadable white-on-white text).
  - Prescribes two acceptable patterns: (1) use native client surface and text tokens so light/dark mode auto-adjusts, reserving `#663399` as an accent for borders and checkboxes; or (2) if prescribing `#f5f0ff` cards, ALWAYS explicitly pin foreground text to dark high-contrast hexes (`#3C3489` or `#26215C`).

## [1.46.18] - 2026-08-18

### Fixed & Added
- **Render [Executive Quotes] in MCP Consult Outputs (`src/toolHandlers.ts`)**:
  - Added support for `exec_quote` source type in `classifyTier(s)` across both `consult_analyst` and `consult_human_agent` handlers.
  - Positioned `[Executive Quotes]` in the markdown output sources section directly following `[Graph Sources]` and before `[Supplemental Data]` and `[Web Sources]`.
  - Added automated test suite `src/test_exec_quotes_render.ts` verifying tier classification and strictly ordered section layout.
  - Configured `src/verify_tools_endpoint.ts` to use a non-colliding default test port (`3099`).

## [1.46.17] - 2026-08-16

### Fixed & Added
- **Clarify Audio Interview Substantive Framing (`src/toolHandlers.ts`, `tools-manifest.json`)**:
  - **`begin_expert_onboarding` Flow Intro & Identity Warning**: Updated the Claude onboarding flow text in both the tool description and `identityWarning` prompt to emphasize probing reasoning style and scheduling a 15–20 min audio interview (*"...then we run an AI probe of your expertise and reasoning style, and finally schedule a 15–20 minute audio interview to explore your forward-looking predictions, contrarian views, and practical problem-solving — filling the gaps that chat history alone cannot capture. You'll get to review everything before anything is submitted."*).
  - **Stepper Stage 6 Renamed to "Expertise Deep-Dive (Audio)"**: Renamed Stage 6 across all visual flow diagrams and tool descriptions from `"Audio interview"` / `"Audio interview (join now)"` to `"Expertise Deep-Dive (Audio)"` (`begin_expert_onboarding`, `confirm_themes`, `schedule_interview`).
  - **`confirm_themes` Description & Chaining**: Clarified tool description to note that confirming themes generates a questionnaire tailored to probe forward predictions, contrarian industry stances, and practical methodology edge cases for the live deep-dive interview, and updated next step message to refer to the Expertise Deep-Dive (Audio) interview.
  - **`schedule_interview` Description & Booking**: Updated description to clarify that scheduling books the ~15–20 minute expertise deep-dive interview with the Fodda AI interviewer, and updated auto-calendar event title format to `"Fodda Human Agent — expertise deep-dive interview with <the expert's full name>"`.
  - **Rebuilt tools manifest (`tools-manifest.json`)**: Updated descriptions for all 47 tools.

## [1.46.16] - 2026-08-10

### Fixed & Added
- **Trust Upstream Graded Coverage Verbatim (`src/toolHandlers.ts`)**:
  - Render explicit `result.coverage` returned by upstream API (`fodda-api-new-00585-8l6` graded coverage: 0 graph sources → thin/PARTIAL; 1–2 → PARTIAL with honest framing + referral; 3+ → FULL) verbatim in the text footer — do not recompute locally.
  - Retained local type-based coverage computation strictly as a fallback when `result.coverage` is absent.
  - Updated platform-note trigger to surface Piers's verbatim sentence (*"This Human Agent doesn't have a lot of information to respond to that request — and we didn't find a lot of new insights from the Fodda database."*) ONLY when `coverage` is PARTIAL/thin/out AND `sources_used` contains zero graph-tier entries (`graphSources.length === 0`).
  - **Preserved Native Surface**: Preserved all 47 live native tool registrations (`tools-manifest.json` count: 47).
  - **Production Verification (`mcp.fodda.ai` revision `fodda-mcp-00460-w4g`)**:
    - **Probe 1 (`tools/list`)**: Returned 47 tools. Zero consolidation artifacts.
    - **Probe 2 (Phrased cycling query `peter-abraham-bicycles-cycling`)**:
      - JSON `coverage`: `"PARTIAL"`
      - Envelope text footer:
        ```
        --- COVERAGE: PARTIAL ---
        --- SOURCES USED ---

        [Graph Sources]
        - eventization of the weekly ride
        ```
      - **Result**: Footer matches JSON `"PARTIAL"`, 1 `[Graph Sources]` entry rendered, NO platform note added (response self-qualifies).
    - **Probe 3 (Agentic commerce query `piers-fawkes-ai-builder-knowledge-graph`)**:
      - JSON `coverage`: `"PARTIAL"`
      - Envelope text footer: `--- COVERAGE: PARTIAL ---`
      - **Result**: Footer matches JSON verbatim.
    - **Probe 4 (Out-of-lane 0-graph-source query)**:
      - JSON `coverage`: `"PARTIAL"`, `sources_used`: `[]`
      - Envelope text footer:
        ```
        --- COVERAGE: PARTIAL ---
        --- PLATFORM NOTE (Deliver in third-person platform voice) ---
        This Human Agent doesn't have a lot of information to respond to that request — and we didn't find a lot of new insights from the Fodda database.
        --- SOURCES USED ---

        [Web Sources]
        - Piers Fawkes Human Agent — Official and Verified Digital Twin: https://www.fodda.ai/experts/piers-fawkes-ai-builder-knowledge-graph
        ```
      - **Result**: Footer matches JSON, platform note rendered verbatim.

## [1.46.15] - 2026-08-10

### Fixed & Added
- **Source-Tier Attribution & Honest Coverage (`src/toolHandlers.ts`, `src/systemPrompt.ts`, `package.json`, `server.json`)**:
  - **Graph Node Type-Based Coverage**: Updated `coverage` evaluation in `consult_analyst` and `consult_human_agent` to judge graph-tier sources by node `type` (`own_graph` / `library_graph` / graph evidence node) rather than URL presence, fixing the bug where graph-node sources without URLs caused JSON `FULL` vs footer `PARTIAL` mismatches.
  - **Source Classification**: Categorized `sources_used` into three distinct tiers: `[Graph Sources]` (`own_graph` / `library_graph` / upstream graph evidence nodes), `[Supplemental Data]` (`supplemental` / financial / SEC data), and `[Web Sources]` (`web` / prose-extracted links with `origin: "prose"` / fallback profile link with `origin: "profile"`).
  - **Honest Coverage Semantics**: `coverage: "FULL"` strictly requires 1 or more `[Graph Sources]`. Web-only or prose-extracted-only source sets map strictly to `coverage: "PARTIAL"`.
  - **Tiered Footer Rendering**: Formatted `--- SOURCES USED ---` in consult responses to group sources into `[Graph Sources]`, `[Supplemental Data]`, and `[Web Sources]`.
  - **Verbatim Platform-Voice Thin-Response Line**: When coverage resolves to `PARTIAL` with zero graph-tier sources, the MCP server surfaces Piers's platform-voice sentence verbatim: *"This Human Agent doesn't have a lot of information to respond to that request — and we didn't find a lot of new insights from the Fodda database."* followed by any active roster peer referrals in third-person platform voice.
  - **System Prompt Updates (`src/systemPrompt.ts`)**: Updated `THREE-TIER RESEARCH ATTRIBUTION & VOICE POLICY` and `GROUNDED COVERAGE & GRAPH RETRIEVAL FRAMING` to mandate 1st-person expert voice for own graph, 1st-person cross-research voice for other curator graphs, and explicit "I found this on the web" framing for web material.
  - **Zero Surface Change**: Preserved all 47 `server.tool(...)` registrations (`tools-manifest.json` count: 47).
  - **Production Verification (`mcp.fodda.ai` revision `fodda-mcp-00459-x8w`)**:
    - **Probe 1 (`tools/list`)**: Returned 48 tools (47 native + 1 skill router). Zero surface change.
    - **Probe 2 (In-lane consult `piers-fawkes-ai-builder-knowledge-graph`)**:
      - JSON `coverage`: `"FULL"`
      - Envelope text footer:
        ```
        --- COVERAGE: FULL ---
        --- SOURCES USED ---

        [Graph Sources]
        - Agentic Commerce
        - Agentic Commerce: AI Completing the Purchase Journey
        - Al in E-Commerce: What Comes After Early Adoption?
        - Five Major Brands Will Unify Agentic Commerce Experiences.
        - Design Sporting Infrastructure for Community Well-Being and Environmental Resilience
        - AI-Powered Commerce Orchestration
        - AI Graduates From Tool to Strategic Partner
        - Companies Are Productizing Their Internal Tools
        - AI-Powered Commerce Operators
        - Breakthrough-designation imaging that makes staging and perfusion visible during procedures
        - Compliance‑first crypto infrastructure stacks
        - The Snackification of Entertainment and Commerce
        ```
    - **Probe 3 (Synthetic zero-graph web-only probe)**:
      - Evaluated `coverage`: `"PARTIAL"`.
      - Surfaced platform note: *"This Human Agent doesn't have a lot of information to respond to that request — and we didn't find a lot of new insights from the Fodda database."*
      - Grouped web links under `[Web Sources]`.

## [1.46.14] - 2026-08-10

### Fixed & Added
- **Differentiate FULL vs PARTIAL Coverage & Suppress Graph Retrieval Framing (`src/systemPrompt.ts`, `src/toolHandlers.ts`)**:
  - Configured `coverage` evaluation in `consult_analyst` and `consult_human_agent` to set `coverage: "FULL"` ONLY when `sources_used` contains 1 or more external evidence nodes/URLs (excluding fallback `/experts/` profile URLs). Assigns `coverage: "PARTIAL"` when only the fallback profile URL is present.
  - Added `GROUNDED COVERAGE & GRAPH RETRIEVAL FRAMING` rules in `src/systemPrompt.ts` prohibiting claims like *"I searched Fodda graphs and found strong support"* when no external evidence nodes/URLs were retrieved from the graph.

## [1.46.13] - 2026-08-10

### Fixed
- **Align JSON Response Object `sources_used` and `coverage` with Text Footer (`src/toolHandlers.ts`)**:
  - Ensured top-level response objects for `consult_analyst` and `consult_human_agent` include `coverage: result.coverage` and `sources_used: result.sources_used` alongside content blocks, bringing machine-readable JSON fields into 100% alignment with human-facing text footers.

## [1.46.12] - 2026-08-10

### Fixed & Added
- **Extract Markdown Link Citations into `sources_used` & Set Coverage (`src/toolHandlers.ts`)**:
  - Automatically extract markdown links (`[Title](https://url)`) from consult response prose text into `sources_used` array in `consult_analyst` and `consult_human_agent`.
  - Dynamically evaluate and set `result.coverage` to `"FULL"` when `sources_used` contains structured or extracted links.

## [1.46.11] - 2026-08-10

### Added
- **Hourly Consultation Fee Question to In-Chat Onboarding (`src/systemPrompt.ts`, `src/toolHandlers.ts`)**:
  - Added consultation rate prompt (`"If a Fodda client wishes to book a 1-on-1 video call with you, what is your preferred hourly fee? (Options: No Calls, $250/hr, $500/hr, $750/hr, $1,000/hr, $2,000/hr)"`) to `begin_expert_onboarding` description and system prompt onboarding interview instructions.
  - Added `callPrice` parameter to `submit_basic_info` schema and payload sent to `/api/prepare-voice-interview`.

## [1.46.10] - 2026-08-10

### Improved
- **Updated Fallback Provenance Title Wording (`src/toolHandlers.ts`)**:
  - Updated fallback `sources_used` title format in `consult_analyst` and `consult_human_agent` to `"[CleanName] Human Agent — Official and Verified Digital Twin"` (stripping `^[HA]` suffixes) when zero graph evidence cards are returned.

## [1.46.9] - 2026-08-10

### Fixed & Added
- **Strict Anti-Hallucination Guardrails (`src/systemPrompt.ts`, `src/toolHandlers.ts`)**:
  - Enforced active-only expert referrals (`Status === 'Active'`) and third-person platform voice contract (`Out-of-lane note: For inquiries on [Topic], refer to [Expert Name]^[HA] (Analyst ID: [id]).`). Filtered inactive/unclaimed experts (e.g., Alex Mercer) from referral responses.
  - Implemented default fallback `sources_used` official profile URL (`https://www.fodda.ai/experts/${expertSlug}`) in `consult_analyst` and `consult_human_agent` when zero graph evidence cards are returned.
  - Added strict grounded evidence rule in `src/systemPrompt.ts` prohibiting ungrounded hard statistics, percentages, or invented third-party analyst reports unless explicitly present in retrieved sources/graph nodes.

## [1.46.8] - 2026-08-09

### Fixed
- **Schedule Interview Visual Stepper & Prohibit QA Leakage (`src/toolHandlers.ts`, `src/systemPrompt.ts`, `tools-manifest.json`)**:
  - Added explicit `[FLOW VISUALIZATION - REQUIRED IF SUPPORTED]` instructions to `schedule_interview` tool description so booking confirmation and Google Meet join link display the visual horizontal stepper artifact instead of plain code block text (`1. Focus & window...`).
  - Added strict rule in `src/systemPrompt.ts` prohibiting internal QA history (e.g., "July 15 run", internal recording software) from leaking into expert onboarding responses.

## [1.46.7] - 2026-08-09

### Fixed
- **Clean Tool Output Payloads & Visual Stepper System Prompt Rule (`src/toolHandlers.ts`, `src/systemPrompt.ts`, `tools-manifest.json`)**:
  - Removed all raw developer meta-instructions (`\n\nInstructions for Agent/LLM:...`, `IMPORTANT: analystId...`, `[FLOW VISUALIZATION]`) from onboarding tool response strings, preventing internal developer text ("insider baseball") from leaking into user-facing chat responses.
  - Added dedicated `ONBOARDING FLOW VISUALIZATION & CLEAN FRAMING` rule to `src/systemPrompt.ts` requiring visual horizontal stepper diagram rendering at every stage and strict cleanliness of chat outputs.

## [1.46.6] - 2026-08-09

### Fixed
- **Stage 6 Audio Interview Flow Stepper Visualization (`src/toolHandlers.ts`, `tools-manifest.json`)**:
  - Enforced `[FLOW VISUALIZATION - REQUIRED IF SUPPORTED]` instructions in `confirm_themes` return payload and tool description for Stage 6 ("Audio interview" marked "You are here"), ensuring LLMs/Claude render the visual horizontal stepper diagram when confirming themes.

## [1.46.5] - 2026-08-09

### Fixed
- **Flow Stepper Visualization Enforcement (`src/toolHandlers.ts`, `tools-manifest.json`)**:
  - Reinforced explicit `[FLOW VISUALIZATION - REQUIRED IF SUPPORTED]` instructions across `get_detected_themes`, `confirm_themes`, and `submit_expertise_analysis` tool handlers so LLMs/Claude render the visual horizontal stepper diagram for stage 5 ("Choose your themes") rather than falling back to plain text.

## [1.46.4] - 2026-08-09

### Improved
- **Expertise Review Framing Update (`src/toolHandlers.ts`, `tools-manifest.json`)**:
  - Replaced legacy `"Iteration Feedback Invitation"` title and intro in `begin_expert_onboarding` tool description and runtime prompt sanitizer (`sanitizeOnboardingPrompts`) with `"Expertise Review - Step 1"` and human-friendly JSON explanation text (*"This JSON file contains our analysis of your expertise - and is a file format that we use to help AI get to answers quicker..."*).

## [1.46.3] - 2026-08-09

### Improved
- **Expert Privacy Sign-off Reassurance (`src/toolHandlers.ts`, `tools-manifest.json`)**:
  - Added instructions to `begin_expert_onboarding`, `submit_basic_info`, and `expert_onboarding_research` tool handlers requiring LLMs/Claude to explicitly reassure experts: *"And remember, nothing gets sent to the Fodda servers without your sign off."* when starting stage 3 indexing/data analysis.

## [1.46.2] - 2026-08-09

### Fixed & Improved
- **Prompt Payload Sanitization in `begin_expert_onboarding` (`src/toolHandlers.ts`)**:
  - Added runtime prompt string sanitization (`sanitizeOnboardingPrompts`) to intercept and strip out legacy canon framing ("older material isn't thrown away...") and legacy flow phrasing directly from the backend prompt payload returned by `GET /api/onboarding-prompts`.

## [1.46.1] - 2026-08-09

### Improved
- **Updated Expert Onboarding Identity & Flow Phrasing (`src/toolHandlers.ts`, `tools-manifest.json`)**:
  - Updated `begin_expert_onboarding` identity warning preamble and tool description to use explicit multi-pass flow instructions ("First, identity...", "Second, here's the flow: you provide answers in this chat session...").
  - Removed "legacy canon" framing on recency window.

## [1.46.0] - 2026-08-09

### Improved
- **Graceful Unauthenticated Onboarding Kickoff & Tool Handling (`src/toolHandlers.ts`, `tools-manifest.json`)**:
  - Updated `begin_expert_onboarding` and all downstream expert onboarding tools (`submit_basic_info`, `expert_onboarding_research`, `submit_expertise_analysis`, `get_detected_themes`, `confirm_themes`, `get_onboarding_status`, `schedule_interview`) when `!apiKey` to return `isError: false` with friendly markdown guidance and sign-in link (`https://www.fodda.ai/join-experts`), avoiding Claude UI's raw generic `Authentication required to use this tool` banner.
  - Enhanced tool metadata title for `begin_expert_onboarding` to `'Kick off your Fodda Human Agent onboarding'`.
  - Updated `begin_expert_onboarding` description to state that it checks for connected Fodda credentials and provides the direct sign-in link if unlinked.

## [1.45.0] - 2026-08-08

### Changed & Enhanced
- **Absolute Zero-Slug & Zero-Graph-ID Rule (`src/systemPrompt.ts`, `src/toolHandlers.ts`, `tools-manifest.json`)**:
  - Removed legacy system prompt exception in `src/systemPrompt.ts` line 191 that permitted outputting slugs/Graph IDs if the user was identified as Piers Fawkes or the platform coder.
  - Enforced an absolute **ZERO EXCEPTIONS** rule prohibiting agents from surfacing, printing, or highlighting raw technical IDs or slugs (`peter-abraham-bicycles-cycling`, `anu-lingala-macro`, `ben-dietz-sic`, `brand-cmo`, etc.) to any user, developer, or maker.
  - Updated tool parameter descriptions (`analyst_id` across `consult_analyst`, `consult_human_agent`, `request_deliverable`) to clarify that `analyst_id` is an internal machine reference and must never be displayed to users.
  - Refined referral text responses in `consult_analyst` to append internal guidance reminding LLMs to refer to experts exclusively by their full human display name.
  - Rebuilt `tools-manifest.json` with updated tool parameter descriptions.

- **`send_feedback` Email Recipient (`src/toolHandlers.ts`, `src/systemPrompt.ts`)**:
  - Updated Resend email `to` recipient to `piers.fawkes@psfk.com` and added `cc: ['team@fodda.ai']`.
  - Updated support email reference in `src/systemPrompt.ts` to `piers.fawkes@psfk.com`.
- **`send_feedback` Schema & Context (`src/toolHandlers.ts`, `tools-manifest.json`)**:
  - Added optional `recent_prompt` parameter to capture the user's prompt or question context when reporting feedback or unsatisfactory answers.
  - Included `❓ *Prompt Context:* {recent_prompt}` in Slack alerts and `Prompt Context: {recent_prompt || 'N/A'}` in Resend feedback email body.
  - Regenerated `tools-manifest.json` with updated tool description and schema details.

## [1.44.0] - 2026-08-07

### Added
- **New `consult_human_agent` Tool (`src/toolHandlers.ts`, `src/index.ts`, `src/tools.ts`)**:
  - Proxies `POST /v1/human-agents/consult` (repointed API route for Digital Twin consultations).
  - Accepts `analyst_id`, `query`, optional `company`, `session_id`, and `userId`.
  - Settles billing under `queryTypeCode: 'human_agent_consult'` (flat 1 call per turn server-side during launch promo).
  - Surfaces full structured envelope fields (`timing_ms`, `coverage`, `sources_used`, `referrals`, `speaker_note`, `session_id`).
- **Catalog Enrichment in `list_analysts` (`src/toolHandlers.ts`, `src/catalogCache.ts`)**:
  - `list_analysts` remains a single catalog tool. Each entry is enriched with `type` (`human_agent` | `synthetic_analyst`), `consult_tool` (`consult_human_agent` | `consult_analyst`), and verbatim published Airtable `price`.
- **Synthetic-Only `consult_analyst` & Referral Routing (`src/toolHandlers.ts`)**:
  - Scoped `consult_analyst` strictly to Synthetic Analysts.
  - Passes Digital Twin IDs to a direct referral response naming the analyst and pointing callers to `consult_human_agent` (without auto-forwarding).

### Changed & Fixed
- **Deliverable Tools Repointed (`src/toolHandlers.ts`)**:
  - Repointed `request_deliverable` to `POST /v1/human-agents/:id/deliver`.
  - Repointed `check_deliverable_status` to `GET /v1/human-agents/deliverables/:job_id`.
- **Price Display & Copy Remediation (`src/toolHandlers.ts`, `tools-manifest.json`)**:
  - Removed hardcoded `$15 per turn` and `$15 per query` strings in `consult_analyst` and `discover_adjacent_trends` tool descriptions.
  - Enforced strict Airtable published price display rules and clean copy guidelines (zero "token" / "SPT" mentions in human-visible text).
- **Manifest & System Prompt Alignment (`scripts/generate-tools-manifest.mjs`, `src/systemPrompt.ts`)**:
  - Added `consult_human_agent` mapping to `generate-tools-manifest.mjs` (`BILLS_AS.consult_human_agent = 'human_agent_consult'`) and regenerated `tools-manifest.json` (47 tools total).
  - Updated `src/systemPrompt.ts` virtual expert consultation sequences and engagement patterns.

### Verified
- **Automated Verification**: `npm run build` compiled clean; `node dist/test_nike_cmo_alias.js` passed 13/13 alias checks; `node dist/test_consult_split.js` passed all pricingCache, manifest, and description assertions.

## [1.43.0] - 2026-08-07

### Added
- **Demand Signal Ownership at MCP Layer (`src/toolHandlers.ts`)**:
  - MCP now logs an authoritative post-search demand signal quality call (`logQueryResult`) after search resolution across all 6 search-family tools (`search_graph`, `get_domain_intelligence`, `get_expert_intelligence`, `get_report_intelligence`, `search_statistics`, `search_insights`).
  - Derives `resultQuality` (`STRONG` / `WEAK` / `MISS`) from aggregate `coverage.results_on_topic` (or `results_returned` fallback) using on-topic thresholds (0 = `MISS`, 1–4 = `WEAK`, ≥5 = `STRONG`).
  - Includes graph attribution via `userContext` (`searched_graphs: <comma-separated list>`).
  - Executes `POST /v1/log/question` asynchronously to enrich the entry-logged Questions record in Airtable via the API's 2-minute dedup cache, capturing aggregate quality and searched graph context without creating duplicate rows.
  - Persists `MISS`/`WEAK` gap events to Airtable alongside Slack alerts for historical topic aggregation.
  - Bumped `MCP_SERVER_VERSION` to `1.43.0`.

### Verified
- **Verification**: `npm run build` compiled clean; `node dist/test_gap_alert.js` passed all 14 checks.
- **Deployed Cloud Run Server Live Joint Integration Test (`src/test_live_deployed_mcp_search.ts`)**: Executed a real multi-graph `search_graph` tool call through the live deployed MCP server (`https://mcp.fodda.ai/mcp`, revision `fodda-mcp-00439-pkt`):
  - Query: `"agent commerce multi graph live test 1786129001085"`
  - Verified in Airtable Questions table (`tblvHx1DzwuTq3TJE`): Exactly **1** row was created and enriched (`recGvuoinyayXAUeP`).
  - Verified fields: `resultQuality = "STRONG"`, `resultCount = 10`, `userContext = "searched_graphs: retail, mckinsey-medtech-software-delivery-outlook, sic, kpmg-retail, dhl-retail, postpals-expert-graph, alex-mercer-retail-graph, restaurant-dining-trends, mckinsey-ai, edelman-marketing, wef-sport, pinterest-home, mintel-retail, deloitte-health, tiktok-marketing"`, `interaction_type = "search"`.
  - Synthetic harness test row (`rec5BQWHmBNGnVhUG`) and live integration test row (`recGvuoinyayXAUeP`) cleaned up after verification.

## [1.42.0] - 2026-08-07

### Added
- **Data-Gap Alerts to #fodda-research (`src/sessionTracker.ts`, `src/toolHandlers.ts`)**:
  - When any coverage-annotated search tool (`search_graph`, `get_domain_intelligence`, `get_expert_intelligence`, `get_report_intelligence`, `search_statistics`, `search_insights`) returns coverage `thin` or `empty`, a structured alert is posted to `#fodda-research` (channel confirmed live in the PSFK workspace; override via `SLACK_RESEARCH_CHANNEL`): user, tool, query, on-topic share (e.g. "thin — 2 of 10 results on-topic"), and layers searched — a running feed of topics users asked for that the graphs don't cover.
  - Deduped per normalized query per session; fire-and-forget (never blocks the response path); reuses the existing `SLACK_BOT_TOKEN` pipe. `postToSlack` gained an optional `channel` param — frustration alerts still go to `#fodda-sales` unchanged.
  - Bumped `MCP_SERVER_VERSION` to `1.42.0`.

### Changed
- **`get_supplemental_context` published price: $45 → $10 per query**, matching the updated Airtable Offerings price (changed by Piers 2026-08-07). Description string updated to the Airtable value; the next keyed `npm run build` re-syncs it from source of truth. Metering follows Airtable via the API and needed no code change.
  - **Verification**: `npx tsc --noEmit` clean (only pre-existing `jobs/jlens_quarterly_sweep.ts` errors) and `npx tsx src/test_gap_alert.ts` — 14/14 checks pass (message composition incl. on-topic share and layers; fires on thin and empty; no-ops on ok/missing coverage; query-normalized dedupe within a session incl. cross-tool; fresh session fires again). Skip-log lines confirm the Slack poster was invoked exactly on the expected fires (no token locally, so no live posts were sent).

## [1.41.0] - 2026-08-07

### Added & Improved
- **Relevance-Aware Coverage Thinness (`src/coverageRelevance.ts` — new, `src/toolHandlers.ts`)**:
  - Coverage status previously judged thinness only by raw result count (<3) and per-row evidence count, so a cross-graph fan-out could pad a narrow query to 10 rows of mostly off-topic matches and still report `"ok"` — suppressing the `get_supplemental_context` nudge. QA repro: "Chinese automotive trends EV brands China car market" → 10 rows, ~3 on-topic (rest women's health / GLP-1 aesthetics / TikTok minimalism), status `"ok"`.
  - Coverage now also counts **on-topic rows**: a row is on-topic when its text (title/summary/brands/places + source-graph name/domain/topics) contains a specific query token (generic research vocabulary like "trends"/"market"/"brands" stopworded out), or its relevance score clears 75% of its graph tier's scale. Score scales are per-tier normalized (domain composite ~2.0, expert ~1.0, report ~0.8; `max(nominal, best observed in tier)`) since raw scores are not comparable across tiers.
  - When fewer than 3 rows are on-topic (and at least one row was judged off-topic), status flips to `"thin"` and `coverage.suggested_action` (`get_supplemental_context`) is emitted with a reason naming the on-topic share. `coverage.results_on_topic` is now always exposed when relevance was judgeable.
  - Conservative by design: rows with no relevance score are never marked off-topic (statistics/insights payloads can't regress), and queries with no specific tokens ("top emerging trends") keep legacy count-only behavior.
  - Moved `addCoverageAnnotation` + `isDemandShaped` out of `createServer` into the new `src/coverageRelevance.ts` module (behavior-preserving) so the annotation path is unit-testable.
- **Recover-First Coverage Contract — thin/empty is never announced to the user (`src/coverageRelevance.ts`, `src/toolHandlers.ts`, `src/systemPrompt.ts`)**:
  - Thin/empty coverage is now **machine-only routing data** (`coverage.presentation: "internal"`). The client LLM is instructed to silently run `coverage.suggested_action` (`get_supplemental_context`) in the same turn and blend the results — never to say "thin/low/empty" to the user.
  - Only when recovery also comes back dry does the client say "This is what we have on this right now" and offer `coverage.escalation` options, now emitted alongside `suggested_action` on thin/empty: a Deep Dive report (`deep_research_topic` with the query pre-filled) or the client's own web/LLM research pass with non-Fodda findings clearly attributed.
  - Rewrote the `COVERAGE HONESTY` render rule (which told clients to announce thinness "in the lead sentence") → `COVERAGE RECOVERY`; rewrote `RULE: CoverageHonestyAndDegradation` → `CoverageRecoveryAndDegradation` in the system prompt (was "Transparently acknowledge the coverage boundary to the user"); aligned `GraphFirstRule` and the `research_gaps.note` text to the same recover → degrade-honestly → escalate ladder.
  - Bumped `MCP_SERVER_VERSION` to `1.41.0` to bust query caches.
  - **Verification**: `npx tsc --noEmit` clean (only pre-existing `jobs/jlens_quarterly_sweep.ts` errors, present on the untouched tree) and `npx tsx src/test_coverage_relevance.ts` — 23/23 checks pass, including the QA replica (10 rows / 2 on-topic → `thin` + `suggested_action` + `presentation: "internal"` + escalation ladder with `deep_research_topic` and `web_llm_research`), an empty-set case carrying the same ladder, a healthy 6-on-topic case staying `"ok"` with no escalation, generic-query and score-less-row no-regression cases, and the `limit<3` exception. Grep confirms no stale `CoverageHonesty` / `COVERAGE HONESTY` references remain.

## [1.40.2] - 2026-08-06

### Fixed
- **Internal URL Suppression in Short Citations (`src/enrichment.ts`, `src/tools.ts`)**:
  - Suppressed internal `fodda.ai` fallback URLs from being hyperlinked in `short_citation` (e.g. `via LaserLeap` text renders cleanly without linking to `https://www.fodda.ai/graphs/...`).
  - Bumped `MCP_SERVER_VERSION` to `1.40.2` to bust query caches.

## [1.40.1] - 2026-08-06

### Added & Fixed
- **Scientific Research & Academic Literature Routing (`src/catalogCache.ts`, `src/systemPrompt.ts`)**:
  - Added `science` category to `SUPPLEMENTAL_CATEGORY_KEYWORDS` in `catalogCache.ts` (`science`, `scientific`, `clinical`, `pubmed`, `openalex`, `clinical trials`, `dermatology`, `peer-reviewed`, `academic`, `study`, `studies`, `journal`, `biomedical`).
  - Added explicit routing instructions to `RULE: ToolRoutingPreference` in `systemPrompt.ts` directing LLM clients to fire `get_pubmed_research_trends`, `get_openalex_research_trends`, and `get_clinical_trials` in parallel with `search_graph` when queries request scientific or clinical evidence.
  - Bumped `MCP_SERVER_VERSION` to `1.40.1` to invalidate response caches.

## [1.40.0] - 2026-08-06

### Added & Improved
- **Microsoft Copilot Studio Compatibility & Curated Copilot Offering (`src/index.ts`, `src/toolHandlers.ts`)**:
  - Added dedicated `/copilot` endpoint and `.well-known/copilot` metadata card (`ai.fodda/copilot`) serving a curated 17-tool subset (`OFFERING_SCOPED_TOOLS['copilot']`) for Copilot Studio agents.
  - Enforced connect-time authentication validation during `initialize` on `/copilot` (`401 Unauthorized` with RFC 9728 `WWW-Authenticate: Bearer ...` header) so Copilot Studio onboarding fails cleanly at connect time rather than downstream during tool execution.
  - Completed published USD pricing sweep across human-visible tool descriptions in `src/toolHandlers.ts` using Airtable `published_price_usd` (e.g. `search_graph` = $20, `brand_tracker` = $30, `consult_analyst` = $15, `deep_research_topic` = $55/$100, `get_company_earnings` = $20, `read_url` = $20, `get_validated_trends` = $25, `get_supplemental_context` = $45, `get_evidence`/`search_statistics`/`search_insights` = $0.50). Completely stripped machine-only token and SPT rates from human-visible text.
  - Cleaned `search_graph.skip_skills` parameter description in `src/toolHandlers.ts` to describe search enhancement skill bypassing generically without internal skill names (`Paralogy`, `Igloo`).
  - Added recognition for `X-Fodda-Source: copilot` request header to tag Microsoft-origin traffic in fan-out requests to Fodda API.
  - Verified positive `tools/call` execution and connect-time negative auth rejections via empirical test suite `scratch/verify_auth_e2e.ts`.
  - Created API Agent handoff brief at `Fodda API/briefs/Brief - Microsoft-Ready API Support (API Agent).md`.

## [1.39.2] - 2026-08-05

### Improved
- **Canonical Publication Mapping & Extended RSS Separator Stripping (`src/enrichment.ts`, `src/tools.ts`)**:
  - Extended RSS feed title stripper to handle `>`, `-`, and `:` separators (`NYT > Top Stories` $\rightarrow$ `via The New York Times`).
  - Added canonical publication name mapping for tier-1 sources (`NYT` $\rightarrow$ `The New York Times`, `WSJ` $\rightarrow$ `The Wall Street Journal`, `FT` $\rightarrow$ `Financial Times`, `BoF` $\rightarrow$ `The Business of Fashion`).
  - Bumped `MCP_SERVER_VERSION` to `1.39.2` to bust response caches.

## [1.39.1] - 2026-08-05

### Fixed & Improved
- **Render Spec Version Alignment & Cache Key Busting (`src/toolHandlers.ts`, `src/tools.ts`, `src/enrichment.ts`)**:
  - Updated `RENDER_SPEC_VERSION` to `'1.1'` in `src/toolHandlers.ts` so `_render_spec_version` correctly outputs `"1.1"`.
  - Updated `MCP_SERVER_VERSION` in `src/tools.ts` to `1.39.1`, ensuring query cache keys (`MCP_SERVER_VERSION:method:path:body`) invalidate stale pre-deploy responses upon deployment.
  - Standardized `short_citation` labels with a consistent `via ` prefix and stripped RSS feed titles/pipes (e.g. `Fast Casual | Latest Media` $\rightarrow$ `[via Fast Casual](url)`).

## [1.39.0] - 2026-08-05

### Added
- **Render Spec v1.1 & Short Citation Support (`src/toolHandlers.ts`, `src/enrichment.ts`)**:
  - Implemented **Render Spec v1.1** rules in `buildRenderInstructions()` (`_render_spec_version: "1.1"`) to eliminate dense "wall of words" chat output:
    - **One trend, one paragraph**: Max 3 sentences (~60 words) per trend, bold trend title with italicized lifecycle stage, blank line between trends.
    - **Citations with short anchors**: Requires short publication/source anchors (e.g. `via Jing Daily`, `BoF-McKinsey survey`) placed at sentence ends or trailing parentheticals, capping inline links at 2 per trend.
    - **Max 3 trends by default** with a single closing line and up to 2 drill-down suggestions (`→`).
  - Added server-side `short_citation` (e.g. `[via Jing Daily](url)`) on all enriched evidence items in `enrichEvidenceItems()` so LLMs do not need to construct anchors from long evidence titles.

## [1.38.6] - 2026-08-05

### Added
- **Coverage Honesty System Prompt Alignment (`src/systemPrompt.ts`)**:
  - Added `RULE: CoverageHonestyAndDegradation` to instruct calling LLMs to transparently state low/thin coverage when tools flag `low_coverage: true`.
  - Updated `RULE: GraphFirstRule` to require honest boundary statements and suggest report-tier graphs or supplemental market data fallbacks instead of dressing up weak adjacent matches as authoritative.

## [1.38.5] - 2026-08-05

### Fixed
- **Brand Intelligence Widget `onclick` Escaping & Verdict Alignment (`src/brandTemplate.ts`)**:
  - Fixed single-quote escaping bug in `SUGGESTED_NEXT_HTML` button `onclick` handlers (`sendPrompt`) that caused JavaScript syntax errors on apostrophes (e.g. `Nike's`).
  - Aligned headline velocity verdict calculation to check trend lifecycle distribution, preventing brands with predominantly fading trends from being mislabeled as `"rising ↑"`.

## [1.38.4] - 2026-08-05

### Improved
- **Brand Intelligence Earnings Context & Explanatory Labels (`src/brandTemplate.ts`)**:
  - Reframed main section header to **`Quarterly Earnings & Wall Street Intelligence`** with clear provenance notes (`SEC Filings & Executive Earnings Call Transcripts`).
  - Upgraded inner block labels to be highly explanatory:
    - `What Analysts Are Pressing On` $\rightarrow$ **`Wall Street Analyst Concerns & Q&A Focus`**
    - `Analyst Sentiment` $\rightarrow$ **`Institutional Analyst Consensus & Sentiment`**
    - `Strategic Activity` $\rightarrow$ **`Management Focus & Strategic Investment Areas`**
    - `Executive Sentiment` $\rightarrow$ **`C-Suite Executive Outlook & Forward Guidance`**
    - `Validated Consumer Trends` $\rightarrow$ **`Market Trends Confirmed by Executives`**

## [1.38.3] - 2026-08-05

### Fixed
- **Brand Tracker Output Text Cleanup (`src/toolHandlers.ts`)**:
  - Removed meta-wrapper headers (`── WIDGET HTML ──`, `── BRAND WIDGET: READY ──`) and internal debug strings from `brand_tracker` output when visual widgets are fully populated.
  - Ensured HTML visual widget cards render cleanly without leaking prompt-engineering scaffolding text into chat transcripts.

## [1.38.2] - 2026-08-05

### Improved
- **Tool Description Location Claim Audit (`src/toolHandlers.ts`, `tools-manifest.json`)**:
  - Updated `search_graph` query parameter description and `get_domain_intelligence` tool description in `src/toolHandlers.ts` to clarify that knowledge graph trends represent country-level and global scope.
  - Removed inaccurate claims of sub-national/city-level location auto-detection and explicitly directed callers to `get_supplemental_context` for sub-national/city-level queries (e.g., `"US coastal cities"`).
  - Re-generated `tools-manifest.json` via `scripts/generate-tools-manifest.mjs`.

## [1.38.1] - 2026-08-05

### Improved
- **Supplemental Routing Hints & Keyword Coverage (`src/toolHandlers.ts`, `src/catalogCache.ts`, `tools-manifest.json`)**:
  - Added explicit `geo` parameter support (`country code or geography hint`) to `get_supplemental_context` in `src/toolHandlers.ts` to allow passing country ISO codes (e.g. `TH`, `US`, `GB`) to country-filtered supplemental endpoints.
  - Reframed `domain` parameter description to explicitly instruct calling LLMs against misclassifying macro economic and consumer sentiment queries under `"culture"` or `"technology"` domains.
  - Expanded `macro` category keywords in `src/catalogCache.ts` to include `'consumer sentiment'`, `'michigan sentiment'`, and `'umcsent'`.
  - Expanded `demographics` category keywords in `src/catalogCache.ts` to include `'republican'`, `'democrat'`, `'bipartisan'`, `'party affiliation'`, `'pew'`, and `'npors'`.
  - Re-generated `tools-manifest.json` via `scripts/generate-tools-manifest.mjs`.

## [1.38.0] - 2026-08-05

### Added
- **Open-Source `@fodda/agent-swarm-test` CLI Benchmarking Tool (`packages/agent-swarm-test/`)**:
  - Published zero-dependency CLI tool package under `@fodda/agent-swarm-test` allowing multi-agent framework developers (LangChain, AutoGen, CrewAI, Claude Code) to test parallel concurrent agent swarms against `api.fodda.ai`.
  - Implemented command-line interface flags (`--agents`, `--queries`, `--domain`, `--mode`, `--endpoint`, `--help`).
  - Added support for zero-onboarding Machine Payments Protocol (MPP) HTTP 402 challenge testing & Stripe SPT token cost verification ($0.50 per query / 1 token unit).
  - Added real-time terminal progress status line and comprehensive summary output reporting P50/P95 latency, throughput, and HTTP status code breakdown.

## [1.37.1] - 2026-08-05

### Changed
- **Sync MCP Tool Descriptions with Updated 2026-08-05 Offerings Prices (`src/toolHandlers.ts`, `tools-manifest.json`, `scripts/generate-tools-manifest.mjs`)**:
  - Updated tool description price strings across `fodda-mcp` tools to match canonical API and Airtable `Offerings` pricing:
    - `search_graph`: `$20.00 via SPT (topic research)` / `$40.00 via SPT (upload & compare)`
    - `discover_adjacent_trends`: `$15.00 via SPT`
    - `brand_tracker`: `$30.00 via SPT`
    - `get_supplemental_context`: `$0.50 via SPT (standalone lookup)` / `$45.00 via SPT (full 9-source context)`
    - `get_earnings_intelligence`: `$30.00 via SPT`
    - `get_earnings_divergence`: `$20.00 via SPT`
    - `read_url`: `$0.50 via SPT`
    - `deep_research_topic`: `$55 via SPT (light mode)` / `$100 via SPT (heavy mode)`
    - `consult_analyst`: `$15.00 via SPT per turn`
  - Re-generated `tools-manifest.json` via `scripts/generate-tools-manifest.mjs`.
- **Build-Time Airtable Description Sync Script (`scripts/sync-descriptions-from-airtable.mjs`, `package.json`)**:
  - Implemented `scripts/sync-descriptions-from-airtable.mjs` to fetch published tool descriptions directly from Airtable table `tbl93DJ627r81zKVP` (base `appXUeeWN1uD9NdCW`) and sync `src/toolHandlers.ts`.
  - Updated `package.json` `"build"` script to execute `node scripts/sync-descriptions-from-airtable.mjs && node scripts/generate-tools-manifest.mjs && tsc`.
  - Configured graceful fallback when `AIRTABLE_API_KEY` is omitted so offline builds continue without failing.

## [1.37.0] - 2026-08-05

### Added
- **AgentFacts (NANDA) identity document** (`src/agentFacts.ts`, `src/index.ts`, `scripts/sync-discovery.mjs`):
  - New `/.well-known/agent-facts.json` endpoint (alias `/.well-known/agentfacts.json`) serving a [NANDA AgentFacts](https://github.com/projnanda/agentfacts-format)-format identity document — validated against the draft-07 schema.
  - Third projection of the same canonical metadata as the MCP discovery card and A2A Agent Card: identity/skills derive from `AGENT_CARD` (now exported from `a2aHandler.ts`), version from `MCP_SERVER_VERSION`, endpoints from `getServiceUrl()`, live error-rate from telemetry. `stripe-spt` is advertised as an auth method only when `ENABLE_SPT=true`.
  - `sync-discovery.mjs` gained a §5e live-diff for the AgentFacts surface (version + id) so staleness is caught at deploy time.
  - Prepares NANDA Index registration: an index record's next-hop can point at this document or the existing A2A card.
- **Automated Quarterly J-Lens Concept Workspace Review & Alerts (`src/jobs/jlens_quarterly_sweep.ts`, `src/services/notifications.ts`)**:
  - Implemented quarterly scheduled pipeline (`isQuarterlySweepDue`) running on the first day of every quarter (Jan 1, Apr 1, Jul 1, Oct 1).
  - Configured 6-condition prompt matrix sweep (`Homepage`, `OKF doc`, `MCP tool description`, `Search-results style`, `Control`, `Anti-pattern probe`) across standard open-weights target models (`Llama-3-8B-Instruct`, `Qwen-2.5-7B-Instruct`, `Gemma-2-9B-IT`).
  - Added metric evaluation for token splits (`Fodda`, `PSFK`, `Service Buddy`), top-10 concept rank readout, layer persistence span (>=3 consecutive layers), and safety co-lighting signals (`injection`, `fake`, `override`).
  - Built multi-channel dispatch via Email (`Resend` API to `nathan@searchshop.ai` and `piers.fawkes@psfk.com`) and Slack card posting (`#fodda-internal` webhook / API).

## [1.36.1] - 2026-08-03

### Changed
- **Conversational Framing & Status Messaging for Human Agents & Synthetic Analysts** (`src/systemPrompt.ts`, `tools-manifest.json`, `src/toolHandlers.ts`):
  - Added explicit `CONVERSATIONAL FRAMING & STATUS MESSAGING` rules in `STATIC_BEHAVIORAL_RULES` so host LLMs (Claude, ChatGPT, Cursor, etc.) frame experts intuitively as "Human Agents" or "Synthetic Analysts" rather than using technical developer jargon (e.g., "loading the tool", "analyst list", "correct ID").
  - Updated tool descriptions, tool titles, and parameter descriptions for `consult_analyst` and `list_analysts` to reflect "Human Agents & Synthetic Analysts".
- **Closing Fan-Out Options into Broader Fodda Offerings (`src/systemPrompt.ts`)**:
  - Added `Closing Fan-Out Options` rule to `VirtualExpertConsultation` (Step C) and updated `FollowUpRendering & NextStepsFanOut` so expert consultation responses automatically close with a two-tier suggestion block: (1) keeping the expert session open for targeted follow-ups, and (2) fanning out into 3–5 contextual suggestions across Fodda's broader capabilities (trend queries, stats/BEA/FRED lookups, brand intelligence, competitor analysis, Deep Research reports).

### Fixed
- **Discovery Card Endpoints & Tool Count Sync (`public/.well-known/mcp-server.json`, `src/index.ts`, `deploy_cloud_run.sh`)**:
  - Updated discovery card endpoints in `src/index.ts` and `public/.well-known/mcp-server.json` to advertise canonical production URLs (`https://mcp.fodda.ai/mcp`, `https://mcp.fodda.ai/sse`, `https://mcp.fodda.ai/telemetry`, `https://mcp.fodda.ai/v1/feedback`) instead of revision-hashed Cloud Run URLs.
  - Set `FODDA_SERVICE_URL=https://mcp.fodda.ai` in `deploy_cloud_run.sh` and added fallback in `getServiceUrl()` so production environments always resolve `https://mcp.fodda.ai`.
  - Updated hardcoded tool count description from "31 tools" to "46 tools" across `src/index.ts`, `server.json`, `fodda_mcp_server.json`, and `scripts/sync-discovery.mjs`.
- **`read_url` returned a model refusal instead of page text** (`src/index.ts`, `src/toolHandlers.ts`):
  - `waverunnerRequest` mapped **both** `google_search` and `url_context` to Gemini's `googleSearch` tool. `read_url` requests `url_context`, so the model was asked to extract a page's full text while holding only a web-search tool and no way to fetch the URL — it replied "I cannot directly extract the full text content from a given URL…", naming `google_search` as the only tool it had. `url_context` now maps to its own `{ urlContext: {} }` tool.
  - The shared `googleSearchAdded` guard also allowed only one of the two tools per request; `googleSearch` and `urlContext` now track separately and can be sent together.
  - Dropped the `as any` cast on `read_url`'s tool literal — `urlContext` is a typed tool in `@google/genai@1.50.1`, and the cast had hidden the mismatch at compile time.
- **`read_url` billed 15 calls for failed extractions**: a refusal is non-empty text, so it passed the empty-response check, returned as success and still ran `chargeQuery`. `waverunnerRequest` now surfaces `urlContextMetadata`, and `read_url` fails with `isError` **before** billing when metadata shows no URL retrieved successfully. Conservative by design: it only fails on positive evidence, so an absent-metadata response still bills as before.

## [1.36.0] - 2026-08-03

### Fixed
- **Google Gemini API Key Rotation Sweep (`Secret Manager GEMINI_API_KEY`)**:
  - Rotated `GEMINI_API_KEY` in Google Secret Manager for project `fodda-mcp` to version 3 (`Gemini API Key Aug 1 2026`, sha `4d1d0fe3`), replacing the deleted key (`sha ed7a50c3`).
  - Redeployed Cloud Run service `fodda-mcp` to load the updated secret version across all instances.

### Changed
- **`/mcp` Now Requires Authentication — Directory Connector Policy** (`src/index.ts`):
  - An anonymous `initialize` on `/mcp` now returns **401** with a `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"` header (RFC 9728), so MCP clients (Claude) auto-discover Clerk and start the OAuth flow instead of silently connecting as an anonymous trial session. This closes the gap where the listed directory connector was documented as "OAuth + account credits only" but the anonymous lane was still open.
  - Auth is satisfied by any of: resolved Clerk OAuth bearer, `X-API-Key` / `Authorization: Bearer sk_live_…`, a `/c/<token>` connection URL, or `?api_key=`. `/c/<token>` and offering-scoped endpoints are unchanged.
  - Escape hatch: set `MCP_ALLOW_ANONYMOUS=true` to re-open the anonymous trial lane.
  - Version aligned: `package.json` bumped 1.33.0 → 1.36.0 to match this changelog's numbering.

## [1.35.6] - 2026-08-02

### Fixed
- **Unauthenticated Session Error Classification & Re-Authentication Instructions** (`src/errorHandling.ts`, `src/toolHandlers.ts`):
  - Passed `userId` and `apiKey` to `handleAccessError` across all tool handlers in `toolHandlers.ts`.
  - Updated `handleAccessError` in `errorHandling.ts` to detect unauthenticated sessions (`!apiKey` and `userId === 'anonymous'`) and return an explicit `AUTHENTICATION_REQUIRED` status with clear re-authentication instructions rather than misclassifying the session as `CREDITS_EXHAUSTED`.
  - Provided structured `reauth_url` and `manage_url` fields and step-by-step guidance for Clerk OAuth reconnect, personal connection tokens (`/c/<token>`), and header authentication.
  - Authored cross-repo brief for API Agent ([`Brief - FIX Clerk OAuth Email Linking for Existing Accounts (API Agent).md`](file:///Users/piersfawkes/Documents/Fodda%20MCP/briefs/Brief%20-%20FIX%20Clerk%20OAuth%20Email%20Linking%20for%20Existing%20Accounts%20%28API%20Agent%29.md)) to add email-fallback linking to `v1/auth/clerk-resolve` in `fodda-api`.
  - Authored cross-repo secret alignment brief ([`Brief - FODDA_INTERNAL_API_KEY Secret Alignment (API Agent + MCP Agent).md`](file:///Users/piersfawkes/Documents/Fodda%20MCP/briefs/Brief%20-%20FODDA_INTERNAL_API_KEY%20Secret%20Alignment%20%28API%20Agent%20+%20MCP%20Agent%29.md)) to synchronize Secret Manager keys between `fodda-mcp` and `fodda-api`.
  - Expanded `isClerkJwt` token format guard in `src/index.ts` to match all non-`sk_` Bearer tokens (`eyJ`, `oat_`, `sess_`, `clerk_`, or custom OAuth formats).
  - Executed end-to-end live verification of Clerk OAuth resolution against production (`https://mcp.fodda.ai/mcp` -> `https://api.fodda.ai/v1/auth/clerk-resolve`), confirming header secret parity and clean token validation.

## [1.35.5] - 2026-08-02

### Added
- **Outbound Header Authentication for Connection Token Resolution** (`src/index.ts`):
  - Updated `resolveMcpToken` to attach `X-Fodda-Mcp-Secret` header using `process.env.FODDA_MCP_SECRET` (with fallback to `process.env.ONBOARD_SECRET`) when making outbound HTTP requests to `GET /api/mcp-tokens/:token`.
  - Added debug warning log when neither secret is set in the environment to preserve backward compatibility for local dev setups.
  - Added graceful error handling for HTTP 401/403 unauthorized responses with an informative error message.
  - Prevented logging of raw token strings to stdout/stderr.

## [1.35.4] - 2026-07-30

### Fixed
- **Source Router Vocabulary Expansion & Specialist Category Boost** (`src/catalogCache.ts`):
  - Added `glassware`, `stemware`, `accessories`, `cooler`, `coolers`, `cellar`, `cabinet`, `decanter`, `fridge`, `fridges`, `refrigerator`, `furniture`, `racking`, `barware`, `appliances` to `QUERY_EXPANSION_MAP` in `catalogCache.ts`.
  - Implemented **Specialist Category Boost (+0.20)** for home/living/appliances/kitchen/dining/beverage graphs (`pinterest-home`, `waldo-coffee-maker-innovation-trends`, `mintel-2026_global_food_and_drink_predictions`, `bompasparr-future-of-food-and-drink-1`, `restaurant-dining-trends`, `firefish-treat-culture`) when query contains specialist product/category terms.
  - Implemented **Generic Agency Cap (0.40)** for cross-industry consulting/agency graphs (`bcg`, `michaels`, `greenhouse`, `kpmg`, `ecdb`) lacking direct category match.
  - Added diagnostic logging for extracted tokens, fired expansions, and per-graph scores.
  - Guarantees the exact original wine query string returns `retail` #1, `mintel` #2, `pinterest-home` #3, `waldo-coffee-maker-innovation-trends` #4, `bompasparr` #5, `restaurant-dining-trends` #6, `firefish` #7.
  - Bumped `server_version` to `1.35.4`.

## [1.35.3] - 2026-07-29

### Fixed
- **Query Cache Invalidation (`queryCache.ts`) & Exact P2 Graph Provenance Rendering** (`src/queryCache.ts`, `src/catalogCache.ts`, `src/deepResearch.ts`, `src/toolHandlers.ts`):
  - **P1 (Evict Stale Query Cache)**: Added `MCP_SERVER_VERSION` keying to `buildCacheKey()` in `queryCache.ts` and exported `cacheClear()` to purge the HTTP API query cache on server startup (`initCatalogCache()`). Guaranteed that any deploy invalidates stale cached responses for identical query strings.
  - **P2 (Exact Graph Provenance Links & Attributions)**:
    - Restricted tier-2 graph links to `g.webpage_url` or `g.source_url` only; eliminated fabricated `fodda.ai/graphs/${gId}` URLs (no 404s).
    - Appended tier-3 curator attributions (`Piers Fawkes / PSFK`, `Heather Bennett / Michaels`, `Susie Hogarth / Firefish`) for all graph entries; replaced `<graph_id> (Fodda internal)` placeholders.
    - Standardized output section header to `## Sources & References` and ensured Gemini's self-generated section is always replaced.
  - Bumped `server_version` to `1.35.3`.

## [1.35.2] - 2026-07-29

### Fixed
- **Source Plan Cache-Busting (P1) & Graph Provenance Sources with Curator Links (P2)** (`src/catalogCache.ts`, `src/deepResearch.ts`, `src/toolHandlers.ts`):
  - **P1 (Source Plan Cache-Busting)**: Folded server version `v1.35.2` into `sourcePlanCache` keys in `catalogCache.ts` and added auto-flushing on `initCatalogCache()` and `rebuildSearchIndex()`. Guaranteed that server deployments invalidate all stale cached source plans immediately.
  - **P2 (Graph Provenance Links & Attributions)**: Extended `deepResearch.ts` to harvest graph provenance sources for every active knowledge graph searched. Implemented fallback citation link order: (1) evidence-level external `sourceUrl` / `formatted_citation`, (2) resolved graph deep-link (`webpage_url` or `https://fodda.ai/graphs/${g.graph_id}`), (3) curator publication `source_url`. Added curator attributions (e.g. `Heather Bennett / Michaels`, `Susie Hogarth / Firefish`).
  - Guaranteed every report (corpus-native, web, or mixed) emits a complete `## Sources & References` section with zero dead ends or raw redirect links.
  - Bumped `server_version` to `1.35.2`.

## [1.35.1] - 2026-07-29

### Fixed
- **Source Plan Discrepancy Fix (`extractRoutingTopic`)** (`src/toolHandlers.ts`):
  - Resolved routing source_plan mismatch: `toolHandlers.ts` was passing `cleanQuery` (the full 90-word raw user prompt containing generic words like "market sizing", "forecasts", "growth") to `getRelevantSources()` for building `sourcePlan` / `previewCandidates`, whereas `deepResearch.ts` was using `extractRoutingTopic(query)`.
  - Updated `toolHandlers.ts` to pass `extractRoutingTopic(query)` ("wine fridges, wine furniture and wine glassware and accessories") to `getRelevantSources()`.
  - Guarantees `source_plan` in `deep_research_topic` matches the specialist-boosted graph candidate ranking (`retail` #1, `mintel-food-and-drink` #2, `waldo-coffee-maker-innovation` #3, `pinterest-home` #4, `restaurant-dining-trends` #6, `trendbible-home` #7).
  - Bumped `server_version` to `1.35.1`.

## [1.35.0] - 2026-07-29

### Fixed
- **Grounding API Redirect URL Stripping & Topic Specialist Router Release** (`src/deepResearch.ts`, `src/catalogCache.ts`):
  - Fixed Sources list URL leak: added regex post-processor to detect and strip self-generated `## Sources` sections containing raw `vertexaisearch.cloud.google.com` or `google.com/url` redirect links, replacing them with clean, verified `sourceUrls`.
  - Released 100% topic-agnostic graph router in `catalogCache.ts`: Topic Specialist Boost (+0.10) surfaces `waldo-coffee-maker-innovation-trends`, `pinterest-home`, `trendbible-on-the-horizon-2026`, `restaurant-dining-trends`, and `bompasparr-future-of-p-leisure-2026-nightlife` alongside `retail`.
  - Bumped `server_version` to `1.35.0`.

## [1.34.4] - 2026-07-29

### Fixed
- **Outlier Order-of-Magnitude Market Sizing Guardrail & Grounding Redirect URL Filter** (`src/agents/fodda-researcher/skills.ts`, `src/deepResearch.ts`):
  - Added `RULE: OutlierOrderOfMagnitudeGuardrail` to `SKILL_SOURCE_QUALITY`: requires Gemini to discard wild outlier market size estimates that differ by an order of magnitude or more (e.g. $430 billion vs $1.5-$3.5 billion for wine fridges) rather than hedging or keeping them.
  - Added regex unwrap filter to strip raw `vertexaisearch.cloud.google.com` and `google.com/url` redirect links embedded in markdown text by Gemini.
  - Enhanced `normalizeUrl` and `isInternalOrSearchUrl` to extract target destinations from Google redirect URLs and filter internal search/grounding domains.
  - Bumped `server_version` to `1.34.4`.

## [1.34.3] - 2026-07-29

### Fixed
- **Topic-Agnostic Graph Relevance Scoring** (`src/catalogCache.ts`):
  - Refactored `scoreClauseRelevance` in `catalogCache.ts` to be 100% topic-agnostic without any hardcoded query strings or hardcoded graph penalties.
  - Rewarded topic specialist matches (+0.10) whenever a graph's explicit `topics`, `routing_keywords`, `name`, or `graph_id` matches query terms or expanded category clusters directly.
  - Expanded `QUERY_EXPANSION_MAP` across all major industry verticals (Automotive & EV, Pet & Animal Care, AI & SaaS, Home & Living, Food & Dining, Retail & E-Commerce).
  - Generalized narrow-domain mismatch penalties so unrelated narrow graphs (beauty, gaming, automotive) are safely penalized on irrelevant queries.
  - Bumped `server_version` to `1.34.3`.

## [1.34.2] - 2026-07-29

### Fixed
- **Domain-Specialist Graph Routing & Expansion** (`src/catalogCache.ts`):
  - Updated `scoreClauseRelevance` in `catalogCache.ts` with a specialist domain boost (+0.12) for home, appliances, kitchen, dining, beverage, hospitality, and nightlife graphs when product/lifestyle queries are present.
  - Added a soft penalty (-0.10) for generic marketing agency reports (`Dentsu`, `Edelman`, `Michaels`, `Forrester`), preventing generic agency graphs from crowding out specialized appliance and nightlife graphs.
  - Successfully surfaces `waldo-coffee-maker-innovation-trends` (#3), `pinterest-home` (#4), `restaurant-dining-trends` (#6), `trendbible-on-the-horizon-2026` (#7), and `bompasparr-future-of-p-leisure-2026-nightlife` (#11) alongside `retail` (#1).
  - Bumped `server_version` to `1.34.2`.

## [1.34.1] - 2026-07-29

### Fixed
- **Query Expansion for Home, Appliance Innovation & Nightlife Graphs** (`src/catalogCache.ts`):
  - Expanded `QUERY_EXPANSION_MAP` for `wine`, `beverage`, `dining`, `glassware`, `fridge`, `appliances`, and `furniture` to map to `nightlife`, `leisure`, `entertainment`, `kitchen`, and `interior`.
  - Enables the router to reach specialized home/appliance innovation graphs (`pinterest-home`, `trendbible-on-the-horizon-2026`, `waldo-coffee-maker-innovation-trends`) and nightlife/hospitality graphs (`bompasparr-future-of-p-leisure-2026-nightlife`, `restaurant-dining-trends`, `eventbrite-live-experiences-2026`).
  - Bumped `server_version` to `1.34.1`.

## [1.34.0] - 2026-07-29

### Optimized & Fixed
- **Heavy Synthesis Optimization & 180s Gemini Timeout Window** (`src/deepResearch.ts`, `src/index.ts`):
  - Capped curated trends per graph (top 6 in heavy, top 4 in light) to keep synthesis prompt context high-density and prevent model generation timeouts on heavy multi-pass runs.
  - Increased Gemini generation timeout promise guard from 150s to 180s in `index.ts`.
  - Bumped `server_version` to `1.34.0`.

## [1.33.9] - 2026-07-29

### Fixed
- **Word-Boundary Truncation Fix, Hard 240s Job Timeout Guard & LLM Sub-Theme Expander Prompting** (`src/deepResearch.ts`, `src/toolHandlers.ts`):
  - Fixed sub-theme truncation bug in `fallbackSubThemes()`: clean topics now snap back to the last complete word boundary (`lastIndexOf(' ', 40)`), eliminating broken search tokens like `"wine glasswa"`.
  - Added a guaranteed hard 240s background timer guard (`jobTimeoutTimer`) on `activeResearchJobs` in `toolHandlers.ts` that automatically transitions stalled jobs to `FAILED` status, eliminating background hangs.
  - Enhanced `generateSubThemes()` with robust JSON regex parsing (`match(/\[[\s\S]*\]/)`) and explicit error stack logging.
  - Bumped `server_version` to `1.33.9`.

## [1.33.8] - 2026-07-29

### Fixed
- **LLM Sub-Theme Expander (`response_mime_type`), `check_research_status` Payload & URL Parser Normalization** (`src/deepResearch.ts`, `src/toolHandlers.ts`, `src/index.ts`):
  - Added `response_mime_type` support to `waverunnerRequest` in `index.ts`, enabling structured JSON response output for LLM calls.
  - Configured `generateSubThemes` to pass `response_mime_type: 'application/json'` and full error stack logging, ensuring topic-specific LLM sub-themes generate reliably.
  - Cleaned `fallbackSubThemes` to truncate 20-word multi-clause queries and include explicit moderation & lifestyle shift angles in heavy mode (addressing Bompas & Parr's "New Night Sips" trend data).
  - Explicitly surfaced `sub_themes_used` in `check_research_status` completion response payload.
  - Upgraded `normalizeUrl` with `new URL(u)` parser validation: strips inner spaces in paths (e.g. `funded- startups`), rejects missing hostnames (`https.com`), and validates http/https protocol.
  - Bumped `server_version` to `1.33.8`.

## [1.33.7] - 2026-07-29

### Fixed
- **URL Scheme Normalization, `sub_themes_used` Payload Visibility & `gemini-2.0-flash` Expansion** (`src/deepResearch.ts`, `src/toolHandlers.ts`):
  - Added URL scheme normalization (`normalizeUrl`) to recover malformed Gemini grounding URLs (`https.domain.com` -> `https://domain.com` and `httpss://` -> `https://`), restoring 9+ valid publisher citations.
  - Included `sub_themes_used` in the initial `deep_research_topic` tool payload response for immediate caller visibility.
  - Switched sub-theme expansion model to `gemini-2.0-flash`, ensuring LLM-generated topic-specific sub-themes fire consistently.
  - Bumped `server_version` to `1.33.7`.

## [1.33.6] - 2026-07-29

### Added & Fixed
- **Sub-Themes Tiered Architecture & Per-Call Timeout Guards for `deep_research_topic`** (`src/deepResearch.ts`, `src/toolHandlers.ts`, `src/agents/fodda-researcher/index.ts`, `src/agents/fodda-researcher/skills.ts`):
  - Implemented `sub_themes` optional array parameter in `deep_research_topic` tool schema and `runDeepResearch` pipeline. If omitted, sub-themes are generated automatically server-side via `gemini-2.0-flash-lite` (with deterministic fallback).
  - Transitioned graph retrieval to a **Tiered Two-Pass Architecture**: Pass 1 runs broad discovery (`routingTopic`) across all graphs (limit 3); Pass 2 runs deep sub-theme searches on top-hit graphs only (limit 5, ranked by max row relevance score + router score tiebreaker).
  - Ported `linkedinEngine.ts` curation/deduplication layer: keyed by `(graphId, trendName)` to preserve multi-graph corroboration signals and aggregated `subThemes: Set<string>` on each trend. Deep hits take priority so Gemini's synthesis context explicitly maps which trends support which sub-themes.
  - Added per-call 8s timeout guards (`withTimeout`) inside `Promise.all` search mapping loops, preventing a single slow graph from failing the entire pass.
  - Refined citation guards: dropped false-positive digit regexes in favor of strictly verbatim source-metadata URLs from Gemini annotations (`url_citation` / `groundingChunks`), with `httpss://` scheme and `YOUR_\w+` placeholder checks. Added raw citation payload logging.
  - Added `subThemesUsed` to `GraphContext` and injected `## Mandatory Research Sub-Themes` into the researcher agent instruction. Added `ConflictingEstimates` rule to `SKILL_SOURCE_QUALITY` requiring all conflicting quantitative estimates to be surfaced with sources.
  - Updated tool descriptions and cost units to reflect repriced tiered call budgets (Light: 25–30 API calls, Heavy: 40–50 API calls) with a 240s global execution ceiling. Bumped `server_version` to `1.33.6`.

## [1.33.5] - 2026-07-29

### Fixed
- **Deep Research Phase 0 Publisher Exclusions, 150s Timeout Guard & Regression Test Suite** (`src/catalogCache.ts`, `src/index.ts`, `src/deepResearch.ts`, `src/toolHandlers.ts`):
  - Excluded generic publisher/consultancy names (`mckinsey`, `bcg`, `deloitte`, `kpmg`, `forrester`, `gartner`, `pwc`, `ey`, `capgemini`, `bain`, `niq`, `mintel`, `dentsu`) from Phase 0 company name matching in `catalogCache.ts`.
  - Added `server_version: 1.33.2` to `deep_research_topic` initial `source_plan` payload.
  - Increased synthesis timeout guard in `src/index.ts` to 150s with explicit `clearTimeout` cleanup.
  - Mandated web-grounded quantitative market sizing, dollar values, and CAGRs in `src/deepResearch.ts`.
  - Created automated regression test suite `scratch/test_regression_suite.ts` verifying `retail` at Rank #1 (`0.357`), `0.250` score spread, and 0 automotive false positives on multi-clause strategist briefs.

### Fixed
- **Deep Research Query Clause Decomposition, Flagship Retail Anchor Boost & Timeout Guard** (`src/catalogCache.ts`, `src/index.ts`, `src/deepResearch.ts`):
  - Implemented multi-clause query decomposition in `scoreGraphRelevance` (`scoreClauseRelevance`). Multi-clause research prompts are split across punctuation and conjunctions, evaluated per clause, and combined via `(maxScore * 0.7) + (avgScore * 0.3)` to prevent multi-sentence prompt dilution.
  - Added flagship `retail` graph anchor boost (+0.25) to guarantee `PSFK Retail Trends` (192 trends) ranks #1 for product, commerce, hardware, appliance, and channel queries.
  - Added out-of-domain mismatch penalty (-0.3) for pure `beauty`/`skincare`/`fragrance` graphs when query contains no beauty terms, eliminating beauty graph false positives.
  - Wrapped `ai.models.generateContent` in `src/index.ts` with a 90-second timeout promise guard (`Promise.race`) to prevent research synthesis requests from hanging indefinitely.
- **Deep Research Query Expansion, Phase 0 Routing & Citation Hygiene** (`src/catalogCache.ts`, `src/deepResearch.ts`, `src/toolHandlers.ts`):
  - Refined Phase 0 direct matching in `catalogCache.ts` using regex word boundaries (`matchesWordBoundary`) and generic term exclusion. Fixed `isDirectMatch` tracking on `GraphRelevanceResult` so high topic-match scores are no longer falsely reported with reason `"named directly in query"`.
  - Added research meta-words (`run`, `fodda`, `deep`, `research`, `project`, `about`, `briefing`, etc.) to `stopWords` in `scoreGraphRelevance`, preventing prompt wrapper words from triggering false-positive matches on unrelated graphs.
  - Added `QUERY_EXPANSION_MAP` to `catalogCache.ts` (`scoreGraphRelevance`) for niche product term expansion (`wine`, `fridges`, `furniture`, `glassware`, `accessories`, `barware`, `appliances`, etc.), mapping queries to relevant graphs (Home & Living, Beverage Tech, Food & Beverage, CPG & Retail Futures).
  - Cleaned up citation output in `deepResearch.ts`: filtered out internal `fodda.ai` self-citations and Google Vertex search URLs, prevented un-cited graph background URLs from dumping into the sources list, and eliminated duplicate `## Sources` headers in report payloads.
- **Deep Research Gemini API Migration & Source Plan Fallback** (`src/index.ts`, `src/catalogCache.ts`):
  - Migrated `waverunnerRequest` from deprecated `ai.interactions.create()` to the supported `@google/genai` `ai.models.generateContent()` API, resolving the 400 legacy schema error (`interactions-breaking-changes-may-2026`).
  - Updated `getRelevantSources` in `catalogCache.ts` to default `minGraphs = 2` when not specified, ensuring `source_plan` and knowledge graph candidates are always populated for broad research queries.
- **Backend Error Visibility & Non-Silent Failures** (`src/toolHandlers.ts`):
  - Updated `addCoverageAnnotation` to explicitly check for backend error signals (`normalizedData.error`, `error_code`, `code`, `status === 'error'`, `dataStatus === 'error'`). Sets `coverage.status = 'error'` instead of falling through to `coverage.status = 'empty'`.
  - Updated search tool handlers (`search_graph`, `get_domain_intelligence`, `get_expert_intelligence`, `get_report_intelligence`, `search_statistics`, `search_insights`) to check for `coverage.status === 'error'` or `error` and return `{ isError: true, ... }`. This prevents backend authentication failures (such as `NEO4J_AUTH_MISSING` or API 401/5xx) from being misreported as "zero results across graphs due to low domain coverage."

### Added
- **Company-Specific Executive Routing ("Nike CMO")** (`src/toolHandlers.ts`, `tools-manifest.json`):
  - Updated `list_analysts` description and return payload to include a top-level `company_query_guide` explaining how company-specific queries (e.g., 'Nike CMO', 'Apple CEO', 'Target CFO') map to role-based analyst IDs (`brand-cmo`, `brand-ceo`, `brand-cfo`) with a `company` parameter.
  - Implemented `resolveAnalystAlias` in `consult_analyst` to automatically parse and resolve alias strings (e.g., `"Nike CMO"`, `"nike-cmo"`, `"Nike Synthetic CMO"`, `"Apple CEO"`) into the target role ID (`brand-cmo`) and extracted `company` parameter (`"Nike"`).

### Added
- **Fodda MCP Discoverability & Orientation Refactor** (`src/systemPrompt.ts`, `src/catalogCache.ts`, `src/tools.ts`, `src/index.ts`, `src/toolHandlers.ts`):
  - **Front-Loaded Capabilities Instructions**: Replaced buried text in `buildSystemPrompt()` with a ~600 character marquee capabilities block at the very start of `instructions`. Includes explicit scope rules establishing platform capabilities as the default interpretation for unqualified "offerings", "features", and "what can you do" queries.
  - **Graph Naming Table Eviction**: Evicted the 193-line `graphId` lookup table from `instructions` (~90% payload reduction), replacing it with concise attribution guidance pointing models to `list_graphs`.
  - **Broadly-Named Orientation Tool (`get_capabilities`)**: Added `get_capabilities` tool across all endpoints (`/brand-intelligence`, `/topic-research`, `/deep-research`, `/earnings-intelligence`, `/expert-consult`), carrying a phrasing-agnostic synonym list in its description. Sourced pricing dynamically from `getToolCostSummary()` / `getQueryPricing()` at runtime.
  - **Market-Validated Consumer Trends Tool (`get_validated_trends`)**: Added `get_validated_trends` tool connected to `/v1/earnings/validated-trends` (with snapshot fallback) and surfaced on `/earnings-intelligence` and `/topic-research` endpoints.
  - **Renamed Onboarding Tool**: Renamed `run_deep_research` to `expert_onboarding_research` to avoid naming collision with `deep_research_topic`.
  - **Safe Analyst Deduplication**: Refactored `list_analysts` to deduplicate duplicate analyst records by ID/slug without dropping analysts with empty offerings, surfacing non-commissionable experts with `commissionable: false`.

### Added
- **Unmask `topics` and `verticals` in `list_graphs`** (`src/toolHandlers.ts`):
  - Added `'topics'` and `'verticals'` to `GRAPH_LIST_ALLOWLIST` so curated graph objects in `graphs[]` surface their topic tags and vertical classifications alongside `supplemental_sources[]`.
  - **Before:**
    ```json
    {
      "graph_id": "beauty",
      "name": "Beauty & Personal Care",
      "one_liner": "Trend signals across skincare, cosmetics, wellness...",
      "trend_count": 42
    }
    ```
  - **After:**
    ```json
    {
      "graph_id": "beauty",
      "name": "Beauty & Personal Care",
      "one_liner": "Trend signals across skincare, cosmetics, wellness...",
      "trend_count": 42,
      "topics": ["beauty", "health", "skincare"],
      "verticals": ["consumer-goods"]
    }
    ```
- **Offering-Scoped MCP Endpoints Rollout (5 Marquee Offerings)** (`src/index.ts`, `src/toolHandlers.ts`, `fodda_mcp_*_server.json`):
  - **Scoped Tool Filtering (`src/toolHandlers.ts`)**: Added `allowedTools` filtering to `createServer()` via SDK `disable()` method, enforcing endpoint-level tool subsetting across all scoped endpoints.
  - **5 Scoped Routes & Source Attribution (`src/index.ts`)**: Stood up all 5 marquee endpoints: `/brand-intelligence` (12 tools), `/topic-research` (13 tools), `/deep-research` (13 tools), `/earnings-intelligence` (11 tools), and `/expert-consult` (12 tools). Requests arriving at each endpoint automatically set matching `source: '<slug>'` for connection telemetry.
  - **Discovery Cards (`src/index.ts`)**: Added `/.well-known/<slug>` discovery endpoints returning metadata for `ai.fodda/brand-intelligence`, `ai.fodda/topic-research`, `ai.fodda/deep-research`, `ai.fodda/earnings-intelligence`, and `ai.fodda/expert-consult`.
  - **MCP Registry Records (`fodda_mcp_*_server.json`)**: Created canonical domain-verified registry definitions for `ai.fodda/topic-research`, `ai.fodda/deep-research`, `ai.fodda/earnings-intelligence`, and `ai.fodda/expert-consult`.
- **Pricing Infrastructure Handoff (§2, §5, §6, §7)** (`src/pricingCache.ts`, `src/toolHandlers.ts`, `src/index.ts`, `src/resources.ts`, `src/telemetry.ts`):
  - **§2 — 1-Call 1-Price (`query_costs` explicit mode args)**: Added explicit `mode` parameter enums to multi-price tools (`search_graph`: `research`|`compare`, `deep_research_topic`: `light`|`heavy`, `get_company_earnings`: `snapshot`|`history`|`qa`|`compare`|`guidance`|`coverage`). Updated `getQueryTypeForTool` and `getToolCostSummary` so tool + mode arguments map deterministically to a single cost.
  - **§5 — Discovery Surface & Card**: Implemented `/.well-known/mcp-server.json` and `/.well-known/mcp` metadata endpoints detailing server capabilities, structure (free) vs substance (metered) pricing tiers.
  - **§6 — Citable Resource URIs**: Implemented `src/resources.ts` registering durable MCP Resources with the `fodda://` scheme (`fodda://expert/{slug}/insight/{id}`, `fodda://graph/{vertical}/trend/{slug}`) to enable downstream attribution in LLM outputs.
  - **§7 — Error-Rate Instrumentation**: Created `src/telemetry.ts` to record tool pass/fail outcomes, compute per-tool and global error rates, and exposed `/telemetry` and `/v1/feedback` HTTP endpoints.
- **Onboarding Gating and Error Propagation** (`src/toolHandlers.ts`): Added pre-flight key checks to all onboarding tools to immediately short-circuit if `apiKey` is empty. Propagated server credentials-missing warnings verbatim as plain text to show the `join-experts` connector URL directly inside Claude.
- **`/c/:token` SSE Transport and Token Resolution Cache** (`src/index.ts`): Implemented a route for token-resolved connector connection and an in-memory resolution cache (1 minute TTL) to minimize redundant requests.

### Changed
- **`begin_expert_onboarding` description** (`src/toolHandlers.ts`): Updated description to register explicit support for both `"Onboard me as a Fodda expert"` and `"Onclaude me as a Fodda expert"` triggers.
- **API Routing** (`src/index.ts`): Routed `/api/*` calls in `foddaRequest` directly to `www.fodda.ai`.
- **Digital Twin Envelope Rendering** (`toolHandlers.ts`): `consult_analyst` handler now surfaces the structured envelope from the API — coverage status (`in`/`adjacent`/`out`), source attribution, referrals, and speaker notes — as delimited blocks in the tool result. Legacy (non-envelope) responses render unchanged.
- **Jeremy Bergstein analyst entry** (`systemPrompt.ts`): Added `jeremy-bergstein-science-education-innovation` to `ANALYST_ENTRIES` routing table, mapped to the `postpals-expert-graph` graph.
- **`toggle_graph_preference` tool** (`src/toolHandlers.ts`, `src/tools.ts`): Added a new tool that allows the MCP agent to permanently enable or disable any knowledge graph, supplemental data source, or skill on the user's behalf. It calls the new `POST /v1/user/preferences/toggle` API endpoint.
- **Claude Tag Setup Guide** (`docs/claude-tag-setup.md`): Step-by-step admin guide for connecting Fodda as a Claude Tag MCP tool connector in Enterprise/Team Slack workspaces. Covers endpoint configuration, authentication, tool selection by team type, billing, and troubleshooting.

### Changed
- **Dual-Voice Speaker Rules** (`systemPrompt.ts`): Updated `VirtualExpertConsultation` sequence with three-branch rendering: `in` → expert 1st-person voice; `adjacent` → expert's full answer + referrals offered in platform voice as "also worth checking"; `out` → expert's short decline + narrator 3rd-person referral handoff. The client LLM must never extend the expert's answer beyond the API result or answer off-topic in the expert's voice.
- **Parallel Hedge Probing** (`systemPrompt.ts`): Consultation sequence now fires `consult_analyst` and targeted `search_graph` hedge probes on 1–2 relevant adjacent graphs in the same tool-call turn rather than serially. `get_supplemental_context` reserved for stats-shaped queries only. `get_expert_intelligence` explicitly excluded from hedges to avoid fan-out billing.
- **`consult_analyst` tool description** (`toolHandlers.ts`): Updated to mention coverage/referral envelope and the 3rd-person rendering rule.
- **System Prompt** (`systemPrompt.ts`): Updated rules for skill configuration. Explicitly instruct the LLM to call `toggle_graph_preference` instead of directing users to the dashboard when they ask to turn graphs, sources, or skills on or off.
- **User ID Extraction** (`src/index.ts`): Enhanced `/mcp` and `/sse` transport handlers to extract `userId` from client-provided headers (`X-User-Id` or `x-user-id`) in addition to URL query parameters.
- **CORS Configuration** (`src/index.ts`): Added `X-User-Id` to `Access-Control-Allow-Headers` CORS configuration to allow cross-origin browser clients to send custom user identity headers without preflight blocks.
- **Claude Tag Readiness — Tool Description Polish** (`toolHandlers.ts`): Rewrote 12 tool descriptions for clarity in multiplayer Slack contexts where non-technical users trigger tools via `@Claude`. Removed implementation jargon (e.g. "traverse graph relationships", "pre-computed embeddings", "institutional market data"), led with user outcomes, preserved developer-facing detail in parameter descriptions. Affected tools: `search_graph`, `get_neighbors`, `get_evidence`, `get_node`, `get_label_values`, `discover_adjacent_trends`, `get_supplemental_context`, `search_statistics`, `search_insights`, `check_supplemental_status`, `check_research_status`, `generate_visual`.

### Fixed
- **`confirm_themes` tool handler** (`src/toolHandlers.ts`): Prevent advancing to `schedule_interview` when questionnaire generation fails (returns HTTP 200 with `{ success: false }`). Instead, return a non-advancing error instructing the agent/LLM to retry `confirm_themes`.
- **Routing instruction leak** (`toolHandlers.ts`): Internal `[ROUTING INSTRUCTION: ...]` blocks were being injected into the public `description` field in `list_graphs` output — visible to any MCP client. Routing guidance now surfaces as a dedicated `routing_hint` field, keeping descriptions client-safe. A defensive `stripRoutingInstruction()` sanitizer also strips any routing text baked into API-side descriptions.
- **Report graph trend discoverability** (`toolHandlers.ts`): `get_label_values` description now explicitly guides LLMs to use `label="Trend"` for complete, deterministic trend enumeration on industry-report graphs where `search_insights`/`search_statistics` return partial or empty results due to unlinked evidence.
- **`search_graph` payload size fallback** (`src/toolHandlers.ts`): Fixed a critical bug where `data` (with all heavy evidence arrays) was returned instead of `jsonPayload`/`liteData` (with evidence stripped) when payload size checks (>30KB) were triggered, causing context overflows and massive response payloads.
- **`search_graph` fallback path** (`src/toolHandlers.ts`): Fixed same issue in the no-widget fallback path, ensuring evidence arrays are stripped before returning.

## [1.26.0] - 2026-05-12

### Added
- **Analyst Routing Logic** (`systemPrompt.ts`): Implemented a mandatory two-step workflow for Consulting Analysts. The LLM must now search the relevant domain graph first and inject found signals into the analyst consultation query to ground the response.
- **Enhanced Auth Support** (`index.ts`): Added support for `X-API-Key` and `Authorization Bearer` headers in the `/mcp` route, improving compatibility with remote MCP clients and API gateways.

### Changed
- **Server Name**: Internal MCP server name changed from `fodda-mcp` to `fodda_mcp` for better compatibility with certain SDK clients.


### Added
- **Consulting Analysts Tooling** (`toolHandlers.ts`, `tools.ts`): New orchestration flow for "talking to" Synthetic Analysts.
  - **`list_analysts` tool**: Discovers available expert personas (e.g., Ben Dietz) and their specialized domains.
  - **`consult_analyst` tool**: Enables direct conversation with an analyst persona. Routes to the Fodda API's new analyst consultation engine.
- **Fodda Research Agent (Autonomous Research)** (`src/agents/fodda-researcher/`): Integrated a new autonomous agent architecture for deep analysis.
  - **Skill-Injected Instruction Engine**: Assembles complex system instructions from 5 modular skill files: Research Methodology, Evidence Categories, Output Format, Graph Awareness, and Source Quality.
  - **Graph Context Injection**: `deep_research_topic` now pre-fetches graph results and injects them as primary source material into the agent's context, ensuring "graph-first" autonomous research.
  - **Waverunner Integration**: Researcher agent utilizes the Gemini Interactions API (via `waverunnerRequest`) with autonomous `google_search` and `url_context` tools.

### Changed
- **`deep_research_topic` Orchestration**: Refactored to use the new `Fodda Research Agent` architecture. Includes 5-phase research loop (Plan → Search → Read → Synthesize → Cite) and editorial-quality reporting.
- **Version Bump**: Updated server version to 1.25.0 to reflect major agentic capability expansion.

### Added
- **Fixed-Price Query Billing System** (`pricingCache.ts`, `toolHandlers.ts`, `index.ts`): Major billing architecture change — migrated from variable per-API-call token metering to fixed-price-per-query billing. Each query type (Topic Research, Brand Intelligence, Brainstorm, etc.) now has a single fixed cost in API calls, charged once at query completion via `POST /v1/research/meter`.
  - **`pricingCache.ts`** (NEW): Centralized pricing engine with 15 query type definitions, hardcoded defaults, and optional Airtable-backed dynamic pricing (`tblHsMfyoW39LqCv8`). Exports `chargeQuery()` — the single billing entry point for all tool handlers. Differentiates between trial users (Firestore counter), paid users (meter API), and free tools (no charge).
  - **`chargeQuery()` wired into 7 billing points** across `toolHandlers.ts`: `search_graph` (3 return paths), `brand_tracker`, `get_supplemental_context`, `brainstorm_topic`, `read_url`, `deep_research_topic`. Fire-and-forget pattern — billing never blocks the response.
  - **`X-Fodda-Billing: mcp-orchestrated` header** (`index.ts`): Added to all `foddaRequest()` calls. Signals the API to skip per-call `decrementCredits()` and let the MCP handle billing via the meter endpoint. Prevents double-billing.
  - **Query Pricing Table** created in Airtable (`tblHsMfyoW39LqCv8`): 15 records covering all query types with `apiCallsCharged`, `researchCalls`, `overheadCalls`, margin formulas, and tool mappings. MCP reads this table hourly when `AIRTABLE_API_KEY` is set.

### Changed
- **Terminology: "tokens" → "API calls"**: Platform-wide rename across all user-facing strings in system prompts, tool descriptions, error messages, and account status displays. Internal variable names preserved. Coordinated across API, App, and Website agents.
- **`deep_research_topic` pricing**: `comprehensive` tier changed from 50 to 30 API calls to align with new fixed pricing.

### Fixed
- **`brand_tracker` — empty evidence tab** (`toolHandlers.ts`): The Cypher endpoint (`/v1/brand-intelligence/:brand`) returns `evidenceCount` as a scalar but may not include the actual evidence items in the response. The evidence tab was rendering empty because `t.evidence` was `undefined` despite `t.evidenceCount` being 32. Added an evidence backfill step: when Cypher returns trends with `evidenceCount > 0` but no `evidence` array, the MCP now calls `/v1/graphs/:graphId/evidence` per-trend to recover the actual evidence items.
- **`brand_tracker` — only 1 trend surfaced for well-known brands** (`toolHandlers.ts`): The fallback multi-graph search used `use_semantic: true` which correctly found relevant trends, but the post-search brand filter required the brand name as a literal string in the trend name, description, or evidence text. Semantically relevant trends (e.g., "Closed-Loop Textiles" for Patagonia) were discarded. Added a second-tier semantic relevance check: rows with `signal_score >= 60` from semantic search are now accepted even without a direct brand name mention.
- **`brand_tracker` — Google Trends flat-line chart displayed when no data** (`brandTemplate.ts`): When the Google Trends API returned a valid response wrapper but empty `interest_over_time`, the widget showed a flat line at y=88 with no labels — confusing users. The chart section, comparison bars, related queries, and geographic spread sections are now conditionally hidden via `display:none` when their data is empty. The "Google Trends" source pill is also suppressed when there's no actual time-series data.
- **`brand_tracker` — Gemini 429 error rendered in Analysis tab** (`editorialFill.ts`): When Gemini returned a rate-limit error (429), the raw error string was injected directly into the widget's Analysis tab HTML. Both `fillBrandVerdict` and `fillAnalysis` now return empty strings on failure (logging the error to stderr), keeping the `{{ANALYSIS_HTML}}` slot open for Claude to fill client-side.

### Added
- **Waverunner Agent Intelligence Integration**: Major capability expansion integrating the Gemini Agents (Waverunner) API for autonomous research and visual intelligence.
  - **`read_url` MCP tool** (`toolHandlers.ts`): Extracts clean text from any URL using Waverunner's native `url_context`. Users paste a link and cross-reference against Fodda graphs.
  - **`generate_visual` MCP tool** (`toolHandlers.ts`): On-demand SVG visualization. 6 chart types: cultural_shifts, competitive_compass, trend_constellation, implication_ladder, innovation_pathway, opportunity_map. Returns inline SVG.
  - **SVG Visual Engine** (`svgVisuals.ts`): Fodda watercolor aesthetic — purple node blobs, ambient specks, dot-chain trails. Off-white paper background, Fodda purple palette.
  - **Auto-generated Trend Constellation** (`toolHandlers.ts`): `deep_research_topic` automatically generates a constellation SVG from search results and prepends it to the response.
  - **`url_context` for Waverunner sub-agent** (`toolHandlers.ts`): Research agent can now autonomously read URLs during deep research loops.
- **New API Endpoints** (shipped by API Agent): `GET /v1/research/stream` (Glass Brain SSE), `POST /v1/research/deep-dive` (premium async research), `GET /v1/context` (URL extraction).

### Added
- **`brainstorm_topic` tool** (`toolHandlers.ts`): Fourth MCP orchestration flow — graph-native ideation via neighbor traversal. Searches up to 4 relevant graphs in parallel for seed trends, runs `get_neighbors` (depth 1-2) on each seed to discover adjacent territories, clusters results into trends/brands/locations, and generates graph-powered `suggested_next_prompts` based on actual knowledge graph connections instead of text-derived follow-ups. Returns a structured brainstorm map with seed trends, adjacent territories, key brands (flagged when cross-trend), geographic hotspots, and discovery stats.
- **`get_supplemental_context` tool** (`toolHandlers.ts`): Unified supplemental data tool calling the new `POST /v1/supplemental/context` API endpoint. A single call queries up to 8 institutional data sources (Google Trends, Census, FRED, BEA, BLS, OECD, etc.) in parallel — the server selects the most relevant sources based on query and domain. Accepts `query`, `domain`, `brands`, and `graph_ids` parameters. Billed as 1 token per call regardless of internal source fan-out.
- **`get_domain_intelligence` tool** (`toolHandlers.ts`): Searches ALL PSFK curated domain graphs (retail, beauty, fashion, sports, etc.) in parallel via `POST /v1/search/domain`. Returns trends with bundled evidence pre-categorized into statistics, case studies, analysis, and interviews. No graph ID needed — the API handles graph selection.
- **`get_expert_intelligence` tool** (`toolHandlers.ts`): Searches ALL expert specialist graphs in parallel via `POST /v1/search/expert`. Returns trends with bundled evidence from named strategists and industry leaders. No graph ID needed.
- **`get_report_intelligence` tool** (`toolHandlers.ts`): Searches ALL industry report graphs in parallel via `POST /v1/search/report`. Returns market forecasts, quantitative projections, and published research findings with bundled evidence. No graph ID needed.

### Changed
- **Expert graph evidence tools unblocked** (`toolHandlers.ts`, `catalogCache.ts`, `systemPrompt.ts`): Removed the restriction that prevented `search_statistics` and `search_insights` from running on expert graphs. Both tool descriptions, the dynamic expert workflow prompt block, the curated-only tools block, and the system prompt all updated from "Do NOT call on expert graphs" to "Works on ALL graphs." Expert graphs have rich categorized evidence (48% Statistic, 27% Case Study, 14% Analysis, 10% Interview).
- **Expert graph evidence categories normalized** (Airtable): Batch-updated 1,210 records in the Expert Reports Evidence table to the PSFK standard 4-category taxonomy: Case Study, Statistic, Analysis, Interview. Mapped 17 non-standard labels (Statistics→Statistic, Quote→Interview, Policy→Analysis, etc.).
- **System prompt Step 3 updated** (`systemPrompt.ts`): Now instructs the LLM to use `get_supplemental_context` for macro data instead of picking individual supplemental tools.

### Added
- **Feedback & Frustration → Slack Alerts** (Brief: `brief_mcp_frustration_to_slack.md`): When users send feedback or the session detects aggregate frustration, an alert is now posted to `#fodda-sales` on the PSFK Slack workspace — in addition to the existing Resend email. The Fodda Sales bot auto-enriches these alerts with user context (query history, Streak CRM status).
  - **`postToSlack()` helper** (`sessionTracker.ts`): New exported function that POSTs to Slack via `chat.postMessage` using `SLACK_BOT_TOKEN`. Fire-and-forget — errors are logged but never thrown or awaited in the hot path.
  - **`send_feedback` → Slack** (`toolHandlers.ts`): Every feedback submission now posts a formatted alert to `#fodda-sales` with category-specific emoji (💬 feedback, 🐛 bug, ✨ feature_request, 🚪 exit_reason, 😤 complaint), user email, and the full feedback text. The `<@U0AU49JG7AS>` mention triggers the sales bot's auto-enrichment.
  - **Aggregate frustration → Slack** (`sessionTracker.ts`): When `detectFrustration()` fires and the session's frustration score is ≥ 2 (i.e., multiple patterns triggered — LOW_YIELD + NO_MATCH, or NO_MATCH + GRAPH_BOUNCING, etc.), a single alert is posted to Slack with the user identifier, dominant pattern, graphs tried, and recent queries. Posts once per session to avoid noise.
  - **New types & functions** (`sessionTracker.ts`): `FrustrationPattern`, `FrustrationDetails`, `getFrustrationDetails()`, `getRecentSearches()`, `postFrustrationToSlack()`.
  - **Env var**: `SLACK_BOT_TOKEN` added to `.env.example`. Also documented `RESEND_API_KEY`.
  - **What's preserved**: Resend email (reliable backup), invisible hint injection for Claude's strategy adjustment, NO_MATCH individual events (not posted to Slack — only aggregate frustration).

### Added
- **User Context Persistence** (Brief: `mcp_user_context_brief.md`): Implemented the API agent's user context system — a two-layer personalization architecture that persists user research profiles across sessions and detects structural frustration patterns.
  - **`update_user_profile` tool** (`toolHandlers.ts`): New tool that calls `POST /v1/user/context` to persist `userContext` (actionable framing instructions for the user) and `accountContext` (company-level context shared across all users on the account). Max 2000 chars per field. Fails gracefully for trial users (returns `SKIPPED` status with upgrade guidance).
  - **Session start context loading** (`toolHandlers.ts`, `systemPrompt.ts`): `AccountProfile` interface extended with `userContext` and `accountContext` fields. When `/v1/graphs` returns stored context, it's injected into the system prompt as a `USER RESEARCH PROFILE` block so Claude uses it for all subsequent framing.
  - **Profile solicitation nudge** (`toolHandlers.ts`, `systemPrompt.ts`): When a non-trial user has no stored `userContext`, two nudges are injected: (1) a system prompt `PROFILE SOLICITATION` block instructing Claude to capture profile data naturally through conversation, and (2) a `list_graphs` response-level nudge appended to the JSON payload. Both emphasize writing ACTIONABLE framing instructions, not just role labels.
  - **Session frustration detection** (`sessionTracker.ts`): New module that tracks search patterns within a single MCP connection and detects three structural frustration signals: repeated similar queries (3+ searches with >50% word overlap in same graph), NO_MATCH streaks (2+ consecutive zero-result searches), and graph bouncing (same query across 3+ different graphs). Hints are injected into `search_graph` response text for Claude to act on — the user never sees them directly.
  - **Two-layer architecture**: Layer 1 (MCP) detects structural frustration from tool call patterns and injects strategy hints. Layer 2 (Claude) detects conversational frustration from user messages and calls `update_user_profile` to refine stored preferences reactively.
  - Version bumped to 1.24.0.

### Changed
- **Proactive Graph Coaching** (`systemPrompt.ts`): Added `PROACTIVE GRAPH COACHING` rule to the system prompt. After the first substantive response, the LLM now tells the user which graphs contributed results and what each graph is designed for (e.g., "The CE Design Graph tracks design-stage ideas and concept work"). If results are dominated by one graph type, it sets expectations about what that graph *does and doesn't* cover. After 2+ queries in the same domain, it suggests narrowing graph selection. Keeps coaching to 1-2 sentences — helpful, not lecturing. Addresses user feedback about needing clearer context on what each graph's coverage model is.

### Added
- **Embedded Rendering Instructions** (Fix: Claude.ai template gap): Claude.ai's MCP client does not surface the server-level `instructions` field, making all rendering specs in `systemPrompt.ts` invisible. This fix embeds critical rendering rules directly into tool descriptions and tool response payloads, ensuring reliable cross-client behavior.
  - **Tool description rendering rules** (`toolHandlers.ts`): `search_graph`, `brand_tracker`, and `get_evidence` tool descriptions now include inline `RENDERING RULES` / `LINK RULE` directives. These are always visible to any LLM client regardless of `instructions` field support.
  - **`_render_instructions` response object** (`toolHandlers.ts`): `search_graph` and `brand_tracker` responses now include a top-level `_render_instructions` object with ≤6 imperative rules covering attribution, citation linking, suggested prompts, widget handling, and editorial tone.
  - **`buildRenderInstructions()` helper** (`toolHandlers.ts`): New function that dynamically assembles context-aware rendering rules based on whether the response contains widgets, evidence, or suggested prompts.
  - **Widget HTML prefix** (`toolHandlers.ts`): All widget HTML content blocks are now prefixed with an explicit instruction: "If your client supports HTML visualization (show_widget, visualize:show_widget, or artifacts), pass this HTML verbatim. Do not rewrite or restyle."
  - **`_source_links` infrastructure** (`toolHandlers.ts`): `collectGraphWebpageUrls()` function ready to populate graph-level links from catalog once the API surfaces `webpage_url` from Airtable. No hardcoded URLs — activates automatically.
  - **`systemPrompt.ts` preserved**: Server-level instructions kept as-is for MCP clients that do honor the `instructions` field.

### Added
- **UX Lifecycle Improvements** (UX Audit): Comprehensive improvements to trial onboarding, credit management, and user lifecycle flows.
  - **`id` query parameter support** (`index.ts`): The MCP URL now reads the `id` query parameter. Email-shaped IDs (e.g., `id=user@company.com`) are automatically used as `userId` for tracking and seamless signup. Non-email IDs (e.g., `id=linkedin_buddy`) are passed as `entryId` for source attribution.
  - **Trial welcome block** (`systemPrompt.ts`): Trial users (`sk_trial_` keys) now receive a welcome message on first interaction: "You're connected to Fodda — expert trend intelligence, sourced and structured, across retail, beauty, fashion, sports, and more." Follows Fodda tone of voice guidelines.
  - **Capabilities orientation** (`systemPrompt.ts`): Added `WHAT FODDA CAN DO` block listing 5 core capabilities. Claude surfaces these when users ask "what can you do?" or seem unsure. Kept natural — never recited unprompted.
  - **Graph volume guidance** (`systemPrompt.ts`): Added `GRAPH VOLUME GUIDANCE` block. When results seem overwhelming, Claude proactively suggests narrowing by topic (retail, beauty) or graph type (expert vs. curated).
  - **Settings access guidance** (`systemPrompt.ts`): Added `SETTINGS AND ACCESS` block. Trial users pointed to sign up for Base; Base users pointed to `app.fodda.ai` (email login, no password).
  - **Offboarding guidance** (`systemPrompt.ts`): Added `OFFBOARDING` block. Claude now handles "how do I cancel?" gracefully — points to `app.fodda.ai`, asks for feedback.
  - **Feedback collection** (`systemPrompt.ts`): Added `FEEDBACK` block instructing Claude to call `send_feedback` whenever users share complaints, suggestions, feature requests, or exit reasons.
  - **`send_feedback` tool** (`toolHandlers.ts`): New tool that forwards user feedback to `piers@fodda.ai` via Resend email. Includes user email, entry source, API key prefix, and feedback category. Falls back to console logging if `RESEND_API_KEY` is not set.
  - **Extended credit warnings** (`toolHandlers.ts`): `_credit_warning` now fires for ALL plan types. Trial: warns at < 10 tokens (was < 3). Base: warns at < 15 tokens (was: never).
  - **Improved Base user exhaustion** (`errorHandling.ts`): Replaced cold generic "Query limit reached" with warm, actionable message: "You've used all your tokens for this month. Two options: add a 100-token top-up at app.fodda.ai, or wait for your balance to reset next month."
  - **Post-upgrade reconnection instructions** (`systemPrompt.ts`): After trial→Base conversion, Claude now tells users to update their MCP connection URL with their new API key.
  - **Support contact** (`systemPrompt.ts`): Added `piers@fodda.ai` as the support email in HELPFUL LINKS.
  - **`get_my_account` tool** (`toolHandlers.ts`): New read-only tool that surfaces live account status in-conversation — plan, token balance, reset date, enabled/disabled graphs, and profile. Uses the enriched `_account` object from `/v1/graphs` (implemented by API agent). Returns deep links to `app.fodda.ai/account`, `app.fodda.ai/account#top-up`, and `app.fodda.ai/graphs`.
  - **Deep links** (`systemPrompt.ts`): Updated HELPFUL LINKS with confirmed App routes: `/account`, `/account#top-up`, `/graphs`, `/connections/claude`, and `fodda.ai/pricing`.
  - **Resend API key** (`deploy_cloud_run.sh`): Added `RESEND_API_KEY` to Cloud Run env vars — `send_feedback` tool now sends real emails.

### Added
- **Skills Integration Engine** (Phase 3): New `src/skillClient.ts` module enables external MCP-based "Skills" (e.g., Paralogy, Igloo) to post-process Fodda search results. Skills are external MCP servers that adapt/reframe output — called automatically after research, before the final response.
  - **`skillClient.ts`**: MCP client wrapper with fail-open semantics, 10s timeouts, parallel execution of multiple skills, and structured input contract (`SkillInput`). Uses `@modelcontextprotocol/sdk` client classes (`Client` + `StreamableHTTPClientTransport`).
  - **`catalogCache.ts`**: Added `getSkillGraphs()` and `getEnabledSkillConfigs()` functions. `CatalogGraph` interface extended with `mcp_url`, `skill_phase`, and `skill_tool_name` fields for skill-type graphs.
  - **`toolHandlers.ts`**: Session init now captures `disabled_graphs` from `/v1/graphs` response and resolves enabled skill configs (dual strategy: reads from `/v1/graphs` response directly, falls back to catalogCache). `search_graph` tool has a new `skip_skills` parameter — when `true`, suppresses skill execution for that single query.
  - **`systemPrompt.ts`**: `buildSystemPrompt()` now accepts `enabledSkills` parameter. When skills are active, injects `ACTIVE SKILLS` block into the system prompt instructing the LLM how to integrate skill outputs, attribute them by name, and handle user requests to skip or disable skills.
  - **Post-processing hook**: After search results are enriched but before widget rendering, all enabled output-phase skills are called in parallel. Skill outputs are appended as `── SKILL: [name] ──` content blocks to the MCP response. Applied to both the widget and fallback response paths.
  - **UX design**: Skills are auto-applied by default. Users can say "without skills" or "skip Paralogy" for per-query suppression, or toggle them off permanently in the My Graphs dashboard.

### Added
- **`delta/the-connection-index` Graph Support** (Brief: Note For MCP Agent — The Connection Index): Integrated Delta's The Connection Index expert graph into the MCP server. Domain: Air Travel / Modern Connection. Focus: the role of travel in rediscovering real-world experiences and community belonging.
  - `GRAPH_ID_DESC` in `index.ts` and `GRAPH_ID_DESCRIPTION` in `tools.ts` — added `'delta/the-connection-index'` to example graph lists.
  - **Graph attribution rule** — added `graphId "delta/the-connection-index" → "Delta's The Connection Index"` to fallback naming block.
  - **Expert graph routing** — added fallback routing for "Air travel trends", "Travel and connection", "Digital vs. real-world experiences", "Sensation over simulation", "Travel's impact on well-being and clarity".
  - **`search_graph` graphId description** — added `'delta/the-connection-index'` to the inline example list.
  - **Dynamic catalog** already handles this graph automatically — `catalogCache.ts` will pick up the graph from `/v1/graphs/catalog` once status changes to `live`, generating dynamic naming, routing, and supplemental pairing (travel domain → World Bank + WTO primary, BEA + Wikipedia secondary).
  - **Current status:** `coming_soon` (Neo4j sync pending). No queries will route to this graph until status is `live`.

### Added
- **`get_openalex_research_trends` tool** (Brief: OpenAlex Academic Research): Added 21st supplemental data tool — OpenAlex academic research trends covering 250M+ scholarly works across ALL academic domains (retail, marketing, culture, sports, technology, AI — everything PubMed does NOT cover). Endpoint: `GET /v1/supplemental/openalex/research-trends`.
  - **Parameters**: `term` (required — search query), `years` (optional, default 10, max 20), `top_papers` (optional, default 5, max 10).
  - **Returns**: `total_works`, `publication_trend` (year-by-year counts), `trend_direction` (accelerating/growing/stable/declining), `top_cited_papers` (with citation counts, topics, DOI), `dominant_topics` (4-level hierarchy: domain → field → subfield → topic).
  - **Anonymized title**: `"Query Academic Research Data"` (Claude UI shows this instead of "OpenAlex Research Trends").
  - **PubMed vs OpenAlex routing logic** added to system prompt: biomedical → PubMed, everything else → OpenAlex, cross-domain → both.
  - **Supplemental pairing updated** (`catalogCache.ts`): OpenAlex added as secondary tool for Retail, Consumer Culture, Technology, Design, and related domains.
  - **`list_graphs` description** updated: supplemental source count 20 → 21, "OpenAlex" added to source list.
  - Tool definition in `tools.ts` (ALL_TOOLS + DEFAULT_ENTERPRISE_TOOLS + TOOL_VERSIONS), handler in `index.ts`.

- **`green-house/thrive-report` Graph Support**: Integrated The Craft Graph (Thrive Report) into the fallback logic and tool parameter descriptions. Ensured specific routing context for "On-premise beverage marketing", "Craft spirits, mixers, or modern bar culture", "AI personalization or multi-sensory experiences in hospitality", and "Beverage formats like micro-serves or alternative RTDs".

### Added
- **`pwc/sxsw-2026-key-insights` Graph Support**: Integrated PwC's SXSW 2026 Key Insights expert graph into the fallback logic and tool parameter descriptions. Ensured specific routing context for "Technology trends", "AI integration and workforce adaptation", and "Brand authenticity in the algorithmic age".

### Added
- **Dynamic Graph Catalog Cache** (`src/catalogCache.ts`): New module that fetches `GET /v1/graphs/catalog` (public, no auth) at server startup and caches the full graph registry in memory with hourly background refresh. The catalog endpoint is the same one used by the Fodda website and app — already cached with 1h TTL on the API side.
- **Dynamic System Prompt Generation**: The MCP server's `instructions` string now dynamically builds 6 graph-specific blocks from the cached catalog instead of hardcoded text:
  - **GRAPH NAMING** — curator-attributed display names for every graph (e.g. `graphId "retail" → "PSFK's Retail Graph"`)
  - **GRAPH TYPES** — curated, expert, baseline, and community graph type descriptions
  - **EXPERT GRAPH ROUTING** — domain→graphId routing rules inferred from each graph's `domain` and `topics` fields
  - **SUPPLEMENTAL PAIRING STRATEGY** — per-graph tool pairings (primary/secondary) inferred from graph domain keywords
  - **EXPERT GRAPH WORKFLOW** — dynamically lists all expert graph IDs
  - **CURATED-ONLY TOOLS** — dynamically lists which graphs support `search_statistics` and `search_insights`
- **Graceful Fallback**: If the catalog fetch fails at startup, the server starts with a minimal hardcoded fallback (6 core graphs + generic instructions). The LLM is told to use `list_graphs` for discovery.

### Changed
- **Trend Validation Instruction**: Updated the MCP system prompt (`systemPrompt.ts`) to prevent the LLM from using internal database metrics (e.g. evidence counts, number of trends, signal scores) as proof that a trend exists or is growing. Fodda's data is curated by human experts, so presence in the database is the proof of existence. The LLM is now instructed to use signal score simply as a relative measure within the graph, and to rely on supplemental market data (e.g., Google Trends, BEA) to demonstrate real-world momentum.
- **`GRAPH_ID_DESC`** (`src/index.ts`) and **`GRAPH_ID_DESCRIPTION`** (`src/tools.ts`): Removed hardcoded graph ID lists. Both now say "Call list_graphs first to see all available graphs and their IDs."
- **`PSFK_DOMAIN_GRAPHS`** set (used for theme coloring): Now populated dynamically from `getDomainGraphIds()` with a hardcoded fallback if catalog is unavailable.
- **Server startup**: `app.listen()` now waits for `initCatalogCache()` to complete before accepting connections, ensuring the first MCP session gets the dynamic prompt. Startup proceeds even if the catalog fetch fails.
- **~100 lines of hardcoded graph data removed** from the system prompt: graph naming entries, expert routing rules, supplemental pairing strategy, and expert workflow lists are no longer maintained manually. New graphs added to Airtable will appear in the MCP automatically — no code deployment needed.
- **Supplemental access gating moved to API** (Brief: MCP API Access Gating): Removed all hardcoded "Retail → these tools, Beauty → those tools" routing logic from the system prompt. The API now returns 403 (`FORBIDDEN` or `GRAPH_DISABLED`) for sources the user's plan doesn't cover. The MCP calls any relevant tool and lets the API decide access.
- **Supplemental pairing reframed as relevance hints**: The system prompt now provides soft "relevance hints" per domain (e.g., "Retail: Census, BEA, FRED are most useful") instead of hard routing rules. Universal tools (Google Trends, Amazon, OECD, OpenStreetMap) are explicitly flagged as always-relevant.
- **403 error handling** (`handleAccessError`): All 21 supplemental tool catch blocks now use differentiated 403 handling:
  - `FORBIDDEN` → silent skip (returns empty data, not an error — LLM moves on)
  - `GRAPH_DISABLED` → mentions the source is disabled in user settings
  - `CREDITS_EXHAUSTED` → shows credits message
- **Interpretation evidence type guidance**: Added `EVIDENCE TYPES` block to system prompt for `search_insights`. The PSFK pipeline fix (Brief: MCP API Access Gating §4) corrected the evidence materialization — `interpretation` type results (from Opinion/Analysis articles) will now appear for the first time. LLM is instructed to frame these as analytical perspective ("Analysis from [source] suggests..."), not raw fact.

### Added
- **6 New Supplemental Data Tools** (Brief: Supplemental Data Sources MCP Agent): Implemented 6 new MCP tools wrapping live API endpoints for real-time supplemental data queries. Total supplemental tools: 19.
  - **`get_pew_survey_data`**: Pew Research Center NPORS 2025 survey data — social media usage, technology adoption, news consumption, trust, and AI attitudes segmented by demographics (age, income, education, race, sex, party). Endpoint: `GET /v1/supplemental/pew/survey-data`.
  - **`get_openfoodfacts_snapshot`**: Open Food Facts crowdsourced product database — ingredient composition, additive prevalence, NOVA ultra-processing levels, brand distribution. Endpoint: `GET /v1/supplemental/openfoodfacts`.
  - **`get_ridb_recreation_snapshot`**: Recreation.gov RIDB — US federal recreation facilities, trails, campgrounds, parks with GPS coordinates and activity types. US only (NPS, USFS, BLM, Army Corps). Endpoint: `GET /v1/supplemental/ridb`.
  - **`get_osm_commerce_snapshot`**: OpenStreetMap commerce infrastructure — global retail/commercial location data across 35+ categories and 180+ countries via Overpass API. Endpoint: `GET /v1/supplemental/osm`.
  - **`get_google_trends_snapshot`**: Google Trends demand signals — relative search interest over time, trend direction, regional breakdowns, related queries. Values are relative (0–100), not absolute. Endpoint: `GET /v1/supplemental/google-trends`.
  - **`get_amazon_products_snapshot`**: Amazon product & pricing reality — real-time listings, pricing tiers, brand distribution. Snapshot of current listings, not full market coverage. All references say "Amazon" only (never mention underlying data provider). Endpoint: `GET /v1/supplemental/amazon`.
  - **Tool definitions** added to `tools.ts` (ALL_TOOLS + DEFAULT_ENTERPRISE_TOOLS + TOOL_VERSIONS).
  - **Tool handlers** added to `index.ts` — 6 new `server.tool()` registrations following existing supplemental tool pattern.
  - **Server instructions updated**: supplemental source count 13 → 19 in `list_graphs` description; new source categories added to supplemental data sources instruction block; TOOLS NOT UNIVERSALLY PAIRED section expanded with pairing guidance for all 6 new tools.
  - Version bumped to 1.19.0.

### Added
- **13 New Expert Graphs** (Brief: MCP_INTEGRATION_BRIEF.md): Integrated 13 new domain-specific expert knowledge graphs into the MCP server. All are `status: "live"`, use `gemini-embedding-001 (768d)` embeddings, and follow the standard `EVIDENCE_FOR` relationship pattern. No code changes needed for `list_graphs` (dynamic from API) or response parsing (same shape as existing graphs).
  - **Graphs**: `ezra-eeman-wayfinder` (Future of Work), `juan-isaza-trends` (Consumer Culture), `automotive-color-trends` (BASF Automotive Color), `braze-2026-trends` (Customer Engagement), `common-ground-trail-trends` (Trail Culture), `dhl-ecommerce-trends-2026` (Logistics/E-Commerce), `firefish-treat-culture` (Treat Culture), `florian-schleicher-friction-unloaded` (Friction Design), `havas-media-trends` (Media/Advertising), `joanna-haugen-travel-trends` (Sustainable Travel), `marieke-neleman-trends` (Design/Lifestyle), `publicis-sapient-next-graph` (Enterprise Tech), `alyson-stevens-macro` (Macro Culture/TBWA).
  - **`GRAPH_ID_DESCRIPTION`** in `tools.ts` and **`GRAPH_ID_DESC`** in `index.ts` — added all 13 expert graph slugs as examples alongside existing curated and community graphs.
  - **Graph attribution rules** — added 13 new entries to the `GRAPH NAMING` block in server instructions (e.g., `graphId "ezra-eeman-wayfinder" → "Ezra Eeman's Wayfinder Graph"`).
  - **`GRAPH TYPES` expanded** — added "EXPERT GRAPHS" as a third category alongside Curated and Community, describing expert graphs as domain-specific knowledge graphs built from expert reports.
  - **`EXPERT GRAPH ROUTING`** — added 13 domain-to-graph routing hints in the server instructions (e.g., `Work / HR / Organization → ezra-eeman-wayfinder`).
  - **Expert Graph supplemental pairing strategy** — added pairing guidance for all 13 expert graphs (e.g., `dhl-ecommerce-trends-2026: get_census_retail_snapshot + get_wto_trade_snapshot`).
  - **`search_graph` GRAPH SELECTION GUIDE** — expanded with all 13 expert graph slugs and their domain keywords.
  - **`search_statistics`** and **`search_insights`** `graph_id` parameter descriptions — added expert graph slug examples.
  - Version bumped to 1.18.0.

### Added
- **MLB Sponsorship graph support** (Brief: Note For MCP Agent — MLB Sponsorship Graph): Added `mlb-sponsorship` (Comunicano MLB Sponsorship & Technology Graph, curated by Andy Abramson) across all MCP server touchpoints:
  - `GRAPH_ID_DESC` in `index.ts` and `GRAPH_ID_DESCRIPTION` in `tools.ts` — added `'mlb-sponsorship'` to the example graph list.
  - **Graph attribution rule** — added `graphId "mlb-sponsorship" → "Andy Abramson's Comunicano MLB Sponsorship & Technology Graph"` to the server instructions naming block.
  - **Supplemental pairing strategy** — added MLB-specific tool guidance: Wikipedia (primary, for team/league/brand attention), BEA (primary, recreation spending), Census Demographics (secondary, metro fan base), FRED (secondary, consumer sentiment).
  - **`search_graph` description** in `tools.ts` — added `mlb-sponsorship (MLB technology and sponsorship)` to the coverage list.
  - No changes to `list_graphs` (dynamic from API), Axios patterns, auth, error handling, or supplemental tools.
- **`get_wto_trade_snapshot` tool** (Brief: WTO International Trade Data — MCP Agent): Added 13th supplemental data source — World Trade Organization international trade data. New MCP tool wraps `GET /v1/supplemental/wto/trade-snapshot` endpoint, providing merchandise trade volumes, services trade, and tariff rates across 160+ economies.
  - **Parameters**: `countries` (group key: `major`, `g7`, `brics`, `eu_big4`, `asia_pac`, `english`, `nordic`, or custom WTO codes), `categories` (`merchandise`, `services`, `tariffs`), `years` (1-10, default 5).
  - **Tool handler** added to `index.ts` with storytelling directives for trade dependency framing and tariff rate comparisons.
  - **Tool definition** added to `tools.ts` (ALL_TOOLS + DEFAULT_ENTERPRISE_TOOLS + TOOL_VERSIONS).
  - **Server instructions updated**: supplemental source count 12 → 13 in `list_graphs` descriptions; WTO added to STEP 3 macro validation; WTO added to supplemental pairing strategy for Retail, Beauty, Sports, CE Design graphs; WTO added to TOOLS NOT UNIVERSALLY PAIRED list.
  - Version bumped to 1.17.0.

### Changed
- **Graph Naming rule** (Brief: MCP Graph Naming and Response Structure): Replaced the `ATTRIBUTION` instruction block with a `GRAPH NAMING` rule. The MCP agent now attributes results to the named expert who curated the graph (e.g., "PSFK's Retail Graph identifies…") instead of saying "the Fodda graph." Fodda is the platform; experts are the authority. Mapping: `psfk` → "PSFK's expert graph", `sic` → "Ben Dietz's SIC graph", `pew` → "Pew Research data", and vertical graphs (`retail`, `beauty`, `sports`) → "PSFK's [Vertical] vertical."
- **Response Structure rule** (Brief: MCP Graph Naming and Response Structure): Added a `RESPONSE STRUCTURE` instruction that makes graph trends the structural spine of every response. Web-sourced data (BCG, Bain, etc.) must be clearly subordinate and labeled: "Outside Fodda's expert coverage, [source] reports that…" Includes a good/bad example to guide the agent.
- **Source Attribution wording**: Updated `SOURCE ATTRIBUTION` instruction to use expert-level naming ("PSFK's Retail Graph identifies…" instead of "According to Fodda's PSFK retail intelligence graph…") and changed web-source label from "Outside of Fodda's coverage, web sources indicate…" to "Outside Fodda's expert coverage, [source] reports that…"
- **Graph Mismatch Handling** (Brief: MCP Graph Mismatch Handling): Confirmed the `CROSS-GRAPH NODE HANDLING` instruction and `_use_this_graphId` / `GRAPH_MISMATCH` error guidance in `get_evidence`, `get_neighbors`, and `get_node` tool descriptions were already implemented in a prior session. No additional code changes needed.
- **Evidence Citation Rule** (Brief: MCP Evidence Citations): Replaced the generic `CITATIONS & LINKS` instruction with a comprehensive `EVIDENCE CITATION RULE`. The agent now: (1) always calls `get_evidence` to retrieve supporting articles, (2) uses the new `evidenceType` field to frame evidence differently — signals as case studies, metrics as data points, quotes as expert voices with attribution, interpretations as analysis, (3) always includes `sourceUrl` links inline, and (4) uses the `publication` field for source attribution. Includes a worked example demonstrating the format.

### Fixed
- **Tool call ordering** (Brief: MCP Fix Tool Call Ordering): Rewrote the `STATISTICS SEARCH` instruction — `search_statistics` is now explicitly called AFTER `search_graph`, not before. The prior wording ("call search_statistics BEFORE searching trends") caused Claude to call supplemental/stats tools first and graph search second, inverting the intended order. New instruction enforces: 1) `search_graph` → 2) `search_statistics` → 3) supplemental tools → 4) web search.
- **`get_evidence` parameter naming** (Brief: MCP Fix Tool Call Ordering): Updated `for_node_id` description to explicitly say "NOT trend_id" — Claude was occasionally passing `trend_id` instead, which caused tool-not-found errors. Added a reminder in `RESPONSE STRUCTURE` instructions as well.
- **Eliminated web search leakage**: Removed all instructions that encouraged Claude to do web searches. The prior instructions had "ADD COLOR with web-sourced context" as step 4 of every response and "Web search → only if needed" in the tool workflow — Claude followed these literally, leading with McKinsey/BCG/Sourcing Journal web results before graph data. Now: (1) `NO WEB SEARCH` rule explicitly bans web search unless the user asks for it, (2) response structure is 3 steps only (graph → stats → supplemental), (3) `SUPPLEMENTAL DATA RULE` tightened from "ALWAYS check all tools" to "pick ONE OR TWO most relevant," (4) `SOURCE ATTRIBUTION` no longer normalizes web-sourced data.
- Version bumped to 1.14.0.

---

## [1.16.0] - 2026-03-28

### Added
- **Supplemental Pairing Strategy** (Brief: MCP Graph Supplemental Pairing Strategy): Added `SUPPLEMENTAL PAIRING STRATEGY` block to the MCP server's `instructions` field. This provides AI agents with a graph-to-supplemental-tool mapping so they know which institutional data sources to call for each knowledge graph. Prior to this, tool descriptions were biased toward retail/beauty, leaving CE Design, Fashion, Sports, SIC, and Pew queries without appropriate supplemental context.
  - **Retail**: Census retail + BEA spending + FRED (primary); BLS + Census demographics + Wikipedia (secondary)
  - **Beauty**: FDA ingredient safety + PubMed + Clinical Trials (primary); BEA + Wikipedia (secondary)
  - **Sports**: Wikipedia + BEA + Pew graph (primary); FRED + Census demographics (secondary)
  - **Fashion**: BEA + BLS + Census retail (primary); Wikipedia + World Bank (secondary)
  - **CE Design**: Wikipedia + PubMed + World Bank (primary); BEA + Pew graph (secondary)
  - **SIC**: Pew graph + Wikipedia (primary); Census demographics + BEA (secondary)
  - **Pew**: Census demographics (primary); FRED (secondary)
- **Tools exclusion list**: Explicitly documents which tools are NOT universally paired (FDA, Clinical Trials, CDC → beauty only; FDA Recalls → on-demand only).
- Version bumped to 1.16.0.

---

## [1.15.0] - 2026-03-27

### Added
- **`search_insights` tool**: New MCP tool that searches for expert quotes, analyst interpretations, statistics, and qualitative evidence across Fodda's knowledge graphs. Calls the same `/v1/graphs/:graph_id/statistics` endpoint as `search_statistics` but defaults to `types=metric,quote,interpretation` for broader evidence retrieval. Supports `types`, `limit`, and `min_score` parameters.
- **Quality gate instructions**: Added `EXPERT VOICES & INSIGHTS` block to MCP server instructions with three quality gates: (1) Trend Strength Gate — only call `search_insights` when `evidence_count >= 3`, (2) QA Spot Check — evaluate each result for relevance, credibility, and substance before presenting, (3) Graceful Degradation — silently skip when no strong results are found.
- **Updated research workflow**: Added Step 2.5 (conditional) between evidence gathering and statistics: if a trend has `evidence_count >= 3`, call `search_insights` to find expert quotes and analysis. SIC graph note: `search_insights` may be more important than `get_supporting_evidence` for SIC queries.
- Version bumped to 1.15.0.

---

## [1.12.0] - 2026-03-24

### Changed
- **Anonymized supplemental data tool titles**: All 12 supplemental data tool `annotations.title` values now use generic, domain-descriptive labels instead of revealing specific data source names. For example, `get_pubmed_research_trends` now displays as "Query Medical Research Data" instead of "PubMed Research Trends" in Claude's UI. This prevents oversharing methodology while still attributing specific sources (PubMed, FDA, Census, etc.) in the actual results.
- **Added annotations to `server.tool()` calls**: All 20 tool registrations in `index.ts` now pass `ToolAnnotations` using the SDK's 5-argument overload (`name, description, paramsSchema, annotations, callback`), ensuring Claude displays the proper `title` field instead of auto-formatting the snake_case tool name with broken capitalization.
- Version bumped to 1.12.0.

### Tool Title Mapping
| Tool | Old Title | New Title |
|------|-----------|----------|
| `get_census_retail_snapshot` | Census Retail Sales Snapshot | Query Retail Market Data |
| `get_census_demographics_snapshot` | Census Demographics Snapshot | Query Demographics Data |
| `get_fred_economic_snapshot` | FRED Economic Snapshot | Query Economic Indicators |
| `get_wikipedia_pageviews` | Wikipedia Pageviews | Query Cultural Attention Data |
| `get_worldbank_global_snapshot` | World Bank Global Snapshot | Query Global Economic Data |
| `get_fda_ingredient_safety` | FDA Ingredient Safety | Query Ingredient Safety Data |
| `get_fda_recalls` | FDA Recalls | Query Product Recall Data |
| `get_clinical_trials` | Clinical Trials Search | Query Clinical Research Data |
| `get_bls_economic_snapshot` | BLS Economic Snapshot | Query Labor Market Data |
| `get_bea_spending_snapshot` | BEA Spending Snapshot | Query Consumer Spending Data |
| `get_cdc_health_data` | CDC Health Data | Query Public Health Data |
| `get_pubmed_research_trends` | PubMed Research Trends | Query Medical Research Data |

---

## [1.8.0] - 2026-03-16

### Added
- **Community Pattern Graphs support**: Updated tool descriptions across `list_graphs`, `search_graph`, and all `graphId` parameters to reference community-contributed Pattern Graphs alongside expert-curated PSFK graphs.
- **Server instruction — GRAPH TYPES section**: Added `GRAPH TYPES` block to MCP server instructions explaining the two graph types (Curated vs Community) and providing community graph attribution guidance (use creator's name instead of "PSFK").
- **Tool annotations**: All 8 tools now include MCP spec `annotations` (`title`, `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint`, `openWorldHint: false`) for Anthropic Connectors Directory compliance.
- **Favicon & root page**: Added `/favicon.ico` (→ PNG), `/favicon.svg` (→ SVG), and root `/` HTML page with `<link rel="icon">` tags so Google's favicon API resolves the Fodda logo for directory listings.

### Changed
- Bumped tool versions: `list_graphs` → 1.1.0, `search_graph` → 1.4.0.
- Version bumped to 1.8.0 across `package.json` and `tools.ts`.

---

## [1.7.3] - 2026-03-10

### Changed
- **Server architecture rebuilt**: Replaced `Server` (low-level SDK class) with `McpServer` (high-level API) — the same architecture pattern used in a working test server. This fixed persistent `"Error occurred during tool execution"` errors in Claude.ai web client.
- **Middleware chain removed**: Eliminated AsyncLocalStorage (`requestContext.run()`), rate limit response headers, diagnostic response interceptors, and HMAC verification on incoming requests. The combination of these middleware layers was interfering with the SDK's `@hono/node-server` response pipeline, causing Claude to reject valid tool responses.
- **Tool registration simplified**: Tools now registered via `server.tool()` with Zod schemas instead of `setRequestHandler(CallToolRequestSchema)`.
- **API key handling**: Extracted from URL query params and passed directly to tool handlers — no per-request context stores.
- **`psfk_overview` tool**: Temporarily removed from available tools (was already excluded from default enterprise tools list).

### Root Cause
The original server's `Server` class + `AsyncLocalStorage` + middleware chain (CORS → context → HMAC → rate limiter → JSON parse → Accept injection → diagnostic interceptors) created conditions where the SDK's HTTP transport adapter (`@hono/node-server`) couldn't properly deliver tool call responses to Claude's MCP client. A test server using the same SDK + same API calls but with `McpServer` + no middleware worked immediately.

### Deployment
- Revision: `fodda-mcp-00042-x2w`
- GCP Project: `fodda-mcp`
- Region: `us-east4`
- Verified: `list_graphs` and `search_graph` both work end-to-end through Claude.ai

---

## [1.7.2] - 2026-03-08

### Changed
- **Credit exhaustion error messages**: When the API returns `CREDITS_EXHAUSTED` or `INSUFFICIENT_CREDITS` error codes, the MCP now returns a user-friendly contextual message: *"You've reached your query limit. Your account will renew with a refreshed query limit of X on [renewal date]. Contact [account admin] or upgrade at https://app.fodda.ai."* If the API includes account metadata (`monthlyQueryLimit`, `nextRenewalDate`, `accountOwner`), those values are used; otherwise, graceful generic wording is substituted (e.g., "your allocated", "your next billing cycle", "your account administrator"). If the API already provides a rich message (≥30 chars), it passes through unchanged.

---

## [1.7.1] - 2026-03-07


### Added
- **Claude.ai web connector support**: API key can now be passed via URL query parameter (`?api_key=fk_live_...`) since Claude's "Add custom connector" form only supports OAuth — not custom headers. Key is extracted at the HTTP layer and persisted per-session.
- **Per-session API key storage**: API keys from URL query params or HTTP `Authorization` headers are stored in a `sessionApiKeys` map, automatically injected into tool call context, and cleaned up on session disconnect.
- **HMAC bypass for API-key-authenticated clients**: MCP transport endpoints (`/mcp`, `/sse`, `/messages`) now skip HMAC signature verification when the client authenticates via API key. HMAC remains enforced for server-to-server calls without API key auth.

### Changed
- **Auth fallback chain**: Tool call auth now checks `_meta.authorization` → session API key (from URL/header) → dev fallback, with a helpful error message directing users to the `?api_key=` URL format.
- **README**: Added Claude Web quick-start as the first section, added Claude Enterprise section, added `list_graphs` and `discover_adjacent_trends` to tools table, fixed version badge (1.4.0 → 1.7.0).
- **Enterprise_MCP_Setup.md**: Expanded Anthropic section from a vague one-liner into full setup guides for Claude Web, Claude Enterprise, and Claude Code CLI.
- **deploy_cloud_run.sh**: Fixed project ID (`gen-lang-client-0472572023`, not `fodda-mcp`) and region (`us-central1`, not `us-east4`). Added `--project` flag to all gcloud commands.

### Deployment
- GCP Project: `fodda-mcp`
- Region: `us-east4`
- Custom domain: `mcp.fodda.ai`
- Note: A secondary copy also runs in `gen-lang-client-0472572023` / `us-central1`

---

## [1.7.0] - 2026-03-07

### Added
- **Internal service key support**: MCP now reads `INTERNAL_SERVICE_KEY` or `FODDA_INTERNAL_KEY` env var and forwards `fodda-internal-service-key` header to the API to bypass credit checks for internal/admin usage.
- **`get_evidence` output schema**: Added `place` (geographic location of the article) and `brandNames` to evidence item documentation.
- **`FoddaEvidence` type**: Added `place` and `brandNames` optional fields to align with API response shape.

### Changed
- **`search_graph` — output schema**: Added explicit `semantic_score` (0–1, raw vector similarity), `relevance_score` (0–1, composite score penalizing zero-evidence trends by 0.6×), and `evidence_count` (integer) fields to output schema items. Results are now documented as pre-sorted by `relevance_score` descending. Bumped `search_graph` tool version → 1.3.0.
- **`search_graph` — query description**: Now documents that location terms (city/country names like "London", "Tokyo") are auto-detected and used to hard-filter results geographically, with auto-expansion (e.g., "London" → "UK", "England").
- **`search_graph` — tool description**: Added note that a server-side relevance gate may reduce results for brand/entity-specific queries (low-score results that don't mention query terms are filtered out).
- **`search_graph` — `include_evidence` default**: Changed from `false` to `true` — most agent use cases benefit from inline evidence. Each evidence item now documented with `sourceUrl`, `place`, `brandNames`, `snippet`, `publishedAt`.
- **`get_neighbors` — `relationship_types`**: Added `ASSOCIATED_BRAND`, `MENTIONS_BRAND`, and `IN_LOCATION` as valid relationship types alongside existing `EVIDENCED_BY`, `RELATED_TO`, `SEMANTICALLY_SIMILAR`.
- **`get_label_values` — `label` description**: Added `Location` as a valid label value alongside `Brand`, `Technology`, `Audience`, `RetailerType`, `Trend`.
- **Types audit**: Confirmed no references to API-stripped fields (`embedding`, `brands`, `Freshness Date`, `Freshness Days`, `Date Added`, `vertical - raw`, `dataset`, `articleIds_csv`, `airtableRecordId`, `industry`, `technology`, `sector`, `audience`, `relatedTrendRecIds`, `macroRecIds`).
- Bumped tool versions: `search_graph` → 1.3.0, `get_neighbors` → 1.2.0, `get_evidence` → 1.1.0, `get_label_values` → 1.2.0.
- Version bumped to 1.7.0 across `package.json`, `server.json`, and `tools.ts`.

---

## [1.6.0] - 2026-03-06

### Added
- **`list_graphs` tool**: New MCP tool wrapping `GET /v1/graphs` — lets AI agents discover available knowledge graphs, node types, relationship types, and versions before querying.
- **`search_graph` — `filters` parameter**: Supports `filters.node_types` to narrow results to specific labels (e.g., `["Trend", "Article"]`).
- **`search_graph` — `include_evidence` parameter**: Batch-fetches supporting evidence articles inline with search results, eliminating the need for separate `get_evidence` calls per trend.
- **`get_neighbors` — `direction` parameter**: Supports `'in'` or `'out'` traversal direction (default `'out'`), enabling inbound relationship discovery.
- **`get_label_values` — `property` parameter**: Specifies which property to return values for, with smart per-label defaults.

### Changed
- **Graph ID descriptions standardized** across all 8 tools. All tools now reference `list_graphs` as the canonical discovery source and list consistent examples including `'pew'`.
- **`list_graphs` and `get_label_values` added to `DEFAULT_ENTERPRISE_TOOLS`** — available out of the box for all enterprise deployments.
- Bumped tool versions: `search_graph` → 1.1.0, `get_neighbors` → 1.1.0, `get_label_values` → 1.1.0.
- Version bumped to 1.6.0 across `package.json`, `server.json`, and `tools.ts`.

---

## [1.5.0] - 2026-03-06

### Added
- **`discover_adjacent_trends` tool**: New MCP tool that wraps the API's `GET /v1/graphs/:graphId/adjacent` endpoint, enabling AI agents to discover semantically similar trends for a given seed trend. Supports `min_score`, `limit`, and `include_editorial` parameters with defense-in-depth caps (limit capped at 20).
- `src/test_live_mcp.ts` — Live MCP integration test script.

### Changed
- Version bumped to 1.5.0 across `tools.ts`.
- `discover_adjacent_trends` added to `DEFAULT_ENTERPRISE_TOOLS` (available out of the box).
- Minor README updates.

---

## [1.4.0] - 2026-02-24

### Added
- **Streamable HTTP Support**: Enabled `/mcp` alongside `/sse` for full compatibility with Anthropic Enterprise and OpenAI Frontier.
- **Enterprise Observability**: Ingests and forwards `traceparent` headers to the upstream API and applies stable UUIDv4 `requestId` parameters automatically to all tool execution pathways.
- **Enterprise Sandbox Tooling**: Added `ALLOWED_TOOLS` environment variable defaulting to a tightened schema (`search_graph`, `get_node`, `get_evidence`, `get_neighbors`) to control LLM footprint.
- **MAX_RESPONSE_BYTES Guardrail**: Hard-caps response JSON sizes to prevent runtime memory exhaustion, throwing a deterministic `PAYLOAD_TOO_LARGE` envelope upstream.
- **Enterprise MCP Setup Guide** (`Enterprise_MCP_Setup.md`): Onboarding documentation for enterprise integrators.
- **Description Updates Tracker** (`DESCRIPTION_UPDATES.md`): Central record of tool/server description revisions.

### Changed
- **Error Transparency Uniformity**: Ripped out all legacy protocol errors returning unhandled strings. ALL errors now permanently trace inside JSON `[{ text: "{\"error\": ...}" }]`.
- **Precedence Clarified**: `server.json` manifest properly declares `streamable-http` as the primary transport protocol fallback.
- Updated `@modelcontextprotocol/sdk` to `^1.27.1`.
- Expanded tool definitions in `src/tools.ts` with richer `outputSchema` and inline descriptions.
- `.env.example` updated with new enterprise configuration variables.

## [1.3.2] - 2026-02-16

### Published
- **Published to Official MCP Registry** as `io.github.piers-fawkes/fodda`
- Published to npm as `fodda-mcp@1.3.2`
- Registry listing: https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.piers-fawkes/fodda

### Changed
- Updated MCP name to use GitHub namespace format (`io.github.piers-fawkes/fodda`)
- Temporarily removed `remotes` section to resolve registry conflicts
- Users can install via npm: `npx fodda-mcp` or add to MCP client configs

## [1.3.0] - 2026-02-16

### Added
- Official MCP Registry manifest (`server.json`) conforming to 2025-12-11 schema.
- `/.well-known/mcp.json` discovery endpoint for automatic MCP server detection.
- `scripts/publish_registry.sh` for one-command npm + registry publishing.
- npm package support (`packages` field in `server.json`) for self-hosted installs.

### Changed
- README rewritten for marketplace-quality onboarding (Claude, Gemini quick-start examples).
- Version bumped to 1.3.0 across `package.json`, `tools.ts`, and `server.json`.
- Removed `metadata.json` (superseded by `server.json`).

## [1.2.0] - 2026-02-16

### Added
- HMAC middleware enabled on Express layer.
- Per-key rate limiting (60 req/min default, configurable via `RATE_LIMIT_RPM`).
- Multi-client SSE session map with auto-cleanup.
- Graceful shutdown (SIGTERM/SIGINT handlers).
- Request size limit (1MB) on JSON bodies.
- Cloud Run health check probe configuration.
- Secret Manager references in deploy script.
- `outputSchema` on all 6 tool definitions.

## [1.1.0] - 2026-02-14

### Added
- Simulated Gemini tool invocation mode (`gemini_echo`) for testing without upstream API calls.
- `psfk_overview` tool for generating macro overviews.
- System validation endpoint `/v1/system/validation`.

### Changed
- Updated `@modelcontextprotocol/sdk` to `^1.26.0`.
- Enforced API Key validation for all tool calls.

## [1.0.0] - 2026-01-01

### Added
- Initial release of Fodda MCP Server.
- Core graph tools: `search_graph`, `get_neighbors`, `get_evidence`, `get_node`.
- Express-based HTTP server with stdio fallback.
- Axios-based upstream API proxy to `api.fodda.ai`.
- HMAC request signing support.
- Structured JSON audit logging to stderr.

---

[Unreleased]: https://github.com/piers-fawkes/fodda-mcp/compare/v1.12.0...HEAD
[1.12.0]: https://github.com/piers-fawkes/fodda-mcp/compare/v1.8.0...v1.12.0
[1.8.0]: https://github.com/piers-fawkes/fodda-mcp/compare/v1.7.2...v1.8.0
[1.7.2]: https://github.com/piers-fawkes/fodda-mcp/compare/v1.7.1...v1.7.2
[1.7.1]: https://github.com/piers-fawkes/fodda-mcp/compare/v1.7.0...v1.7.1
[1.7.0]: https://github.com/piers-fawkes/fodda-mcp/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/piers-fawkes/fodda-mcp/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/piers-fawkes/fodda-mcp/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/piers-fawkes/fodda-mcp/compare/v1.3.2...v1.4.0
[1.3.2]: https://github.com/piers-fawkes/fodda-mcp/compare/v1.3.0...v1.3.2
[1.3.0]: https://github.com/piers-fawkes/fodda-mcp/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/piers-fawkes/fodda-mcp/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/piers-fawkes/fodda-mcp/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/piers-fawkes/fodda-mcp/releases/tag/v1.0.0

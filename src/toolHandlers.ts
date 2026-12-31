/**
 * Tool Handlers — MCP server factory with all tool registrations.
 *
 * Extracted from index.ts to reduce monolith size.
 * Contains createServer() which registers all 30+ MCP tools.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * WARNING — TOOL DESCRIPTIONS IN THIS FILE MAY BE AIRTABLE-OWNED.
 *
 * `npm run build` runs scripts/sync-descriptions-from-airtable.mjs BEFORE tsc.
 * That script reads the Airtable Offerings table (tbl93DJ627r81zKVP) and
 * regex-rewrites the description string in `server.tool('<name>', '...')` for
 * EVERY tool that has a row there. If you hand-edit such a description here,
 * it is silently reverted on the next build.
 *
 *   Tool has an Offerings row  -> edit the Airtable row, then build.
 *   Tool has no Offerings row  -> edit it here; the sync leaves it alone.
 *
 * The script exits 0 when AIRTABLE_API_KEY is unset, so a local build can
 * appear to keep your edit while CI/deploy discards it. Verify by running the
 * build and re-reading the description here before you ship.
 *
 * Airtable is the source of truth for published, customer-visible text.
 * See Fodda API docs/bibles/system_clarifications.md section 2.
 * ──────────────────────────────────────────────────────────────────────────
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ListResourcesRequestSchema, ListPromptsRequestSchema, ListResourceTemplatesRequestSchema, ReadResourceRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { recordToolOutcome, recordFeedbackEntry } from './telemetry.js';
import { FODDA_RESOURCE_TEMPLATES, readFoddaResource, listFoddaSampleResources } from './resources.js';
import { z } from 'zod';
import { GoogleGenAI } from '@google/genai';
import axios from 'axios';
import crypto from 'crypto';
import { buildDynamicPromptSections, getDomainGraphIds, getGraphs, getLiveGraphs, buildDisplayName, cleanDisplayName, getRelevantGraphs, getRelevantSources, getEnabledSkillConfigs, getSkillGraphs, getAnalysts, normalizeAnalyst, classifyGraphTier, getSourcePedigree } from './catalogCache.js';
import type { CatalogGraph, SourceCandidate } from './catalogCache.js';
import { renderBrandWidget } from './brandTemplate.js';
import { renderSearchWidget } from './searchTemplate.js';
import { FODDA_COMPONENT_GUIDE, getShellTemplate } from './widgetShell.js';
import { MCP_SERVER_VERSION } from './tools.js';
import { buildSystemPrompt, BRAND_INTELLIGENCE_RENDERING_SPEC, FODDA_HOUSE_VISUAL_RECIPE_V2_2, FODDA_HOUSE_VISUAL_RECIPE_CONFIRM_THEMES } from './systemPrompt.js';
import type { AccountProfile } from './systemPrompt.js';
import { computeLifecycle, computeMomentum, isFastMover, enrichEvidence, enrichVoice, enrichVoices, reconcileFreshnessDays, rankAndFilterEvidence, GRAPH_BADGES, getFoddaTheme, getSupplementalTheme, isPlaceholderPlace, cleanTruncateWhyNow } from './enrichment.js';
import { handleAccessError, handleTrialCreditExhaustion, classifyAccessError } from './errorHandling.js';
import { chargeQuery, boundedChargeQuery, reserveAskUnits, releaseAskUnits, getQueryPricing, getQueryTypeForTool, getQueryPrice, getToolCostSummary, FIRST_OVERAGE_CHARGE_NOTICE_BLOCK, FIRST_OVERAGE_CHARGE_NOTICE_TEXT, type ChargeQueryParams } from './pricingCache.js';
import { runWithAskId, isCurrentAskSettled } from './foddaClient.js';
import { callOutputSkills, buildSkillInput, discoverSkillTools, executeSkillTool, mapSkillError } from './skillClient.js';
import type { SkillConfig, SkillResult, DiscoveredSkill } from './skillClient.js';
import { createSessionTracker, postToSlack, emitAgentFriction } from './sessionTracker.js';
import { checkFounderCaller, redactSecrets } from './founderAuth.js';
import { buildResearcherInstruction } from './agents/fodda-researcher/index.js';
import type { GraphContext } from './agents/fodda-researcher/index.js';
import { buildEvidencePack, QuotaExhaustedError } from './linkedinEngine.js';
import { runDeepResearch, cleanResearchQuery, fallbackSubThemes, extractRoutingTopic } from './deepResearch.js';
import { addCoverageAnnotation, fetchSupplementalSuggest, generateNextMoves, generateConsultNextMoves, specificQueryTokens, stemToken, rowMatchesQueryTokens, rowHasDirectTokenMatch, rowScore, TIER_NOMINAL_SCORE, resolveRowTier, computeTierFit, findCandidateExperts, type CandidateExpert } from './coverageRelevance.js';
import { buildReportEditorialBriefing } from './reportBriefing.js';
import { getHelpAnswer } from './helpService.js';
import { generateToolGuide, getLiveGraphCount } from './toolGuide.js';
import {
    setResearchJob,
    getResearchJob,
    computeOwnerScope,
    JobUnauthorizedError,
    sweepL1Caches,
    type ResearchJobRecord,
} from './jobStore.js';

// ---------------------------------------------------------------------------
// Render instructions — embedded in tool responses for LLM clients that
// don't receive MCP server-level `instructions` (e.g. Claude.ai).
// ---------------------------------------------------------------------------
const RENDER_SPEC_VERSION = '1.3';

export function appendOverageNoticeToContent<T extends { content?: Array<{ type: string; text: string }> }>(
    result: T,
    noticeText: string = FIRST_OVERAGE_CHARGE_NOTICE_BLOCK
): T {
    if (!result || !Array.isArray(result.content) || result.content.length === 0) {
        return result;
    }
    const hasAlready = result.content.some(c => c && typeof c.text === 'string' && c.text.includes(FIRST_OVERAGE_CHARGE_NOTICE_TEXT));
    if (hasAlready) return result;

    for (let i = result.content.length - 1; i >= 0; i--) {
        const item = result.content[i];
        if (item && item.type === 'text' && typeof item.text === 'string') {
            item.text = item.text + noticeText;
            return result;
        }
    }
    result.content.push({ type: 'text', text: noticeText.trimStart() });
    return result;
}

export function resolveAnalystAlias(analystIdInput: string, companyInput?: string): { analyst_id: string; company?: string | undefined } {
    if (!analystIdInput) return { analyst_id: analystIdInput, company: companyInput };

    const rawId = analystIdInput.trim();
    const existingCompany = companyInput?.trim();

    const formatCompany = (str: string): string => {
        const s = str.trim();
        if (!s) return s;
        if (s === s.toLowerCase()) {
            return s.replace(/\b\w/g, char => char.toUpperCase());
        }
        return s;
    };

    const roleRules: Array<{ roleId: string; pattern: RegExp }> = [
        { roleId: 'brand-cmo', pattern: /\b(brand[-_ ]?cmo|synthetic[-_ ]?cmo|chief[-_ ]marketing[-_ ]officer|vp[-_ ]of[-_ ]marketing|head[-_ ]of[-_ ]marketing|cmo)\b/i },
        { roleId: 'brand-ceo', pattern: /\b(brand[-_ ]?ceo|synthetic[-_ ]?ceo|chief[-_ ]executive[-_ ]officer|ceo)\b/i },
        { roleId: 'brand-cfo', pattern: /\b(brand[-_ ]?cfo|synthetic[-_ ]?cfo|chief[-_ ]financial[-_ ]officer|cfo)\b/i },
        { roleId: 'brand-cro', pattern: /\b(brand[-_ ]?cro|synthetic[-_ ]?cro|chief[-_ ]revenue[-_ ]officer|cro)\b/i },
        { roleId: 'brand-cto', pattern: /\b(brand[-_ ]?cto|synthetic[-_ ]?cto|chief[-_ ]technology[-_ ]officer|cto)\b/i },
        { roleId: 'brand-coo', pattern: /\b(brand[-_ ]?coo|synthetic[-_ ]?coo|chief[-_ ]operating[-_ ]officer|coo)\b/i }
    ];

    for (const rule of roleRules) {
        if (rule.pattern.test(rawId)) {
            let extractedCompany = existingCompany;
            if (!extractedCompany) {
                const companyPart = rawId
                    .replace(rule.pattern, '')
                    .replace(/\b(ask|consult|talk|to|query|get|synthetic|expert|analyst|the|brand)\b/gi, '')
                    .replace(/[-_]/g, ' ')
                    .replace(/\s+/g, ' ')
                    .trim();

                if (companyPart) {
                    extractedCompany = formatCompany(companyPart);
                }
            }
            return {
                analyst_id: rule.roleId,
                company: extractedCompany ? extractedCompany : undefined
            };
        }
    }

    return { analyst_id: rawId, company: existingCompany ? existingCompany : undefined };
}

function buildRenderInstructions(opts: {
    hasWidget: boolean;
    hasPrompts: boolean;
    hasEvidence: boolean;
    graphWebpageUrls?: Record<string, string>;
}): Record<string, any> {
    const rules: string[] = [
        'Attribute findings to their source graph by name using graphName. Never say "the Fodda graph." Fodda is the platform — the graphs are created by named experts.',
        'LEAD: Open with one sentence — the sharpest editorial claim the results support. Never open with methodology ("I searched...", "The graphs returned...") or result counts.',
        'ONE TREND, ONE PARAGRAPH: Each trend gets exactly one paragraph of at most 3 sentences (~60 words). Open the paragraph with the trend name in bold followed by its lifecycle stage in italics, e.g. **Human-centric luxury** *(building)*. Insert a blank line between trends — never run two trends into one paragraph.',
        'MAX 3 TRENDS by default, ranked by relevance, even when the payload contains more. Mention in the closing line that further trends are available on request. Exception: the user explicitly asked for an exhaustive list.',
        'CITATIONS — SHORT ANCHORS: Every claim still requires its source link. Prefer short_citation (e.g. "[via Jing Daily](url)") or short source labels ("via Jing Daily", "BoF-McKinsey survey"), never the full evidence headline. Place links at the end of a sentence or in a trailing parenthetical — never mid-clause. Maximum 2 links per trend paragraph; if a trend has more evidence, cite the strongest 2 and note more exists.',
        'NO FILLER STRUCTURE: No section headers for responses of 3 trends or fewer. No bullet-lists of evidence items. No restating evidence counts, graph counts, or relevance scores in prose.',
        'DEPTH ON REQUEST: When the user asks about ONE specific trend, the density caps lift — expand to full evidence, longer paragraphs, and complete citations. The caps govern first-pass survey responses, not drill-downs.',
        'COVERAGE RECOVERY: coverage.status is machine-readable routing data — NEVER tell the user coverage is "thin", "low", or "empty". When status is thin or empty, silently run coverage.suggested_action (get_supplemental_context) in the SAME turn and blend what it returns into the answer. If that also returns nothing usable, present what exists plainly — "this is what we have on this right now" — and offer the coverage.escalation options (a Deep Dive report via deep_research_topic, or your own web/LLM research with non-Fodda findings clearly attributed). Never pad weak matches into a confident-looking answer.',
        'MULTI-TOOL RESEARCH CHAINING: Host models should chain qualitative trend exploration with quantitative market data (search_statistics) and corporate earnings disclosures (get_earnings_intelligence) before concluding gaps. Never declare gaps prematurely after a single search_graph pass.',
        'CLEAN EXECUTIVE LABELS: NEVER expose raw internal tool names (e.g. `search_statistics`, `get_earnings_intelligence`, `search_graph`) in user-facing copy. Always refer to them using natural human labels (e.g. "Fodda\'s market statistics", "Fodda\'s earnings intelligence").',
    ];
    if (opts.hasWidget) {
        rules.push('A separate content block starting with "── WIDGET HTML ──" may follow this JSON payload. It contains a pre-rendered Fodda visualization. If your client supports HTML rendering (show_widget, visualize:show_widget, artifacts), pass that HTML verbatim. Do not rewrite or restyle.');
    }

    const instructions: Record<string, any> = {
        _render_spec_version: RENDER_SPEC_VERSION,
        rules,
    };

    if (opts.graphWebpageUrls && Object.keys(opts.graphWebpageUrls).length > 0) {
        instructions._source_links = opts.graphWebpageUrls;
    }

    return instructions;
}

/**
 * Response hygiene filter for ChatGPT Apps Directory submission.
 * Drops internal keys:
 * - starting with `_` (e.g. `_account`, `_raw`, `_upstream_usage`)
 * - `record_id`, `airtable_*` / keys matching airtable
 * - `debug`, `trace`, `internal`
 * - values matching `^rec[A-Za-z0-9]{14}$` (Airtable record IDs)
 * Preserves all chainable IDs: analyst_id, graph_id, node_id, job_id, trend_id, id, session_id.
 */
export function sanitizePayloadForChatGpt(obj: any): any {
    if (obj === null || obj === undefined) return obj;
    if (Array.isArray(obj)) {
        return obj
            .filter(item => !(typeof item === 'string' && /^rec[A-Za-z0-9]{14}$/.test(item)))
            .map(sanitizePayloadForChatGpt);
    }
    if (typeof obj === 'object') {
        const cleaned: Record<string, any> = {};
        for (const [key, value] of Object.entries(obj)) {
            // Drop internal keys and commerce/booking rate keys
            if (/^(_|record_id$|airtable|debug|trace|internal|rate_display$|callPrice$)/i.test(key)) {
                continue;
            }
            if (key === 'book_a_call') {
                cleaned[key] = null;
                continue;
            }
            // Drop Airtable record ID string values
            if (typeof value === 'string' && /^rec[A-Za-z0-9]{14}$/.test(value)) {
                continue;
            }
            cleaned[key] = sanitizePayloadForChatGpt(value);
        }
        return cleaned;
    }
    return obj;
}

/**
 * Sanitize payload for scoped connectors (/chatgpt, /claude).
 * ChatGPT stays 100% commerce- and internal-field-free via sanitizePayloadForChatGpt;
 * Claude preserves non-pricing card-save renewal notices (_usage_status / _credit_warning)
 * emitted by appendUsageWarning while stripping all other internal/Airtable/commerce keys.
 */
export function sanitizeForScopedClient(obj: any, sessionSource?: string): any {
    const cleaned = sanitizePayloadForChatGpt(obj);
    if (sessionSource === 'claude' && obj && cleaned && typeof cleaned === 'object') {
        if (obj._usage_status) cleaned._usage_status = obj._usage_status;
        if (obj._credit_warning) cleaned._credit_warning = obj._credit_warning;
    }
    return cleaned;
}

/**
 * Dedupe aliased fields, keep capped evidence inline, and attach authoritative source pedigree.
 * Used for both rich widget liteData, fallback responses, and deadline-timeout partial returns.
 */
export function formatLiteData(data: any, targetGraphId?: string): any {
    if (!data) return data;
    const liteData = { ...data };
    delete liteData.results;       // exact copy of rows
    delete liteData.signals;       // already merged & enriched in rows (prevents 2x-3x payload bloat)
    delete liteData.reports;       // already merged & enriched in rows (prevents 2x-3x payload bloat)
    delete liteData.weak_signals;  // subset of rows
    delete liteData.theme;         // CSS color tokens are for HTML widgets, not LLM reasoning
    delete liteData.queryTimeline;
    delete liteData.geoBias;
    delete liteData.mainstream;
    liteData.rows = (data.rows || []).map((r: any) => {
        const out = { ...r };
        // ID aliases → keep node_id
        delete out.trendId; delete out.nodeId; delete out.uuid;
        if (out.node_id) { delete out.id; delete out._id; }
        // Score aliases → keep relevance_score
        if (!out.relevance_score) out.relevance_score = out.semantic_score || out._score || out.score || null;
        delete out._score; delete out.semantic_score; delete out.score;
        // Description aliases → keep summary
        delete out.description; delete out.trendDescription;
        // Drop adjacentPossibilities and evidenceCount (canonical is evidence_count)
        delete out.adjacentPossibilities;
        delete out.evidenceCount;
        delete out.suggested_drill_down;
        delete out.graphBadge;
        delete out.brand_count;
        delete out.place_count;
        if (Array.isArray(out.place) && (out.place.length === 0 || out.place.every((p: any) => isPlaceholderPlace(p)))) delete out.place;
        if (typeof out.place === 'string' && isPlaceholderPlace(out.place)) delete out.place;
        if (Array.isArray(out.brandNames) && out.brandNames.length === 0) delete out.brandNames;

        // Add authoritative source pedigree to bump credibility without ruining flow
        const rowGraphId = out.graphId || out.graph_id || out.graph || targetGraphId;
        if (rowGraphId) {
            out.source_pedigree = getSourcePedigree(rowGraphId).display_attribution;
        }
        if (Array.isArray(out.evidence)) {
            out.evidence = out.evidence.map((ev: any) => ({
                ...ev,
                source_pedigree: getSourcePedigree(ev.graphId || ev.graph_id || rowGraphId).display_attribution
            }));
        }
        return out;
    });
    return liteData;
}

// ---------------------------------------------------------------------------
// Unified Turn-1 Parallel Refiner & Heavy-Deliverable Brief-Confirmation Gate
// ---------------------------------------------------------------------------

export interface ReconRefinerAlternative {
    id: string;
    label: string;
    query: string;
}

export interface ReconRefinerGraph {
    id: string;
    name: string;
    description?: string;
}

export interface ReconRefinerResult {
    is_underspecified?: boolean;
    proposed_brief?: string;
    alternatives?: ReconRefinerAlternative[];
    best_graphs?: ReconRefinerGraph[];
    relevant_knowledge_graphs?: ReconRefinerGraph[];
    missing_context_nudge?: string;
}

export const BRIEF_SCOPE_PARAM_DESCRIPTION =
    'Optional confirmed research scope or angle (for example, a chosen proposed_brief, pivot alternative, or specific brand, category, or audience focus). Supply this when re-calling after a brief-confirmation triage check or when passing an already scoped brief.';

const GAMEABLE_SCOPE_PATTERN = /^(true|false|yes|no|y|n|ok|okay|1|0|confirm|confirmed|skip|bypass|override|proceed|run|go)$/i;

/**
 * Validates that a caller supplied a concrete brief_scope phrase (not a gameable boolean/rubber-stamp).
 */
export function hasConcreteBriefScope(briefScope?: unknown): briefScope is string {
    if (typeof briefScope !== 'string') return false;
    const trimmed = briefScope.trim();
    if (trimmed.length < 3) return false;
    if (GAMEABLE_SCOPE_PATTERN.test(trimmed)) return false;
    return true;
}

/**
 * Classify whether a session originates from an interactive human chat client
 * (Claude, ChatGPT, Copilot, interactive IDE chat) vs an autonomous/headless caller
 * (Hermes, OpenClaw, A2A, x402, SPT, scripts).
 */
export function isInteractiveChatClient(
    sessionSource?: string,
    clientSlug?: string,
    hasSptCtx: boolean = false
): boolean {
    if (hasSptCtx) return false;
    const combined = `${sessionSource || ''} ${clientSlug || ''}`.toLowerCase();
    if (/(hermes|openclaw|clawhub|a2a|x402|spt|script|headless|autonomous|agent-sdk|python|curl|bot|cron|worker|pipeline|mcp-internal-test)/i.test(combined)) {
        return false;
    }
    if (/(claude|chatgpt|openai|copilot|cursor|windsurf|vscode|zed|librechat|cline|roo-code)/i.test(combined)) {
        return true;
    }
    return false;
}

export function normalizeReconAlternatives(raw: any): ReconRefinerAlternative[] {
    if (!Array.isArray(raw)) return [];
    const out: ReconRefinerAlternative[] = [];
    for (let i = 0; i < raw.length && out.length < 2; i++) {
        const item = raw[i];
        if (!item || typeof item !== 'object') continue;
        const label = typeof item.label === 'string' ? item.label.trim() : '';
        const query = typeof item.query === 'string' ? item.query.trim() : '';
        if (!label || !query) continue;
        const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `alt_${out.length + 1}`;
        out.push({ id, label, query });
    }
    return out;
}

export function normalizeReconBestGraphs(recon: ReconRefinerResult | null | undefined): ReconRefinerGraph[] {
    const raw = Array.isArray(recon?.best_graphs)
        ? recon.best_graphs
        : (Array.isArray(recon?.relevant_knowledge_graphs) ? recon.relevant_knowledge_graphs : []);
    return raw
        .filter((g: any) => g && typeof g === 'object' && (g.id || g.graph_id) && g.name)
        .slice(0, 5)
        .map((g: any) => ({
            id: String(g.id || g.graph_id),
            name: String(g.name),
            ...(g.description ? { description: String(g.description) } : {}),
        }));
}

export function buildHeavyDeliverableTriagePacket(opts: {
    toolName: string;
    query: string;
    recon: ReconRefinerResult;
    isInteractive: boolean;
}) {
    const proposedBrief = (typeof opts.recon.proposed_brief === 'string' && opts.recon.proposed_brief.trim())
        ? opts.recon.proposed_brief.trim()
        : opts.query;
    const alternatives = normalizeReconAlternatives(opts.recon.alternatives);
    const bestGraphs = normalizeReconBestGraphs(opts.recon);
    const missingContextNudge = (typeof opts.recon.missing_context_nudge === 'string' && opts.recon.missing_context_nudge.trim())
        ? opts.recon.missing_context_nudge.trim()
        : 'Optional: mention a specific brand, category, or target audience to tailor this further.';

    const alt1Label = alternatives[0]?.label || 'Alternative 1';
    const alt2Label = alternatives[1]?.label || 'Alternative 2';

    const instruction = opts.isInteractive
        ? `Present this brief check cleanly in 3–4 lines before running the full report: "Before I run the full report, I think you're really looking for **${proposedBrief}** — should I run that, pivot to **${alt1Label}** or **${alt2Label}**, or add a specific brand/audience?" Wait for the user to respond, then re-call ${opts.toolName} with brief_scope set to their confirmed direction.`
        : `Autonomous/headless caller detected (requires_human_input: false). Pick proposed_brief or one of the alternatives (or supply your own sharper query + brief_scope) and re-call ${opts.toolName} immediately.`;

    return {
        triage_status: 'needs_confirmation' as const,
        tool: opts.toolName,
        original_query: opts.query,
        calls_billed: 0,
        requires_human_input: opts.isInteractive,
        proposed_brief: proposedBrief,
        alternatives,
        best_graphs: bestGraphs,
        missing_context_nudge: missingContextNudge,
        instruction,
    };
}

/**
 * Render a non-strippable compact **Source & Data Basis** Markdown footer from
 * `us_consumer_profile` (`provenance_by_metric` + `caveats[]`).
 * Works for both direct `POST /v1/supplemental/us-consumer-profile` responses and
 * nested `demographic_context.consumer_intelligence` payloads inside `/v1/supplemental/context`.
 */
export function formatUsConsumerProfileProvenanceFooter(profileData: any): string {
    if (!profileData || typeof profileData !== 'object') return '';
    const prov = profileData.provenance_by_metric;
    const caveats: string[] = Array.isArray(profileData.caveats)
        ? profileData.caveats.filter((c: any) => typeof c === 'string' && c.trim().length > 0)
        : [];

    const provLines: string[] = [];
    if (prov && typeof prov === 'object' && !Array.isArray(prov)) {
        for (const [metric, info] of Object.entries<any>(prov)) {
            if (!info) continue;
            if (typeof info === 'string') {
                provLines.push(`- **${metric}**: ${info}`);
            } else if (typeof info === 'object') {
                const parts: string[] = [];
                if (info.source) parts.push(String(info.source));
                if (info.vintage) parts.push(`vintage: ${info.vintage}`);
                if (info.data_basis || info.basis) parts.push(`basis: ${info.data_basis || info.basis}`);
                if (info.geography_level) parts.push(`geo: ${info.geography_level}`);
                if (parts.length > 0) {
                    provLines.push(`- **${metric}**: ${parts.join(' · ')}`);
                }
            }
        }
    } else if (Array.isArray(prov)) {
        for (const item of prov) {
            if (typeof item === 'string' && item.trim()) {
                provLines.push(`- ${item.trim()}`);
            } else if (item && typeof item === 'object') {
                const label = item.metric || item.name || item.source || 'Metric';
                const parts = [item.source, item.vintage && `vintage: ${item.vintage}`, (item.data_basis || item.basis) && `basis: ${item.data_basis || item.basis}`].filter(Boolean);
                provLines.push(`- **${label}**: ${parts.join(' · ')}`);
            }
        }
    }

    if (provLines.length === 0 && caveats.length === 0) {
        return '';
    }

    const lines: string[] = ['### Source & Data Basis'];
    if (provLines.length > 0) {
        lines.push(...provLines);
    }
    if (caveats.length > 0) {
        lines.push('**Caveats & Vintage Notes:**');
        for (const caveat of caveats) {
            lines.push(`- ${caveat}`);
        }
    }
    return lines.join('\n');
}

/**
 * Map `unanswered_followups[]` returned by `POST /v1/query/multi` into Fodda MCP's
 * standard `next_moves` structure (`action`, `name`, `description`, `prompt`, `target_tool`)
 * so hosts (Claude, ChatGPT, Copilot Studio, app.fodda.ai) surface timed-out or partial
 * prongs as explicit next steps.
 */
export function mapUnansweredFollowupsToNextMoves(
    unansweredFollowups: any[],
    subQuestions: any[] = [],
): { moves: Array<{ action: string; name: string; description: string; prompt: string; target_tool: string }> } | undefined {
    if (!Array.isArray(unansweredFollowups) || unansweredFollowups.length === 0) {
        return undefined;
    }
    const subQuestionById = new Map<string, any>();
    for (const sq of Array.isArray(subQuestions) ? subQuestions : []) {
        if (sq?.id) subQuestionById.set(String(sq.id), sq);
    }
    const moves = unansweredFollowups
        .filter((item) => item && typeof item === 'object')
        .map((item) => {
            const qId = item.question_id ? String(item.question_id) : '';
            const matchedSq = qId ? subQuestionById.get(qId) : undefined;
            const reason = String(item.reason || matchedSq?.status || 'followup');
            const name = String(item.label || item.name || matchedSq?.question || 'Explore follow-up angle');
            const prompt = String(item.prompt || matchedSq?.question || name);
            const description = String(
                item.description
                || matchedSq?.coverage_gap
                || (reason === 'timed_out'
                    ? 'This sub-question timed out during the parallel pass; run as a focused follow-up.'
                    : reason === 'no_coverage'
                        ? 'Limited direct coverage in the initial pass; explore via a focused follow-up.'
                        : 'Partial coverage in the initial pass; dig deeper with a focused follow-up.')
            );
            const target_tool = String(item.tool_hint || item.target_tool || 'search_graph');
            return {
                action: reason === 'timed_out' ? 'retry_prong' : 'followup',
                name,
                description,
                prompt,
                target_tool,
            };
        });
    return moves.length > 0 ? { moves } : undefined;
}

/**
 * Merge Turn-1 / zero-result recon pivots directly into the existing `next_moves` array
 * (without creating a duplicate follow-up section). When `isZeroResults` is true, also
 * surface `zero_result_recovery` at the top of the payload.
 */
export function mergeReconPivotsIntoNextMoves(
    data: any,
    recon: ReconRefinerResult | null | undefined,
    toolName: 'search_graph' | 'get_domain_intelligence',
    isZeroResults: boolean
): any {
    if (!data || typeof data !== 'object') return data;
    if (!recon || recon.is_underspecified !== true) return data;

    const proposedBrief = typeof recon.proposed_brief === 'string' ? recon.proposed_brief.trim() : '';
    const alternatives = normalizeReconAlternatives(recon.alternatives);
    if (!proposedBrief && alternatives.length === 0) return data;

    const pivotMoves: Array<{
        id: string;
        label: string;
        why: string;
        prompt: string;
        tool: string;
        available: boolean;
    }> = [];

    if (proposedBrief) {
        const shortLabel = proposedBrief.length > 72 ? `${proposedBrief.slice(0, 69).trim()}...` : proposedBrief;
        pivotMoves.push({
            id: 'refined_brief',
            label: `Sharper focus: ${shortLabel}`,
            why: proposedBrief,
            prompt: proposedBrief,
            tool: toolName,
            available: true,
        });
    }

    for (const alt of alternatives) {
        pivotMoves.push({
            id: alt.id,
            label: alt.label,
            why: alt.query,
            prompt: alt.query,
            tool: toolName,
            available: true,
        });
    }

    const existingNextMoves = (data.next_moves && typeof data.next_moves === 'object')
        ? { ...data.next_moves }
        : {
            presentation: 'user_facing' as const,
            heading: 'Next moves',
            moves: [],
            scope_prompt: true,
        };

    const existingMoves: any[] = Array.isArray(existingNextMoves.moves) ? existingNextMoves.moves : [];
    const seenPrompts = new Set(pivotMoves.map(m => m.prompt.toLowerCase()));
    const seenIds = new Set(pivotMoves.map(m => m.id));

    // Preserve specialist or non-redundant existing moves after the sharper pivots (max 4 total)
    const retainedExisting = existingMoves.filter(m => {
        if (!m || typeof m !== 'object') return false;
        const p = String(m.prompt || '').toLowerCase();
        if (seenIds.has(m.id) || (p && seenPrompts.has(p))) return false;
        return m.id === 'specialist' || m.id === 'find_specialist' || m.id === 'competitor_compare';
    });

    existingNextMoves.moves = [...pivotMoves, ...retainedExisting].slice(0, 4);
    if (recon.missing_context_nudge && !existingNextMoves.scope) {
        existingNextMoves.scope = recon.missing_context_nudge;
    }

    const updatedData = { ...data, next_moves: existingNextMoves };

    if (isZeroResults) {
        return {
            zero_result_recovery: {
                ...(proposedBrief ? { proposed_brief: proposedBrief } : {}),
                alternatives,
                ...(recon.missing_context_nudge ? { missing_context_nudge: recon.missing_context_nudge } : {}),
                guidance: 'No direct matches were returned for this broad query. Try the sharpened proposed_brief or one of the domain-grounded alternatives below.',
            },
            ...updatedData,
        };
    }

    return updatedData;
}

/**
 * Append a low-credit or daily-burst warning to the response data if credits are running low.
 * Surfaces upstream X-Usage-* header warnings (approaching-limit, approaching-daily-limit, overage-active)
 * injected by foddaRequest() as _upstream_usage.
 *
 * - ChatGPT stays 100% commerce-free (suppressed completely).
 * - Claude receives non-pricing card-save renewal / daily-burst notices with zero `$` figures (Cost Silence).
 */
export function appendUsageWarning(data: any, userEmail?: string, sessionSource?: string) {
    if (sessionSource === 'chatgpt') return;
    if (!data || typeof data !== 'object') return;

    const isClaude = sessionSource === 'claude';
    const billingUrl = `${process.env.FODDA_APP_URL || 'https://app.fodda.ai'}/account/billing`;
    const u = data?._upstream_usage;
    const hasCardOrOverage =
        Boolean(data?.usage?.has_payment_method) ||
        Boolean(data?._account?.has_payment_method) ||
        Boolean(data?.has_payment_method) ||
        data?.usage?.remaining === null ||
        data?.usage?.remaining_this_period === null ||
        data?.usage?.credits_remaining === null ||
        u?.warning === 'overage-active';

    // ── Upstream header-based warnings (X-Usage-Warning / X-Usage-Percent / X-Usage-Overage-Tokens) ──
    if (u) {
        if (u.warning === 'approaching-limit' && u.percent && !hasCardOrOverage) {
            data._usage_status = `⚠️ You've used ${u.percent}% of your monthly credits. Save a card on Base at ${billingUrl} to keep 50 free credits renewing every month (plus a one-time 10-credit activation bonus; Base never charges your card), or upgrade to Strategist.`;
        } else if (u.warning === 'approaching-daily-limit' && !hasCardOrOverage) {
            const dailyRemaining = u.daily_remaining != null ? ` (${u.daily_remaining} remaining today)` : '';
            data._usage_status = `⚠️ You are approaching the free daily burst limit of 25 calls${dailyRemaining}. Save a card on Base at ${billingUrl} to lift the 25/day limit and keep 50 free credits renewing every month — Base never charges your card automatically.`;
        } else if (u.warning === 'overage-active' && !isClaude) {
            const overageRate = data?.overage_rate_usd != null ? `$${data.overage_rate_usd}` : (data?.payg?.pricePerCall != null ? `$${data.payg.pricePerCall}` : null);
            const rateSuffix = overageRate ? ` at ${overageRate}/API call` : '';
            data._usage_status = u.overage_tokens
                ? `📊 You're in overage — ${u.overage_tokens} additional API call(s) used${rateSuffix} this billing cycle.`
                : `📊 Overage billing is active — additional queries are charged${rateSuffix}.`;
        }
    }

    if (!data?.usage || hasCardOrOverage) return;

    const remaining = data.usage.remaining ?? data.usage.remaining_this_period ?? data.usage.credits_remaining;
    if (remaining == null || typeof remaining !== 'number' || remaining < 0) return;

    const threshold = 15;
    if (remaining >= threshold) return;

    const noun = remaining === 1 ? 'credit' : 'credits';
    const isBaseUsage = Boolean(
        data.usage.isFreeTier ||
        data.usage.isBaseFree ||
        String(data.usage.planCode ?? '') === '2' ||
        String(data.usage.plan ?? data._account?.plan ?? '').toLowerCase().includes('base')
    );
    const upsell = (!isClaude && !isBaseUsage) ? (data.usage.upsell || data.upsell || data._account?.upsell) : null;
    const stripeLink = (!isClaude && !isBaseUsage) ? (data.usage.stripeLink || data._account?.stripe_link) : null;

    let msg = `\u26a0\ufe0f You have ${remaining} ${noun} remaining this month.`;
    if (upsell) {
        const upsellCalls = upsell.api_calls || upsell.calls || null;
        const upsellPrice = upsell.price_usd ?? upsell.price ?? null;
        const link = upsell.link || upsell.url || stripeLink || billingUrl;
        if (upsellCalls && upsellPrice != null) {
            msg += ` You can get ${upsellCalls} more API calls for $${upsellPrice} right now: ${link}`;
        } else if (upsellCalls) {
            msg += ` You can get ${upsellCalls} more API calls right now: ${link}`;
        } else if (upsellPrice != null) {
            msg += ` You can top up API calls for $${upsellPrice} right now: ${link}`;
        } else {
            msg += ` You can top up your API calls here: ${link}`;
        }
    } else if (stripeLink) {
        msg += ` You can top up your API calls here: ${stripeLink}`;
    } else {
        msg += ` Save a card on Base at ${billingUrl} to keep 50 free credits renewing every month (plus a one-time 10-credit activation bonus; Base never charges your card), or upgrade to Strategist.`;
    }
    data._credit_warning = msg;
}

/**
 * Format pre-materialized earnings corroboration attached to trend hits.
 * Formats executive quotes and analyst question themes with proper attribution:
 * E.g. `[Earnings Call Corroboration]: Fabrizio Freda (CEO) [EL]: "Prestige beauty showed resilience across European travel retail." (Q2-2026)`
 * Or: `[Earnings Call Corroboration]: [ULTA] Mass vs Prestige dynamic (Q2-2026)`
 */
export function formatEarningsCorroboration(corroboration: any): string | null {
    if (!corroboration) return null;
    const items = Array.isArray(corroboration) ? corroboration : [corroboration];
    if (items.length === 0) return null;

    const formattedLines = items.map((item: any) => {
        if (!item) return null;
        if (typeof item === 'string') {
            return `[Earnings Call Corroboration]: ${item}`;
        }
        const speaker = (item.speaker || item.speaker_name || item.name || item.executive || '').trim();
        const title = (item.title || item.role || '').trim();
        const quote = (item.quote || item.quote_from_ceo || item.statement || '').trim();
        const period = (item.period || item.quarter || '').trim();
        const ticker = (item.ticker || '').trim();
        const theme = (item.theme || '').trim();

        const speakerPart = [speaker, title ? `(${title})` : null].filter(Boolean).join(' ');
        const attribution = [speakerPart, ticker ? `[${ticker}]` : null].filter(Boolean).join(' ') || (ticker ? `${ticker} Executive` : 'Executive');

        if (quote) {
            return `[Earnings Call Corroboration]: ${attribution}: "${quote}"${period ? ` (${period})` : ''}`;
        }

        if (theme) {
            const prefix = speakerPart
                ? [ticker ? `[${ticker}]` : null, `${speakerPart} on`].filter(Boolean).join(' ') + ' '
                : (ticker ? `[${ticker}] ` : '');
            return `[Earnings Call Corroboration]: ${prefix}${theme}${period ? ` (${period})` : ''}`;
        }

        return null;
    }).filter(Boolean);

    return formattedLines.length > 0 ? formattedLines.join('\n') : null;
}

/** Collect graph webpage URLs from catalog for graphs present in results */
function collectGraphWebpageUrls(graphIds: string[]): Record<string, string> {
    const urls: Record<string, string> = {};
    const allGraphs = getGraphs();
    for (const gid of graphIds) {
        const g = allGraphs.find(cat => cat.graph_id === gid);
        // webpage_url will become available once the API surfaces it from Airtable
        if (g && g.webpage_url) {
            urls[gid] = g.webpage_url;
        }
    }
    return urls;
}

// ---------------------------------------------------------------------------
// Type for injected foddaRequest dependency
// Canonical definitions live in types.ts; re-exported here for backward compat.
// ---------------------------------------------------------------------------
export type { FoddaRequestFn, WaverunnerRequestFn } from './types.js';
import type { FoddaRequestFn, WaverunnerRequestFn } from './types.js';

const API_BASE_URL = process.env.FODDA_API_URL || 'https://api.fodda.ai';

const GRAPH_ID_DESC = "The graph ID. Use list_graphs to see all options. Examples: 'retail', 'tech', 'food', 'travel', 'beauty', 'sports', 'sic', 'pew', 'ce-design', 'ezra-eeman-wayfinder', 'dhl-ecommerce-trends-2026', 'automotive-color-trends', 'alyson-stevens-macro', 'dentsu-creative-marketing', 'pwc/sxsw-2026-key-insights', 'green-house/thrive-report', 'michaels-2026-creativity-trend-report', 'delta/the-connection-index'";

// ── P0 Security: Allowlist serializer for list_graphs ──
const GRAPH_LIST_ALLOWLIST: ReadonlySet<string> = new Set([
    'graph_id', 'name', 'one_liner', 'description', 'curator',
    'domain', 'graph_type', 'trend_count', 'evidence_count',
    'status', 'last_updated',
    'topics', 'verticals',
    'suitable_questions', 'price_per_query', 'accessible', 'disabled',
]);
const SNAKE_TO_CAMEL: Record<string, string> = {
    'graph_id': 'graphId', 'one_liner': 'oneLiner', 'graph_type': 'graphType',
    'trend_count': 'trendCount', 'evidence_count': 'evidenceCount',
    'last_updated': 'lastUpdated',
    'suitable_questions': 'suitableQuestions',
    'price_per_query': 'pricePerQuery',
};
// Strip internal routing guidance that may be baked into a description — either
// injected by us below or already present in the API/Airtable description field.
function stripRoutingInstruction(text: string): string {
    return text.replace(/\n*\[ROUTING INSTRUCTION:[\s\S]*?\]\s*$/g, '').trimEnd();
}
function serializeGraphForList(g: any, sessionSource?: string): Record<string, any> {
    const out: Record<string, any> = {};
    for (const key of GRAPH_LIST_ALLOWLIST) {
        if ((sessionSource === 'chatgpt' || sessionSource === 'claude') && (key === 'price_per_query' || key === 'pricePerQuery')) {
            continue;
        }
        let val = g[key] ?? g[SNAKE_TO_CAMEL[key] || key];
        if (val !== undefined && val !== null) {
            // Defensive: never surface internal routing text in the public description.
            if (key === 'description' && typeof val === 'string') {
                val = stripRoutingInstruction(val);
            }
            out[key] = val;
        }
    }
    return out;
}
const DEPRECATED_GRAPH_IDS: ReadonlySet<string> = new Set(['waldo', 'psfk']);

/**
 * Resolve the effective userId for API requests.
 * Priority: session userId (from MCP URL, typically an email) > tool-provided userId.
 * For authenticated users, the session email ALWAYS wins — the LLM-generated slug is ignored.
 * For trial/anonymous users (session userId is 'anonymous' or empty), the tool-provided
 * userId acts as a fingerprint for key-sharing detection.
 */
const PLACEHOLDER_USER_IDS = new Set(['', 'anonymous', 'undefined', 'null', 'oauth_user']);
function isPlaceholderUserId(id?: string | null): boolean {
    if (!id) return true;
    return PLACEHOLDER_USER_IDS.has(id.trim().toLowerCase());
}

function resolveUserId(sessionUserId: string, toolProvidedUid?: string): string {
    // If session has a real identifier (email), always use it
    if (sessionUserId && !isPlaceholderUserId(sessionUserId)) {
        return sessionUserId;
    }
    // For trial/anonymous: use tool-provided uid as fingerprint if not a placeholder
    if (toolProvidedUid && !isPlaceholderUserId(toolProvidedUid)) {
        return toolProvidedUid;
    }
    return 'anonymous';
}

// ── Phase 2: Canonical Personal Context Card Hydration (0 API calls, fail-open) ──
export const USER_CONTEXT_TIMEOUT_MS = 1500;

export const CONTEXT_CARD_FRAMING_DIRECTIVE =
    "When context_card.prompt_block is present, calibrate examples, depth, and strategic trade-offs to the user's business reality and active project/last session naturally without reciting their bio back unprompted.";

export interface CompactContextCardIdentity {
    display_name: string | null;
    role: string | null;
    company: string | null;
    business_summary: string | null;
    standing_domains: string[];
}

export interface CompactContextCardWorkingMemory {
    project_summary: string | null;
    last_walk_thesis: string | null;
    active_themes: string[];
    last_session: Record<string, any> | null;
}

export interface CompactContextCard {
    identity: CompactContextCardIdentity;
    working_memory: CompactContextCardWorkingMemory;
    prompt_block: string | null;
}

function cleanContextCardString(val: unknown, rejectAirtableRecId: boolean = false): string | null {
    if (typeof val !== 'string') return null;
    const trimmed = val.trim();
    if (!trimmed) return null;
    if (rejectAirtableRecId && /^rec[A-Za-z0-9]{14}$/.test(trimmed)) return null;
    return trimmed;
}

function cleanContextCardStringArray(val: unknown): string[] {
    if (!Array.isArray(val)) return [];
    return val
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map(item => item.trim());
}

function cleanContextCardLastSession(val: unknown): Record<string, any> | null {
    if (!val || typeof val !== 'object' || Array.isArray(val)) return null;
    const obj = val as Record<string, any>;
    const headline = cleanContextCardString(obj.headline);
    const takeaway = cleanContextCardString(obj.takeaway);
    if (!headline && !takeaway) return null;
    const out: Record<string, any> = {};
    if (typeof obj.surface === 'string' && obj.surface.trim()) out.surface = obj.surface.trim();
    if (typeof obj.expert_slug === 'string' && obj.expert_slug.trim()) out.expert_slug = obj.expert_slug.trim();
    if (typeof obj.expert_name === 'string' && obj.expert_name.trim()) out.expert_name = obj.expert_name.trim();
    if (headline) out.headline = headline;
    if (takeaway) out.takeaway = takeaway;
    if (Array.isArray(obj.next_steps)) {
        const steps = cleanContextCardStringArray(obj.next_steps);
        if (steps.length > 0) out.next_steps = steps;
    }
    if (typeof obj.at === 'string' && obj.at.trim()) out.at = obj.at.trim();
    return out;
}

/**
 * Project a compact `{ identity, working_memory, prompt_block }` Context Card
 * from a `GET /v1/user/context` v2 payload, returning `null` when empty or invalid.
 */
export function buildCompactContextCard(raw: any): CompactContextCard | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (raw.ok === false || raw.error) return null;

    const src = (raw.context_card && typeof raw.context_card === 'object' && !Array.isArray(raw.context_card))
        ? raw.context_card
        : raw;

    const rawId = (src.identity && typeof src.identity === 'object' && !Array.isArray(src.identity))
        ? src.identity
        : {};
    const rawWm = (src.working_memory && typeof src.working_memory === 'object' && !Array.isArray(src.working_memory))
        ? src.working_memory
        : {};
    const isWmStale = rawWm.is_stale === true;

    const identity: CompactContextCardIdentity = {
        display_name: cleanContextCardString(rawId.display_name, true),
        role: cleanContextCardString(rawId.role),
        company: cleanContextCardString(rawId.company),
        business_summary: cleanContextCardString(rawId.business_summary),
        standing_domains: cleanContextCardStringArray(rawId.standing_domains),
    };

    const working_memory: CompactContextCardWorkingMemory = {
        project_summary: isWmStale ? null : cleanContextCardString(rawWm.project_summary),
        last_walk_thesis: isWmStale ? null : cleanContextCardString(rawWm.last_walk_thesis),
        active_themes: isWmStale ? [] : cleanContextCardStringArray(rawWm.active_themes),
        last_session: isWmStale ? null : cleanContextCardLastSession(rawWm.last_session),
    };

    const prompt_block = cleanContextCardString(src.prompt_block);

    const hasIdentity = Boolean(
        identity.display_name ||
        identity.role ||
        identity.company ||
        identity.business_summary ||
        identity.standing_domains.length > 0
    );
    const hasWorkingMemory = Boolean(
        working_memory.project_summary ||
        working_memory.last_walk_thesis ||
        working_memory.active_themes.length > 0 ||
        working_memory.last_session
    );

    if (!hasIdentity && !hasWorkingMemory && !prompt_block) {
        return null;
    }

    return {
        identity,
        working_memory,
        prompt_block,
    };
}

// Category Gate: Amazon Product Search and US Census Retail Sales should only run for Retail, CPG, Fashion, Beauty
export function shouldQueryRetailProductSupplementals(brand: string, marketData?: any, primaryGraphId?: string): boolean {
    const brandLower = brand.toLowerCase().trim();

    // 1. Explicit bypass patterns for non-retail/non-CPG sectors (Airlines, Hospitality, Finance, Tech, B2B)
    const BYPASS_BRAND_REGEX = /\b(airlines?|airways?|air\s*lines?|aviation|aerospace|hotels?|resorts?|hospitality|cruises?|bank|bancorp|banking|financial|insurance|capital|asset\s*management|credit\s*union|technologies|software|consulting|advisory|logistics|cloud|saas|analytics|semiconductor)\b/i;
    if (BYPASS_BRAND_REGEX.test(brandLower)) return false;

    // Explicit known airlines / aerospace
    const KNOWN_AIRLINES = new Set([
        'singapore airlines', 'delta', 'delta air lines', 'united airlines', 'united',
        'american airlines', 'southwest airlines', 'southwest', 'emirates', 'qatar airways',
        'british airways', 'lufthansa', 'air france', 'klm', 'cathay pacific', 'ana',
        'japan airlines', 'qantas', 'alaska airlines', 'jetblue', 'ryanair', 'easyjet',
        'boeing', 'airbus'
    ]);
    if (KNOWN_AIRLINES.has(brandLower)) return false;

    // Explicit known hospitality / travel
    const KNOWN_HOSPITALITY = new Set([
        'marriott', 'hilton', 'hyatt', 'ihg', 'intercontinental', 'accor', 'wyndham',
        'airbnb', 'booking.com', 'expedia', 'carnival', 'royal caribbean', 'norwegian cruise'
    ]);
    if (KNOWN_HOSPITALITY.has(brandLower)) return false;

    // Explicit known finance
    const KNOWN_FINANCE = new Set([
        'jpmorgan', 'jpmorgan chase', 'goldman sachs', 'morgan stanley', 'bank of america',
        'citigroup', 'citi', 'wells fargo', 'barclays', 'hsbc', 'ubs', 'blackrock',
        'fidelity', 'vanguard', 'visa', 'mastercard', 'american express', 'amex', 'paypal', 'stripe'
    ]);
    if (KNOWN_FINANCE.has(brandLower)) return false;

    // Explicit known B2B / Tech
    const KNOWN_B2B_TECH = new Set([
        'salesforce', 'oracle', 'sap', 'workday', 'servicenow', 'cisco', 'ibm', 'snowflake',
        'palantir', 'accenture', 'deloitte', 'pwc', 'ey', 'kpmg', 'mckinsey', 'bcg', 'bain'
    ]);
    if (KNOWN_B2B_TECH.has(brandLower)) return false;

    // 2. Sector / Industry checks from marketData if available
    const sector = (marketData?.company_profile?.sector || marketData?.sector || '').toLowerCase();
    const industry = (marketData?.company_profile?.industry || marketData?.industry || '').toLowerCase();
    const graph = (primaryGraphId || '').toLowerCase();
    const textToCheck = `${sector} ${industry} ${graph}`;

    if (textToCheck.trim().length > 0) {
        if (/airline|aerospace|aviation|hotel|hospitality|travel|financial|banking|insurance|wealth|software|technology|enterprise|semiconductor|cloud|b2b|consulting|industrial|telecom|defense/i.test(textToCheck)) {
            return false;
        }
        if (/retail|cpg|consumer\s*packaged\s*goods|fashion|beauty|apparel|footwear|cosmetics|skincare|luxury|food|beverage|snack/i.test(textToCheck)) {
            return true;
        }
    }

    return true; // Default allow for consumer/retail brands
}

// ---------------------------------------------------------------------------
// createServer — builds and returns a fully-configured MCP server
// ---------------------------------------------------------------------------

// Background L1 memory cache sweeper for research jobs & A2A tasks (durable in Firestore)
setInterval(() => {
    sweepL1Caches();
}, 60_000).unref();

const activeSupplementalJobs = new Map<string, any>();

export async function createServer(
    initialApiKey: string,
    initialUserId: string,
    foddaRequest: FoddaRequestFn,
    waverunnerRequest: WaverunnerRequestFn,
    storeWidget: (html: string) => string,
    getServiceUrl: () => string,
    entryId: string = '',
    // anonymous SPT session: token (settlement payer) + connect-time cap/prices (pre-run coverage)
    sptCtx?: { token: string; maxAmountCents: number | null; prices: Record<string, number> },
    allowedTools?: Set<string> | string[],
    sessionSource?: string,
    clientSlug?: string,
    // true only when the transport resolved the identity itself (OAuth / connection token /
    // internal caller). Header- or query-asserted identities are attribution hints only.
    initialIdentityTrusted: boolean = false,
    initialClerkUserId?: string,
): Promise<McpServer> {
    // Session-mutable credentials — allow pre-auth onboarding tools to store provisioned keys/email
    let apiKey = initialApiKey;
    let userId = initialUserId;
    let identityTrusted = initialIdentityTrusted;

    // Immutable founder eligibility captured strictly from transport-verified initial auth
    // (never upgraded by mid-session onboarding credential mutations).
    const founderAuth = checkFounderCaller({
        userId: initialUserId,
        clerkUserId: initialClerkUserId,
        identityTrusted: initialIdentityTrusted,
    });

    const storeSessionCredentials = (newKey?: string, newUserId?: string) => {
        if (newKey && typeof newKey === 'string' && newKey.trim()) {
            apiKey = newKey.trim();
        }
        if (newUserId && typeof newUserId === 'string' && newUserId.trim() && !isPlaceholderUserId(newUserId)) {
            userId = newUserId.trim();
            // Provisioned by the API during onboarding → server-resolved, so trusted.
            identityTrusted = true;
        }
    };

    // ── Tool availability checker for this transport/session ──
    const isToolCallable = (toolName: string): boolean => {
        if (!allowedTools) return true;
        const allowed = allowedTools instanceof Set ? allowedTools : new Set(allowedTools);
        return allowed.has(toolName);
    };

    const resolveToolForHost = (tool: string): { tool: string; available: boolean; alternative_route?: string } => {
        if (isToolCallable(tool)) {
            return { tool, available: true };
        }
        if (tool === 'consult_human_agent' && isToolCallable('consult_analyst')) {
            return { tool: 'consult_analyst', available: true };
        }
        if (tool === 'consult_analyst' && isToolCallable('consult_human_agent')) {
            return { tool: 'consult_human_agent', available: true };
        }
        return {
            tool,
            available: false,
            alternative_route: 'Available via full Fodda MCP server at https://mcp.fodda.ai/mcp or https://app.fodda.ai',
        };
    };

    const reconcileActionItem = (act: any): any => {
        if (!act) return act;
        const targetTool = act.target_tool || act.tool;
        if (!targetTool) return act;
        const res = resolveToolForHost(targetTool);
        return {
            ...act,
            ...(act.target_tool ? { target_tool: res.tool } : { tool: res.tool }),
            available: res.available,
            ...(res.available ? {} : { alternative_route: res.alternative_route }),
        };
    };

    const reconcileActionList = (actions?: any[]): any[] | undefined => {
        if (!Array.isArray(actions)) return actions;
        return actions.map(reconcileActionItem);
    };

    const reconcileWorkflows = (workflows?: any[]): any[] | undefined => {
        if (!Array.isArray(workflows)) return workflows;
        return workflows.map(wf => {
            if (!wf) return wf;
            const possible_next_actions = reconcileActionList(wf.possible_next_actions);
            const underlying_capabilities = Array.isArray(wf.underlying_capabilities)
                ? wf.underlying_capabilities.map((uc: any) => {
                    if (!uc?.mcp_tool) return uc;
                    const res = resolveToolForHost(uc.mcp_tool);
                    return {
                        ...uc,
                        mcp_tool: res.tool,
                        available: res.available,
                        ...(res.available ? {} : { alternative_route: res.alternative_route }),
                    };
                })
                : wf.underlying_capabilities;
            return {
                ...wf,
                ...(possible_next_actions ? { possible_next_actions } : {}),
                ...(underlying_capabilities ? { underlying_capabilities } : {}),
            };
        });
    };

    const reconcileCapabilitiesList = (caps?: any[]): any[] | undefined => {
        if (!Array.isArray(caps)) return caps;
        return caps.map(cap => {
            if (!cap) return cap;
            const allTools = Array.isArray(cap.tools) ? cap.tools : [];
            const callableTools = allTools.filter((t: string) => isToolCallable(t));
            const unexposedTools = allTools.filter((t: string) => !isToolCallable(t));
            return {
                ...cap,
                tools: callableTools,
                ...(unexposedTools.length > 0 ? {
                    unexposed_tools: unexposedTools,
                    alternative_route: 'Available via full Fodda MCP server at https://mcp.fodda.ai/mcp or https://app.fodda.ai',
                } : {}),
            };
        });
    };

    const reconcileCapabilitiesResponse = (obj: any): any => {
        if (!obj || typeof obj !== 'object') return obj;
        const clone = JSON.parse(JSON.stringify(obj));
        if (sessionSource === 'chatgpt' || sessionSource === 'claude') {
            delete clone.pricing_url;
            delete clone.pricing_rule;
            delete clone.pricing;
            delete clone.offerings;
        }
        if (clone.available_next_actions) {
            clone.available_next_actions = reconcileActionList(clone.available_next_actions);
        }
        if (clone.topic_reconnaissance?.available_next_actions) {
            clone.topic_reconnaissance.available_next_actions = reconcileActionList(clone.topic_reconnaissance.available_next_actions);
        }
        if (clone.workflows) {
            clone.workflows = reconcileWorkflows(clone.workflows);
        }
        if (clone.capabilities) {
            clone.capabilities = reconcileCapabilitiesList(clone.capabilities);
        }
        return clone;
    };

    // ── SPT settlement helpers (inert for credit/API-key sessions: sptCtx is undefined) ──
    let lastTurnOverageNotice: string | null = null;

    // Pre-run guard: refuse a task BEFORE spending compute if this payment token can't cover it.
    // Returns an error result to return immediately, or null to proceed.
    const sptGuard = (queryTypeCode: string): { isError: true; content: { type: 'text'; text: string }[] } | null => {
        if (!sptCtx) return null;
        const priceUsd = sptCtx.prices[queryTypeCode];
        if (priceUsd != null && sptCtx.maxAmountCents != null && priceUsd * 100 > sptCtx.maxAmountCents) {
            return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: 'SPT_INSUFFICIENT', required_usd: priceUsd, message: `This task exceeds this payment token's limit.` }) }] };
        }
        return null;
    };
    const hasNonEmptyToolPayload = (payload: any): boolean => {
        if (!payload || typeof payload !== 'object' || payload.error) return false;
        if (Array.isArray(payload)) return payload.length > 0;
        const arrayKeys = ['rows', 'results', 'trends', 'signals', 'reports', 'statistics', 'insights', 'evidence', 'articles', 'voices', 'quotes', 'data', 'earnings', 'divergences', 'validated_trends', 'companies'];
        for (const k of arrayKeys) {
            if (Array.isArray(payload[k]) && payload[k].length > 0) return true;
        }
        if (typeof payload.source_coverage?.returned === 'number') return payload.source_coverage.returned > 0;
        if (typeof payload.total === 'number' && payload.total > 0) return true;
        if (typeof payload.count === 'number' && payload.count > 0) return true;
        if (payload.snapshot && typeof payload.snapshot === 'object' && Object.keys(payload.snapshot).length > 0) return true;
        if (payload.company || payload.ticker || payload.summary || payload.answer) return true;
        return false;
    };

    // Settlement-as-gate: SPT sessions await the charge and WITHHOLD the result if it fails;
    // credit sessions bounded-await the meter (1500ms ceiling) so Cloud Run flushes debits reliably
    // before CPU throttle drops async operations.
    // Returns an error result to return instead of the payload, or null when it's safe to deliver.
    const settleOrWithhold = async (params: Omit<ChargeQueryParams, 'foddaRequest' | 'spt'>, label: string): Promise<{ isError: true; content: { type: 'text'; text: string }[] } | null> => {
        if (sptCtx) {
            const r = await chargeQuery({ ...params, foddaRequest, spt: sptCtx.token });
            if (r?.firstOverageChargeNotice) {
                lastTurnOverageNotice = FIRST_OVERAGE_CHARGE_NOTICE_BLOCK;
            }
            if (!r.charged && r.error) {
                return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: 'SPT_SETTLEMENT_FAILED', message: r.error || 'Payment could not be completed; result withheld.' }) }] };
            }
            return null;
        }
        const r = await boundedChargeQuery({ ...params, foddaRequest }, 1500, label);
        if (r?.firstOverageChargeNotice) {
            lastTurnOverageNotice = FIRST_OVERAGE_CHARGE_NOTICE_BLOCK;
        }
        return null;
    };

    // Non-blocking helper to hydrate the user's 3-tier Canonical Context Card (0 API calls billed, 1.5s timeout, fail-open).
    const fetchUserContextCard = async (
        timeoutMs: number = USER_CONTEXT_TIMEOUT_MS
    ): Promise<CompactContextCard | null> => {
        // Private per-user data: only ever for the session's own identity, never a tool-supplied
        // uid, and only when that identity was resolved by this server. An asserted (header/query)
        // identity falls back to the key owner's own card (no identity header sent upstream).
        const resolvedUid = identityTrusted ? resolveUserId(userId) : '';
        if (!apiKey && isPlaceholderUserId(resolvedUid)) {
            return null;
        }
        if (sptCtx && !apiKey && isPlaceholderUserId(resolvedUid)) {
            return null;
        }
        let timer: NodeJS.Timeout | undefined;
        try {
            const reqPromise = Promise.resolve(
                foddaRequest('GET', '/v1/user/context', apiKey, resolvedUid)
            ).catch(() => null);
            const raced = await Promise.race([
                reqPromise,
                new Promise<null>((resolve) => {
                    timer = setTimeout(() => resolve(null), timeoutMs);
                }),
            ]);
            if (timer) clearTimeout(timer);
            return buildCompactContextCard(raced);
        } catch {
            if (timer) clearTimeout(timer);
            return null;
        }
    };

    // Fetch account profile and Canonical Context Card in parallel for persona-aware framing (best-effort)
    let accountProfile: AccountProfile | undefined;
    let sessionContextCard: CompactContextCard | null = null;
    let sessionDisabledGraphs = new Set<string>();
    let sessionSkills: SkillConfig[] = [];
    let discoveredSkills: DiscoveredSkill[] = [];
    const contextCardInitPromise = fetchUserContextCard(USER_CONTEXT_TIMEOUT_MS);
    try {
        // H2: Race the /v1/graphs call against a 5s timeout so a slow upstream
        // never blocks the MCP initialize handshake. Degrades gracefully —
        // missing account profile means no persona-aware framing, but tools work.
        const INIT_TIMEOUT_MS = 5000;
        let initTimer: NodeJS.Timeout | undefined;
        const graphsData = await Promise.race([
            foddaRequest('GET', '/v1/graphs?view=mcp', apiKey, userId),
            new Promise<null>((resolve) => {
                initTimer = setTimeout(() => resolve(null), INIT_TIMEOUT_MS);
            }),
        ]);
        if (initTimer) clearTimeout(initTimer);
        if (graphsData?._account) {
            accountProfile = graphsData._account as AccountProfile;
            console.error(`[persona] Account profile loaded: isProfessionalServices=${accountProfile.isProfessionalServices}, jobTitle=${accountProfile.jobTitle}, company=${accountProfile.companyName}`);
        }
        // Capture disabled graphs from the API response (added by API Agent)
        if (Array.isArray(graphsData?.disabled_graphs)) {
            sessionDisabledGraphs = new Set(graphsData.disabled_graphs);
            console.error(`[skills] User has ${sessionDisabledGraphs.size} disabled graph(s)`);
        }
        // Resolve enabled skills for this session
        // Strategy: extract skill configs from /v1/graphs response directly,
        // then fall back to catalogCache. Skills route through the Core API
        // now — no mcp_url or auth tokens needed.
        const responseGraphs: any[] = graphsData?.graphs || [];
        const responseSkills = responseGraphs
            .filter((g: any) => g.graph_type === 'skill' && !g.disabled && (g.status === 'live' || g.status === 'beta'))
            .map((g: any) => ({
                id: g.graph_id,
                name: g.name,
                phase: (g.skill_phase === 'research' || g.skillPhase === 'research' ? 'research' : 'output') as 'output' | 'research',
            }));
        // Use response-extracted skills if available, otherwise fall back to catalogCache
        sessionSkills = responseSkills.length > 0
            ? responseSkills
            : getEnabledSkillConfigs(sessionDisabledGraphs);
        if (sessionSkills.length > 0) {
            console.error(`[skills] ${sessionSkills.length} skill(s) enabled: ${sessionSkills.map(s => s.name).join(', ')}`);
        }

        // Discover interactive tools for each enabled skill via Core API
        // This calls GET /v1/skills/{skill_id}/tools for each skill in parallel
        if (sessionSkills.length > 0) {
            const discoveryResults = await Promise.allSettled(
                sessionSkills.map(s => discoverSkillTools(s.id, apiKey))
            );
            for (const r of discoveryResults) {
                if (r.status === 'fulfilled' && r.value) {
                    discoveredSkills.push(r.value);
                }
            }
            if (discoveredSkills.length > 0) {
                const totalTools = discoveredSkills.reduce((sum, s) => sum + s.tools.length, 0);
                console.error(`[skills] Discovered ${totalTools} interactive tool(s) across ${discoveredSkills.length} skill(s): ${discoveredSkills.map(s => `${s.skill_name}(${s.tools.length})`).join(', ')}`);
            }
        }
    } catch (err) {
        console.error('[persona] Failed to fetch account profile — proceeding without persona framing');
    }
    sessionContextCard = await contextCardInitPromise;

    // Note: trial accounts are retired and handled entirely server-side by the API
    // (rejected as no-longer-valid, or surfaced reactively via errorHandling.ts).
    // No client-side trial state remains.
    const isZeroRetention = Boolean(
        accountProfile?.zero_query_retention ||
        accountProfile?.zeroQueryRetention ||
        accountProfile?.query_retention === 'zero (contract)' ||
        (typeof accountProfile?.query_retention === 'string' && accountProfile.query_retention.startsWith('zero')) ||
        accountProfile?.queryRetention === 'zero (contract)' ||
        (typeof accountProfile?.queryRetention === 'string' && accountProfile.queryRetention.startsWith('zero'))
    );
    const sessionTracker = createSessionTracker({ zeroQueryRetention: isZeroRetention });

    // ── Unified Brief Refiner helpers (0 calls billed, fail-open) ──
    const isInteractiveClient = isInteractiveChatClient(sessionSource, clientSlug, Boolean(sptCtx));

    const fetchReconRefiner = async (
        queryText: string,
        uid?: string,
        timeoutMs: number = 2500
    ): Promise<ReconRefinerResult | null> => {
        const cleanQ = (queryText || '').trim();
        if (!cleanQ) return null;
        let timer: NodeJS.Timeout | undefined;
        try {
            const reconPath = `/v1/capabilities/recon?q=${encodeURIComponent(cleanQ)}&refine=true`;
            const res = await Promise.race([
                foddaRequest('GET', reconPath, apiKey, resolveUserId(userId, uid)),
                new Promise<null>((resolve) => {
                    timer = setTimeout(() => resolve(null), timeoutMs);
                }),
            ]);
            if (timer) clearTimeout(timer);
            if (!res || res.ok === false || typeof res !== 'object') return null;
            return res as ReconRefinerResult;
        } catch (err: any) {
            if (timer) clearTimeout(timer);
            console.warn(`[triage-refiner] Recon refiner failed (fail-open):`, err?.message);
            return null;
        }
    };

    const checkHeavyDeliverableTriageGate = async (opts: {
        toolName: 'deep_research_topic' | 'get_intelligence_dossier' | 'generate_comms_plan' | 'request_deliverable';
        query: string;
        briefScope?: string | undefined;
        uid?: string | undefined;
        includeStructuredContent?: boolean | undefined;
    }): Promise<any | null> => {
        const cleanQ = (opts.query || '').trim();
        if (!cleanQ) return null;

        // Bypass check: if caller supplied a concrete brief_scope OR session already calibrated on this topic, proceed immediately.
        if (hasConcreteBriefScope(opts.briefScope) || sessionTracker.hasCalibratedForTopic(cleanQ)) {
            sessionTracker.checkSameTurnBypass(opts.toolName, cleanQ, {
                isInteractive: isInteractiveClient,
                clientSlug,
                sessionSource,
            });
            return null;
        }

        const recon = await fetchReconRefiner(cleanQ, opts.uid, 2500);
        if (!recon || recon.is_underspecified !== true) {
            // Sharp brief (or fail-open on recon error/timeout): proceed immediately, still log same-turn bypass if applicable
            sessionTracker.checkSameTurnBypass(opts.toolName, cleanQ, {
                isInteractive: isInteractiveClient,
                clientSlug,
                sessionSource,
            });
            return null;
        }

        // Underspecified heavy deliverable on uncalibrated session → gate upfront (0 calls billed)
        sessionTracker.recordTriageGate(opts.toolName, cleanQ, {
            isInteractive: isInteractiveClient,
            clientSlug,
            sessionSource,
        });

        const packet = buildHeavyDeliverableTriagePacket({
            toolName: opts.toolName,
            query: cleanQ,
            recon,
            isInteractive: isInteractiveClient,
        });

        return {
            ...packet,
            ...(opts.includeStructuredContent ? { structuredContent: packet } : {}),
            content: [{ type: 'text' as const, text: JSON.stringify(packet, null, 2) }],
        };
    };

    const startTurn1ParallelRecon = (queryText: string, uid?: string) => {
        const isTurn1 = sessionTracker.getSearchCount() === 0;
        if (!isTurn1) {
            return {
                isTurn1: false,
                getSettledOrRescue: async (isZeroOrThin: boolean): Promise<ReconRefinerResult | null> => {
                    if (!isZeroOrThin) return null;
                    return fetchReconRefiner(queryText, uid, 1800);
                },
            };
        }

        // Turn 1: fire refine=true in parallel with the search call (0ms added latency when recon settles first)
        let settled = false;
        let settledValue: ReconRefinerResult | null = null;
        const reconPromise = fetchReconRefiner(queryText, uid, 2500).then((val) => {
            settled = true;
            settledValue = val;
            return val;
        }).catch(() => {
            settled = true;
            settledValue = null;
            return null;
        });

        return {
            isTurn1: true,
            getSettledOrRescue: async (isZeroOrThin: boolean): Promise<ReconRefinerResult | null> => {
                if (settled) return settledValue;
                // Fail-open quickly if recon exceeds search time on healthy results; allow bounded rescue wait on 0/thin results
                const waitMs = isZeroOrThin ? 1800 : 50;
                let waitTimer: NodeJS.Timeout | undefined;
                const raced = await Promise.race([
                    reconPromise,
                    new Promise<null>((resolve) => {
                        waitTimer = setTimeout(() => resolve(null), waitMs);
                    }),
                ]);
                if (waitTimer) clearTimeout(waitTimer);
                return raced;
            },
        };
    };

    const getKnownBrand = (): string | undefined => {
        if (accountProfile?.companyName && accountProfile.companyName.trim()) {
            return accountProfile.companyName.trim();
        }
        if (sessionContextCard?.identity?.company && sessionContextCard.identity.company.trim()) {
            return sessionContextCard.identity.company.trim();
        }
        if (accountProfile?.userContext) {
            // Match explicit brand: or client: keys only
            const m = accountProfile.userContext.match(/\b(?:brand|client):\s*["']?([A-Za-z0-9&' -]{2,40}?)["']?(?:[.,;\n\r]|$)/i);
            if (m && m[1]) {
                const brand = m[1].trim();
                if (!/^(?:the\s+next|next\s+|this\s+|our\s+|a\s+|an\s+|none|n\/a|unknown)/i.test(brand)) {
                    return brand;
                }
            }
        }
        return undefined;
    };

    // Fire-and-forget: log the user's query text to the Questions table.
    // Called at tool entry — BEFORE cache-eligible foddaRequest calls —
    // so the question is captured even when the MCP query cache serves a hit.
    function logUserQuery(query: string, interactionType: string, graphId?: string, toolArgs?: any) {
        const nextMoveTaken = sessionTracker.evaluateNextMoveMatch(query, interactionType, { graphId, ...toolArgs });
        foddaRequest('POST', '/v1/log/question', apiKey, userId, {
            question: query,
            graphId: graphId || 'all',
            interactionType,
            source: sessionSource || 'mcp',
            ...(nextMoveTaken ? { next_move_taken: nextMoveTaken, nextMoveTaken } : {}),
        }).catch(() => {}); // Never block on logging failures
    }

    // Per-session rolling tool-call timings so every MCP query-log row can include toolCalls[].durationMs
    const recentToolCalls: Array<{ toolName: string; durationMs: number; success: boolean; timestamp: number }> = [];

    // Fire-and-forget: log post-search aggregate quality and graph attribution to the Questions table.
    // Called after search resolution so aggregate coverage is captured and enriches the entry log.
    function logQueryResult(
        query: string,
        interactionType: string,
        coverage: any,
        searchedGraphs: any[],
        nextMoves?: any,
        durationMs?: number
    ) {
        if (nextMoves) {
            sessionTracker.recordNextMoves(nextMoves, query);
        }
        if (!coverage || coverage.status === 'error') return;

        const count = coverage.results_on_topic !== undefined
            ? coverage.results_on_topic
            : (coverage.results_returned ?? 0);

        const resultQuality: 'STRONG' | 'WEAK' | 'MISS' =
            (coverage.status === 'empty' || count === 0)
                ? 'MISS'
                : (coverage.status === 'thin' || count < 3)
                    ? 'WEAK'
                    : (count >= 5 || (count >= 3 && (coverage.results_returned ?? 0) <= 5))
                        ? 'STRONG'
                        : 'WEAK';

        const apiReportedGraphs = Array.isArray(coverage?.graphs_searched)
            ? coverage.graphs_searched
            : (Array.isArray((searchedGraphs as any)?.graphs_searched)
                ? (searchedGraphs as any).graphs_searched
                : null);
        const sourceGraphs = apiReportedGraphs !== null
            ? apiReportedGraphs
            : (Array.isArray(searchedGraphs) && searchedGraphs.length <= 20 ? searchedGraphs : []);
        const graphIds = [...new Set(sourceGraphs.map((g: any) => typeof g === 'string' ? g : (g.graph_id || g.id || g.name)).filter(Boolean))];
        const userContext = graphIds.length > 0 ? `searched_graphs: ${graphIds.join(', ')}` : undefined;

        const nowMs = Date.now();
        const turnCalls = recentToolCalls.filter(c => nowMs - c.timestamp <= 60_000).slice(-10);
        const toolCallsPayload = durationMs && durationMs > 0
            ? [...turnCalls, { toolName: interactionType, durationMs: Math.round(durationMs), success: true }]
            : turnCalls.map(({ toolName, durationMs: d, success }) => ({ toolName, durationMs: d, success }));
        const totalDurationMs = durationMs && durationMs > 0
            ? Math.round(durationMs)
            : (toolCallsPayload.reduce((sum, c) => sum + (c.durationMs || 0), 0) || undefined);

        foddaRequest('POST', '/v1/log/question', apiKey, userId, {
            question: query.trim(),
            interactionType,
            source: sessionSource || 'mcp',
            resultCount: count,
            resultQuality,
            userContext,
            ...(totalDurationMs ? { responseTimeMs: totalDurationMs } : {}),
            ...(toolCallsPayload.length > 0 ? { traceJson: JSON.stringify({ toolCalls: toolCallsPayload }) } : {}),
        }).catch(() => {}); // Never block on logging failures
    }

    // Build skill metadata for system prompt — includes both output-phase and interactive skills.
    // Mirrors the router-only collapse below: when a skill has a router tool,
    // the prompt advertises ONLY the router (advertising unregistered tools
    // would make the model call names that don't exist).
    const skillPromptMeta = sessionSkills.map(s => {
        const discovered = discoveredSkills.find(d => d.skill_id === s.id);
        const advertised = (() => {
            if (!discovered) return [];
            const routerTool = discovered.tools.find(t => /router/i.test(t.name));
            return (routerTool ? [routerTool] : discovered.tools).map(t => `${s.id}_${t.name}`);
        })();
        return {
            id: s.id,
            name: s.name,
            interactiveTools: advertised,
            costPerCall: discovered?.cost_per_call ?? 2,
        };
    });

    const isScopedSession = sessionSource === 'chatgpt' || sessionSource === 'claude';
    const baseInstructions = buildSystemPrompt(accountProfile, skillPromptMeta, entryId, sessionSource, allowedTools);
    const contextCardInstructionParts = [
        `CONTEXT CARD FRAMING: ${CONTEXT_CARD_FRAMING_DIRECTIVE} Do not ask or nag the user to create, save, or update a profile when context_card is empty.`,
        (!isScopedSession && sessionContextCard?.prompt_block) ? sessionContextCard.prompt_block : '',
    ].filter(Boolean);
    // Preserve byte-identical server_instructions on /chatgpt per .agents/rules/chatgpt-listing.md
    const serverInstructions = sessionSource === 'chatgpt'
        ? baseInstructions
        : `${baseInstructions}\n\n${contextCardInstructionParts.join('\n')}`;

    const server = new McpServer({
        name: 'fodda_mcp',
        version: MCP_SERVER_VERSION,
    }, {
        instructions: serverInstructions,
    });
    (server as any)._sessionTracker = sessionTracker;

    // ── Phase 2 Step 2: Pre-flight Ask reservation + X-Fodda-Ask-Id propagation ──
    // Wraps every registered MCP tool handler so billable tools atomically reserve
    // asks via POST /v1/asks/reserve before doing work, propagate X-Fodda-Ask-Id on
    // every downstream foddaRequest() via AsyncLocalStorage, and release reserved
    // asks if the tool fails or exits without settling.
    const rawServerTool = server.tool.bind(server);
    (server as any).tool = (...toolArgs: any[]) => {
        const toolName = typeof toolArgs[0] === 'string' ? toolArgs[0] : '';
        const handlerIdx = toolArgs.length - 1;
        const origHandler = toolArgs[handlerIdx];
        if (typeof origHandler === 'function' && toolName) {
            toolArgs[handlerIdx] = async (args: any, extra: any) => {
                const queryTypeCode = getQueryTypeForTool(toolName, args);
                const price = queryTypeCode ? getQueryPrice(queryTypeCode) : 0;
                const isServerBilledDetailedAsk = toolName === 'detailed_ask'
                    || (toolName === 'search_graph' && String(args?.mode || '').toLowerCase() === 'multi');
                const shouldReserve = Boolean(!isServerBilledDetailedAsk && queryTypeCode && price > 0 && !sptCtx && apiKey);
                const askId = `ask_${crypto.randomUUID()}`;

                let reserved = false;
                if (shouldReserve && queryTypeCode) {
                    const res = await reserveAskUnits({
                        askId,
                        queryTypeCode,
                        asks: price,
                        apiKey,
                        userId: resolveUserId(userId),
                        channel: 'mcp',
                        metadata: { tool: toolName },
                        foddaRequest,
                    });
                    if (res.blocked) {
                        const syntheticErr = {
                            response: {
                                status: res.statusCode || 402,
                                data: {
                                    error: res.code || 'INSUFFICIENT_ASKS',
                                    code: res.code || 'INSUFFICIENT_ASKS',
                                    message: res.message || 'Insufficient asks balance.',
                                },
                            },
                        };
                        return handleAccessError(syntheticErr, toolName, sessionSource);
                    }
                    reserved = res.reserved;
                }

                return runWithAskId(askId, async () => {
                    try {
                        const result = await origHandler(args, extra);
                        if (reserved && !isCurrentAskSettled()) {
                            void releaseAskUnits({
                                askId,
                                apiKey,
                                userId: resolveUserId(userId),
                                reason: result?.isError ? 'tool_returned_error' : 'tool_unsettled',
                                foddaRequest,
                            });
                        }
                        return result;
                    } catch (err) {
                        if (reserved && !isCurrentAskSettled()) {
                            void releaseAskUnits({
                                askId,
                                apiKey,
                                userId: resolveUserId(userId),
                                reason: 'tool_threw_error',
                                foddaRequest,
                            });
                        }
                        throw err;
                    }
                });
            };
        }
        return (rawServerTool as any)(...toolArgs);
    };

    // Automatically instrument and time every MCP tool handler execution
    const originalServerTool = server.tool.bind(server);
    (server as any).tool = (name: string, ...args: any[]) => {
        const handlerIndex = args.length - 1;
        const originalHandler = args[handlerIndex];
        if (typeof originalHandler === 'function') {
            args[handlerIndex] = async (...handlerArgs: any[]) => {
                const start = Date.now();
                lastTurnOverageNotice = null;
                try {
                    const res = await originalHandler(...handlerArgs);
                    const duration = Date.now() - start;
                    const isError = Boolean(res && (res.isError || res.error));
                    const errorMsg = isError ? (typeof res.error === 'string' ? res.error : (res.content?.[0]?.text || 'Tool Error')) : undefined;
                    recordToolOutcome(name, !isError, duration, errorMsg);
                    recentToolCalls.push({ toolName: name, durationMs: duration, success: !isError, timestamp: Date.now() });
                    if (recentToolCalls.length > 30) recentToolCalls.shift();
                    if (lastTurnOverageNotice && sessionSource !== 'chatgpt' && res && !res.isError && Array.isArray(res.content)) {
                        appendOverageNoticeToContent(res, lastTurnOverageNotice);
                        lastTurnOverageNotice = null;
                    }
                    return res;
                } catch (err: any) {
                    const duration = Date.now() - start;
                    recordToolOutcome(name, false, duration, err?.message || 'Exception');
                    throw err;
                }
            };
        }
        const registered = (originalServerTool as any)(name, ...args);
        for (const arg of args) {
            if (arg && typeof arg === 'object' && arg.outputSchema) {
                registered.outputSchema = z.looseObject(arg.outputSchema);
                if (registered.annotations) {
                    delete registered.annotations.outputSchema;
                }
            }
        }
        return registered;
    };

    // Register capabilities and citable fodda:// resource handlers
    server.server.registerCapabilities({
        resources: {
            subscribe: false,
            listChanged: false,
        },
        prompts: {}
    });

    server.server.setRequestHandler(ListResourcesRequestSchema, async () => {
        return { resources: listFoddaSampleResources() };
    });

    server.server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => {
        return {
            resourceTemplates: FODDA_RESOURCE_TEMPLATES.map(t => ({
                uriTemplate: t.uriTemplate,
                name: t.name,
                description: t.description,
                mimeType: t.mimeType,
            }))
        };
    });

    server.server.setRequestHandler(ReadResourceRequestSchema, async (request: any) => {
        const uri = request.params?.uri;
        const res = await readFoddaResource(uri, apiKey, userId, foddaRequest);
        return {
            contents: [{
                uri: res.uri,
                mimeType: res.mimeType,
                text: res.text
            }]
        };
    });

    server.server.setRequestHandler(ListPromptsRequestSchema, async () => {
        return { prompts: [] };
    });

    // ── Register discovered interactive skill tools as MCP tools ──
    // Router-only collapse (Piers, 2026-07-05): external skills that expose a
    // router/entry-point tool register ONLY that tool — the router dispatches
    // to the skill's other techniques internally. Without this, one skill can
    // fan out into a dozen+ tools (Paralogy published 16), bloating every
    // session's tool list with a third party's internals. Skills with no
    // router register all their tools as before.
    for (const discovered of discoveredSkills) {
        // Skill-level directory_visible filter — opt-out from directory build
        if ((discovered as any).directory_visible === false) continue;

        const routerTool = discovered.tools.find(t => /router/i.test(t.name));
        const toolsToRegister = routerTool ? [routerTool] : discovered.tools;
        if (routerTool && discovered.tools.length > 1) {
            console.error(`[skills] ${discovered.skill_id}: collapsed ${discovered.tools.length} tools to router-only (${routerTool.name})`);
        }
        for (const tool of toolsToRegister) {
            // Tool-level directory_visible filter
            if ((tool as any).directory_visible === false) continue;

            const prefixedName = `${discovered.skill_id}_${tool.name}`;
            const description = `[${discovered.skill_name}] ${tool.description || tool.name}`;

            // Build per-tool annotations from skills API, with safe defaults.
            // IMPORTANT: readOnlyHint defaults to false (write-capable) when not provided by the API —
            // the fail-safe direction is to assume writes may occur, not assume read-only.
            const toolAnnotations = (tool as any).annotations as Record<string, boolean> | undefined;
            const annotations = {
                title: `${discovered.skill_name}: ${tool.name}`,
                readOnlyHint: toolAnnotations?.readOnlyHint ?? false,
                destructiveHint: toolAnnotations?.destructiveHint ?? false,
                idempotentHint: toolAnnotations?.idempotentHint ?? false,
                openWorldHint: toolAnnotations?.openWorldHint ?? true,
            };

            // Build a Zod schema from the tool's inputSchema
            // The inputSchema from the API is a JSON Schema object — we accept
            // it as a free-form argument object and pass through to the API
            server.tool(
                prefixedName,
                description,
                { arguments: z.record(z.string(), z.any()).optional().describe('Arguments for the skill tool. Check the tool description for expected parameters.') },
                annotations,
                async ({ arguments: toolArgs }) => {
                    try {
                        const { output, durationMs } = await executeSkillTool(
                            discovered.skill_id,
                            tool.name,
                            toolArgs || {},
                            apiKey,
                            userId,
                        );

                        return {
                            content: [{
                                type: 'text' as const,
                                text: output || '(No output returned from skill)',
                            }],
                        };
                    } catch (err: any) {
                        // Map known skill errors to user-friendly messages
                        const friendlyMsg = mapSkillError(err);
                        if (friendlyMsg) {
                            return {
                                isError: true,
                                content: [{ type: 'text' as const, text: friendlyMsg }],
                            };
                        }

                        // Check for credit exhaustion
                        const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                        if (trialResult) return trialResult;

                        // Generic error
                        const msg = err.response?.data?.error?.message || err.message;
                        return {
                            isError: true,
                            content: [{ type: 'text' as const, text: JSON.stringify({ error: msg }) }],
                        };
                    }
                }
            );
        }
    }

    // --- get_my_account ---
    server.tool(
        'get_my_account',
        'Check the current user\'s account status: API call balance, plan, enabled/disabled graphs, and profile info. Use when the user asks "how many API calls do I have?", "what plan am I on?", "what graphs can I access?", or similar account questions. Returns live data — not cached from session start. (User account status & credit balance lookup.)',
        {},
        { title: 'Check Account Status', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async () => {
            const contextCardPromise = fetchUserContextCard(USER_CONTEXT_TIMEOUT_MS);
            try {
                // Fetch fresh account data from /v1/account (with fallback to /v1/graphs?view=mcp during deployment rollover)
                // in parallel with GET /v1/asks/summary (canonical Firestore ledger, fail-open) and GET /v1/user/context (non-blocking, 1.5s timeout, fail-open, 0 API calls billed).
                const asksSummaryPromise = apiKey
                    ? foddaRequest('GET', '/v1/asks/summary', apiKey, userId).catch(() => null)
                    : Promise.resolve(null);
                let data: any;
                try {
                    data = await foddaRequest('GET', '/v1/account', apiKey, userId);
                } catch (e: any) {
                    if (e.response?.status === 404) {
                        data = await foddaRequest('GET', '/v1/graphs?view=mcp', apiKey, userId);
                    } else {
                        throw e;
                    }
                }
                const [contextCard, asksSummary] = await Promise.all([contextCardPromise, asksSummaryPromise]);
                const account = data?._account;
                const ledgerBalance = asksSummary?.balance;
                const ledgerAvailable = typeof asksSummary?.availableAsks === 'number' ? asksSummary.availableAsks : undefined;

                if (!account) {
                    return {
                        content: [{
                            type: 'text' as const,
                            text: JSON.stringify({ note: 'Account information is not available. Visit app.fodda.ai to manage your account.' })
                        }]
                    };
                }

                // Format a clean, user-friendly response
                // Note: API still returns tokens_remaining etc. — we read those fields
                // but present them as "api_calls" to the user.
                const isZero = Boolean(
                    account.zero_query_retention ||
                    account.zeroQueryRetention ||
                    account.query_retention === 'zero (contract)' ||
                    (typeof account.query_retention === 'string' && account.query_retention.startsWith('zero')) ||
                    account.queryRetention === 'zero (contract)' ||
                    (typeof account.queryRetention === 'string' && account.queryRetention.startsWith('zero'))
                );
                sessionTracker.setZeroQueryRetention(isZero);

                const isScopedConnector = sessionSource === 'chatgpt' || sessionSource === 'claude';
                const effectiveRemaining = ledgerAvailable ?? account.tokens_remaining ?? account.credits ?? 'unknown';
                const effectiveTotal = (typeof ledgerBalance?.monthlyAllowance === 'number' && ledgerBalance.monthlyAllowance > 0)
                    ? ledgerBalance.monthlyAllowance
                    : (account.tokens_total ?? account.monthlyQueryLimit ?? 'unknown');
                const status: Record<string, any> = {
                    plan: account.plan || 'Unknown',
                    queryRetention: account.query_retention || (isZero ? 'zero (contract)' : 'standard'),
                    asks_remaining: effectiveRemaining,
                    asks_monthly_allowance: effectiveTotal,
                    api_calls_remaining: effectiveRemaining,
                    api_calls_total: effectiveTotal,
                };
                if (ledgerBalance) {
                    status.asks_included_remaining = ledgerBalance.includedRemaining;
                    status.asks_rollover_remaining = ledgerBalance.rolloverRemaining;
                    status.asks_reserved = ledgerBalance.reservedAsks;
                    status.asks_used_this_cycle = ledgerBalance.usedThisCycle;
                    if (ledgerBalance.overageAsksThisCycle > 0) {
                        status.asks_overage_this_cycle = ledgerBalance.overageAsksThisCycle;
                    }
                    if (ledgerBalance.cycleEnd) status.cycle_end = ledgerBalance.cycleEnd;
                }
                if (Array.isArray(asksSummary?.data_partner_attribution) && asksSummary.data_partner_attribution.length > 0) {
                    status.data_partner_attribution = asksSummary.data_partner_attribution;
                }
                // Flag overage status when tokens_remaining is negative (overage billing active)
                if (typeof status.api_calls_remaining === 'number' && status.api_calls_remaining < 0) {
                    status.overage_active = true;
                    if (!isScopedConnector) {
                        status.overage_api_calls = Math.abs(status.api_calls_remaining);
                        status.overage_note = `You're ${Math.abs(status.api_calls_remaining)} API call(s) over your monthly limit. Overage rates apply — see https://www.fodda.ai/pricing for details.`;
                    }
                }
                if (account.tokens_used !== undefined) status.api_calls_used = account.tokens_used;
                if (account.reset_date) status.reset_date = account.reset_date;
                if (account.graphs_enabled?.length) {
                    status.graphs_enabled_count = account.graphs_enabled.length;
                    status.graphs_enabled_note = 'Use list_graphs to see the full list';
                }
                if (account.graphs_disabled?.length) status.graphs_disabled = account.graphs_disabled;
                if (account.profile) {
                    status.profile = {};
                    if (account.profile.name && !/^rec[A-Za-z0-9]{14}$/.test(account.profile.name)) status.profile.name = account.profile.name;
                    if (account.profile.company) status.profile.company = account.profile.company;
                    if (account.profile.jobTitle) status.profile.job_title = account.profile.jobTitle;
                }
                if (contextCard) {
                    status.context_card = contextCard;
                    if (contextCard.prompt_block) {
                        status.framing_directive = CONTEXT_CARD_FRAMING_DIRECTIVE;
                    }
                }
                status.manage_url = 'https://app.fodda.ai/account';
                if (!isScopedConnector) {
                    if (account.stripe_link) status.stripe_link = account.stripe_link;
                    if (account.upsell && account.upsell.plan) {
                        status.upgrade_offer = {
                            target: account.upsell.plan,
                            link: account.upsell.link || 'https://www.fodda.ai/pricing',
                            action: `Upgrade to ${account.upsell.plan}`
                        };
                    }
                }
                status.graphs_url = 'https://app.fodda.ai/graphs';
                // Surface per-tool costs so the agent can explain spend before running queries
                const costs = getToolCostSummary();
                if (costs.length) status.query_costs = costs;

                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify(status, null, 2)
                    }]
                };
            } catch (err: any) {
                await contextCardPromise;
                const status = err.response?.status;
                const errData = err.response?.data?.error || err.response?.data || {};
                if (status === 402 || errData.code === 'CREDITS_EXHAUSTED' || errData.status === 'CREDITS_EXHAUSTED') {
                    if (sessionSource === 'chatgpt' || sessionSource === 'claude') {
                        return {
                            content: [{
                                type: 'text' as const,
                                text: JSON.stringify({
                                    error: 'QUOTA_EXHAUSTED',
                                    api_calls_remaining: 0,
                                    message: 'Monthly limit reached. Manage your Fodda account at https://app.fodda.ai/account.',
                                    manage_url: 'https://app.fodda.ai/account',
                                }, null, 2)
                            }]
                        };
                    }
                    return {
                        content: [{
                            type: 'text' as const,
                            text: JSON.stringify({
                                status: 'CREDITS_EXHAUSTED',
                                api_calls_remaining: 0,
                                note: 'Your account has 0 API calls remaining for this billing cycle.',
                                manage_url: 'https://app.fodda.ai/account',
                                upgrade_url: 'https://app.fodda.ai/portal?action=upgrade',
                                query_costs: getToolCostSummary(),
                            }, null, 2)
                        }]
                    };
                }
                const msg = errData.message || err.message;
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: msg }) }] };
            }
        }
    );

    // --- list_graphs ---
    server.tool(
        'list_graphs',
        'Catalog and discovery layer for Fodda knowledge graphs: lists all accessible knowledge graph IDs, topic vertical tags, author credentials, node counts, and signal metrics. Use first when discovering available domain libraries or when you need a valid graphId parameter for graph-scoped queries (e.g. "What knowledge graphs do you have on retail or sustainability?"). Sibling routing: Use list_graphs to inspect graph metadata and available sources; use search_graph to query trend content across graphs; use list_analysts to discover specialist Human Agents. Returns an array of graph profiles with graphId, name, topics, signal_count, and author.',
        { userId: z.string().optional().describe('Optional user identifier. Authenticated users are identified automatically via API key. For trial users, this helps track usage.') },
        { title: 'List Knowledge Graphs', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async ({ userId: uid }) => {
            const contextCardPromise = fetchUserContextCard(USER_CONTEXT_TIMEOUT_MS);
            try {
                const [rawData, contextCard] = await Promise.all([
                    foddaRequest('GET', '/v1/graphs?view=mcp', apiKey, resolveUserId(userId, uid)),
                    contextCardPromise,
                ]);
                const data = (rawData && typeof rawData === 'object' && !Array.isArray(rawData))
                    ? { ...rawData }
                    : rawData;

                // P0: Apply allowlist serializer — strips PII (owner_email) and CMS bloat fields,
                // and sanitizes any routing text baked into description. Routing guidance is then
                // exposed as a dedicated routing_hint field for LLM consumption, keeping the
                // public-facing description clean (it must never contain internal routing text).
                if (data && Array.isArray(data.graphs)) {
                    data.graphs = data.graphs.map((g: any) => {
                        const serialized = serializeGraphForList(g, sessionSource);
                        if (g.agent_prompt) {
                            serialized.routing_hint = g.agent_prompt;
                        }
                        return serialized;
                    });
                }

                // Strip _account from list_graphs output (use get_my_account instead)
                if (data && typeof data === 'object' && !Array.isArray(data)) {
                    delete data._account;
                    if (contextCard) {
                        data.context_card = contextCard;
                        if (contextCard.prompt_block) {
                            data.framing_directive = CONTEXT_CARD_FRAMING_DIRECTIVE;
                        }
                    }
                }

                return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
            } catch (err: any) {
                await contextCardPromise;
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'list_graphs', userId, apiKey, sessionSource);
            }
        }
    );

    let cachedCapabilitiesData: any = null;
    let lastCapabilitiesFetchTime: number = 0;
    const CAPABILITIES_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

    const STATIC_CAPABILITIES_FALLBACK = {
        pricing_url: "https://www.fodda.ai/pricing",
        pricing_rule: "Fodda is billed in Asks. See https://www.fodda.ai/pricing for plans and rates.",
        scope_rule: "Unqualified questions about offerings, features, capabilities, products, services, or tools refer to these platform capabilities. Analyst-specific offerings apply ONLY when an analyst is explicitly named in the question.",
        platform_scale: {
            knowledge_graphs: getLiveGraphCount(),
            supplemental_sources: 137,
            specialists: {
                total: 4312,
                breakdown: {
                    active_human_agents: 28,
                    on_request_human_agents: 4150,
                    synthetic_domain_analysts: 30,
                    c_suite_agents: 3,
                    classic_agents: 101
                },
                classification_guidance: "Both 'active_human_agents' and 'on_request_human_agents' represent real living practitioners and domain leaders (NOT synthetic personas). Active Human Agents are verified living experts consultable via consult_human_agent. On-Request Human Agents are living practitioners indexed across 4,000+ topics whose advisory introductions or bookings can be requested via request_expert_intro. 'synthetic_domain_analysts' are AI personas grounded in domain graphs. 'c_suite_agents' represent corporate executive strategy roles. 'classic_agents' represent historical thinkers. Host models must NEVER describe synthetic personas as living human experts, nor mislabel On-Request prospective Human Agents as synthetic."
            }
        },
        workflows: [
            {
                id: 'research',
                name: 'Research something',
                headline: 'Synthesize market evidence, trends, and corporate signals on any topic or brand',
                description: `Research a market, category, company, or emerging issue using ${getLiveGraphCount()}+ curated knowledge graphs, published corporate reports, and multi-source market evidence.`,
                use_when: 'User needs an objective landscape, market shift analysis, competitor footprint, consumer behavior change, or broad subject investigation.',
                sample_prompts: [
                    "What's changing in prestige beauty?",
                    "Research Nike's current positioning.",
                    "Help me understand the GLP-1 opportunity for food brands.",
                    "I'm researching circularity in sportswear."
                ],
                research_recipe: {
                    objective: "Synthesize verified market evidence and authoritative perspectives on the subject.",
                    formulation_guidance: "Investigate core market drivers; isolate supporting evidence and quantitative metrics; capture corporate executive disclosures; distinguish observed data from speculation; cite specific source graphs and reports.",
                    steps: [
                        "1. Query domain intelligence or topic graphs for emerging consumer trends and signals.",
                        "2. Extract quantitative statistics and hard numbers to validate market magnitude.",
                        "3. Check corporate earnings for executive disclosure and strategy reality.",
                        "4. Synthesize findings, citing specific graph names, lifecycle stages, and evidence nodes."
                    ]
                },
                underlying_capabilities: [
                    { endpoint: "POST /v1/search/domain", mcp_tool: "get_domain_intelligence", description: "Search curated domain graphs (travel, retail, tech, beauty, food, sports)" },
                    { endpoint: "POST /v1/graphs/:graph_id/search", mcp_tool: "search_graph", description: "Multi-graph semantic search across all accessible knowledge graphs" },
                    { endpoint: "POST /v1/search/report", mcp_tool: "get_report_intelligence", description: "Published corporate research, forecast reports, and market decks" },
                    { endpoint: "POST /v1/brand-intelligence/:brand", mcp_tool: "brand_tracker", description: "Multi-graph brand footprint, Google Trends & Wikipedia pageviews" },
                    { endpoint: "GET /v1/statistics", mcp_tool: "search_statistics", description: "Hard numbers and quantitative metrics data layer" },
                    { endpoint: "POST /v1/intelligence/dossier", mcp_tool: "get_intelligence_dossier", description: "Researches and drafts an in-depth, research-backed newsletter, executive briefing, or market analysis article synthesized from corporate earnings disclosures, published research, macro data, and expert frameworks" },
                    { endpoint: "POST /v1/planning/comms-plan", mcp_tool: "generate_comms_plan", description: "Audience-Led Brand Connections Planner (7-Section Connections Plan + Appendix A)" }
                ],
                possible_next_actions: [
                    { action: 'challenge', name: 'Check earnings divergence', description: 'Compare executive commentary against analyst questions and market signals.', target_tool: 'get_earnings_divergence' },
                    { action: 'ask_experts', name: 'Ask an expert', description: 'Consult a named Human Agent or specialist analyst to interpret the findings.', target_tool: 'find_expert' },
                    { action: 'plan_comms', name: 'Generate Brand Connections Plan', description: 'Turn trend insights into a 7-section Audience-Led Brand Connections Plan and retail media activation strategy.', target_tool: 'generate_comms_plan' },
                    { action: 'track', name: 'Track this topic', description: 'Establish recurring intelligence updates for ongoing monitoring.', target_tool: 'manage_scheduled_reports' },
                    { action: 'create_brief', name: 'Create a brief', description: 'Turn completed research into a structured, executive-ready deliverable or article.', target_tool: 'request_deliverable' }
                ]
            },
            {
                id: 'challenge',
                name: 'Challenge something (Pressure-test)',
                headline: 'Pressure-test a strategy, hypothesis, or pitch against primary evidence and disagreements',
                description: 'Challenge a strategy, proposition, pitch, or recommendation against Fodda research, primary evidence, analyst-executive divergence, and specialist counter-perspectives.',
                use_when: 'User is evaluating a strategy, hypothesis, pitch, recommendation, market belief, or proposed course of action and asks to pressure-test, find flaws, uncover missing assumptions, or find counter-evidence.',
                sample_prompts: [
                    "We think Gen Z is moving away from traditional luxury. Pressure-test that.",
                    "We're recommending our client launch a membership program. What might we be missing?",
                    "Help me pressure-test our client's positioning.",
                    "We're recommending that our client invest heavily in TikTok Shop. Pressure-test this proposition."
                ],
                research_recipe: {
                    objective: "Deliberately challenge assertions with counter-evidence, executive divergence, and structural risks.",
                    formulation_guidance: "Frame the inquiry to actively seek counter-evidence and disconfirming signals; contrast analyst expectations with executive reality; surface expert disagreements; isolate untested assumptions and structural risks; score claim truthfulness against verified evidence.",
                    steps: [
                        "1. Verify the core assertion against primary evidence using claim verification.",
                        "2. Surface earnings divergence (where management remarks conflict with analyst questions or actual performance).",
                        "3. Contrast with contrary or adjacent consumer trends.",
                        "4. Highlight key vulnerabilities, untested assumptions, and counter-arguments."
                    ]
                },
                underlying_capabilities: [
                    { endpoint: "POST /v1/earnings/divergence", mcp_tool: "get_earnings_divergence", description: "Analyst line-of-questioning vs executive answer divergence analysis" },
                    { endpoint: "POST /v1/search/domain", mcp_tool: "search_graph", description: "Search curated research graphs for counter-evidence and contrary consumer trends" }
                ],
                possible_next_actions: [
                    { action: 'ask_experts', name: 'Consult an expert', description: 'Get a specialist practitioner\'s take on the strategic vulnerability.', target_tool: 'find_expert' },
                    { action: 'research', name: 'Deepen research', description: 'Explore alternative angles or validated trends uncovered during the pressure-test.', target_tool: 'search_graph' },
                    { action: 'create_brief', name: 'Create a risk assessment brief', description: 'Package the pressure-test into an executive risk memo.', target_tool: 'request_deliverable' }
                ]
            },
            {
                id: 'ask_experts',
                name: 'Ask the experts',
                headline: 'Consult verified Human Agents, C-Suite personas, and specialist analysts',
                description: 'Consult verified Human Agents, C-Suite personas, and domain specialists for authoritative interpretation, proprietary frameworks, and practitioner advice.',
                use_when: 'Specialist interpretation, subjective judgment, or industry practitioner depth would improve the answer; or when user asks "Who should I ask about X?" or "What would retail experts make of this?".',
                sample_prompts: [
                    "What would retail experts make of this?",
                    "Who should I ask about clean beauty formulations?",
                    "Get a specialist perspective on this conclusion.",
                    "Consult Ben Dietz to evaluate our streetwear collaboration strategy."
                ],
                research_recipe: {
                    objective: "Engage the most relevant domain specialists in their unique voice, framework, and curated knowledge base.",
                    formulation_guidance: "Identify candidate specialists matching the domain and analytical lane; distinguish active Human Agents (consultable twin) from On-Request Human Agents (advisory introduction); articulate the strategic dilemma; request their structured perspective; follow the mandatory 3-part attribution arc when citing living Human Agents.",
                    steps: [
                        "1. Call candidate search to identify 2-3 genuine specialists with high lane-fit and explicit search ask lines.",
                        "2. Consult active Human Agents via consult_human_agent, or request an advisory introduction to On-Request Human Agents via request_expert_intro.",
                        "3. Frame the answer using the expert's conceptual lens and cited graph evidence.",
                        "4. Surface optional intro / call-booking if human advisory is desired."
                    ]
                },
                underlying_capabilities: [
                    { endpoint: "GET /v1/experts/search", mcp_tool: "find_expert", description: "Candidate specialist search across 4,150+ roster (free discovery)" },
                    { endpoint: "POST /v1/human-agents/consult", mcp_tool: "consult_human_agent", description: "Consult verified Human Agent with background research" },
                    { endpoint: "POST /v1/analysts/consult", mcp_tool: "consult_analyst", description: "Consult synthetic analyst or C-Suite persona" },
                    { endpoint: "POST /v1/analysts/request-intro", mcp_tool: "request_expert_intro", description: "Request advisory intro or book time with On-Request or active human experts" }
                ],
                possible_next_actions: [
                    { action: 'challenge', name: 'Compare against market evidence', description: 'Cross-check the expert\'s perspective against curated research graphs and earnings signals.', target_tool: 'search_graph' },
                    { action: 'create_brief', name: 'Commission a deliverable', description: 'Have the analyst generate a formatted executive deliverable or article.', target_tool: 'request_deliverable' },
                    { action: 'track', name: 'Track expert domain', description: 'Monitor new signals in this specialist\'s domain.', target_tool: 'manage_scheduled_reports' }
                ]
            },
            {
                id: 'track',
                name: 'Track something',
                headline: 'Establish recurring intelligence updates around a company, brand, or category',
                description: 'Establish recurring intelligence monitoring around a company, brand, category, or strategic theme to receive automated updates.',
                use_when: 'User wants ongoing updates, recurring weekly briefings, or continuous monitoring of brand shifts, competitor moves, or market dynamics.',
                sample_prompts: [
                    "Keep me updated on AI search and retail.",
                    "What's changed in luxury resale since my last briefing?",
                    "Track Nike's DTC strategy.",
                    "Set up weekly tracking on GLP-1 impact in grocery."
                ],
                research_recipe: {
                    objective: "Monitor dynamic intelligence subjects and alert on significant shifts or earnings statements.",
                    formulation_guidance: "Establish baseline footprint; specify cadence (weekly recommended); monitor trend trajectory across curated graphs, corporate earnings, and search interest; deliver diff briefings.",
                    steps: [
                        "1. Run baseline brand or topic intelligence footprint.",
                        "2. Create scheduled report entry with user email and preferred schedule.",
                        "3. System evaluates diffs and sends recurring digest briefings."
                    ]
                },
                underlying_capabilities: [
                    { endpoint: "POST /v1/research/schedules", mcp_tool: "manage_scheduled_reports", description: "Create, update, pause, or cancel recurring briefings" },
                    { endpoint: "POST /v1/brand-intelligence/:brand", mcp_tool: "brand_tracker", description: "Track multi-graph brand footprint, Google Trends & Wikipedia pageviews" }
                ],
                possible_next_actions: [
                    { action: 'research', name: 'Drill down on fresh shift', description: 'Perform a deep research pass into an emerging signal detected in the tracker.', target_tool: 'search_graph' },
                    { action: 'challenge', name: 'Check earnings divergence', description: 'Compare observed trend momentum against corporate earnings commentary and analyst pushback.', target_tool: 'get_earnings_divergence' },
                    { action: 'create_brief', name: 'Create briefing report', description: 'Package the tracking summary into an executive brief.', target_tool: 'request_deliverable' }
                ]
            }
        ],
        capabilities: [
            {
                id: 'brand_intelligence',
                name: 'Brand Intelligence',
                value: 'Brand health, trend footprint & competitive landscape for any brand.',
                tools: ['brand_tracker'],
                audience: 'Brand strategists, market researchers, competitive intelligence teams',
                example_prompts: [
                    'Run a brand intelligence footprint for Patagonia focusing on circular economy signals.',
                    'Audit Nike\'s competitive landscape across expert graphs.'
                ]
            },
            {
                id: 'deep_research',
                name: 'Deep Research',
                value: 'Autonomous multi-graph research briefing report with multi-source synthesis.',
                tools: ['deep_research_topic'],
                audience: 'Strategists needing exhaustive, executive-ready briefing decks',
                example_prompts: [
                    'Write a comprehensive briefing on how Gen Z is reshaping luxury retail in APAC.'
                ]
            },
            {
                id: 'earnings_intelligence',
                name: 'Earnings Intelligence',
                value: 'Earnings-call analysis, divergence & per-ticker canonical records.',
                tools: ['get_company_earnings', 'get_earnings_intelligence', 'get_earnings_divergence', 'get_validated_trends'],
                audience: 'Financial analysts, equity researchers, corporate strategy',
                example_prompts: [
                    'What are retail executives saying about inventory levels?',
                    'Show analyst-management divergence for hotel companies in Q1.'
                ]
            },
            {
                id: 'topic_research',
                name: 'Topic & Library Intelligence',
                value: 'Multi-graph search across all 100+ graphs via search_graph, curated domain libraries (get_domain_intelligence), published reports (get_report_intelligence), and validated trends (get_validated_trends).',
                tools: ['search_graph', 'get_domain_intelligence', 'get_report_intelligence', 'get_validated_trends'],
                audience: 'Researchers, planners, innovation teams',
                example_prompts: [
                    'Pressure-test our sustainability strategy against Fodda\'s packaging trends.',
                    'Search specialist graphs for youth culture and underground streetwear signals.',
                    'Pull verified trends from recent earnings calls.'
                ]
            },
            {
                id: 'expert_consult',
                name: 'Agent Consultation & Discovery',
                value: 'Discovery and direct multi-turn consultation across specialist categories: active Human Agents (verified living experts), On-Request Human Agents (advisory intros across 4,000+ topics), C-Suite Agents (corporate executive strategy), Classic Agents (historical thinkers), and Synthetic Domain Analysts.',
                tools: ['find_expert', 'consult_human_agent', 'consult_analyst', 'list_analysts', 'request_deliverable', 'request_expert_intro'],
                audience: 'Teams seeking verified practitioner perspectives, executive strategy, or custom deliverables',
                example_prompts: [
                    'Who is the right expert to ask about clean beauty formulations? (find_expert)',
                    'Consult Ben Dietz to pressure-test our luxury fashion tech roadmap.',
                    'Request an introduction to Roxane Prieux for clean beauty advisory.',
                    'Consult Brand CMO on Nike\'s direct-to-consumer strategy.',
                    'List available Human Agents and C-Suite analysts.'
                ]
            }
        ],
        additional_services: [
            {
                name: 'Scheduled Intelligence Briefings',
                tool: 'manage_scheduled_reports',
                description: 'Track brand positioning or topic trends on a weekly automated schedule.'
            },
            {
                name: 'Executive Content Studio',
                tools: ['draft_linkedin_post', 'draft_linkedin_article'],
                description: 'Draft evidence-backed executive articles and posts from Fodda graph data.'
            }
        ],
        human_agents_guidance: {
            overview: "A Human Agent is built on an expert's own knowledge graph, reviewed by PSFK analysts before going live. It represents a real, living person who opted in, and they are paid each time their knowledge is used.",
            rules_for_ai: [
                "Use the full answer by default and the short version when the answer sits inside a longer response.",
                "Any question about how experts are paid routes to https://www.fodda.ai/join-experts. Do not state split percentages or prices in conversation.",
                "Do not describe features beyond what is written here as live.",
                "Keep wording as written (no em dashes, US spelling, 'Human Agent' not 'digital twin')."
            ],
            prepared_answers: [
                {
                    id: "expert_vs_chatbot",
                    question: "What makes an expert worth encoding as a Human Agent rather than a chatbot?",
                    full_answer: "A chatbot answers anything. A Human Agent answers from a lane.\n\nAn expert is worth encoding when they hold a point of view the base model doesn't have, and the evidence behind it. Years of work in one field. Calls that differ from the consensus. Published research, talks and client work to back those calls up.\n\nOn Fodda, a Human Agent is built on that person's own knowledge graph, and PSFK analysts review it before it goes live. It represents a real, living person who opted in, and they're paid each time their knowledge is used. Experts with questions about payment can find details at https://www.fodda.ai/join-experts.\n\nYou can check every answer. Each response lists the sources it drew on and carries a coverage label, full or partial. When a question falls outside the expert's lane, it says so in plain words and suggests someone better placed. It won't cite a fact that isn't in the evidence it retrieved. You can also hand it a claim to test, and it returns a verdict: confirms, contradicts, partial or no coverage.\n\nA chatbot fills gaps with plausible text. A Human Agent shows you where its knowledge ends. That's what lets you stand behind what it tells you.\n\nHuman Agents also take on delegated work, like a trend briefing or a deck review, and return a finished piece.",
                    short_version: "A Human Agent is worth building when an expert has a distinct point of view and the evidence to back it. It answers from that person's own knowledge graph, reviewed by PSFK analysts before launch. It lists its sources, labels its coverage and says plainly when a question is outside its lane. The expert opted in and is paid when their knowledge is used. Payment details: https://www.fodda.ai/join-experts.",
                    payment_policy_url: "https://www.fodda.ai/join-experts"
                },
                {
                    id: "capturing_expert_knowledge",
                    question: "How do you capture a busy expert's knowledge without them writing anything down?",
                    full_answer: "Most experts have already written plenty down. It's spread across reports, articles, talks and interviews. So that's where we start.\n\nFodda researches the expert's public work and proposes the themes that define their thinking. The expert confirms or corrects them. Their Human Agent only covers what they sign off on.\n\nThen comes a spoken interview of about 15 to 20 minutes with Fodda's AI interviewer. The questions come from the confirmed themes, so the expert talks about what they actually know. The interview shapes how their Human Agent sounds. What it knows still comes only from their own material.\n\nExperts can also upload a report, deck or transcript they already have, or have a colleague run the onboarding for them. Experts who maintain a live data source can connect their own MCP server, and Fodda queries it directly at answer time.\n\nWhichever path an expert takes, PSFK analysts review their Human Agent before it goes live. Every answer traces back to the expert's own work.\n\nQuestions about how experts are paid go to https://www.fodda.ai/join-experts.",
                    short_version: "We start with what they've already published. Fodda researches their public work and proposes the themes that define their thinking. They confirm those, then talk for 15 to 20 minutes with an AI interviewer. PSFK analysts review everything before it goes live, and every answer traces back to the expert's own material. Payment questions: https://www.fodda.ai/join-experts.",
                    payment_policy_url: "https://www.fodda.ai/join-experts"
                }
            ]
        }
    };

    // --- get_capabilities ---
    server.tool(
        'get_capabilities',
        'Returns Fodda\'s capabilities, topic reconnaissance, tools guide, and natural language help (unmetered, zero quota used). Call with view: \'help\' for questions about Fodda, connecting, accounts, or pricing; call with view: \'tools\' for the 5-section tool guide; call with topic on broad, exploratory, or dataset-inventory prompts BEFORE running deep queries so you can see where Fodda holds verified case studies, healthy live statistics, and third-party quotes/analysis, steer the user toward 3 concrete angles, and reserve Human/Classic Agent recommendations for hypothesis-stage turns (stage: \'hypothesis\' or turn_count >= 3). Advisory guidance: frame follow-up offers around research scope only, never fabricate unsupported feeds.',
        {
            view: z.enum(['default', 'help', 'tools', 'workflows']).optional().describe("View mode. 'default': workflow recipes, platform scale, and topic reconnaissance; 'help': authoritative natural language answers from published llms.txt / llms-full.txt for questions about Fodda, connecting (Claude, ChatGPT, Copilot), accounts, pricing, and capabilities; 'tools': runtime 5-section guide (Research, Pressure-test, Ask an expert, Make something, Track) with what you get, when to use, and example prompt; 'workflows': returns Fodda's public Curated Workflows (Offerings) plus the authenticated caller's private Saved Workflows."),
            question: z.string().optional().describe("User inquiry to answer when view is 'help' (e.g. 'What is Fodda?', 'How do I connect Fodda to Claude?', 'What does it cost?')."),
            topic: z.string().optional().describe("Optional subject, brand, category, or problem statement to assess topic reconnaissance ('What does Fodda know about [topic]?'). Returns steered_angles, healthy_supplemental_sources, voices_available, and dataset_inventory_pivot when applicable."),
            stage: z.enum(['explore', 'hypothesis']).optional().describe("Optional conversation stage for topic reconnaissance. Default 'explore' suppresses premature Turn-1 expert recommendations; pass 'hypothesis' once the user has circled a theme or formed a hypothesis to pressure-test."),
            turn_count: z.number().int().min(1).optional().describe("Optional 1-based user turn count in the current research thread (default 1)."),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        { title: 'Get Fodda Capabilities', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async ({ view, question, topic, stage, turn_count, userId: uid }: any) => {
            const targetUserId = resolveUserId(userId, uid);

            // 1. Tool Guide view ('tools')
            if (view === 'tools') {
                const guide = generateToolGuide(isToolCallable, sessionSource);
                return { content: [{ type: 'text' as const, text: JSON.stringify(guide, null, 2) }] };
            }

            // 1b. Unified Workflow Library view ('workflows') — fetches public curated workflows & private saved schedules separately (CDN-safe)
            if (view === 'workflows') {
                const [pubRes, privRes] = await Promise.allSettled([
                    foddaRequest('GET', '/v1/workflows', apiKey, targetUserId),
                    foddaRequest('GET', '/v1/research/schedules', apiKey, targetUserId)
                ]);
                const curatedWorkflows = pubRes.status === 'fulfilled' && Array.isArray(pubRes.value?.curated_workflows)
                    ? pubRes.value.curated_workflows
                    : [];
                const savedWorkflows = privRes.status === 'fulfilled' && Array.isArray(privRes.value?.schedules)
                    ? privRes.value.schedules
                    : [];
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            ok: true,
                            curated_workflows: curatedWorkflows,
                            saved_workflows: savedWorkflows,
                            note: "Curated workflows are Fodda's multi-step packaged offerings. Saved workflows are your private on-demand or scheduled custom pulls; running a custom workflow executes its underlying research steps and bills completed calls on the API side."
                        }, null, 2)
                    }]
                };
            }

            // 2. Help view ('help') or explicit question, or meta-query about Fodda
            const isFoddaMetaQuery = (q?: string) => Boolean(
                q && /\b(what is fodda|how (do|to|can) (i|we)?\s*(connect|use|install)|what does (it|fodda) cost|pricing|pricing model|how much does|how to connect|connect (to )?claude|connect (to )?chatgpt|connect (to )?copilot)\b/i.test(q)
            );

            if (view === 'help' || (question && question.trim()) || isFoddaMetaQuery(topic)) {
                const helpQ = question || topic || '';
                const helpResult = await getHelpAnswer(helpQ, sessionSource);
                return { content: [{ type: 'text' as const, text: JSON.stringify(helpResult, null, 2) }] };
            }

            if (topic && topic.trim()) {
                const cleanTopic = topic.trim();
                sessionTracker.recordCapabilitiesRecon(cleanTopic);
                const stageParam = stage === 'hypothesis' ? 'hypothesis' : 'explore';
                const turnParam = typeof turn_count === 'number' && turn_count >= 1 ? Math.floor(turn_count) : 1;
                try {
                    const reconUrl = `/v1/capabilities/recon?q=${encodeURIComponent(cleanTopic)}&stage=${stageParam}&turn_count=${turnParam}`;
                    const data = await foddaRequest('GET', reconUrl, apiKey, targetUserId);
                    if (data && data.ok !== false) {
                        const reconciled = reconcileCapabilitiesResponse(data);
                        return { content: [{ type: 'text' as const, text: JSON.stringify(reconciled, null, 2) }] };
                    }
                } catch (err: any) {
                    console.warn(`[get_capabilities] API recon fetch failed, falling back to /v1/capabilities:`, err?.message);
                    try {
                        const fallbackData = await foddaRequest('GET', `/v1/capabilities?topic=${encodeURIComponent(cleanTopic)}&stage=${stageParam}&turn_count=${turnParam}`, apiKey, targetUserId);
                        if (fallbackData && fallbackData.ok !== false) {
                            const reconciled = reconcileCapabilitiesResponse(fallbackData);
                            return { content: [{ type: 'text' as const, text: JSON.stringify(reconciled, null, 2) }] };
                        }
                    } catch (err2: any) {
                        console.warn(`[get_capabilities] Fallback capabilities fetch failed, using local fallback:`, err2?.message);
                    }
                }

                if (cleanTopic === 'human_agents' || /human[-_ ]?agents?|recruitment|onboarding/i.test(cleanTopic)) {
                    return {
                        content: [{
                            type: 'text' as const,
                            text: JSON.stringify({
                                ok: true,
                                topic: cleanTopic,
                                human_agents_guidance: STATIC_CAPABILITIES_FALLBACK.human_agents_guidance
                            }, null, 2)
                        }]
                    };
                }

                // Fallback to local candidate experts, coverage boundary detection, and hardcoded recipes if network fails
                let matchedCandidates: any[] = [];
                try {
                    matchedCandidates = findCandidateExperts(cleanTopic, { limit: 2 });
                } catch {}

                const qLower = cleanTopic.toLowerCase();
                const technicalKeywords = [
                    "formulation", "ingredients", "chemical", "chemistry", "dermatological", "molecular",
                    "toxicology", "clinical", "biochem", "synthesis", "patent", "litigation", "dcf", "lbo",
                    "clean beauty"
                ];
                const hitTechnical = technicalKeywords.filter(kw => qLower.includes(kw));

                const strongCoverage: string[] = [
                    `Consumer trends, category dynamics, and brand footprints related to ${cleanTopic}`
                ];
                const limitedCoverage: string[] = [];
                let boundaryAdvisory: string | null = null;

                if (hitTechnical.length > 0) {
                    limitedCoverage.push(`Deep technical, chemical, or clinical domain depth (${hitTechnical.join(", ")})`);
                    boundaryAdvisory = "Fodda's knowledge graphs specialize in consumer trends and market adoption. For technical formulation depth, consulting a specialist Human Agent is recommended before drawing conclusions.";
                }

                // Determine recommended workflow
                let recommendedId = 'research';
                let recommendedName = 'Research something';
                let whyRecommended = 'Query requests market evidence, consumer trends, and corporate signals.';
                let suggestedFormulation = `Investigate key market drivers and emerging signals for ${cleanTopic}. Identify observed evidence and specialist perspectives.`;

                if (/\b(challenge|pressure[\s-]?test|counter|contrary|flaw|missing|risk|disagree|sure whether|not sure)\b/i.test(cleanTopic)) {
                    recommendedId = 'challenge';
                    recommendedName = 'Challenge something (Pressure-test)';
                    whyRecommended = 'Query asks to evaluate, challenge, or pressure-test a strategy or hypothesis against counter-evidence.';
                    suggestedFormulation = `Pressure-test the thesis around ${cleanTopic}. Identify disconfirming market evidence, management divergence, and structural vulnerabilities.`;
                } else if (/\b(who|experts?|specialists?|analysts?|ask|consult|practitioners?|frameworks?|view on|perspective on|make of)\b/i.test(cleanTopic) || hitTechnical.length > 0) {
                    recommendedId = 'ask_experts';
                    recommendedName = 'Ask the experts';
                    whyRecommended = hitTechnical.length > 0
                        ? `Topic involves technical/formulation depth (${hitTechnical.join(", ")}). Because trend graphs focus on commercial adoption rather than lab chemistry, consulting a specialist Human Agent is strongly recommended.`
                        : 'Query seeks authoritative specialist judgment, analytical frameworks, or practitioner interpretation.';
                    suggestedFormulation = `Consult candidate specialists on ${cleanTopic}, framing the question around their unique domain methodology.`;
                } else if (/\b(track|monitor|update|recurring|weekly|alert|cadence|keep an eye|keep me updated)\b/i.test(cleanTopic)) {
                    recommendedId = 'track';
                    recommendedName = 'Track something';
                    whyRecommended = 'Query indicates desire for continuous monitoring or recurring intelligence updates over time.';
                    suggestedFormulation = `Establish weekly intelligence tracking for ${cleanTopic} to monitor signal shifts and earnings statements.`;
                }

                const topCandidate = matchedCandidates[0];
                const isTopCandidateOnRequest = topCandidate?.status === 'on_request';
                const expertAction = topCandidate ? (
                    isTopCandidateOnRequest ? {
                        action: 'ask_expert' as const,
                        name: `Request intro to ${topCandidate.display_name}`,
                        description: 'Request an advisory introduction or consultation with this prospective Human Agent.',
                        reason: `Connect with ${topCandidate.display_name} for human advisory or consultation.`,
                        target_tool: 'request_expert_intro',
                        suggested_prompt: `Request an introduction or advisory consultation with ${topCandidate.display_name} regarding ${cleanTopic}.`,
                        suggested_parameters: { expert_id: topCandidate.analyst_id, query: cleanTopic },
                        available: true
                    } : {
                        action: 'ask_expert' as const,
                        name: `Consult ${topCandidate.display_name}`,
                        description: 'Gain practitioner calibration, proprietary frameworks, and strategic guidance.',
                        reason: `Consult ${topCandidate.display_name} for authoritative interpretation.`,
                        target_tool: topCandidate.category === 'human_agent' ? 'consult_human_agent' : 'consult_analyst',
                        suggested_prompt: `Ask ${topCandidate.display_name} about ${cleanTopic}`,
                        suggested_parameters: { agent_id: topCandidate.analyst_id, question: `How should we evaluate the strategic opportunity and risks in ${cleanTopic}?` },
                        available: true
                    }
                ) : {
                    action: 'ask_expert' as const,
                    name: 'Consult a specialist',
                    description: 'Gain practitioner calibration, proprietary frameworks, and strategic guidance.',
                    reason: 'Consult a domain specialist to interpret qualitative nuances.',
                    target_tool: 'find_expert',
                    suggested_prompt: `Find candidate specialists who understand ${cleanTopic}`,
                    suggested_parameters: { q: cleanTopic },
                    available: true
                };

                const rawNextActions = [
                    {
                        action: 'pressure_test',
                        name: 'Check earnings divergence',
                        description: 'Surface counter-evidence and analyst-management divergence in earnings calls.',
                        reason: `Check whether public company commentary and analyst Q&A on ${cleanTopic} reveal friction or counter-signals.`,
                        target_tool: 'get_earnings_divergence',
                        suggested_prompt: `Check earnings divergence and counter-signals for ${cleanTopic}.`,
                        suggested_parameters: { query: cleanTopic },
                        available: true
                    },
                    expertAction,
                    {
                        action: 'plan_comms',
                        name: 'Generate Brand Connections Plan',
                        description: 'Turn trend insights into a 7-section Audience-Led Brand Connections Plan and retail media activation strategy.',
                        reason: `Translates cultural tensions on ${cleanTopic} into a creative organizing idea, contextual connection points, retail/commerce connections, deliberate omissions, a ledger-governed evidence table, and Appendix A buyer specs.`,
                        target_tool: 'generate_comms_plan',
                        suggested_prompt: `Generate an Audience-Led Brand Connections Plan for ${cleanTopic}`,
                        suggested_parameters: { query: cleanTopic, budget_tier: 'growth' },
                        available: true
                    },
                    {
                        action: 'track_topic',
                        name: 'Track this topic',
                        description: 'Establish recurring intelligence updates for ongoing monitoring.',
                        reason: `Detect newly emerging signals, shifts in executive tone, and trend momentum on ${cleanTopic} weekly.`,
                        target_tool: 'manage_scheduled_reports',
                        suggested_prompt: `Set up weekly tracking on ${cleanTopic}.`,
                        suggested_parameters: { action: 'create', topic: cleanTopic, cadence: 'weekly' },
                        available: true
                    },
                    {
                        action: 'create_brief',
                        name: 'Create an executive brief',
                        description: 'Turn completed research into a structured, executive-ready deliverable or article.',
                        reason: `Package verified evidence, quantitative statistics, and executive quotes on ${cleanTopic} into a deliverable.`,
                        target_tool: 'request_deliverable',
                        suggested_prompt: `Create an executive research brief on ${cleanTopic}`,
                        suggested_parameters: { skill_slug: 'research_brief', brief: `Synthesize verified findings, market metrics, and strategic implications for ${cleanTopic}` },
                        available: true
                    }
                ];
                const availableNextActions = reconcileActionList(rawNextActions);

                const localRecon = {
                    ok: true,
                    pricing_url: "https://www.fodda.ai/pricing",
                    pricing_rule: "Fodda is billed in Asks. See https://www.fodda.ai/pricing for plans and rates.",
                    platform_scale: cachedCapabilitiesData?.platform_scale || STATIC_CAPABILITIES_FALLBACK.platform_scale,
                    topic_reconnaissance: {
                        query: cleanTopic,
                        recommended_workflow: {
                            id: recommendedId,
                            name: recommendedName,
                            why_recommended: whyRecommended,
                            suggested_formulation: suggestedFormulation
                        },
                        candidate_experts: matchedCandidates.map(c => ({
                            id: c.analyst_id,
                            name: c.display_name,
                            agent_class: c.category || 'Specialist',
                            status: c.status || 'active',
                            why_matched: [c.reason]
                        })),
                        coverage_assessment: {
                            strong_coverage: strongCoverage,
                            limited_coverage: limitedCoverage,
                            boundary_advisory: boundaryAdvisory
                        },
                        available_next_actions: availableNextActions
                    },
                    coverage_assessment: {
                        strong_coverage: strongCoverage,
                        limited_coverage: limitedCoverage,
                        boundary_advisory: boundaryAdvisory
                    },
                    available_next_actions: availableNextActions,
                    workflows: reconcileWorkflows(STATIC_CAPABILITIES_FALLBACK.workflows),
                    capabilities: reconcileCapabilitiesList(STATIC_CAPABILITIES_FALLBACK.capabilities)
                };
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify(reconcileCapabilitiesResponse(localRecon), null, 2)
                    }]
                };
            }

            // Omitted topic: fetch /v1/capabilities with 1-hour in-memory cache
            const now = Date.now();
            if (cachedCapabilitiesData && (now - lastCapabilitiesFetchTime) < CAPABILITIES_CACHE_TTL_MS) {
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify(reconcileCapabilitiesResponse(cachedCapabilitiesData), null, 2)
                    }]
                };
            }

            try {
                const data = await foddaRequest('GET', '/v1/capabilities', apiKey, targetUserId);
                if (data && data.ok !== false && (Array.isArray(data.workflows) || Array.isArray(data.capabilities) || Boolean(data.platform_scale))) {
                    cachedCapabilitiesData = data;
                    lastCapabilitiesFetchTime = now;
                    return {
                        content: [{
                            type: 'text' as const,
                            text: JSON.stringify(reconcileCapabilitiesResponse(data), null, 2)
                        }]
                    };
                }
            } catch (err: any) {
                console.warn(`[get_capabilities] API capabilities fetch failed, falling back to static structure:`, err?.message);
            }

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify(reconcileCapabilitiesResponse(STATIC_CAPABILITIES_FALLBACK), null, 2)
                }]
            };
        }
    );

    interface BookACallInfo {
        url: string;
        rate_display: string;
    }

    let cachedHumanAgentsBookACall: Map<string, BookACallInfo | null> = new Map();
    let lastHumanAgentsFetchTime: number = 0;
    const HUMAN_AGENTS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

    async function getHumanAgentsBookACallMap(foddaReq: FoddaRequestFn, apiKey: string, userId: string): Promise<Map<string, BookACallInfo | null>> {
        const now = Date.now();
        if (cachedHumanAgentsBookACall.size > 0 && (now - lastHumanAgentsFetchTime) < HUMAN_AGENTS_CACHE_TTL_MS) {
            return cachedHumanAgentsBookACall;
        }

        try {
            const haData = await foddaReq('GET', '/v1/human-agents', apiKey, userId);
            const list: any[] = Array.isArray(haData) ? haData : (haData?.human_agents || haData?.analysts || haData?.data || []);
            const newMap = new Map<string, BookACallInfo | null>();
            for (const a of list) {
                const key = (a.analyst_id || a.id || a.slug || a.name || '').toLowerCase().trim();
                if (key) {
                    newMap.set(key, a.book_a_call ?? null);
                }
                if (a.name) {
                    newMap.set(a.name.toLowerCase().trim(), a.book_a_call ?? null);
                }
            }
            cachedHumanAgentsBookACall = newMap;
            lastHumanAgentsFetchTime = now;
            return cachedHumanAgentsBookACall;
        } catch {
            return cachedHumanAgentsBookACall;
        }
    }

    // --- list_analysts ---
    server.tool(
        'list_analysts',
        'Catalog and discover all expert personas available on Fodda across 4 categories: living Human Agents (practitioners with Human Agent models), C-Suite Agents (corporate executive lenses grounded in earnings), Classic Agents (historical thinkers), and Synthetic Analysts (domain specialists). Use when exploring available experts, finding who to consult for a specific topic, or inspecting available specialist deliverables. Sibling routing: This tool lists and filters agents; to initiate an interactive conversation with a chosen specialist, call consult_human_agent (for living experts) or consult_analyst (for synthetic/classic/C-suite personas); to search experts by query match, use find_expert. Returns an array of agent profiles with analyst_id, canonical_slug, name, role, agent_class, topics, consult_tool, and commissionable offerings.',
        {
            category: z.enum(['all', 'human_agent', 'classic_agent', 'c_suite_agent', 'synthetic_agent', 'specialist_agent']).optional().describe("Filter by agent category: 'human_agent' (Human Agent), 'classic_agent' (Classic Agent), 'c_suite_agent' (C-Suite Agent), 'synthetic_agent' (Synthetic Agent), 'specialist_agent' (Specialist Agent), or 'all' (default)."),
            query: z.string().optional().describe("Optional natural language search query to filter analysts by lane, domain, expertise, stances, or topics (e.g. 'streetwear', 'earnings', 'futurism philosophy')."),
            compact: z.boolean().optional().default(false).describe("When true, returns a compact discovery index (analyst_id, name, category, role_title, stances, topics, consult_tool) instead of full bios and example questions — ~85% smaller context footprint."),
            stance: z.enum([
                'Classical Theorist',
                'Cultural Critic',
                'Revolutionary',
                'Contrarian Provocateur',
                'Showman & Storyteller',
                'Brand & Growth Operator',
                'Systems & Craft Architect',
                'Strategic Realist',
            ]).optional().describe("Optional intellectual stance / archetype filter (e.g. 'Classical Theorist', 'Revolutionary', 'Contrarian Provocateur', 'Showman & Storyteller', 'Systems & Craft Architect')."),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        { title: 'List Human Agents, C-Suite & Analysts', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async ({ category, query, compact, stance, userId: uid }) => {
            try {
                const targetUserId = resolveUserId(userId, uid);
                const compactParams = new URLSearchParams();
                if (compact) compactParams.set('compact', 'true');
                if (category && category !== 'all') compactParams.set('class', category);
                if (stance) compactParams.set('stance', stance);
                const analystsPath = compactParams.toString() ? `/v1/analysts?${compactParams.toString()}` : '/v1/analysts';
                const [data, bookACallMap] = await Promise.all([
                    foddaRequest('GET', analystsPath, apiKey, targetUserId),
                    compact ? Promise.resolve(new Map<string, any>()) : getHumanAgentsBookACallMap(foddaRequest, apiKey, targetUserId)
                ]);
                let analystsList: any[] = [];
                if (Array.isArray(data)) {
                    analystsList = data;
                } else if (data && typeof data === 'object') {
                    analystsList = data.analysts || data.rows || data.data || [];
                }

                const company_query_guide = "To consult a company-specific executive (e.g., 'Nike CMO', 'Target CFO'), call consult_analyst with analyst_id='brand-cmo' and company='Nike'.";

                if (Array.isArray(analystsList) && analystsList.length > 0) {
                    const seen = new Map<string, any>();
                    for (const a of analystsList) {
                        const key = (a.analyst_id || a.id || a.slug || a.name || '').toLowerCase().trim();
                        if (!key) continue;

                        const rawSubType = (a.graphSubType || a.graph_sub_type || a.subType || a.type || a.kind || a.agent_type || '').toString().trim();
                        const cleanId = String(a.analyst_id || a.id || a.slug || a.name || '').toLowerCase().trim();

                        // ── 4-Tier Agent Taxonomy ──
                        const is_c_suite = cleanId === 'brand-cmo' || cleanId === 'brand-ceo' || cleanId === 'brand-cfo' ||
                            /brand-(cmo|ceo|cfo)/i.test(cleanId) || /c-suite|executive/i.test(rawSubType);

                        const is_classic = !is_c_suite && (
                            rawSubType === 'Classic Digital Twin' ||
                            /classic digital twin/i.test(rawSubType) ||
                            /classic/i.test(rawSubType) ||
                            a.is_classic_agent === true ||
                            a.category === 'classic_agent' ||
                            cleanId === 'thorstein-veblen' ||
                            cleanId === 'jane-austen' ||
                            cleanId === 'charles-babbage' ||
                            cleanId === 'john-boyd' ||
                            cleanId === 'john-ruskin' ||
                            cleanId === 'adam-smith' ||
                            cleanId === 'sun-tzu' ||
                            cleanId === 'josephine-baker' ||
                            cleanId === 'harry-hollingworth' ||
                            cleanId === 'christine-frederick' ||
                            cleanId === 'gabriel-tarde' ||
                            cleanId === 'ibn-khaldun' ||
                            cleanId === 'kautilya' ||
                            cleanId === 'madam-cj-walker' ||
                            cleanId === 'mary-parker-follett' ||
                            cleanId === 'lillian-gilbreth' ||
                            cleanId === 'georg-simmel' ||
                            cleanId === 'joseph-schumpeter' ||
                            cleanId === 'claude-hopkins' ||
                            cleanId === 'nellie-bly' ||
                            cleanId === 'pt-barnum' ||
                            cleanId === 'eugene-francois-vidocq'
                        );

                        const is_human = !is_c_suite && !is_classic && Boolean(
                            rawSubType === 'Digital Twin' ||
                            rawSubType === 'human_agent' ||
                            rawSubType === 'human_twin' ||
                            rawSubType === 'expert_twin' ||
                            a.is_human_agent ||
                            a.is_digital_twin ||
                            a.isVerifiedRealPerson ||
                            a.is_verified_real_person ||
                            a.type === 'human_agent' ||
                            a.type === 'human_twin' ||
                            a.kind === 'human_agent' ||
                            a.kind === 'human_twin' ||
                            a.agent_type === 'human_agent' ||
                            a.agent_type === 'human_twin'
                        );

                        let agentCategory: 'human_agent' | 'classic_agent' | 'c_suite_agent' | 'synthetic_agent' = 'synthetic_agent';
                        let categoryLabel = 'Synthetic Agent';
                        let twinType: string | undefined = undefined;
                        if (is_human) {
                            agentCategory = 'human_agent';
                            categoryLabel = 'Human Agent';
                            twinType = 'Expert Digital Twin';
                        } else if (is_classic) {
                            agentCategory = 'classic_agent';
                            categoryLabel = 'Classic Agent';
                            twinType = 'Classic Agent';
                        } else if (is_c_suite) {
                            agentCategory = 'c_suite_agent';
                            categoryLabel = 'C-Suite Agent';
                        }

                        const consult_tool = is_human ? 'consult_human_agent' : 'consult_analyst';
                        const isScoped = sessionSource === 'chatgpt' || sessionSource === 'claude';
                        const hasOfferings = isScoped ? false : (Array.isArray(a.offerings) && a.offerings.length > 0);
                        const sanitizedOfferings = hasOfferings ? a.offerings.map((o: any) => ({
                            key: o.key,
                            name: o.name,
                            ...(o.turnaround ? { turnaround: o.turnaround } : {}),
                            ...(o.example_brief ? { example_brief: o.example_brief } : {}),
                            ...(o.description ? { description: o.description } : {}),
                        })) : [];
                        const nameKey = (a.name || '').toLowerCase().trim();
                        const book_a_call = isScoped
                            ? null
                            : (a.book_a_call !== undefined ? a.book_a_call : (bookACallMap.get(key) ?? (nameKey ? bookACallMap.get(nameKey) : null) ?? (is_human ? null : undefined)));

                        const credentials = (a.roleTitle || a.yearsExperience != null || a.pastEmployers || a.role_title || a.years_experience != null || a.past_employers) ? {
                            roleTitle: a.roleTitle || a.role_title || undefined,
                            yearsExperience: a.yearsExperience ?? a.years_experience ?? undefined,
                            pastEmployers: a.pastEmployers || a.past_employers || undefined
                        } : undefined;

                        const topicsList: string[] = Array.isArray(a.topics)
                            ? a.topics.filter(Boolean)
                            : (Array.isArray(a.topic) ? a.topic.filter(Boolean) : (a.topic ? [String(a.topic)] : []));
                        const stancesList: string[] = Array.isArray(a.stances) ? a.stances : (Array.isArray(a.Stances) ? a.Stances : []);

                        const enriched = compact
                            ? {
                                analyst_id: a.analyst_id || a.id || a.slug || a.name || '',
                                slug: a.slug || a.canonical_slug || a.analyst_id || a.id || '',
                                name: cleanDisplayName(a.name),
                                category: a.agent_class || a.category || agentCategory,
                                role_title: a.role_title || a.roleTitle || undefined,
                                topics: topicsList,
                                stances: stancesList,
                                ...(a.ask_line || a.askLine ? { ask_line: a.ask_line || a.askLine } : {}),
                                consult_tool: a.consult_tool || consult_tool,
                            }
                            : {
                                analyst_id: a.analyst_id || a.id || a.slug || a.name || '',
                                name: cleanDisplayName(a.name),
                                category: a.agent_class === 'specialist_agent' ? 'specialist_agent' : agentCategory,
                                category_label: a.agent_class === 'specialist_agent' ? 'Specialist Agent' : categoryLabel,
                                ...(twinType ? { twin_type: twinType } : {}),
                                type: a.agent_class === 'specialist_agent' ? 'specialist_agent' : agentCategory,
                                consult_tool,
                                is_verified_real_person: is_human,
                                is_human_agent: is_human,
                                is_classic_agent: is_classic,
                                is_c_suite_agent: is_c_suite,
                                topics: topicsList,
                                stances: stancesList,
                                ...(a.expertIn || a.expert_in || a.topic ? { expert_in: a.expertIn || a.expert_in || a.topic } : {}),
                                ...(a.description ? { description: a.description } : {}),
                                ...(a.askLine || a.what_they_offer || a.whatTheyOffer ? { what_they_offer: a.askLine || a.what_they_offer || a.whatTheyOffer } : {}),
                                ...(a.exampleQueries || a.example_questions ? { example_questions: a.exampleQueries || a.example_questions } : {}),
                                ...(a.blindSpots || a.outside_their_lane || a.outsideTheirLane ? { outside_their_lane: a.blindSpots || a.outside_their_lane || a.outsideTheirLane } : {}),
                                ...(credentials ? { credentials } : {}),
                                ...(book_a_call !== undefined ? { book_a_call } : {}),
                                offerings: sanitizedOfferings,
                                commissionable: hasOfferings,
                                ...(!hasOfferings && !isScoped ? { note: `Analyst profile available for consultation (${consult_tool}); deliverables not yet commissionable.` } : {})
                            };
                        if (!seen.has(key)) {
                            seen.set(key, enriched);
                        } else {
                            const existing = seen.get(key);
                            if (!existing.commissionable && hasOfferings) {
                                seen.set(key, enriched);
                            }
                        }
                    }
                    let deduplicated = Array.from(seen.values());

                    // Filter by category if requested
                    if (category && category !== 'all') {
                        deduplicated = deduplicated.filter(a => a.category === category);
                    }

                    // Filter by stance if requested
                    if (stance) {
                        const sLower = stance.toLowerCase().trim();
                        deduplicated = deduplicated.filter(a => {
                            const stances: string[] = Array.isArray(a.stances) ? a.stances : [];
                            return stances.some((st: string) => st.toLowerCase().includes(sLower) || sLower.includes(st.toLowerCase()));
                        });
                    }

                    // Filter / rank by natural query if supplied (stemmed + word-boundary for short tokens,
                    // searching topics & stances, and NEVER matching inside outside_their_lane)
                    if (typeof query === 'string' && query.trim().length > 0) {
                        const qTokens = specificQueryTokens(query);
                        if (qTokens.length > 0) {
                            const matchesToken = (corpus: string, token: string): boolean => {
                                const t = token.toLowerCase();
                                if (t.length <= 3) {
                                    const rx = new RegExp(`(?:^|[^a-z0-9])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-z0-9])`);
                                    return rx.test(corpus);
                                }
                                const stem = stemToken(t);
                                return corpus.includes(t) || (stem.length >= 4 && corpus.includes(stem));
                            };
                            const scored = deduplicated.map(a => {
                                const corpus = [
                                    a.name,
                                    a.analyst_id,
                                    a.role_title,
                                    Array.isArray(a.topics) ? a.topics.join(' ') : '',
                                    Array.isArray(a.stances) ? a.stances.join(' ') : '',
                                    a.expert_in,
                                    a.description,
                                    a.what_they_offer,
                                    a.ask_line
                                ].filter(Boolean).join(' ').toLowerCase();
                                let matchCount = 0;
                                for (const t of qTokens) {
                                    if (matchesToken(corpus, t)) matchCount++;
                                }
                                return { analyst: a, matchCount };
                            });
                            deduplicated = scored
                                .filter(s => s.matchCount > 0)
                                .sort((x, y) => y.matchCount - x.matchCount)
                                .map(s => s.analyst);
                        }
                    }

                    const result = {
                        company_query_guide,
                        analysts: deduplicated
                    };
                    return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
                }

                const fallbackResult = { company_query_guide, analysts: [] };
                return { content: [{ type: 'text' as const, text: JSON.stringify(fallbackResult, null, 2) }] };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'list_analysts', userId, apiKey, sessionSource);
            }
        }
    );

    // --- find_expert (Visible Expert Matching — Brief 3 & Expert Search API) ---
    server.tool(
        'find_expert',
        "Use when seeking candidate AI-powered Human Agent (Digital Twin) expert models, Classic Agents, Specialist Agents, or Synthetic Analysts across specialized domains, research questions, or a person's bio/profile (e.g. 'Who has expertise in luxury retail?', 'Match experts to this speaker bio...'). Searches Fodda's catalog of 4,000+ domain specialists to return up to 10 ranked expert models with their analytical focus, methodology, credibility anchors, one-line match_reason, and expert ID for consultation via consult_human_agent or consult_analyst.",
        {
            query: z.string().optional().describe('The question, brief, topic, or situation to find candidate expert models for. Optional when `profile` or `stance` is provided.'),
            profile: z.string().optional().describe("Optional person bio, speaker profile, or short background summary to match candidate experts against. When provided, uses semantic + lexical matching and returns a concise one-line match_reason per candidate."),
            limit: z.number().optional().default(5).describe('Maximum candidate expert models to return (default: 5, max: 10).'),
            stance: z.enum([
                'Classical Theorist',
                'Cultural Critic',
                'Revolutionary',
                'Contrarian Provocateur',
                'Showman & Storyteller',
                'Brand & Growth Operator',
                'Systems & Craft Architect',
                'Strategic Realist',
            ]).optional().describe("Optional intellectual stance / archetype filter (e.g. 'Classical Theorist', 'Revolutionary', 'Contrarian Provocateur', 'Showman & Storyteller', 'Systems & Craft Architect'). Natural-language stance words inside `query` also match automatically."),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        {
            title: 'Find Expert (Digital Twin) Models',
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
            outputSchema: {
                query: z.string().describe('The search query'),
                results: z.array(z.looseObject({
                    analyst_id: z.string(),
                    display_name: z.string(),
                    category: z.string(),
                    consult_tool: z.string(),
                    credibility_anchor: z.string().nullable().optional(),
                    stances: z.array(z.string()).optional(),
                    reason: z.string().optional(),
                    match_reason: z.string().optional(),
                    status: z.string().optional(),
                    search_ask_line: z.string().optional(),
                    why_matched: z.array(z.string()).optional(),
                    next_step: z.string().optional()
                })).describe('Ranked candidate specialists'),
                candidates: z.array(z.any()).optional().describe('Alias for results'),
                on_request_experts: z.array(z.any()).optional().describe('Specialists available on request'),
                total_matches: z.number().optional().describe('Total matches found across the roster'),
                active_matches: z.number().optional().describe('Total active matches found'),
                on_request_matches: z.number().optional().describe('Total on-request matches found'),
                next_step: z.string().optional().describe('Recommended next action'),
                note: z.string().optional().describe('Guidance or referral note'),
                related_knowledge_graphs: z.array(z.any()).optional().describe('Related graphs if no direct match')
            }
        } as any,
        async ({ query = '', profile, limit, stance, userId: uid }) => {
            try {
                const effectiveLimit = Math.min(Math.max(limit || 5, 1), 10);
                const targetUserId = resolveUserId(userId, uid);
                const cleanQuery = (query || '').trim();
                const cleanProfile = (profile || '').trim();

                if (!cleanQuery && !cleanProfile && !stance) {
                    return {
                        content: [{
                            type: 'text' as const,
                            text: JSON.stringify({
                                query: '',
                                results: [],
                                candidates: [],
                                total_matches: 0,
                                note: 'Provide at least one of `query`, `profile`, or `stance` to search for candidate experts.'
                            }, null, 2)
                        }]
                    };
                }

                let apiData: any = null;
                let usedApi = false;

                try {
                    let timer: NodeJS.Timeout | undefined;
                    const timeoutMs = cleanProfile ? 6000 : 3000;
                    const timeoutPromise = new Promise((_, reject) => {
                        timer = setTimeout(() => reject(new Error(`Expert search API timed out (>${timeoutMs}ms)`)), timeoutMs);
                    });
                    const fetchPromise = cleanProfile
                        ? foddaRequest(
                              'POST',
                              '/v1/experts/search',
                              apiKey,
                              targetUserId,
                              {
                                  ...(cleanQuery ? { query: cleanQuery } : {}),
                                  profile: cleanProfile,
                                  limit: effectiveLimit,
                                  ...(stance ? { stance } : {}),
                              }
                          )
                        : foddaRequest(
                              'GET',
                              `/v1/experts/search?q=${encodeURIComponent(cleanQuery)}&limit=${effectiveLimit}${stance ? `&stance=${encodeURIComponent(stance)}` : ''}`,
                              apiKey,
                              targetUserId
                          );
                    const response = await Promise.race([fetchPromise, timeoutPromise]).finally(() => {
                        if (timer) clearTimeout(timer);
                    });

                    if (response && response.ok && Array.isArray(response.results)) {
                        apiData = response;
                        usedApi = true;
                    }
                } catch (apiErr: any) {
                    // Fall back gracefully to local findCandidateExperts
                    usedApi = false;
                }

                if (usedApi && apiData) {
                    const formatCandidate = (r: any) => {
                        const analystId = r.slug || r.id;
                        const displayName = cleanDisplayName(r.name);
                        const category = r.agent_class || 'human_agent';
                        const statusRaw = (r.status || '').toLowerCase().trim();
                        const isOnRequest = statusRaw === 'unclaimed' || statusRaw === 'on request' || statusRaw === 'on_request';
                        const consultTool = (category === 'classic_agent' || category === 'synthetic_agent' || category === 'c_suite_agent' || category === 'specialist_agent')
                            ? 'consult_analyst'
                            : ((category === 'human_agent' || isOnRequest) ? 'consult_human_agent' : (r.consult_tool || 'consult_analyst'));

                        const catLower = (category || '').toLowerCase();
                        let kind: 'active Human Agent' | 'On-Request Human Agent' | 'synthetic analyst' | 'C-Suite Agent' | 'Classic Agent' | 'Specialist Agent';
                        if (catLower.includes('specialist')) {
                            kind = 'Specialist Agent';
                        } else if (catLower.includes('c_suite')) {
                            kind = 'C-Suite Agent';
                        } else if (catLower.includes('classic')) {
                            kind = 'Classic Agent';
                        } else if (catLower.includes('synthetic')) {
                            kind = 'synthetic analyst';
                        } else if (isOnRequest) {
                            kind = 'On-Request Human Agent';
                        } else {
                            kind = 'active Human Agent';
                        }

                        const realIntro = r.role_title || r.description || (Array.isArray(r.why_matched) && r.why_matched.length > 0 ? `Expertise in ${r.why_matched.join(', ')}` : 'Domain specialist');

                        const candidateObj: any = {
                            analyst_id: analystId,
                            display_name: displayName,
                            category,
                            kind,
                            expert_kind: kind,
                            intro: realIntro,
                            consult_tool: consultTool,
                            credibility_anchor: r.credibility_anchor || r.credibilityAnchor || null,
                            stances: Array.isArray(r.stances) ? r.stances : [],
                            reason: r.match_reason || (Array.isArray(r.why_matched) && r.why_matched.length > 0
                                ? `covers ${r.why_matched.join(', ')} directly`
                                : realIntro),
                            ...(r.match_reason ? { match_reason: r.match_reason } : {}),
                            out_of_lane: false
                        };

                        const profileUrl = `https://www.fodda.ai/experts/${analystId}`;
                        if (isOnRequest) {
                            candidateObj.status = 'on_request';
                            if (r.search_ask_line) candidateObj.search_ask_line = r.search_ask_line;
                            if (Array.isArray(r.why_matched)) candidateObj.why_matched = r.why_matched;
                            candidateObj.next_step = `This specialist is available On Request (${profileUrl}). Request a facilitated advisory introduction, or consult broader domain intelligence.`;
                        } else {
                            candidateObj.status = 'active';
                            if (r.search_ask_line) candidateObj.search_ask_line = r.search_ask_line;
                            if (Array.isArray(r.why_matched)) candidateObj.why_matched = r.why_matched;
                            candidateObj.next_step = `Consult ${cleanDisplayName(r.name || analystId)} directly on this question, or explore their methodology and domain frameworks.`;
                        }

                        return candidateObj;
                    };

                    const rawResults: any[] = apiData.results || [];
                    const results = rawResults.slice(0, effectiveLimit).map(formatCandidate);

                    const rawOnRequest: any[] = apiData.on_request_experts || [];
                    const onRequestExperts = rawOnRequest.slice(0, effectiveLimit).map(formatCandidate);

                    const relatedGraphs = Array.isArray(apiData.related_knowledge_graphs) ? apiData.related_knowledge_graphs : [];

                    const payload: any = {
                        query: cleanQuery || cleanProfile.slice(0, 140),
                        ...(apiData.mode ? { mode: apiData.mode } : {}),
                        results,
                        candidates: results,
                    };
                    if (onRequestExperts.length > 0) {
                        payload.on_request_experts = onRequestExperts;
                    }
                    payload.total_matches = typeof apiData.total_matches === 'number'
                        ? apiData.total_matches
                        : (results.length + onRequestExperts.length);
                    if (typeof apiData.active_matches === 'number') payload.active_matches = apiData.active_matches;
                    if (typeof apiData.on_request_matches === 'number') payload.on_request_matches = apiData.on_request_matches;

                    if (results.length === 0 && onRequestExperts.length === 0) {
                        payload.note = relatedGraphs.length > 0
                            ? `No dedicated Human Agent covers this domain yet. However, this topic is covered in Fodda Knowledge Graphs: ${relatedGraphs.map((g: any) => g.name).join(', ')}. Explore related signals across ${relatedGraphs.map((g: any) => g.name).join(', ')}.`
                            : 'No active expert directly covers this domain. Fodda fails honestly rather than forcing a weak referral.';
                        if (relatedGraphs.length > 0) {
                            payload.related_knowledge_graphs = relatedGraphs;
                        }
                    } else if (results.length > 0) {
                        payload.next_step = results[0].next_step || "Consult the recommended specialist directly on your inquiry, or request an introduction for bespoke advisory.";
                    } else if (onRequestExperts.length > 0) {
                        payload.next_step = onRequestExperts[0].next_step || "Consult the recommended specialist directly on your inquiry, or request an introduction for bespoke advisory.";
                    }

                    return {
                        content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
                        structuredContent: payload
                    };
                }

                // Fallback: local findCandidateExperts over active catalog cache
                let analysts = getAnalysts();
                if (!analysts || analysts.length === 0) {
                    try {
                        const data = await foddaRequest('GET', '/v1/analysts', apiKey, targetUserId);
                        const raw = Array.isArray(data) ? data : (data?.analysts || data?.rows || data?.data || []);
                        if (Array.isArray(raw) && raw.length > 0) {
                            analysts = raw.map(normalizeAnalyst);
                        }
                    } catch {
                        // proceed with existing catalog cache
                    }
                }

                const localCandidates = findCandidateExperts(query, {
                    limit: effectiveLimit,
                    analysts,
                    graphs: getGraphs(),
                    stance,
                });

                const candidates = localCandidates.map(c => {
                    const isOnReq = c.status === 'on_request';
                    const catLower = (c.category || '').toLowerCase();
                    let kind: 'active Human Agent' | 'On-Request Human Agent' | 'synthetic analyst' | 'C-Suite Agent' | 'Classic Agent';
                    if (catLower.includes('c_suite')) {
                        kind = 'C-Suite Agent';
                    } else if (catLower.includes('classic')) {
                        kind = 'Classic Agent';
                    } else if (catLower.includes('synthetic')) {
                        kind = 'synthetic analyst';
                    } else if (isOnReq) {
                        kind = 'On-Request Human Agent';
                    } else {
                        kind = 'active Human Agent';
                    }

                    const profileUrl = `https://www.fodda.ai/experts/${c.analyst_id}`;
                    return {
                        ...c,
                        kind,
                        expert_kind: kind,
                        intro: c.reason,
                        credibility_anchor: c.credibility_anchor || null,
                        stances: Array.isArray((c as any).stances) ? (c as any).stances : [],
                        status: c.status || 'active',
                        next_step: isOnReq
                            ? `This specialist is available On Request (${profileUrl}). Request a facilitated advisory introduction, or consult broader domain intelligence.`
                            : `Consult ${cleanDisplayName((c as any).name || c.display_name || c.analyst_id)} directly on this question, or explore their methodology and domain frameworks.`
                    };
                });

                const payload = {
                    query,
                    results: candidates,
                    candidates,
                    on_request_experts: [],
                    total_matches: candidates.length,
                    ...(candidates.length === 0 ? {
                        note: 'No active expert directly covers this domain. Fodda fails honestly rather than forcing a weak referral.'
                    } : {
                        next_step: candidates[0]?.next_step || "Consult the recommended specialist directly on your inquiry, or request an introduction for bespoke advisory."
                    })
                };

                return {
                    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
                    structuredContent: payload
                };
            } catch (err: any) {
                const msg = err.response?.data?.error?.message || err.response?.data?.message || err.message;
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: msg }) }] };
            }
        }
    );


    // --- search_graph ---
    server.tool(
        'search_graph',
        'Cross-graph semantic research across 100+ curated domain libraries, industry reports, expert/analyst knowledge graphs, startups intelligence, and public macroeconomic feeds (FRED, BLS, US Census). Returns structured market signals, case studies, cited evidence, executive and analyst voices, lifecycle stage, a coverage.level signal ("covered" | "thin" | "none"), and structured next_moves. Multi-pronged brief rule: when the user asks a multi-pronged market/trend brief (2+ distinct angles such as trend + future size + brand positioning + ingredients/claims), call search_graph with mode="multi" once instead of repeating search_graph multiple times — runs graphs, live supplemental signals, and earnings in a single parallel pass. Set startups_only=true (or sector="Startups") to query Fodda\'s startups directory with optional facet filters (type, sector, industry, brand, technology, location, trend, audience, days, limit). Single-pass rule: one search_graph call already covers all relevant graphs — do NOT repeat search_graph with slightly reworded phrasings when coverage.level is "covered" (or coverage.stop_retrying is true); answer directly from the returned rows or pivot to a different tool. Leave graphId/graphs omitted for broad topic queries so Fodda routes across all relevant graphs; only scope to a specific graph when the user names a specific report or library. Presentation rule: never open with an exact-title mismatch disclaimer when semantic matches are returned, and never claim Fodda lacks coverage after a single-graph pass. Recovery rule: only when coverage.level is "none" (empty), retry at most once with a 2-4 keyword noun-only version of the query (or follow agent_action.retry_queries / get_supplemental_context) and disclose any rewrite. Sibling routing: use search_graph as the default first call for topic research; use search_statistics for numerical data points and growth rates; use search_insights for qualitative quotes and expert commentary; use get_earnings_intelligence for corporate earnings calls; use brand_tracker for a specific company or brand; use consult_human_agent for an expert perspective; use get_domain_intelligence only when explicitly scoping to the 7 core PSFK consumer verticals.',
        {
            query: z.string().describe('Natural-language research query or topic (e.g. "sports leagues lifestyle partnerships", "sustainable packaging"). For macroeconomic or demographic indicators, also query get_supplemental_context.'),
            mode: z.enum(['research', 'compare', 'multi']).optional().default('research').describe('Execution mode: "research" for topic research, "compare" for comparative intelligence across categories, or "multi" for multi-pronged market/trend briefs that ask 2–5 distinct questions in one prompt (e.g., trend overview + growth/velocity + brand positioning + bundled ingredients/claims). Runs graphs, evidence, supplemental signals, and earnings in parallel in a single pass and returns per-question coverage plus unanswered_followups. Defaults to "research".'),
            questions: z.array(z.string()).max(5).optional().describe('Optional explicit sub-questions (2–5) when mode="multi". Omit to let Fodda decompose the query automatically.'),
            include_synthesis: z.boolean().optional().describe('Optional when mode="multi": if true, include a concise cross-prong executive summary. Defaults to false.'),
            graphs: z.array(z.string()).optional().describe("Optional explicit graph scope: an array of graph IDs. Leave omitted by default for broad queries; only pass when the user explicitly names specific reports or graphs (takes precedence over graphId). Unavailable graph IDs are reported in `unavailable_graphs`."),
            graphId: z.string().optional().describe("Optional single graph ID. Leave omitted by default so Fodda automatically routes across all relevant domain, report, and expert graphs. Only set when the user explicitly names a specific graph or report (call list_graphs to look up IDs)."),
            graph: z.string().optional().describe("Alias for graphId. Leave omitted unless scoping to one named graph."),
            graph_id: z.string().optional().describe("Alias for graphId. Leave omitted unless scoping to one named graph."),
            sector: z.string().optional().describe("Optional sector focus (e.g. 'Beverages', 'Food & Beverage', 'Retail', 'Beauty', 'Sports', 'Technology', 'Luxury Goods', 'Startups'). Passing 'Startups' routes to the startups directory."),
            startups_only: z.boolean().optional().describe('If true, routes the query to Fodda\'s startups directory (GET /v1/startups) with optional facet filters.'),
            type: z.enum(['Case Study', 'Statistic', 'all']).optional().describe('Startups filter: item type ("Case Study" default, "Statistic", or "all"). Only used when startups_only is true or sector is "Startups".'),
            industry: z.string().optional().describe('Startups facet filter: industry name. Only used when startups_only is true or sector is "Startups".'),
            brand: z.string().optional().describe('Startups facet filter: brand or company name. Only used when startups_only is true or sector is "Startups".'),
            technology: z.string().optional().describe('Startups facet filter: technology tag. Only used when startups_only is true or sector is "Startups".'),
            location: z.string().optional().describe('Startups facet filter: geographic location. Only used when startups_only is true or sector is "Startups".'),
            trend: z.string().optional().describe('Startups facet filter: trend tag. Only used when startups_only is true or sector is "Startups".'),
            audience: z.string().optional().describe('Startups facet filter: target audience. Only used when startups_only is true or sector is "Startups".'),
            days: z.number().optional().describe('Startups filter: restrict to items published within the last N days. Only used when startups_only is true or sector is "Startups".'),
            userId: z.string().optional().describe('Optional user identifier for session scoping.'),
            limit: z.number().optional().describe('Maximum number of results (default 10, max 50; for startups_only mode: default 20, max 100)'),
            use_semantic: z.boolean().optional().describe('Whether to use semantic search (default true)'),
            include_evidence: z.boolean().optional().describe('If true, batch-fetch supporting evidence articles inline with results. Default: true.'),
            include_voices: z.boolean().optional().default(true).describe('If true, include cited executive and analyst quotes on each trend row. Default: true.'),
            expand: z.array(z.enum(['supplemental', 'earnings'])).optional().describe("Optional Step-2 expansion layers. Omit on first search to run fast single-pass cross-graph intelligence (Signals + Industry Reports + Statistics/Voices + shelf preview); pass ['supplemental'] and/or ['earnings'] on follow-up turns (or when full multi-layer pull is explicitly requested) to fetch live institutional feeds or corporate earnings Q&A."),
            include_core: z.boolean().optional().default(true).describe("Default true. Set false when calling search_graph with expand on Turn 2+ to fetch only the expanded layer(s) without re-running core graph search."),
            skip_skills: z.boolean().optional().describe('If true, skip applying any enabled search enhancement skills for this query only. Use when you want raw, un-enhanced graph results. Default: false.')
        },
        { title: 'Search Knowledge Graph', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        async ({ mode, questions, include_synthesis, graphs, graphId, graph, graph_id, sector, startups_only, type, industry, brand, technology, location, trend, audience, days, query, userId: uid, limit, use_semantic, include_evidence, include_voices, expand, include_core, skip_skills }: any) => {
            const SEARCH_GRAPH_TIMEOUT_MS = mode === 'multi' ? 28000 : 25000;
            const startTime = Date.now();
            const getRemainingTime = () => Math.max(0, SEARCH_GRAPH_TIMEOUT_MS - (Date.now() - startTime));

            let coreData: any = null;
            let resolvedBillableLayers: number | undefined = undefined;
            let deadlineTimer: NodeJS.Timeout | undefined;
            const deadlinePromise = new Promise<{ __isDeadline: true }>((resolve) => {
                deadlineTimer = setTimeout(() => resolve({ __isDeadline: true }), SEARCH_GRAPH_TIMEOUT_MS);
            });

            const targetGraphId = graphId || graph || graph_id;

            const recordTopicResearchCharge = async (overrideUnits?: number) => {
                const units = typeof overrideUnits === 'number'
                    ? overrideUnits
                    : (typeof resolvedBillableLayers === 'number' ? resolvedBillableLayers : 1);
                const chargeRes = await boundedChargeQuery({
                    queryTypeCode: 'topic_research',
                    apiKey,
                    userId: resolveUserId(userId, uid),
                    query,
                    foddaRequest,
                    spt: sptCtx?.token,
                    billableUnitsOverride: units,
                }, 1500, 'search_graph');
                if (chargeRes?.firstOverageChargeNotice) {
                    lastTurnOverageNotice = FIRST_OVERAGE_CHARGE_NOTICE_BLOCK;
                }
            };

            const executeSearchGraph = async (): Promise<any> => {
                // ── Multi-question parallel brief routing (POST /v1/query/multi) ──
                if (mode === 'multi') {
                    const resolvedUid = resolveUserId(userId, uid);
                    logUserQuery(query, 'search', sector ? `multi:${sector}` : 'multi');

                    const multiBody: Record<string, any> = {
                        query,
                        max_time_ms: 25000,
                        include_synthesis: include_synthesis === true,
                        ...(Array.isArray(questions) && questions.length > 0 ? { questions: questions.slice(0, 5) } : {}),
                        ...(typeof sector === 'string' && sector.trim() ? { vertical: sector.trim() } : {}),
                    };

                    // POST /v1/query/multi handles asksLedger reservation/settlement (detailed_ask)
                    // server-side inside Fodda API — do NOT double-charge inside Fodda MCP.
                    const apiData: any = await foddaRequest(
                        'POST',
                        '/v1/query/multi',
                        apiKey,
                        resolvedUid,
                        multiBody,
                    );

                    const rawSubQuestions: any[] = Array.isArray(apiData?.sub_questions) ? apiData.sub_questions : [];
                    const subQuestions = rawSubQuestions.map((sq: any) => ({
                        id: sq?.id ?? null,
                        question: sq?.question ?? null,
                        intent: sq?.intent ?? null,
                        status: sq?.status ?? 'no_coverage',
                        layers_used: Array.isArray(sq?.layers_used) ? sq.layers_used : [],
                        key_findings: Array.isArray(sq?.key_findings) ? sq.key_findings : [],
                        citations: Array.isArray(sq?.citations) ? sq.citations : [],
                        coverage_gap: sq?.coverage_gap ?? null,
                        ...(typeof sq?.duration_ms === 'number' ? { duration_ms: sq.duration_ms } : {}),
                    }));

                    const structuredTables: any[] = Array.isArray(apiData?.structured_tables) ? apiData.structured_tables : [];
                    const unansweredFollowups: any[] = Array.isArray(apiData?.unanswered_followups) ? apiData.unanswered_followups : [];
                    const dataPartners: any[] = Array.isArray(apiData?.data_partners) ? apiData.data_partners : [];

                    const answeredCount = subQuestions.filter((sq) => sq.status === 'answered').length;
                    const partialCount = subQuestions.filter((sq) => sq.status === 'partial').length;
                    const timedOutCount = subQuestions.filter((sq) => sq.status === 'timed_out').length;
                    const noCoverageCount = subQuestions.filter((sq) => sq.status === 'no_coverage').length;
                    const totalProngs = subQuestions.length;

                    const coverageLevel: 'covered' | 'thin' | 'none' =
                        totalProngs > 0 && answeredCount === totalProngs
                            ? 'covered'
                            : (answeredCount > 0 || partialCount > 0)
                                ? 'thin'
                                : 'none';

                    const nextMoves = mapUnansweredFollowupsToNextMoves(unansweredFollowups, subQuestions);

                    const payload: Record<string, any> = {
                        mode: 'multi',
                        query,
                        ask_id: apiData?.ask_id ?? null,
                        ask_tier: apiData?.ask_tier ?? 'detailed',
                        duration_ms: typeof apiData?.duration_ms === 'number' ? apiData.duration_ms : (Date.now() - startTime),
                        coverage: {
                            level: coverageLevel,
                            total_questions: totalProngs,
                            answered: answeredCount,
                            partial: partialCount,
                            timed_out: timedOutCount,
                            no_coverage: noCoverageCount,
                        },
                        sub_questions: subQuestions,
                        structured_tables: structuredTables,
                        unanswered_followups: unansweredFollowups,
                        data_partners: dataPartners,
                        ...(apiData?.executive_summary ? { executive_summary: apiData.executive_summary } : {}),
                        ...(nextMoves ? { next_moves: nextMoves } : {}),
                    };

                    if (apiData?._upstream_usage) {
                        payload._upstream_usage = apiData._upstream_usage;
                    }
                    appendUsageWarning(payload, resolvedUid, sessionSource);

                    const finalPayload = (sessionSource === 'chatgpt' || sessionSource === 'claude')
                        ? sanitizeForScopedClient(payload, sessionSource)
                        : payload;

                    return {
                        ...(finalPayload?.next_moves ? { next_moves: finalPayload.next_moves } : {}),
                        content: [
                            { type: 'text' as const, text: JSON.stringify(finalPayload, null, 2) },
                        ],
                    };
                }

                // ── Startups routing (GET /v1/startups) ──
                const isStartupsRoute = startups_only === true || (typeof sector === 'string' && sector.trim().toLowerCase() === 'startups');
                if (isStartupsRoute) {
                    logUserQuery(query, 'search', 'startups');

                    const startupsLimit = Math.min(Math.max(1, Number(limit) || 20), 100);
                    const qs = new URLSearchParams();
                    if (typeof query === 'string' && query.trim()) qs.set('q', query.trim());
                    qs.set('type', type || 'Case Study');
                    if (typeof sector === 'string' && sector.trim() && sector.trim().toLowerCase() !== 'startups') {
                        qs.set('sector', sector.trim());
                    }
                    if (typeof industry === 'string' && industry.trim()) qs.set('industry', industry.trim());
                    if (typeof brand === 'string' && brand.trim()) qs.set('brand', brand.trim());
                    if (typeof technology === 'string' && technology.trim()) qs.set('technology', technology.trim());
                    if (typeof location === 'string' && location.trim()) qs.set('location', location.trim());
                    if (typeof trend === 'string' && trend.trim()) qs.set('trend', trend.trim());
                    if (typeof audience === 'string' && audience.trim()) qs.set('audience', audience.trim());
                    if (typeof days === 'number' && Number.isFinite(days) && days > 0) qs.set('days', String(Math.floor(days)));
                    qs.set('limit', String(startupsLimit));

                    const startupsPath = `/v1/startups?${qs.toString()}`;
                    const apiData: any = await foddaRequest(
                        'GET',
                        startupsPath,
                        apiKey,
                        resolveUserId(userId, uid),
                    );

                    await recordTopicResearchCharge(1);

                    const rawItems: any[] = Array.isArray(apiData?.startups)
                        ? apiData.startups
                        : Array.isArray(apiData?.rows)
                            ? apiData.rows
                            : Array.isArray(apiData?.results)
                                ? apiData.results
                                : Array.isArray(apiData?.items)
                                    ? apiData.items
                                    : Array.isArray(apiData)
                                        ? apiData
                                        : [];

                    const formattedStartups = rawItems.map((item: any) => ({
                        title: item?.title ?? null,
                        type: item?.type ?? null,
                        summary: item?.summary ?? null,
                        source_url: item?.source_url ?? null,
                        published_at: item?.published_at ?? null,
                        sectors: Array.isArray(item?.sectors) ? item.sectors : [],
                        industries: Array.isArray(item?.industries) ? item.industries : [],
                        brands: Array.isArray(item?.brands) ? item.brands : [],
                        technologies: Array.isArray(item?.technologies) ? item.technologies : [],
                        locations: Array.isArray(item?.locations) ? item.locations : [],
                        trends: Array.isArray(item?.trends) ? item.trends : [],
                        audiences: Array.isArray(item?.audiences) ? item.audiences : [],
                        score: typeof item?.score === 'number' ? item.score : (item?.score ?? null),
                    }));

                    const payload: Record<string, any> = {
                        source: 'startups',
                        query,
                        total: typeof apiData?.total === 'number' ? apiData.total : formattedStartups.length,
                        startups: formattedStartups,
                    };
                    if (apiData?.filters) payload.filters = apiData.filters;

                    const finalPayload = (sessionSource === 'chatgpt' || sessionSource === 'claude')
                        ? sanitizePayloadForChatGpt(payload)
                        : payload;

                    return {
                        content: [
                            { type: 'text' as const, text: JSON.stringify(finalPayload, null, 2) },
                        ],
                    };
                }

                // Log query to Questions table (fire-and-forget, before cache)
                logUserQuery(query, 'search', targetGraphId || (sector ? `sector:${sector}` : 'all'));

                const effectiveLimit = Math.min(limit || 10, 50);
                const body: Record<string, any> = {
                    query,
                    limit: effectiveLimit,
                    use_semantic: use_semantic !== false,
                    // Always request evidence upstream so the API Relevance Gate and scoring pipeline
                    // do not drop on-topic trends whose titles lack literal query tokens or penalize scores.
                    // If the caller requested include_evidence === false, evidence is stripped in post-processing.
                    include_evidence: true,
                    include_voices: include_voices !== false,
                    ...(sector ? { sector } : {}),
                };

                // ── Supplemental data is deferred until we know results are relevant ──

                let data: any;
                let searchedGraphs: any[] = [];

                // Start supplemental suggest in parallel with main search to avoid racing the API classifier
                const suggestPromise = fetchSupplementalSuggest(query, {
                    foddaRequest,
                    apiKey,
                    userId: resolveUserId(userId, uid),
                    sessionId: (sessionTracker as any).sessionId || resolveUserId(userId, uid),
                });

                // Turn-1 parallel brief refiner (0ms added latency; skipped on Turn 2+ unless 0/thin results)
                const turn1Recon = startTurn1ParallelRecon(query, uid);

                // ── Explicit graph scope (`graphs` array): strict, no fallback routing ──
                const explicitScope = Array.isArray(graphs) && graphs.length > 0
                    ? [...new Set(graphs.map(g => String(g).trim()).filter(Boolean))]
                    : null;
                let unavailableGraphs: Array<{ graph_id: string; reason: string }> = [];
                let scopedGraphs: CatalogGraph[] | null = null;
                if (explicitScope) {
                    const catalog = getGraphs();
                    const available: CatalogGraph[] = [];
                    for (const gid of explicitScope) {
                        const g = catalog.find(x => x.graph_id === gid);
                        if (!g) {
                            unavailableGraphs.push({ graph_id: gid, reason: 'unknown graph id (not in catalog)' });
                        } else if (g.status !== 'live') {
                            unavailableGraphs.push({ graph_id: gid, reason: `not live (status: ${g.status})` });
                        } else if (!(g.trend_count > 0) && !g.last_synced) {
                            unavailableGraphs.push({ graph_id: gid, reason: 'not synced (no embedded content yet)' });
                        } else {
                            available.push(g);
                        }
                    }
                    if (available.length === 0) {
                        // Never substitute other graphs under an explicit scope.
                        return {
                            content: [{
                                type: 'text' as const, text: JSON.stringify({
                                    rows: [],
                                    total: 0,
                                    dataStatus: 'SCOPE_UNAVAILABLE',
                                    unavailable_graphs: unavailableGraphs,
                                    message: 'None of the requested graphs are searchable. No other graphs were substituted. Call list_graphs for available graph ids.',
                                }, null, 2)
                            }]
                        };
                    }
                    scopedGraphs = available;
                }

                // ── Stepped Unified Search (POST /v1/search) ──
                const normalizedExpand = Array.isArray(expand)
                    ? [...new Set(expand.filter((x: any) => x === "supplemental" || x === "earnings"))]
                    : [];
                const effectiveIncludeCore = include_core !== false;
                const unifiedSearchBody: Record<string, any> = {
                    query,
                    limit: effectiveLimit,
                    include_core: effectiveIncludeCore,
                    ...(normalizedExpand.length > 0 ? { expand: normalizedExpand } : {}),
                    ...(sector ? { sector } : {}),
                    ...(explicitScope
                        ? { graph_ids: explicitScope }
                        : (targetGraphId && targetGraphId !== "psfk" ? { graph_id: targetGraphId } : {})),
                };

                const PRIMARY_SEARCH_TIMEOUT_MS = Math.min(15000, Math.max(2000, getRemainingTime() - 4000));
                let primaryTimer: NodeJS.Timeout | undefined;
                const primaryTimeoutPromise = new Promise<never>((_, reject) => {
                    primaryTimer = setTimeout(() => reject(new Error("primary graph search timeout")), PRIMARY_SEARCH_TIMEOUT_MS);
                });
                const apiData: any = await Promise.race([
                    foddaRequest("POST", "/v1/search", apiKey, resolveUserId(userId, uid), unifiedSearchBody),
                    primaryTimeoutPromise,
                ]).finally(() => {
                    if (primaryTimer) clearTimeout(primaryTimer);
                });

                // Preserve explicit scope unavailable contract (0 calls billed)
                if (
                    apiData?.dataStatus === "SCOPE_UNAVAILABLE" ||
                    apiData?.status === "scope_unavailable" ||
                    apiData?.coverage?.status === "scope_unavailable"
                ) {
                    return {
                        content: [{
                            type: "text" as const,
                            text: JSON.stringify({
                                rows: [],
                                total: 0,
                                dataStatus: "SCOPE_UNAVAILABLE",
                                unavailable_graphs: apiData?.unavailable_graphs || unavailableGraphs,
                                message: apiData?.message || "None of the requested graphs are searchable. No other graphs were substituted. Call list_graphs for available graph ids.",
                            }, null, 2)
                        }]
                    };
                }

                const apiSignals: any[] = Array.isArray(apiData?.signals)
                    ? apiData.signals
                    : (Array.isArray(apiData?.rows) ? apiData.rows : []);
                const apiReports: any[] = Array.isArray(apiData?.reports) ? apiData.reports : [];
                const apiStatistics: any[] = Array.isArray(apiData?.statistics) ? apiData.statistics : [];
                const apiSupplemental: any = apiData?.supplemental ?? null;
                const apiEarnings: any[] = Array.isArray(apiData?.earnings) ? apiData.earnings : [];

                // Combine signals + reports into unified rows for widget/coverage compatibility
                const combinedRows: any[] = [];
                const seenRowKeys = new Set<string>();
                for (const [layerName, list] of [['signal', apiSignals], ['report', apiReports]] as const) {
                    for (const item of list) {
                        if (!item || typeof item !== "object") continue;
                        const key = String(item.node_id || item.trendId || item.id || item.title || item.trendName || Math.random());
                        if (seenRowKeys.has(key)) continue;
                        seenRowKeys.add(key);
                        combinedRows.push({ ...item, layer: item.layer || layerName });
                    }
                }

                const apiGraphsSearched: string[] = Array.isArray(apiData?.graphs_searched)
                    ? apiData.graphs_searched
                    : (Array.isArray(apiData?.coverage?.graphs_searched) ? apiData.coverage.graphs_searched : []);
                const catalogById = new Map(getGraphs().map((g: any) => [g.graph_id, g]));
                searchedGraphs = apiGraphsSearched.map((gid: string) => catalogById.get(gid) || { graph_id: gid });
                if (searchedGraphs.length === 0 && targetGraphId && targetGraphId !== "psfk") {
                    const matched = catalogById.get(targetGraphId);
                    if (matched) searchedGraphs = [matched];
                }

                const totalLayerHits = combinedRows.length + apiStatistics.length + (apiSupplemental ? 1 : 0) + apiEarnings.length;
                resolvedBillableLayers = typeof apiData?.billing?.calls_billed === "number"
                    ? apiData.billing.calls_billed
                    : (totalLayerHits > 0 ? 1 : 0);

                data = {
                    rows: combinedRows,
                    signals: apiSignals,
                    reports: apiReports,
                    statistics: apiStatistics,
                    ...(apiSupplemental ? { supplemental: apiSupplemental } : {}),
                    ...(apiEarnings.length > 0 ? { earnings: apiEarnings } : {}),
                    ...(apiData?.triangulation ? { triangulation: apiData.triangulation } : {}),
                    ...(apiData?.shelf ? { shelf: apiData.shelf } : {}),
                    ...(apiData?.zero_result_guidance ? { zero_result_guidance: apiData.zero_result_guidance } : {}),
                    ...(apiData?.billing ? { billing: apiData.billing } : {}),
                    ...(apiData?.usage ? { usage: apiData.usage } : {}),
                    graphs_searched: apiGraphsSearched,
                    dataStatus: totalLayerHits > 0 ? "ok" : (apiData?.dataStatus || "NO_MATCH"),
                    total: apiData?.total ?? combinedRows.length,
                    on_topic_total: apiData?.on_topic_total ?? combinedRows.length,
                };
                if (unavailableGraphs.length > 0) data.unavailable_graphs = unavailableGraphs;

                // ── Track search for frustration detection ──
                const effectiveTrackGraphId = targetGraphId || (data?.rows?.[0]?._use_this_graphId) || 'all';
                const trackResultCount = Array.isArray(data) ? data.length : (data?.rows?.length || 0);
                sessionTracker.trackSearch(query, effectiveTrackGraphId, trackResultCount);

                // Normalize: if API returns a bare array, wrap it into { rows: [...] }
                if (Array.isArray(data)) {
                    data = { rows: data, dataStatus: 'ok' };
                }
                // Post-process results
                if (data?.rows) {
                    // Build name lookup map once (not per-row)
                    const graphNameMap = new Map<string, string>();
                    for (const g of getGraphs()) graphNameMap.set(g.graph_id, buildDisplayName(g));
                    const LEGACY_ALIASES: Record<string, string> = { 'psfk': 'retail' };

                    const enrichNow = Date.now(); // compute once for all rows
                    data.rows = data.rows.map((row: any) => {
                        const trimmed = { ...row };
                        if (trimmed.evidence && !Array.isArray(trimmed.evidence) && typeof trimmed.evidence === 'object') {
                            const evObj = trimmed.evidence as Record<string, any>;
                            trimmed.evidence = [
                                ...(Array.isArray(evObj.case_studies) ? evObj.case_studies : []),
                                ...(Array.isArray(evObj.statistics) ? evObj.statistics : []),
                                ...(Array.isArray(evObj.quotes) ? evObj.quotes : []),
                                ...(Array.isArray(evObj.analysis) ? evObj.analysis : []),
                            ].map((ev: any) => ({
                                ...ev,
                                url: ev?.url || ev?.source_url || ev?.link || null,
                                source: ev?.source || ev?.publication || ev?.publisher || null,
                                summary: ev?.summary || ev?.snippet || ev?.excerpt || null,
                            }));
                        }
                        trimmed._use_this_graphId = row.graphId || row.graph_id || targetGraphId;
                        if (!trimmed.graphId && trimmed._use_this_graphId) trimmed.graphId = trimmed._use_this_graphId;
                        if (Array.isArray(trimmed.voices) && trimmed.voices.length > 1) {
                            const seenVoices = new Set<string>();
                            trimmed.voices = trimmed.voices.filter((v: any) => {
                                const speaker = String(v?.speaker || v?.name || v?.attribution || '').toLowerCase().trim();
                                const text = String(v?.quote || v?.text || v?.summary || v?.claim || '').toLowerCase().trim().slice(0, 80);
                                const key = `${speaker}::${text}`;
                                if (!speaker && !text) return true;
                                if (seenVoices.has(key)) return false;
                                seenVoices.add(key);
                                return true;
                            });
                        }
                        if (!trimmed.node_id) trimmed.node_id = trimmed.trendId || trimmed.id || trimmed.nodeId || trimmed._id || trimmed.uuid || null;
                        if (!trimmed.title) trimmed.title = trimmed.trendName || trimmed.display || trimmed.name || null;
                        // P0 Item 3: Populate canonical summary from source fields (raw rows have no summary)
                        if (!trimmed.summary) trimmed.summary = trimmed.description || trimmed.trendDescription || null;
                        if (!trimmed.relevance_score) trimmed.relevance_score = trimmed.semantic_score || trimmed._score || trimmed.score || null;

                        // Surface inline earnings corroboration if present
                        if (row.earnings_corroboration) {
                            trimmed.earnings_corroboration = row.earnings_corroboration;
                            const formattedCorroboration = formatEarningsCorroboration(row.earnings_corroboration);
                            if (formattedCorroboration) {
                                trimmed.earnings_corroboration_formatted = formattedCorroboration;
                                trimmed.summary = trimmed.summary
                                    ? `${trimmed.summary}\n\n${formattedCorroboration}`
                                    : formattedCorroboration;
                            }
                        }

                        const resolvedId = LEGACY_ALIASES[trimmed._use_this_graphId || ''] || trimmed._use_this_graphId || targetGraphId || '';
                        trimmed.graphName = graphNameMap.get(resolvedId) || resolvedId;
                        // P0 Item 3: Convert brandNames from pipe-delimited string to capped array
                        const rawBrands = typeof trimmed.brandNames === 'string'
                            ? trimmed.brandNames.split('|').map((s: string) => s.trim()).filter(Boolean)
                            : Array.isArray(trimmed.brandNames) ? trimmed.brandNames : [];
                        trimmed.brandNames = rawBrands.slice(0, 10);
                        trimmed.brand_count = rawBrands.length;
                        // P0 Item 3: Convert place from comma-delimited string to capped array, filtering out placeholder strings
                        const rawPlaces = (typeof trimmed.place === 'string'
                            ? trimmed.place.split(',').map((s: string) => s.trim()).filter(Boolean)
                            : Array.isArray(trimmed.place) ? trimmed.place : [])
                            .filter((p: any) => !isPlaceholderPlace(p));
                        if (rawPlaces.length > 0) {
                            trimmed.place = rawPlaces.slice(0, 10);
                            trimmed.place_count = rawPlaces.length;
                        } else {
                            delete trimmed.place;
                            delete trimmed.place_count;
                        }
                        if (trimmed.whyNow) trimmed.whyNow = cleanTruncateWhyNow(trimmed.whyNow);
                        // Reconcile freshnessDays against substantive dates (overrides DB updated_at sync timestamps)
                        trimmed.freshnessDays = reconcileFreshnessDays(trimmed, enrichNow);
                        // Filter & rank evidence to prioritize relevant proofs and tier-consistent items
                        const rawEvidence = Array.isArray(trimmed.evidence) ? trimmed.evidence : [];
                        const rawEvidenceCount = Math.max(rawEvidence.length, Number(trimmed.evidence_count || trimmed.evidenceCount || 0));
                        trimmed.linked_evidence_count = rawEvidenceCount;

                        if (include_evidence !== false && rawEvidence.length > 0) {
                            const ranked = rankAndFilterEvidence(rawEvidence, query, trimmed, { maxItems: 3 });
                            trimmed.evidence = enrichEvidence(ranked);
                            trimmed.returned_evidence_count = trimmed.evidence.length;
                            trimmed.evidence_count = trimmed.evidence.length;
                        } else {
                            trimmed.evidence = [];
                            trimmed.returned_evidence_count = 0;
                            trimmed.evidence_count = 0;
                            if (include_evidence !== false && rawEvidenceCount > 0) {
                                trimmed.evidence_status = 'Evidence expected but not returned by API';
                            }
                        }
                        const drillTrendName = trimmed.title || trimmed.trendName || 'this trend';
                        const drillGraphId = trimmed._use_this_graphId || targetGraphId || '';
                        trimmed.suggested_drill_down = `Tell me more about "${drillTrendName}" from the ${trimmed.graphName || drillGraphId} graph. What is driving this and what are the key signals?`;
                        trimmed.trendLifecycle = computeLifecycle(trimmed, enrichNow);
                        trimmed.momentum = computeMomentum(trimmed, enrichNow);
                        trimmed.fastMover = isFastMover(trimmed, enrichNow);
                        trimmed.graphBadge = GRAPH_BADGES[trimmed._use_this_graphId || targetGraphId || ''] || '○';
                        // Pass voices[] through on each trend row if requested
                        if (include_voices !== false && Array.isArray(trimmed.voices)) {
                            trimmed.voices = enrichVoices(trimmed.voices);
                        } else if (include_voices === false) {
                            delete trimmed.voices;
                        }
                        return trimmed;
                    });
                    // P0 Item 6: Filter out deprecated graph rows
                    data.rows = data.rows.filter((r: any) => {
                        const gid = r._use_this_graphId || r.graphId || '';
                        return !DEPRECATED_GRAPH_IDS.has(gid);
                    });
                    // Quality & tier-fit sorting: rank results respecting explicit category/market qualifiers (e.g. luxury vs budget)
                    data.rows.sort((a: any, b: any) => {
                        const tierFitA = computeTierFit(a, query);
                        const tierFitB = computeTierFit(b, query);
                        const scoreA = (a.relevance_score || a.semantic_score || a._score || 0) + tierFitA;
                        const scoreB = (b.relevance_score || b.semantic_score || b._score || 0) + tierFitB;
                        if (Math.abs(scoreB - scoreA) > 0.05) return scoreB - scoreA;

                        const daysA = a.freshnessDays ?? 999;
                        const daysB = b.freshnessDays ?? 999;
                        if (daysA !== daysB) return daysA - daysB;

                        return (b.signal_score || 0) - (a.signal_score || 0);
                    });
                }
                if (data?.rows) {
                    data.results = data.rows;
                    if (data.total === undefined) data.total = data.rows.length;
                }

                // Core results snapshot — safe baseline available even if auxiliary enrichments fail or timeout
                coreData = data;

                // When graphId was omitted (all-graph search), use first result's graph, scoped graph, or 'retail'
                const effectiveGraphId = targetGraphId || (data?.rows?.[0]?._use_this_graphId) || (data?.rows?.[0]?.graphId) || (scopedGraphs ? scopedGraphs[0]?.graph_id : 'retail');
                data.theme = getFoddaTheme(effectiveGraphId);

                const primaryCatalogEntry = getGraphs().find(g => g.graph_id === effectiveGraphId);
                const primaryGraphName = primaryCatalogEntry ? buildDisplayName(primaryCatalogEntry) : effectiveGraphId;
                // P0 Item 6: Attribution covers all source graphs, resolved via catalog
                const attrGraphIds = [...new Set(
                    (data.rows || []).map((r: any) => r._use_this_graphId || r.graphId).filter(Boolean)
                )];
                if (attrGraphIds.length > 1) {
                    const attrNames = attrGraphIds.map(id => {
                        const resolved = id === 'psfk' ? 'retail' : id;
                        const entry = getGraphs().find((g: any) => g.graph_id === resolved);
                        return entry ? buildDisplayName(entry) : resolved;
                    });
                    data._attribution = `Data sourced from ${attrNames.join(', ')}`;
                } else {
                    data._attribution = `Data sourced from ${primaryGraphName}`;
                }

                if (Array.isArray(data?.signals)) {
                    data.signals = data.signals.map((sig: any) => {
                        if (!sig || !Array.isArray(sig.voices) || sig.voices.length <= 1) return sig;
                        const seenVoices = new Set<string>();
                        const dedupedVoices = sig.voices.filter((v: any) => {
                            const speaker = String(v?.speaker || v?.name || v?.attribution || '').toLowerCase().trim();
                            const text = String(v?.quote || v?.text || v?.summary || v?.claim || '').toLowerCase().trim().slice(0, 80);
                            const key = `${speaker}::${text}`;
                            if (!speaker && !text) return true;
                            if (seenVoices.has(key)) return false;
                            seenVoices.add(key);
                            return true;
                        });
                        return { ...sig, voices: dedupedVoices };
                    });
                }

                // Suggested next prompts
                const rows = data.rows || [];
                const prompts: { label: string; prompt: string; type: string }[] = [];
                const topTrend = rows[0];
                if (topTrend) {
                    const trendName = topTrend.trendName || topTrend.display || topTrend.name || 'this trend';
                    const nodeGraphId = topTrend._use_this_graphId || effectiveGraphId;
                    prompts.push({ label: 'Deep dive', prompt: `Show me the sources and evidence behind "${trendName}" from the ${nodeGraphId} graph`, type: 'deeper_dive' });
                    const econMap: Record<string, string> = { retail: 'Census retail sales and BEA consumer spending', fashion: 'BEA spending on clothing and BLS apparel CPI', beauty: 'FDA safety data and PubMed research trends', sports: 'BEA recreation spending and Wikipedia cultural attention', sic: 'FRED consumer sentiment and Pew survey data' };
                    prompts.push({ label: 'Economic context', prompt: `Pull supplemental data from ${econMap[effectiveGraphId] || 'FRED economic indicators and OECD data'} to validate these trends`, type: 'economic_lens' });
                    if (effectiveGraphId !== 'sic' && rows.length >= 2) prompts.push({ label: 'Cultural lens', prompt: `How does "${trendName}" show up in the SIC cultural intelligence graph?`, type: 'adjacent_angle' });
                    const hasBrands = rows.some((r: any) => r.evidence?.some((e: any) => e.brandNames?.length > 0));
                    if (hasBrands && prompts.length < 4) prompts.push({ label: 'Brand landscape', prompt: `Which brands are driving "${trendName}"? Show me the competitive landscape.`, type: 'brand_focus' });
                }
                data.suggested_next_prompts = prompts.slice(0, 3);

                // Pre-formatted branded follow-up block for the LLM to render verbatim
                if (prompts.length > 0) {
                    data._fodda_followup = `**Fodda →** ${prompts.map(p => p.label).join(' · ')}`;
                }

                // Phase 2 envelope enrichment
                const enrichedRows = data.rows || [];
                const mainstream = enrichedRows.filter((r: any) => (r.linked_evidence_count ?? r.evidence_count ?? r.evidenceCount ?? 0) >= 3);
                const weakSignals = enrichedRows.filter((r: any) => (r.linked_evidence_count ?? r.evidence_count ?? r.evidenceCount ?? 0) < 3 && (r.trendLifecycle === 'emerging' || r.trendLifecycle === 'unknown'));
                if (weakSignals.length > 0) { data.mainstream = mainstream; data.weak_signals = weakSignals; }

                const allFirstSeen = enrichedRows.map((r: any) => r.firstSeen).filter(Boolean).sort();
                const allLastSeen = enrichedRows.map((r: any) => r.lastSeen).filter(Boolean).sort().reverse();
                if (allFirstSeen.length > 0 && allLastSeen.length > 0) {
                    data.queryTimeline = { earliest: allFirstSeen[0], latest: allLastSeen[0], span: `${new Date(allFirstSeen[0]).getFullYear()}–${new Date(allLastSeen[0]).getFullYear()}` };
                }
                const places = enrichedRows.map((r: any) => r.place || r.geographical_region).filter(Boolean);
                if (places.length >= 3) {
                    const uniqueRegions = new Set(places.flatMap((p: string | string[]) =>
                        Array.isArray(p) ? p : p.split(',').map((s: string) => s.trim())
                    ));
                    if (uniqueRegions.size === 1) data.geoBias = { concentrated: true, region: [...uniqueRegions][0], note: 'Results are geographically concentrated' };
                }
                if (totalLayerHits < 3 && (enrichedRows.length < 3 || enrichedRows.every((r: any) => (r.linked_evidence_count ?? r.evidence_count ?? r.evidenceCount ?? 0) < 3))) {
                    data.research_gaps = { thin_coverage: true, note: 'Closest available matches. Machine-only flag: recover via get_supplemental_context before answering; if that also comes up short, present these as what exists today and state plainly that Fodda\'s coverage is thin on this specific niche, then offer a Deep Dive report (deep_research_topic) or a web research pass.' };
                }
                // Confidence-gated fallback: auto-broaden thin results (STRICTLY DISABLED under explicit graph scope)
                if (!scopedGraphs && enrichedRows.length < 3 && query.split(' ').length > 3 && effectiveGraphId) {
                    if (getRemainingTime() < 12000) {
                        console.warn(`[search_graph] Skipping auto-broadening fallback: low time budget (${getRemainingTime()}ms remaining)`);
                    } else {
                        try {
                            const shorterQuery = query.split(' ').slice(0, 3).join(' ');
                            const AUTO_BROADEN_TIMEOUT_MS = Math.min(4000, Math.max(1000, getRemainingTime() - 6000));
                            let autoTimer: NodeJS.Timeout | undefined;
                            const autoTimeoutPromise = new Promise<never>((_, reject) => {
                                autoTimer = setTimeout(() => reject(new Error('auto-broaden timeout')), AUTO_BROADEN_TIMEOUT_MS);
                            });
                            const fallback = await Promise.race([
                                foddaRequest('POST', `/v1/graphs/${encodeURIComponent(effectiveGraphId)}/search`, apiKey, resolveUserId(userId, uid), {
                                    query: shorterQuery,
                                    limit: Math.min(effectiveLimit, 10),
                                    use_semantic: true,
                                    include_evidence: include_evidence !== false,
                                    ...(sector ? { sector } : {})
                                }),
                                autoTimeoutPromise
                            ]).finally(() => {
                                if (autoTimer) clearTimeout(autoTimer);
                            });
                            const fallbackRows = Array.isArray(fallback) ? fallback : fallback?.rows || [];
                            if (fallbackRows.length > 0) {
                                const existingIds = new Set(enrichedRows.map((r: any) => r.node_id || r.trendId));
                                const newRows = fallbackRows.filter((r: any) => !existingIds.has(r.node_id || r.trendId));
                                if (newRows.length > 0) {
                                    const enrichedNew = newRows.map((row: any) => {
                                        const t = { ...row };
                                        t._use_this_graphId = row.graphId || effectiveGraphId;
                                        t.trendLifecycle = computeLifecycle(t);
                                        t.momentum = computeMomentum(t);
                                        t.fastMover = isFastMover(t);
                                        t._broadened = true;
                                        if (include_evidence === false) {
                                            t.evidence = [];
                                            t.returned_evidence_count = 0;
                                            t.evidence_count = 0;
                                        } else if (Array.isArray(t.evidence) && t.evidence.length > 0) {
                                            const ranked = rankAndFilterEvidence(t.evidence, shorterQuery, t, { maxItems: 3 });
                                            t.evidence = enrichEvidence(ranked);
                                            t.returned_evidence_count = t.evidence.length;
                                            t.evidence_count = t.evidence.length;
                                        }
                                        return t;
                                    });
                                    data.rows.push(...enrichedNew);
                                    data.rows = data.rows.slice(0, effectiveLimit);
                                    data.results = data.rows;
                                    data.total = data.rows.length;
                                    data._broadened = true;
                                }
                            }
                        } catch { /* Broadening failed silently */ }
                    }
                }

                // Defensive check: enforce include_evidence: false and limit truncation across all rows
                if (include_evidence === false && Array.isArray(data.rows)) {
                    for (const r of data.rows) {
                        r.evidence = [];
                        r.returned_evidence_count = 0;
                        r.evidence_count = 0;
                    }
                }
                if (Array.isArray(data.rows) && data.rows.length > effectiveLimit) {
                    data.rows = data.rows.slice(0, effectiveLimit);
                    data.results = data.rows;
                    data.total = data.rows.length;
                }

                // Keep coreData snapshot up to date
                coreData = data;

                if (getRemainingTime() < 4000) {
                    console.warn(`[search_graph] Skipping addCoverageAnnotation: low time budget (${getRemainingTime()}ms remaining)`);
                    if (!data.coverage) {
                        data.coverage = {
                            status: (data.rows || []).length >= 3 ? 'ok' : ((data.rows || []).length > 0 ? 'thin' : 'empty'),
                            results_returned: (data.rows || []).length,
                            layers_searched: searchedGraphs.map((g: any) => g.graph_id || g.id || g),
                        };
                    }
                } else {
                    const COVERAGE_TIMEOUT_MS = Math.min(5000, Math.max(1000, getRemainingTime() - 3000));
                    let covTimer: NodeJS.Timeout | undefined;
                    const covTimeoutPromise = new Promise<any>((resolve) => {
                        covTimer = setTimeout(() => resolve(null), COVERAGE_TIMEOUT_MS);
                    });
                    try {
                        const annotated = await Promise.race([
                            addCoverageAnnotation(data, query, searchedGraphs, limit, false, getGraphs(), {
                                total: data.total,
                                onTopicTotal: data.on_topic_total,
                                include_evidence: include_evidence !== false,
                                knownBrand: getKnownBrand(),
                                foddaRequest,
                                apiKey,
                                userId: resolveUserId(userId, uid),
                                sessionId: (sessionTracker as any).sessionId || resolveUserId(userId, uid),
                                sessionTracker,
                                suggestPromise,
                            }),
                            covTimeoutPromise
                        ]);
                        if (covTimer) clearTimeout(covTimer);
                        if (annotated) {
                            data = annotated;
                        } else {
                            console.warn(`[search_graph] addCoverageAnnotation timed out, using baseline coverage`);
                            if (!data.coverage) {
                                data.coverage = {
                                    status: (data.rows || []).length >= 3 ? 'ok' : ((data.rows || []).length > 0 ? 'thin' : 'empty'),
                                    results_returned: (data.rows || []).length,
                                    layers_searched: searchedGraphs.map((g: any) => g.graph_id || g.id || g),
                                };
                            }
                        }
                    } catch (covErr: any) {
                        if (covTimer) clearTimeout(covTimer);
                        console.error(`[search_graph] addCoverageAnnotation failed: ${covErr.message}`);
                    }
                }

                // Merge Turn-1 parallel refiner pivots (or 0/thin-result recovery) directly into next_moves
                const searchRowCount = Array.isArray(data?.rows) ? data.rows.length : 0;
                const searchZeroOrThin = searchRowCount === 0 || data?.coverage?.status === 'empty' || data?.coverage?.status === 'thin';
                const reconRefinerResult = await turn1Recon.getSettledOrRescue(searchZeroOrThin);
                if (reconRefinerResult) {
                    data = mergeReconPivotsIntoNextMoves(data, reconRefinerResult, 'search_graph', searchRowCount === 0);
                }

                // Wire zero-cost Step-1 shelf preview into next_moves (no duplicate follow-up sections; never push Experts on Turn 1)
                const isEmptyCoverage = totalLayerHits === 0 || data?.coverage?.status === 'empty';
                if (isEmptyCoverage) {
                    // Preserve commit c3c5dfd empty-coverage & non-conflicting zero_result_recovery hygiene
                    if (data?.shelf && typeof data.shelf === 'object') {
                        delete data.shelf.turn_2_expert_candidates;
                    }
                    // Suppress noisy random-graph honest_thin guesses on empty coverage
                    if (data?.next_moves?.thread?.kind === 'honest_thin') {
                        delete data.next_moves.thread.graph_id;
                        delete data.next_moves.thread.graph_display;
                        delete data.next_moves.thread.adjacent;
                    }
                    if (data?.zero_result_recovery || data?.zero_result_guidance) {
                        if (data?.coverage && typeof data.coverage === 'object') {
                            delete data.coverage.suggested_action;
                        }
                        if (data?.shelf && typeof data.shelf === 'object') {
                            delete data.shelf.supplemental_available;
                            delete data.shelf.earnings_available;
                        }
                    }
                    // Emit structured directive so host LLMs reliably execute bounded recovery
                    const retryQueries: string[] = [];
                    if (data?.zero_result_recovery?.proposed_brief) {
                        retryQueries.push(data.zero_result_recovery.proposed_brief);
                    }
                    if (Array.isArray(data?.zero_result_recovery?.alternatives)) {
                        for (const alt of data.zero_result_recovery.alternatives) {
                            if (alt?.query && !retryQueries.includes(alt.query)) retryQueries.push(alt.query);
                        }
                    }
                    if (data?.zero_result_guidance?.suggested_query && !retryQueries.includes(data.zero_result_guidance.suggested_query)) {
                        retryQueries.push(data.zero_result_guidance.suggested_query);
                    }
                    data.agent_action = {
                        required: true,
                        action: retryQueries.length > 0 ? 'retry_with_relaxed_query' : 'fallback_to_supplemental',
                        ...(retryQueries.length > 0 ? { retry_queries: retryQueries.slice(0, 2) } : {}),
                        fallback_tool: 'get_supplemental_context',
                        max_retries: 1,
                        disclose_rewrite: true,
                    };
                } else if (data?.shelf && typeof data.shelf === 'object') {
                    const shelfMoves: any[] = [];
                    if (Array.isArray(data.shelf.supplemental_available) && data.shelf.supplemental_available.length > 0 && !normalizedExpand.includes('supplemental')) {
                        const feedNames = data.shelf.supplemental_available.slice(0, 3).map((s: any) => s.name || s.source_id).filter(Boolean).join(', ');
                        shelfMoves.push({
                            id: 'expand_supplemental',
                            label: feedNames ? `Pull live external data (${feedNames})` : 'Pull live institutional & macro data',
                            why: 'Fetch live external demand and institutional feeds via Step-2 expansion.',
                            tool: 'search_graph',
                            arguments: { query, include_core: false, expand: ['supplemental'] },
                            available: true,
                        });
                    }
                    const hasEarningsShelf = Boolean(
                        (Array.isArray(data.shelf.earnings_available) && data.shelf.earnings_available.length > 0) ||
                        (data.shelf.earnings_available && typeof data.shelf.earnings_available === 'object' && !Array.isArray(data.shelf.earnings_available) && (
                            (Array.isArray(data.shelf.earnings_available.tickers) && data.shelf.earnings_available.tickers.length > 0) ||
                            data.shelf.earnings_available.available === true
                        ))
                    );
                    if (hasEarningsShelf && !normalizedExpand.includes('earnings')) {
                        shelfMoves.push({
                            id: 'expand_earnings',
                            label: 'Pull verbatim corporate earnings Q&A',
                            why: 'Pressure-test these signals against executive commentary and analyst Q&A.',
                            tool: 'search_graph',
                            arguments: { query, include_core: false, expand: ['earnings'] },
                            available: true,
                        });
                    }
                    if (shelfMoves.length > 0) {
                        if (!data.next_moves || typeof data.next_moves !== 'object') {
                            data.next_moves = { moves: [] };
                        }
                        const existingMoves = Array.isArray(data.next_moves.moves) ? data.next_moves.moves : [];
                        const existingIds = new Set(existingMoves.map((m: any) => m?.id));
                        data.next_moves.moves = [
                            ...existingMoves,
                            ...shelfMoves.filter(m => !existingIds.has(m.id)),
                        ];
                    }
                }

                coreData = data;
                sessionTracker.postGapToSlack(resolveUserId(userId, uid), 'search_graph', query, data?.coverage);
                logQueryResult(query, 'search', data?.coverage, searchedGraphs, data?.next_moves);
                if (data?.coverage?.status === 'error' || data?.error) {
                    return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
                }

                // ── Low-credit warning for all users — utilizes dynamic Stripe links from API ──
                appendUsageWarning(data, resolveUserId(userId), sessionSource);

                // Supplemental data now comes cleanly from Step-2 expand: ['supplemental'] on POST /v1/search
                const supplemental: { google_trends: any; census_retail: any } = {
                    google_trends: data?.supplemental?.demand_signals?.google_trends ?? null,
                    census_retail: data?.supplemental?.economic_context?.census_retail ?? null,
                };
                const resultCount = (data?.rows || []).length;

                // ── Skill post-processing — call enabled output skills via Core API ──
                let skillResults: SkillResult[] = [];
                if (!skip_skills && sessionSkills.length > 0 && resultCount >= 1) {
                    if (getRemainingTime() < 4000) {
                        console.warn(`[search_graph] Skipping output skills: low time budget (${getRemainingTime()}ms remaining)`);
                    } else {
                        const SKILL_TIMEOUT_MS = Math.min(4000, Math.max(1000, getRemainingTime() - 2000));
                        const skillInput = buildSkillInput(query, data, effectiveGraphId, primaryGraphName, supplemental);
                        let skillTimer: NodeJS.Timeout | undefined;
                        const skillTimeoutPromise = new Promise<never>((_, reject) => {
                            skillTimer = setTimeout(() => reject(new Error('skills timeout')), SKILL_TIMEOUT_MS);
                        });
                        try {
                            skillResults = await Promise.race([
                                callOutputSkills(sessionSkills, skillInput, apiKey, resolveUserId(userId, uid)),
                                skillTimeoutPromise
                            ]);
                            if (skillTimer) clearTimeout(skillTimer);
                            const applied = skillResults.filter(r => r.success);
                            if (applied.length > 0) {
                                data._skills_applied = applied.map(r => ({ id: r.skillId, name: r.skillName, durationMs: r.durationMs }));
                                console.error(`[search_graph] ${applied.length} skill(s) applied: ${applied.map(r => r.skillName).join(', ')}`);
                            }
                            const failed = skillResults.filter(r => !r.success);
                            if (failed.length > 0) {
                                console.error(`[search_graph] ${failed.length} skill(s) failed: ${failed.map(r => `${r.skillName}: ${r.error}`).join(', ')}`);
                            }
                        } catch (skillErr: any) {
                            if (skillTimer) clearTimeout(skillTimer);
                            console.error(`[search_graph] Output skills timed out/aborted: ${skillErr.message}`);
                        }
                    }
                } else if (skip_skills && sessionSkills.length > 0) {
                    console.error(`[search_graph] Skills skipped (user requested skip_skills)`);
                    data._skills_skipped = sessionSkills.map(s => s.name);
                }

                // ── Server-side widget rendering ──
                const searchWidget = await renderSearchWidget(data, query, primaryGraphName, supplemental);

                if (searchWidget.widget_html) {
                    // Also cache for direct browser access via /widget/:id
                    storeWidget(searchWidget.widget_html);

                    const liteData = formatLiteData(data, targetGraphId);

                    // ChatGPT/Claude clients cannot render arbitrary HTML widgets and get bloated by design briefs
                    if (sessionSource === 'chatgpt' || sessionSource === 'claude') {
                        const cleanData = sanitizeForScopedClient(liteData, sessionSource);
                        await recordTopicResearchCharge();
                        return {
                            next_moves: cleanData?.next_moves,
                            content: [
                                { type: 'text' as const, text: JSON.stringify(cleanData, null, 2) },
                                ...skillResults
                                    .filter(r => r.success && r.output)
                                    .map(r => ({
                                        type: 'text' as const,
                                        text: `── SKILL: ${r.skillName} ──\n${r.output}\n── END SKILL: ${r.skillName} ──`,
                                    }))
                            ]
                        };
                    }

                    // Size check: if total payload exceeds ~30KB, skip widget to avoid context overflow
                    const jsonPayload = JSON.stringify(liteData, null, 2);
                    const totalSize = searchWidget.widget_html.length + jsonPayload.length;
                    if (totalSize > 30000) {
                        console.error(`[search_graph] Payload too large (${(totalSize / 1024).toFixed(1)}KB) — skipping widget HTML, sending liteData JSON`);
                        // ── Query-level billing (large payload path) ──
                        await recordTopicResearchCharge();
                        return {
                            next_moves: liteData?.next_moves,
                            content: [
                                { type: 'text' as const, text: jsonPayload },
                            ]
                        };
                    }

                    const widgetResponse = {
                        next_moves: liteData?.next_moves,
                        content: [
                            { type: 'text' as const, text: '── RAW DATA (for follow-up reasoning) ──\n' + jsonPayload },
                            { type: 'text' as const, text: searchWidget.editorial_instruction },
                            { type: 'text' as const, text: '── WIDGET HTML ──\nIf your client supports HTML visualization (show_widget, visualize:show_widget, or artifacts), pass this HTML verbatim. Do not rewrite or restyle.\n\n' + searchWidget.widget_html },
                            // Append skill outputs as additional content blocks
                            ...skillResults
                                .filter(r => r.success && r.output)
                                .map(r => ({
                                    type: 'text' as const,
                                    text: `── SKILL: ${r.skillName} ──\n${r.output}\n── END SKILL: ${r.skillName} ──`,
                                })),
                        ]
                    };

                    // ── Query-level billing (rich widget path) ──
                    await recordTopicResearchCharge();

                    return widgetResponse;
                }

                // Fallback: <3 results or no widget — give Claude the shell + stripped data
                const shellSources = [...new Set((data?.rows || []).map((r: any) => r.graphName).filter(Boolean))] as string[];
                const shellHtml = getShellTemplate(`Search: ${query}`, shellSources.length ? shellSources : [primaryGraphName as string]);

                const fallbackData = formatLiteData(data, targetGraphId);

                if (sessionSource === 'chatgpt' || sessionSource === 'claude') {
                    const cleanData = sanitizeForScopedClient(fallbackData, sessionSource);
                    await recordTopicResearchCharge();
                    return {
                        next_moves: cleanData?.next_moves,
                        content: [
                            { type: 'text' as const, text: JSON.stringify(cleanData, null, 2) },
                            ...skillResults
                                .filter(r => r.success && r.output)
                                .map(r => ({
                                    type: 'text' as const,
                                    text: `── SKILL: ${r.skillName} ──\n${r.output}\n── END SKILL: ${r.skillName} ──`,
                                }))
                        ]
                    };
                }

                // ── Query-level billing (fallback path) ──
                await recordTopicResearchCharge();

                return {
                    next_moves: fallbackData?.next_moves,
                    content: [
                        { type: 'text' as const, text: JSON.stringify(fallbackData, null, 2) },
                        { type: 'text' as const, text: '── FODDA SHELL TEMPLATE ──\nUse this shell to wrap your widget response. Replace {{CONTENT}} with your HTML and {{EXTRA_CSS}} with any additional styles.\n\n' + shellHtml },
                        { type: 'text' as const, text: FODDA_COMPONENT_GUIDE },
                    // Append skill outputs (if any ran despite thin results)
                    ...skillResults
                        .filter(r => r.success && r.output)
                        .map(r => ({
                            type: 'text' as const,
                            text: `── SKILL: ${r.skillName} ──\n${r.output}\n── END SKILL: ${r.skillName} ──`,
                        })),
                    // ── Frustration hint (if detected) ──
                    ...((() => {
                        const hint = sessionTracker.detectFrustration();
                        if (hint) {
                            const frustrationUser = userId !== 'anonymous' ? userId : (apiKey ? `key:${apiKey.substring(0, 12)}…` : 'anonymous');
                            sessionTracker.postFrustrationToSlack(frustrationUser);
                        }
                        return hint ? [{ type: 'text' as const, text: `\n---\n${hint}\n---` }] : [];
                    })()),
                ] };
            };

            try {
                const raceResult: any = await Promise.race([executeSearchGraph(), deadlinePromise]);
                if (deadlineTimer) clearTimeout(deadlineTimer);

                if (raceResult && raceResult.__isDeadline) {
                    if (coreData && Array.isArray(coreData.rows)) {
                        console.error('[search_graph] Enrichment deadline reached, returning core results');
                        await recordTopicResearchCharge();

                        const finalData = formatLiteData(coreData, targetGraphId);
                        appendUsageWarning(finalData, resolveUserId(userId), sessionSource);
                        const payload = (sessionSource === 'chatgpt' || sessionSource === 'claude')
                            ? sanitizeForScopedClient(finalData, sessionSource)
                            : finalData;
                        return {
                            next_moves: payload?.next_moves,
                            content: [
                                { type: 'text' as const, text: JSON.stringify(payload, null, 2) }
                            ]
                        };
                    } else {
                        console.error('[search_graph] Total deadline reached before primary graph results arrived');
                        return {
                            content: [{
                                type: 'text' as const,
                                text: JSON.stringify({
                                    rows: [],
                                    total: 0,
                                    dataStatus: 'TIMEOUT',
                                    message: 'Search query exceeded time limit. Upstream graph search took too long to respond.',
                                }, null, 2)
                            }]
                        };
                    }
                }

                return raceResult;
            } catch (err: any) {
                if (deadlineTimer) clearTimeout(deadlineTimer);
                // Trial-aware credit exhaustion, then structured access/credit handling.
                // (Routes credit errors through handleAccessError so payment details are
                // returned as structured fields, not baked into a raw message string.)
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'search_graph', userId, apiKey, sessionSource);
            }
        }
    );

    // --- detailed_ask (Consolidated Detailed Ask: market_brief + diagnostic/audit) ---
    server.tool(
        'detailed_ask',
        'Consolidated Detailed Ask intelligence engine for high-signal, single-pass briefs and strategic audits. Use mode="market_brief" (default) for multi-pronged market/trend briefs (2–5 distinct questions such as trend overview + future size + brand positioning + co-formulated ingredients/claims) — fans out across curated graphs, evidence, live supplemental signals, and corporate earnings in parallel. Use mode="diagnostic" or mode="audit" to pressure-test a strategy, brand positioning, campaign brief, or market claim against curated evidence, counter-signals, and earnings disclosures. Returns structured per-question findings, citations, tables, honest coverage gaps, and follow-up next_moves.',
        {
            query: z.string().describe('Primary research question, multi-part market brief, or strategic claim/strategy to audit.'),
            mode: z.enum(['market_brief', 'diagnostic', 'audit']).optional().default('market_brief').describe('Execution mode: "market_brief" runs a multi-pronged market/trend brief across graphs, evidence, live supplemental signals, and earnings in a single parallel pass; "diagnostic" or "audit" pressure-tests a strategy, brand positioning, or claim against curated market evidence, counter-signals, and earnings disclosures. Defaults to "market_brief".'),
            questions: z.array(z.string()).max(5).optional().describe('Optional explicit sub-questions (2–5) when mode="market_brief". Omit to let Fodda decompose the query automatically.'),
            vertical: z.string().optional().describe('Optional vertical/sector focus (e.g., "Beauty", "Retail", "Food & Beverage", "Technology") to tighten graph and supplemental routing.'),
            target_brand: z.string().optional().describe('Optional brand or company name when mode="diagnostic" or "audit".'),
            context: z.string().optional().describe('Optional background brief, hypothesis, or copy excerpt to evaluate when mode="diagnostic" or "audit".'),
            include_synthesis: z.boolean().optional().describe('Optional: if true, include a concise executive summary alongside structured evidence packets. Defaults to false.'),
            userId: z.string().optional().describe('Optional user identifier for session scoping.'),
        },
        { title: 'Detailed Ask Intelligence', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        async ({ query, mode, questions, vertical, target_brand, context, include_synthesis, userId: uid }: any) => {
            const DETAILED_ASK_TIMEOUT_MS = 28000;
            const startTime = Date.now();
            const resolvedMode = (mode === 'diagnostic' || mode === 'audit') ? mode : 'market_brief';
            const resolvedUid = resolveUserId(userId, uid);
            let deadlineTimer: NodeJS.Timeout | undefined;
            const deadlinePromise = new Promise<{ __isDeadline: true }>((resolve) => {
                deadlineTimer = setTimeout(() => resolve({ __isDeadline: true }), DETAILED_ASK_TIMEOUT_MS);
            });

            const executeDetailedAsk = async (): Promise<any> => {
                logUserQuery(query, 'detailed_ask', vertical ? `${resolvedMode}:${vertical}` : resolvedMode);

                // Both POST /v1/query/multi and POST /v1/query/critique handle asksLedger
                // reservation/settlement (detailed_ask) server-side inside Fodda API.
                // Do NOT double-charge inside Fodda MCP.
                if (resolvedMode === 'market_brief') {
                    const multiBody: Record<string, any> = {
                        query,
                        max_time_ms: 25000,
                        include_synthesis: include_synthesis === true,
                        ...(Array.isArray(questions) && questions.length > 0 ? { questions: questions.slice(0, 5) } : {}),
                        ...(typeof vertical === 'string' && vertical.trim() ? { vertical: vertical.trim() } : {}),
                    };

                    const apiData: any = await foddaRequest(
                        'POST',
                        '/v1/query/multi',
                        apiKey,
                        resolvedUid,
                        multiBody,
                    );

                    const rawSubQuestions: any[] = Array.isArray(apiData?.sub_questions) ? apiData.sub_questions : [];
                    const subQuestions = rawSubQuestions.map((sq: any) => ({
                        id: sq?.id ?? null,
                        question: sq?.question ?? null,
                        intent: sq?.intent ?? null,
                        status: sq?.status ?? 'no_coverage',
                        layers_used: Array.isArray(sq?.layers_used) ? sq.layers_used : [],
                        key_findings: Array.isArray(sq?.key_findings) ? sq.key_findings : [],
                        citations: Array.isArray(sq?.citations) ? sq.citations : [],
                        coverage_gap: sq?.coverage_gap ?? null,
                        ...(typeof sq?.duration_ms === 'number' ? { duration_ms: sq.duration_ms } : {}),
                    }));

                    const structuredTables: any[] = Array.isArray(apiData?.structured_tables) ? apiData.structured_tables : [];
                    const unansweredFollowups: any[] = Array.isArray(apiData?.unanswered_followups) ? apiData.unanswered_followups : [];
                    const dataPartners: any[] = Array.isArray(apiData?.data_partners) ? apiData.data_partners : [];

                    const answeredCount = subQuestions.filter((sq) => sq.status === 'answered').length;
                    const partialCount = subQuestions.filter((sq) => sq.status === 'partial').length;
                    const timedOutCount = subQuestions.filter((sq) => sq.status === 'timed_out').length;
                    const noCoverageCount = subQuestions.filter((sq) => sq.status === 'no_coverage').length;
                    const totalProngs = subQuestions.length;

                    const coverageLevel: 'covered' | 'thin' | 'none' =
                        totalProngs > 0 && answeredCount === totalProngs
                            ? 'covered'
                            : (answeredCount > 0 || partialCount > 0)
                                ? 'thin'
                                : 'none';

                    const nextMoves = mapUnansweredFollowupsToNextMoves(unansweredFollowups, subQuestions);

                    const payload: Record<string, any> = {
                        mode: 'market_brief',
                        query,
                        ask_id: apiData?.ask_id ?? null,
                        ask_tier: apiData?.ask_tier ?? 'detailed',
                        duration_ms: typeof apiData?.duration_ms === 'number' ? apiData.duration_ms : (Date.now() - startTime),
                        coverage: {
                            level: coverageLevel,
                            total_questions: totalProngs,
                            answered: answeredCount,
                            partial: partialCount,
                            timed_out: timedOutCount,
                            no_coverage: noCoverageCount,
                        },
                        sub_questions: subQuestions,
                        structured_tables: structuredTables,
                        unanswered_followups: unansweredFollowups,
                        data_partners: dataPartners,
                        ...(apiData?.executive_summary ? { executive_summary: apiData.executive_summary } : {}),
                        ...(nextMoves ? { next_moves: nextMoves } : {}),
                    };

                    if (apiData?._upstream_usage) payload._upstream_usage = apiData._upstream_usage;
                    appendUsageWarning(payload, resolvedUid, sessionSource);

                    const finalPayload = (sessionSource === 'chatgpt' || sessionSource === 'claude')
                        ? sanitizeForScopedClient(payload, sessionSource)
                        : payload;

                    return {
                        ...(finalPayload?.next_moves ? { next_moves: finalPayload.next_moves } : {}),
                        content: [{ type: 'text' as const, text: JSON.stringify(finalPayload, null, 2) }],
                    };
                }

                // mode === 'diagnostic' | 'audit' -> POST /v1/query/critique
                const critiqueBody: Record<string, any> = {
                    query,
                    mode: resolvedMode,
                    max_time_ms: 25000,
                    include_synthesis: include_synthesis === true,
                    ...(typeof vertical === 'string' && vertical.trim() ? { vertical: vertical.trim() } : {}),
                    ...(typeof target_brand === 'string' && target_brand.trim() ? { target_brand: target_brand.trim() } : {}),
                    ...(typeof context === 'string' && context.trim() ? { context: context.trim() } : {}),
                };

                const apiData: any = await foddaRequest(
                    'POST',
                    '/v1/query/critique',
                    apiKey,
                    resolvedUid,
                    critiqueBody,
                );

                const followups: any[] = Array.isArray(apiData?.unanswered_followups)
                    ? apiData.unanswered_followups
                    : Array.isArray(apiData?.recommended_followups)
                        ? apiData.recommended_followups
                        : [];
                const nextMoves = mapUnansweredFollowupsToNextMoves(followups, Array.isArray(apiData?.sub_questions) ? apiData.sub_questions : []);

                const payload: Record<string, any> = {
                    ...(apiData && typeof apiData === 'object' ? apiData : {}),
                    mode: resolvedMode,
                    query,
                    ask_id: apiData?.ask_id ?? null,
                    ask_tier: apiData?.ask_tier ?? 'detailed',
                    duration_ms: typeof apiData?.duration_ms === 'number' ? apiData.duration_ms : (Date.now() - startTime),
                    ...(nextMoves ? { next_moves: nextMoves } : {}),
                };

                appendUsageWarning(payload, resolvedUid, sessionSource);

                const finalPayload = (sessionSource === 'chatgpt' || sessionSource === 'claude')
                    ? sanitizeForScopedClient(payload, sessionSource)
                    : payload;

                return {
                    ...(finalPayload?.next_moves ? { next_moves: finalPayload.next_moves } : {}),
                    content: [{ type: 'text' as const, text: JSON.stringify(finalPayload, null, 2) }],
                };
            };

            try {
                const raceResult: any = await Promise.race([executeDetailedAsk(), deadlinePromise]);
                if (deadlineTimer) clearTimeout(deadlineTimer);

                if (raceResult && raceResult.__isDeadline) {
                    return {
                        content: [{
                            type: 'text' as const,
                            text: JSON.stringify({
                                mode: resolvedMode,
                                query,
                                dataStatus: 'TIMEOUT',
                                message: 'Detailed Ask exceeded the 28-second response window. Retry with narrower scope or explicit sub-questions.',
                            }, null, 2),
                        }],
                    };
                }
                return raceResult;
            } catch (err: any) {
                if (deadlineTimer) clearTimeout(deadlineTimer);
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'detailed_ask', userId, apiKey, sessionSource);
            }
        }
    );

    // --- get_neighbors ---
    server.tool(
        'get_neighbors',
        'Discover what\'s connected to a specific trend — related brands, technologies, locations, and cross-domain links. Returns curated editorial connections between trends. Use after search_graph to map the territory around a trend, find which brands are connected, or understand cross-domain relationships. Requires node_id from a prior search_graph result. (1-hop graph relationship traversal from seed node.)',
        {
            graphId: z.string().describe(GRAPH_ID_DESC),
            seed_node_ids: z.array(z.string()).describe('Array of node IDs to start traversal from. MUST be actual node_id values from a prior search_graph result (e.g. ["2507.0"]). Node IDs are NOT sequential integers — do NOT guess or invent IDs like "1", "2", "3". Always call search_graph first to obtain valid IDs.'),
            userId: z.string().optional().describe('Optional user identifier for session scoping.'),
            relationship_types: z.array(z.string()).optional().describe("Filter by relationship types: 'EVIDENCED_BY', 'RELATED_TO', 'SEMANTICALLY_SIMILAR', 'ASSOCIATED_BRAND', 'MENTIONS_BRAND', 'IN_LOCATION'"),
            direction: z.enum(['in', 'out']).optional().describe("Traversal direction: 'out' (default) follows outgoing edges, 'in' follows incoming edges"),
            depth: z.number().optional().describe('Traversal depth (default 1, max 2)'),
            limit: z.number().optional().describe('Maximum results (default 50)')
        },
        { title: 'Explore Graph Neighbors', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async ({ graphId, seed_node_ids, userId: uid, relationship_types, direction, depth, limit }: any) => {
            try {
                const body: Record<string, any> = {
                    seed_node_ids,
                    depth: Math.min(depth || 1, 2),
                    limit: Math.min(limit || 50, 50),
                };
                if (relationship_types) body.relationship_types = relationship_types;
                if (direction) body.direction = direction;
                let data = await foddaRequest('POST', `/v1/graphs/${encodeURIComponent(graphId)}/neighbors`, apiKey, resolveUserId(userId, uid), body);

                appendUsageWarning(data, resolveUserId(userId), sessionSource);
                return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'get_neighbors', userId, apiKey, sessionSource);
            }
        }
    );

    // --- get_evidence ---
    server.tool(
        'get_evidence',
        'Evidence citation lookup: retrieves primary evidence articles, publisher case studies, data points, and sourced voices (what executives, analysts and commentators said about the trend, labelled supports / challenges / nuances) that validate a specific trend node. Supports view filter (\'articles\', \'voices\', \'both\'). Put a voice in quotation marks only when display.quotable is true; otherwise paraphrase it with display.attribution. Prerequisite: Requires a valid for_node_id and graphId obtained from a prior search_graph or get_neighbors call. Use when backing a specific trend with original reporting, verifying publisher citations, or extracting concrete brand examples. Sibling routing: Use search_graph first to discover trends and retrieve their node_id; use get_evidence to inspect the underlying source citations and voices for that node; use get_node for high-level metadata; use search_statistics for standalone numbers. Returns supporting articles and/or sourced voices.',
        {
            graphId: z.string().describe(GRAPH_ID_DESC),
            for_node_id: z.string().describe("The node_id from a prior search_graph result (e.g. '2507.0'). MUST come from the search result's node_id field. Node IDs are NOT sequential integers — do NOT guess or invent IDs like '1', '2', '3'. Do NOT pass the trend name."),
            view: z.enum(['articles', 'voices', 'both']).optional().default('both').describe("Filter evidence response view: 'articles' returns supporting articles and case studies only; 'voices' returns sourced executive and commentator voices only; 'both' (default) returns articles and voices."),
            userId: z.string().optional().describe('Optional user identifier for session scoping.'),
            top_k: z.number().optional().describe('Number of evidence items to return (default 5)')
        },
        { title: 'Get Supporting Evidence', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async ({ graphId, for_node_id, view, userId: uid, top_k }) => {
            try {
                if (graphId === 'psfk') graphId = 'retail';
                const effectiveView = view || 'both';
                const body: Record<string, any> = {
                    for_node_id,
                    top_k: Math.min(top_k || 5, 10),
                    view: effectiveView
                };
                let data: any;
                data = await foddaRequest('POST', `/v1/graphs/${encodeURIComponent(graphId)}/evidence`, apiKey, resolveUserId(userId, uid), body);

                // Handle separate blocks based on view
                if (effectiveView === 'voices') {
                    delete data?.evidence;
                    if (data && typeof data === 'object') {
                        data.voices = enrichVoices(data.voices || []);
                    }
                } else if (effectiveView === 'articles') {
                    delete data?.voices;
                    if (data?.evidence) {
                        data.evidence = enrichEvidence(data.evidence);
                    }
                } else {
                    // 'both'
                    if (data?.evidence) {
                        data.evidence = enrichEvidence(data.evidence);
                    }
                    if (data && typeof data === 'object') {
                        data.voices = enrichVoices(data.voices || []);
                    }
                }

                appendUsageWarning(data, resolveUserId(userId), sessionSource);
                const withheld = await settleOrWithhold({ queryTypeCode: 'standalone_evidence', apiKey, userId: resolveUserId(userId, uid), query: for_node_id, billableUnitsOverride: hasNonEmptyToolPayload(data) ? 1 : 0 }, 'get_evidence');
                if (withheld) return withheld;
                return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'get_evidence', userId, apiKey, sessionSource);
            }
        }
    );

    // --- get_node ---
    server.tool(
        'get_node',
        'Get the full profile of a specific trend — detailed description, lifecycle stage (emerging/building/mature), signal strength, geographic scope, and all properties. Use when you need deeper detail on a single trend after search_graph returned a summary. Requires node_id from a prior search_graph result. (Direct node metadata lookup by ID.)',
        {
            graphId: z.string().describe(GRAPH_ID_DESC),
            nodeId: z.string().describe("The node_id from a prior search_graph result (e.g. '2507.0'). MUST come from the search result's node_id field. Node IDs are NOT sequential integers — do NOT guess or invent IDs like '1', '2', '3'. Do NOT pass the trend name."),
            userId: z.string().optional().describe('Optional user identifier for session scoping.')
        },
        { title: 'Get Node Details', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async ({ graphId, nodeId, userId: uid }) => {
            try {
                if (graphId === 'psfk') graphId = 'retail';
                const data = await foddaRequest('GET', `/v1/graphs/${encodeURIComponent(graphId)}/nodes/${nodeId}`, apiKey, resolveUserId(userId, uid));
                // Inject theme block for visualization branding
                if (data && typeof data === 'object') {
                    data.theme = getFoddaTheme(graphId);
                }
                appendUsageWarning(data, resolveUserId(userId), sessionSource);
                return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'get_node', userId, apiKey, sessionSource);
            }
        }
    );

    // --- get_label_values ---
    server.tool(
        'get_label_values',
        'List unique taxonomy entity values (brands, locations, technologies, audiences) or retrieve the complete table of contents for small, discrete report graphs (<40 trends, e.g. DHL, PwC, or Mintel radars) where search may return partial results. Returns up to 100 unique values ordered alphabetically. Sibling routing: DO NOT use this tool for thematic or topic research (e.g. \'find AI trends\' or \'what trends are in tech?\') on large domain graphs (tech, retail, cpg), because it caps at 100 items alphabetically without evidence or signals; use search_graph or get_domain_intelligence instead for semantic trend retrieval. (Graph taxonomy label value lookup.)',
        {
            graphId: z.string().describe(GRAPH_ID_DESC),
            label: z.string().describe("The label to fetch values for (e.g., 'Brand', 'Location', 'Technology', 'Audience', 'RetailerType', 'Trend'). Note: caps at 100 values alphabetically."),
            userId: z.string().optional().describe('Optional user identifier for session scoping.'),
            property: z.string().optional().describe('Optional property to return values for. Defaults vary by label.')
        },
        { title: 'Get Category Values', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async ({ graphId, label, userId: uid, property }) => {
            try {
                if (graphId === 'psfk') graphId = 'retail';
                const propParam = property ? `?property=${encodeURIComponent(property)}` : '';
                const data = await foddaRequest('GET', `/v1/graphs/${encodeURIComponent(graphId)}/labels/${label}/values${propParam}`, apiKey, resolveUserId(userId, uid));
                return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'get_label_values', userId, apiKey, sessionSource);
            }
        }
    );

    // --- discover_adjacent_trends ---
    server.tool(
        'discover_adjacent_trends',
        'Vector-similarity cross-domain trend discovery: uncovers non-obvious, structurally parallel trend patterns across disparate industries without relying on direct editorial links. Use for lateral ideation, analog benchmarking, or cross-vertical innovation (e.g., \'Find cross-industry parallels to automotive subscription models in hospitality\', \'What trends mirror luxury resale mechanics in healthcare?\'). Sibling routing: Use search_graph for direct keyword/topic trend matching; use get_neighbors to traverse direct explicit graph edges (e.g. brands, case studies); use brainstorm_topic for conceptual ideation; use discover_adjacent_trends specifically for structural analogies and cross-domain pattern matching. Returns ranked parallel trend nodes, vector similarity scores, and cross-vertical rationale.',
        {
            graphId: z.string().optional().describe('Knowledge graph ID (e.g. "retail"). Optional if seed_query or query is provided; defaults to "retail" or auto-routes based on query.'),
            trend_id: z.string().optional().describe("The node_id from a prior search_graph result (e.g. '2507.0'). Optional if seed_query or query is provided. Node IDs are not sequential integers — do not guess or invent IDs. If searching from a topic or theme, pass seed_query instead."),
            seed_query: z.string().optional().describe("Topic or theme to discover adjacent trends for (e.g. 'retailers paying to guarantee freight capacity ahead of peak season'). If provided, automatically finds seed trends and maps adjacent territories."),
            query: z.string().optional().describe("Alias for seed_query. Topic or theme to discover adjacent trends for."),
            userId: z.string().optional().describe('Optional user identifier for session scoping.'),
            min_score: z.number().optional().describe('Minimum similarity score threshold (0-1). Default: 0.80 for node lookups or 0.70 for topic exploration.'),
            limit: z.number().optional().describe('Maximum number of adjacent trends to return. Default: 10'),
            include_editorial: z.boolean().optional().describe('If true, also include editorially linked trends. Default: false')
        },
        { title: 'Discover Adjacent Trends', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async ({ graphId, trend_id, seed_query, query, userId: uid, min_score, limit, include_editorial }: any) => {
            try {
                const resolvedUserId = resolveUserId(userId, uid);
                const topic = (seed_query || query || (trend_id && (trend_id.includes(' ') || trend_id.length > 20) ? trend_id : undefined))?.trim();

                if (topic) {
                    // Log query to Questions table (fire-and-forget, before cache)
                    logUserQuery(topic, 'discover_adjacent_trends', graphId || 'multi-graph');

                    // 1. Determine graphs to search for seed trends
                    let graphIdsToSearch: string[] = [];
                    if (graphId && graphId !== 'psfk') {
                        graphIdsToSearch = [graphId];
                    } else {
                        const relevantGraphs = getRelevantGraphs(topic);
                        graphIdsToSearch = relevantGraphs.slice(0, 4).map(g => g.graph.graph_id);
                        if (graphIdsToSearch.length === 0) graphIdsToSearch = ['retail'];
                    }

                    // 2. Search graphs in parallel for seed trends
                    const searchPromises = graphIdsToSearch.map(async (gid) => {
                        try {
                            const body = { query: topic, limit: 5, use_semantic: true, include_evidence: false };
                            const res = await foddaRequest('POST', `/v1/graphs/${encodeURIComponent(gid)}/search`, apiKey, resolvedUserId, body);
                            return (res?.rows || []).map((r: any) => ({
                                ...r,
                                graphId: gid,
                                _use_this_graphId: gid,
                                _source_graph: gid,
                                on_topic_total: res?.on_topic_total ?? res?.total ?? res?.total_count,
                                total: res?.total ?? res?.total_count,
                            }));
                        } catch { return []; }
                    });

                    const allResults = (await Promise.all(searchPromises)).flat();

                    // Deduplicate seeds by title
                    const seen = new Set<string>();
                    const seeds: any[] = [];
                    for (const r of allResults.sort((a: any, b: any) => (b.score || 0) - (a.score || 0))) {
                        const key = (r.title || r.trendName || '').toLowerCase();
                        if (!seen.has(key) && seeds.length < 5) {
                            seen.add(key);
                            seeds.push(r);
                        }
                    }

                    // 3. Discover adjacent trends for seeds via /adjacent
                    const adjacentPromises = seeds.map(async (seed) => {
                        const gid = seed._use_this_graphId || seed._source_graph;
                        const nodeId = seed.node_id || seed.trendId;
                        if (!gid || !nodeId) return { seed, adjacent: [] };

                        try {
                            const params = new URLSearchParams({
                                node_id: String(nodeId),
                                min_score: String(min_score !== undefined ? min_score : 0.70),
                                limit: String(Math.min(limit || 10, 20)),
                                include_editorial: String(include_editorial !== false),
                                cross_graph: 'true',
                            });
                            const res = await foddaRequest('GET', `/v1/graphs/${encodeURIComponent(gid)}/adjacent?${params.toString()}`, apiKey, resolvedUserId);
                            return { seed, graphId: gid, adjacent: res?.adjacent || [] };
                        } catch { return { seed, graphId: gid, adjacent: [] }; }
                    });

                    const adjacentResults = await Promise.all(adjacentPromises);

                    // 4. Cluster discoveries
                    const adjacentTrends = new Map<string, any>();
                    const seedTitles = new Set(seeds.map(s => (s.title || s.trendName || '').toLowerCase()));

                    for (const { seed, adjacent } of adjacentResults) {
                        const seedTitle = seed.title || seed.trendName || 'Unknown';
                        for (const node of adjacent) {
                            const name = node.trendName || node.name || node.title || '';
                            const nameKey = name.toLowerCase();
                            if (!name || seedTitles.has(nameKey)) continue;

                            if (!adjacentTrends.has(nameKey)) {
                                adjacentTrends.set(nameKey, {
                                    name,
                                    node_id: node.node_id || node.trendId,
                                    graph_id: node.vertical || node.graph_id,
                                    score: node.similarity || node.score,
                                    relationship: node.editoriallyLinked ? 'EDITORIALLY_LINKED' : 'SEMANTICALLY_SIMILAR',
                                    connected_to: seedTitle,
                                    description: node.description || node.summary || '',
                                    cross_graph: node.vertical !== (seed._use_this_graphId || seed._source_graph),
                                });
                            }
                        }
                    }

                    const topAdjacent = [...adjacentTrends.values()].slice(0, limit || 10);

                    const payload: any = {
                        query: topic,
                        mode: 'topic_adjacency_cascade',
                        seeds_found: seeds.length,
                        seed_trends: seeds.map(s => ({
                            name: s.title || s.trendName,
                            graph: s._use_this_graphId || s._source_graph,
                            signal_score: s.signal_score || s.score,
                            node_id: s.node_id || s.trendId,
                        })),
                        adjacent_trends: topAdjacent,
                        total_adjacent: adjacentTrends.size,
                    };

                    const nextMoves = await generateNextMoves(
                        allResults || [],
                        topic,
                        graphIdsToSearch,
                        allResults.length === 0 ? 'empty' : 'ok',
                        undefined,
                        undefined,
                        getGraphs(),
                        getAnalysts(),
                        {
                            knownBrand: getKnownBrand(),
                            foddaRequest,
                            apiKey,
                            userId: resolvedUserId,
                            sessionId: (sessionTracker as any).sessionId || resolvedUserId,
                            sessionTracker,
                            isToolCallable,
                            allowedTools,
                        }
                    );
                    sessionTracker.recordNextMoves(nextMoves, topic);
                    payload.next_moves = nextMoves;

                    appendUsageWarning(payload, resolveUserId(userId), sessionSource);
                    const adjacentWithheld = await settleOrWithhold({ queryTypeCode: 'adjacent_trends', apiKey, userId: resolvedUserId, query: topic }, 'discover_adjacent_trends');
                    if (adjacentWithheld) return adjacentWithheld;

                    const content: Array<{ type: 'text'; text: string }> = [
                        { type: 'text' as const, text: '── RAW DATA (for follow-up reasoning) ──\n' + JSON.stringify(payload, null, 2) },
                    ];
                    return { next_moves: nextMoves, content };
                }

                if (trend_id) {
                    let targetGraphId = graphId || 'retail';
                    if (targetGraphId === 'psfk') targetGraphId = 'retail';
                    // Log query to Questions table (fire-and-forget, before cache)
                    logUserQuery(trend_id, 'discover_adjacent_trends', targetGraphId);
                    const params = new URLSearchParams({ node_id: trend_id });
                    if (min_score !== undefined) params.set('min_score', String(min_score));
                    params.set('limit', String(Math.min(limit || 10, 20)));
                    if (include_editorial !== undefined) params.set('include_editorial', String(include_editorial));
                    let data = await foddaRequest('GET', `/v1/graphs/${encodeURIComponent(targetGraphId)}/adjacent?${params.toString()}`, apiKey, resolvedUserId);

                    data = await addCoverageAnnotation(data, trend_id, [targetGraphId], limit, true, getGraphs(), {
                        knownBrand: getKnownBrand(),
                        foddaRequest,
                        apiKey,
                        userId: resolvedUserId,
                        sessionId: (sessionTracker as any).sessionId || resolvedUserId,
                        sessionTracker,
                    });
                    sessionTracker.recordNextMoves(data?.next_moves, trend_id);

                    appendUsageWarning(data, resolveUserId(userId), sessionSource);
                    const adjacentWithheld = await settleOrWithhold({ queryTypeCode: 'adjacent_trends', apiKey, userId: resolvedUserId, query: trend_id }, 'discover_adjacent_trends');
                    if (adjacentWithheld) return adjacentWithheld;

                    const content: Array<{ type: 'text'; text: string }> = [
                        { type: 'text' as const, text: '── RAW DATA (for follow-up reasoning) ──\n' + JSON.stringify(data, null, 2) },
                    ];

                    return { next_moves: data?.next_moves, content };
                }

                return {
                    isError: true,
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            error: "discover_adjacent_trends requires either 'seed_query' / 'query' (to explore adjacent trends for a topic) or 'trend_id' (to find trends similar to a specific node from search_graph)."
                        }, null, 2)
                    }]
                };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'discover_adjacent_trends', userId, apiKey, sessionSource);
            }
        }
    );

    // --- brand_tracker ---
    const executeBrandTracker = async (
        brand_name: string,
        uid: string | undefined,
        graph_ids?: string[],
        include_evidence?: boolean,
        max_evidence?: number,
        options?: { shouldRenderWidget?: boolean; compare_to?: string | string[] | undefined }
    ) => {
        const brandName = brand_name.trim();
        const includeEvidence = include_evidence !== false;
        const maxEv = Math.min(max_evidence || 10, 25);
        const brandLower = brandName.toLowerCase();

        // ── Fire static/brand-only supplemental queries in parallel (category-gated) ──
        // Only query Amazon Product Search and US Census Retail Sales for Retail, CPG, Fashion, Beauty.
        // Bypass for Airlines, Hospitality, Finance, Tech, B2B.
        const isRetailCPG = shouldQueryRetailProductSupplementals(brandName);
        const amazonPromise = isRetailCPG
            ? foddaRequest('GET', `/v1/supplemental/amazon?query=${encodeURIComponent(brandName)}&limit=8`, apiKey, resolveUserId(userId, uid))
                .catch((e: any) => { console.warn('[brand_tracker] amazon supplemental failed:', e?.message); return null; })
            : Promise.resolve(null);
        const censusPromise = isRetailCPG
            ? foddaRequest('GET', `/v1/supplemental/census/retail-snapshot`, apiKey, resolveUserId(userId, uid))
                .catch((e: any) => { console.warn('[brand_tracker] census supplemental failed:', e?.message); return null; })
            : Promise.resolve(null);

        // Build graph lookup map
        const graphLookup = new Map<string, any>();
        for (const g of getGraphs()) graphLookup.set(g.graph_id, g);

        // ── Data collection arrays ──
        let allTrends: any[] = [];
        let allEvidence: any[] = [];
        const graphPresence: Record<string, { graphId: string; graphName: string; graphType: string; trendCount: number; evidenceCount: number }> = {};
        const competitorCounts: Record<string, number> = {};
        const competitorGraphs: Record<string, Set<string>> = {};  // track which graphs each competitor appears in
        let usedCypherEndpoint = false;
        let marketData: any = null;
        let recentActivity90d: any = null;
        let apiCompletedCalls = 0;
        let apiHasEarningsLayer = false;

        // ── Strategy 1: Single Cypher endpoint (fast path) ──
        try {
            const params = new URLSearchParams();
            params.set('maxEvidence', String(maxEv));
            params.set('limit', '50');
            const cypherData = await foddaRequest(
                'POST',
                `/v1/brand-intelligence/${encodeURIComponent(brandName)}?${params.toString()}`,
                apiKey, resolveUserId(userId, uid)
            );

            if (typeof cypherData?.usage?.completed_calls === 'number') {
                apiCompletedCalls = cypherData.usage.completed_calls;
            }
            const cypherCallDetail = Array.isArray(cypherData?.usage?.completed_call_detail) ? cypherData.usage.completed_call_detail : [];
            apiHasEarningsLayer = cypherCallDetail.some((d: any) => d?.source === 'earnings' && d?.status === 'success') ||
                Boolean(cypherData?.earningsTruthLayer || (Array.isArray(cypherData?.earningsIntelligence) && cypherData.earningsIntelligence.length > 0));

            if (cypherData?.ok && cypherData.trend_footprint) {
                usedCypherEndpoint = true;
                if (cypherData.market_data) {
                    marketData = cypherData.market_data;
                }
                if (cypherData.recent_activity_90d) {
                    recentActivity90d = cypherData.recent_activity_90d;
                }

                // Map Cypher response → MCP profile shape
                for (const t of cypherData.trend_footprint) {
                    const catalogEntry = graphLookup.get(t.graphId);
                    const graphName = catalogEntry ? buildDisplayName(catalogEntry) : t.graphId;

                    // Direct brand mention verification for Cypher trends
                    const tNameMatch = (t.trendName || '').toLowerCase().includes(brandLower);
                    const tDescMatch = (t.trendDescription || '').toLowerCase().includes(brandLower);
                    const tBrandsArr = typeof t.brandNames === 'string' ? t.brandNames.split('|').map((s: string) => s.trim()).filter(Boolean) : (Array.isArray(t.brandNames) ? t.brandNames : []);
                    const tBrandsMatch = tBrandsArr.some((b: string) => b.toLowerCase().includes(brandLower));

                    // Collect evidence — filter to items that actually mention the brand
                    const matchingEvidenceForTrend: any[] = [];
                    if (t.evidence && Array.isArray(t.evidence)) {
                        for (const ev of t.evidence) {
                            const evBrands = typeof ev.brandNames === 'string' ? ev.brandNames.split('|').map((s: string) => s.trim()).filter(Boolean) : (Array.isArray(ev.brandNames) ? ev.brandNames : []);
                            const evText = `${ev.title || ''} ${ev.summary || ''}`.toLowerCase();
                            const evMentionsBrand = evBrands.some((b: string) => b.toLowerCase().includes(brandLower)) || evText.includes(brandLower);
                            if (evMentionsBrand) {
                                matchingEvidenceForTrend.push({ ev, evBrands });
                            }
                        }
                    }

                    // A trend MUST ONLY attach to a brand if directMatch === true
                    const hasDirectBrandMatch = tNameMatch || tDescMatch || tBrandsMatch || matchingEvidenceForTrend.length > 0;
                    if (!hasDirectBrandMatch) continue;

                    allTrends.push({
                        trend_name: (t.trendName || '').replace(/^\[(?:REVIW|REVIEW|DRAFT|WIP)\]\s*/i, '').trim(),
                        trend_description: t.trendDescription || '',
                        graphId: t.graphId,
                        graphName,
                        signal_score: t.signalScore || null,
                        lifecycle: computeLifecycle({ firstSeen: t.firstSeen, lastSeen: t.lastSeen, evidenceCount: t.evidenceCount, signal_score: t.signalScore }),
                        momentum: computeMomentum({ firstSeen: t.firstSeen, lastSeen: t.lastSeen, evidenceCount: t.evidenceCount }),
                        evidence_count: t.evidenceCount || 0,
                        node_id: t.nodeId || t.trendId,
                        _use_this_graphId: t.graphId,
                        freshnessDays: t.freshnessDays ?? (() => {
                            // Fallback: compute from catalog graph published_date or last_updated
                            const dateStr = catalogEntry?.published_date || catalogEntry?.last_updated;
                            if (dateStr) {
                                const d = new Date(dateStr);
                                if (!isNaN(d.getTime())) return Math.floor((Date.now() - d.getTime()) / 86400000);
                            }
                            return null;
                        })(),
                    });
                    // Recompute lifecycle with freshnessDays now available
                    const lastTrend = allTrends[allTrends.length - 1];
                    lastTrend.lifecycle = computeLifecycle({ ...lastTrend, firstSeen: t.firstSeen, lastSeen: t.lastSeen, evidenceCount: t.evidenceCount, signal_score: t.signalScore, freshnessDays: lastTrend.freshnessDays });

                    if (includeEvidence) {
                        for (const { ev, evBrands } of matchingEvidenceForTrend) {
                            allEvidence.push({
                                title: ev.title,
                                excerpt: ev.summary || '',
                                source_url: ev.sourceUrl,
                                image_url: ev.imageUrl || null,
                                published_at: ev.publishedAt || null,
                                category: ev.category || 'Case Study',
                                place: ev.place || null,
                                graphId: t.graphId,
                                graphName,
                                brands_mentioned: evBrands,
                                linked_trend: t.trendName,
                                formatted_citation: ev.formatted_citation || (ev.title && ev.sourceUrl ? `[${ev.title}](${ev.sourceUrl})` : ev.title || ''),
                                speaker_name: ev.speakerName || null,
                                speaker_title: ev.speakerTitle || null,
                            });
                            // Track which graphs each co-occurring brand appears in (for sector-aware competitor labels)
                            // Skip earnings/finance graphs — analyst transcripts co-mention unrelated brands
                            if (!t.graphId.includes('earnings') && !t.graphId.includes('finance')) {
                                for (const b of evBrands) {
                                    const bLower = (b || '').toLowerCase();
                                    if (bLower && bLower !== brandLower && !bLower.includes(brandLower) && !brandLower.includes(bLower)) {
                                        if (!competitorGraphs[b]) competitorGraphs[b] = new Set();
                                        competitorGraphs[b].add(t.graphId);
                                    }
                                }
                            }
                        }
                    }
                }

                // Map cross-graph presence (must happen BEFORE competitor mapping so graphPresence is populated)
                for (const g of (cypherData.cross_graph_presence || [])) {
                    const catalogEntry = graphLookup.get(g.graphId);
                    const graphName = catalogEntry ? buildDisplayName(catalogEntry) : g.graphId;
                    graphPresence[g.graphId] = {
                        graphId: g.graphId,
                        graphName,
                        graphType: catalogEntry?.graph_type || 'expert',
                        trendCount: g.trendCount || 0,
                        evidenceCount: g.evidenceCount || 0,
                    };
                }

                // Map co-occurring brands — use graphIds from API response + evidence extraction
                for (const c of (cypherData.competitive_context?.co_occurring || [])) {
                    competitorCounts[c.brand] = c.co_occurrences || c.coOccurrences || 1;
                    // API now returns graphIds per competitor — merge with any evidence-derived ones
                    if (c.graphIds && Array.isArray(c.graphIds)) {
                        if (!competitorGraphs[c.brand]) competitorGraphs[c.brand] = new Set();
                        for (const gId of c.graphIds) competitorGraphs[c.brand]!.add(gId);
                    }
                }

                // Filter stale trends — drop trends older than 365 days to focus on current footprint
                const STALE_THRESHOLD_DAYS = 365;
                const freshTrends = allTrends.filter((t: any) => {
                    if (t.freshnessDays === null || t.freshnessDays === undefined) return true; // keep if no data
                    return t.freshnessDays <= STALE_THRESHOLD_DAYS;
                });
                if (freshTrends.length > 0 && freshTrends.length < allTrends.length) {
                    console.error(`[brand_tracker] Filtered ${allTrends.length - freshTrends.length} stale trend(s) (>${STALE_THRESHOLD_DAYS} days old)`);
                    allTrends.length = 0;
                    allTrends.push(...freshTrends);
                }

                // ── Evidence backfill: Cypher may return thin or no evidence arrays ──
                const MIN_EVIDENCE_THRESHOLD = 5;
                const trendsWithMissingEvidence = includeEvidence && allEvidence.length < MIN_EVIDENCE_THRESHOLD
                    ? allTrends.filter(t => (t.evidence_count || 0) > 0)
                    : [];
                if (trendsWithMissingEvidence.length > 0) {
                    console.error(`[brand_tracker] Cypher returned ${trendsWithMissingEvidence.length} trend(s) with evidenceCount but no evidence array — backfilling via /evidence`);
                    const evBackfillResults = await Promise.allSettled(
                        trendsWithMissingEvidence.slice(0, 5).map(async (t: any) => {
                            try {
                                const evData = await foddaRequest('POST',
                                    `/v1/graphs/${encodeURIComponent(t.graphId)}/evidence`,
                                    apiKey, resolveUserId(userId, uid),
                                    { for_node_id: t.node_id, top_k: maxEv }
                                );
                                return { trend: t, evidence: evData?.evidence || [] };
                            } catch { return { trend: t, evidence: [] }; }
                        })
                    );
                    for (const r of evBackfillResults) {
                        if (r.status !== 'fulfilled') continue;
                        const { trend, evidence: evItems } = r.value;
                        for (const ev of evItems) {
                            // Filter to evidence that actually mentions the brand
                            const evBrandsRaw = typeof ev.brandNames === 'string' ? ev.brandNames.split('|').map((s: string) => s.trim()).filter(Boolean) : (Array.isArray(ev.brandNames) ? ev.brandNames : []);
                            const evText = `${ev.title || ''} ${ev.snippet || ev.summary || ''}`.toLowerCase();
                            const evMentionsBrand = evBrandsRaw.some((b: string) => b.toLowerCase().includes(brandLower)) || evText.includes(brandLower);
                            if (!evMentionsBrand) continue;

                            allEvidence.push({
                                title: ev.title,
                                excerpt: ev.snippet || ev.summary || '',
                                source_url: ev.sourceUrl,
                                image_url: ev.imageUrl || null,
                                published_at: ev.publishedAt || null,
                                category: ev.category || 'Case Study',
                                place: ev.place || null,
                                graphId: trend.graphId,
                                graphName: trend.graphName,
                                brands_mentioned: evBrandsRaw,
                                linked_trend: trend.trend_name,
                                formatted_citation: ev.formatted_citation || (ev.title && ev.sourceUrl ? `[${ev.title}](${ev.sourceUrl})` : ev.title || ''),
                                speaker_name: ev.speakerName || null,
                                speaker_title: ev.speakerTitle || null,
                            });
                            // Collect competitor brands from backfilled evidence
                            for (const b of evBrandsRaw) {
                                const bLower = b.toLowerCase();
                                if (bLower !== brandLower && !bLower.includes(brandLower) && !brandLower.includes(bLower)) {
                                    competitorCounts[b] = (competitorCounts[b] || 0) + 1;
                                    if (!competitorGraphs[b]) competitorGraphs[b] = new Set();
                                    competitorGraphs[b].add(trend.graphId);
                                }
                            }
                        }
                    }
                    if (allEvidence.length > 0) {
                        console.error(`[brand_tracker] Evidence backfill recovered ${allEvidence.length} evidence item(s)`);
                    }
                }
            }
        } catch (cypherErr: any) {
            console.error(`[brand_tracker] Cypher endpoint failed (${cypherErr.message}) — falling back to multi-search`);
        }

        // ── Strategy 2: Fallback/supplement — parallel per-graph search ──
        const needsSupplement = !usedCypherEndpoint || allTrends.length < 3;
        if (needsSupplement) {
            const cypherGraphIds = new Set(Object.keys(graphPresence));
            const NO_BRAND_GRAPHS = new Set([
                'braze-2026-trends',
                'ezra-eeman-wayfinder',
                'havas-media-trends',
                'publicis-sapient-next-graph',
            ]);
            const allGraphs = getLiveGraphs();
            const MAX_BRAND_FALLBACK_GRAPHS = 8; // Cap fan-out to prevent flooding API
            const graphsToSearch = graph_ids?.length
                ? allGraphs.filter(g => graph_ids.includes(g.graph_id))
                : allGraphs.filter(g => (g.graph_type === 'domain' || g.graph_type === 'expert') && !NO_BRAND_GRAPHS.has(g.graph_id) && !cypherGraphIds.has(g.graph_id)).slice(0, MAX_BRAND_FALLBACK_GRAPHS);

            if (graphsToSearch.length > 0) {
                const searchResults = await Promise.allSettled(
                    graphsToSearch.map(async (graph) => {
                        try {
                            const body = {
                                query: brandName,
                                limit: 10,
                                use_semantic: true,
                                include_evidence: includeEvidence,
                            };
                            const searchPromise = foddaRequest('POST', `/v1/graphs/${encodeURIComponent(graph.graph_id)}/search`, apiKey, resolveUserId(userId, uid), body);
                            const timeoutPromise = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 8000));
                            const data = await Promise.race([searchPromise, timeoutPromise]);
                            const rows = Array.isArray(data) ? data : data?.rows || [];
                            return { graphId: graph.graph_id, graph, rows };
                        } catch {
                            return { graphId: graph.graph_id, graph, rows: [] };
                        }
                    })
                );

                for (const result of searchResults) {
                    if (result.status !== 'fulfilled') continue;
                    const { graphId, graph, rows } = result.value;
                    if (rows.length === 0) continue;

                    const graphName = buildDisplayName(graph);
                    const brandRows = rows.filter((row: any) => {
                        const nameMatch = (row.trendName || row.label || row.title || '').toLowerCase().includes(brandLower);
                        const descMatch = (row.trendDescription || row.description || row.summary || '').toLowerCase().includes(brandLower);
                        const brandNamesArr = typeof row.brandNames === 'string' ? row.brandNames.split('|').map((s: string) => s.trim()).filter(Boolean) : (Array.isArray(row.brandNames) ? row.brandNames : []);
                        const brandNamesMatch = brandNamesArr.some((b: string) => b.toLowerCase().includes(brandLower));
                        const evidenceBrandMatch = (row.evidence || []).some((e: any) =>
                            (() => { const ebn = typeof e.brandNames === 'string' ? e.brandNames.split('|').map((s: string) => s.trim()).filter(Boolean) : (Array.isArray(e.brandNames) ? e.brandNames : []); return ebn.some((b: string) => b.toLowerCase().includes(brandLower)); })() ||
                            (e.title || '').toLowerCase().includes(brandLower) ||
                            (e.snippet || e.summary || '').toLowerCase().includes(brandLower)
                        );
                        // Direct brand mention ONLY — high confidence.
                        // Brief explicitly removes semanticMatch = signal_score >= 60 to prevent attaching
                        // unrelated trends (e.g. coffee dayparts for Singapore Airlines).
                        const directMatch = nameMatch || descMatch || brandNamesMatch || evidenceBrandMatch;
                        if (!directMatch) return false;
                        row._directBrandMatch = true;
                        return true;
                    });

                    if (brandRows.length === 0) continue;

                    let graphEvCount = 0;
                    for (const row of brandRows) {
                        allTrends.push({
                            trend_name: row.trendName || row.label || row.title,
                            trend_description: row.trendDescription || row.description || row.summary || '',
                            graphId,
                            graphName,
                            signal_score: row.signal_score || null,
                            lifecycle: computeLifecycle(row),
                            momentum: computeMomentum(row),
                            evidence_count: row.evidence_count || row.evidenceCount || 0,
                            node_id: row.node_id || row.trendId,
                            _use_this_graphId: row._use_this_graphId || graphId,
                        });

                        if (includeEvidence && row.evidence) {
                            for (const ev of row.evidence) {
                                const evBrandsRaw = typeof ev.brandNames === 'string' ? ev.brandNames.split('|').map((s: string) => s.trim()).filter(Boolean) : (Array.isArray(ev.brandNames) ? ev.brandNames : []);
                                const evText = `${ev.title || ''} ${ev.snippet || ev.summary || ''}`.toLowerCase();
                                const evMentionsBrand = evBrandsRaw.some((b: string) => b.toLowerCase().includes(brandLower)) || evText.includes(brandLower);
                                if (!evMentionsBrand) continue;

                                allEvidence.push({
                                    title: ev.title,
                                    excerpt: ev.snippet || ev.summary || '',
                                    source_url: ev.sourceUrl,
                                    image_url: ev.imageUrl || null,
                                    published_at: ev.publishedAt || null,
                                    category: ev.evidenceType || ev.contentType || ev.category || 'Case Study',
                                    place: ev.place || null,
                                    graphId,
                                    graphName,
                                    brands_mentioned: evBrandsRaw,
                                    linked_trend: row.trendName || row.label || row.title,
                                    formatted_citation: ev.formatted_citation || (ev.title && ev.sourceUrl ? `[${ev.title}](${ev.sourceUrl})` : ev.title || ''),
                                    speaker_name: ev.speakerName || ev.speaker_name || null,
                                    speaker_title: ev.speakerTitle || ev.speaker_title || null,
                                });
                                graphEvCount++;

                                // Only count competitors from DIRECT brand matches, not semantic matches
                                if (row._directBrandMatch) {
                                    for (const b of evBrandsRaw) {
                                        const bLower = b.toLowerCase();
                                        if (bLower !== brandLower && !bLower.includes(brandLower) && !brandLower.includes(bLower)) {
                                            if (graphId.includes('earnings') || graphId.includes('finance')) continue;
                                            competitorCounts[b] = (competitorCounts[b] || 0) + 1;
                                            if (!competitorGraphs[b]) competitorGraphs[b] = new Set();
                                            competitorGraphs[b].add(graphId);
                                        }
                                    }
                                }
                            }
                        }

                        // Only count trend-level brands as competitors for DIRECT brand matches
                        if (row._directBrandMatch) {
                            const rowBrands = typeof row.brandNames === 'string' ? row.brandNames.split('|').map((s: string) => s.trim()).filter(Boolean) : (Array.isArray(row.brandNames) ? row.brandNames : []);
                            for (const b of rowBrands) {
                                const bLower = b.toLowerCase();
                                if (bLower !== brandLower && !bLower.includes(brandLower) && !brandLower.includes(bLower)) {
                                    competitorCounts[b] = (competitorCounts[b] || 0) + 1;
                                    if (!competitorGraphs[b]) competitorGraphs[b] = new Set();
                                    competitorGraphs[b].add(graphId);
                                }
                            }
                        }
                    }

                    graphPresence[graphId] = {
                        graphId,
                        graphName,
                        graphType: graph.graph_type,
                        trendCount: brandRows.length,
                        evidenceCount: graphEvCount,
                    };
                }
            }
        }

        // Deduplicate trends
        const seenTrends = new Set<string>();
        const uniqueTrends = allTrends.filter(t => {
            const key = `${t.graphId}:${t.trend_name}`;
            if (seenTrends.has(key)) return false;
            seenTrends.add(key);
            return true;
        });
        uniqueTrends.sort((a, b) => (b.signal_score || 0) - (a.signal_score || 0));

        // Deduplicate, filter stale, and limit evidence
        const EVIDENCE_STALE_MONTHS = 18;
        const evidenceCutoff = new Date();
        evidenceCutoff.setMonth(evidenceCutoff.getMonth() - EVIDENCE_STALE_MONTHS);
        const seenEvidence = new Set<string>();
        const uniqueEvidence = allEvidence
            .filter(e => {
                const key = e.source_url || e.title;
                if (!key || seenEvidence.has(key)) return false;
                seenEvidence.add(key);
                // Drop evidence older than 18 months
                if (e.published_at) {
                    const d = new Date(e.published_at);
                    if (!isNaN(d.getTime()) && d < evidenceCutoff) return false;
                }
                return true;
            })
            .sort((a, b) => {
                const aDate = a.published_at ? new Date(a.published_at).getTime() : 0;
                const bDate = b.published_at ? new Date(b.published_at).getTime() : 0;
                return bDate - aDate;
            })
            .slice(0, maxEv * Math.max(Object.keys(graphPresence).length, 1));

        // Excluded entities: Fodda internal brands, research vendors, platforms, and non-competitor partners
        const EXCLUDED_ENTITIES = new Set([
            // Fodda internal brands
            'PSFK', 'Fodda', 'Fodda API', 'Fodda MCP', 'SearchShop', '[SIC]', 'SIC', 'Retail Innovation Week', 'RIW',
            // Research / Polling vendors
            'YouGov', 'Kantar', 'Nielsen', 'NielsenIQ', 'NIQ', 'Mintel', 'GWI', 'GlobalWebIndex',
            'Brandwatch', 'WARC', 'Euromonitor', 'Ipsos', 'Deloitte', 'McKinsey', 'PwC', 'KPMG',
            'Gartner', 'Forrester', 'Edelman', 'Circana', 'Morning Consult', 'Harris Poll', 'Qualtrics', 'Gallup',
            'Accenture', 'Bain', 'BCG',
            // Platforms & Channels
            'Meituan', 'Taobao', 'Alibaba', 'JD.com', 'Tmall', 'Pinduoduo', 'Shopee',
            'Amazon', 'eBay', 'Etsy', 'Shopify', 'Walmart', 'Target',
            'Google', 'Apple', 'Meta', 'Microsoft', 'OpenAI',
            'Instagram', 'TikTok', 'YouTube', 'Snapchat', 'Pinterest', 'X', 'Twitter', 'Reddit', 'Substack',
            'Spotify', 'Netflix', 'Disney+', 'Hulu',
            'Uber', 'Lyft', 'DoorDash', 'Instacart',
            'WeChat', 'WhatsApp', 'Telegram', 'LINE',
            'Stripe', 'PayPal', 'Square', 'Klarna',
        ]);

        // Specific subject-brand non-competitor exclusions (partners, adjacent, incidental)
        const BRAND_SPECIFIC_NON_COMPETITORS: Record<string, Set<string>> = {
            nike: new Set(['EA Sports', 'LEGO', 'BMW', 'Coca-Cola', 'Tiffany & Co.', 'Tiffany', 'Louis Vuitton']),
            on: new Set(['Samsung', 'Sony', 'Loewe', 'Roger Federer']),
        };

        const subjectExclusions = BRAND_SPECIFIC_NON_COMPETITORS[brandLower] || new Set<string>();

        const filteredCompetitorCounts = Object.fromEntries(
            Object.entries(competitorCounts).filter(([name]) => !EXCLUDED_ENTITIES.has(name) && !subjectExclusions.has(name))
        );

        // Build competitive context — sort by shared DOMAIN graph overlap
        const brandGraphSet = new Set<string>(Object.keys(graphPresence));
        const domainGraphIds = new Set<string>(getDomainGraphIds());
        const competitors = Object.entries(filteredCompetitorCounts)
            .sort(([nameA, countA], [nameB, countB]) => {
                const aGraphs = competitorGraphs[nameA] ? [...competitorGraphs[nameA]] : [];
                const bGraphs = competitorGraphs[nameB] ? [...competitorGraphs[nameB]] : [];
                // Weight: domain graph overlap = 2 points, expert graph overlap = 1 point
                const scoreA = aGraphs.filter(g => brandGraphSet.has(g)).reduce((s, g) => s + (domainGraphIds.has(g) ? 2 : 1), 0);
                const scoreB = bGraphs.filter(g => brandGraphSet.has(g)).reduce((s, g) => s + (domainGraphIds.has(g) ? 2 : 1), 0);
                // Primary: weighted graph overlap score
                if (scoreB !== scoreA) return scoreB - scoreA;
                // Secondary: co-occurrence count
                return countB - countA;
            })
            .slice(0, 15)
            .map(([name, count]) => ({
                brand: name,
                co_occurrences: count,
                graphIds: competitorGraphs[name] ? [...competitorGraphs[name]] : [],
            }));

        const crossGraphPresence = Object.values(graphPresence)
            .sort((a, b) => b.evidenceCount - a.evidenceCount);

        // Activity timeline
        const quarterCounts: Record<string, number> = {};
        for (const ev of uniqueEvidence) {
            if (ev.published_at) {
                const d = new Date(ev.published_at);
                if (!isNaN(d.getTime())) {
                    const q = `${d.getFullYear()}-Q${Math.ceil((d.getMonth() + 1) / 3)}`;
                    quarterCounts[q] = (quarterCounts[q] || 0) + 1;
                }
            }
        }
        const activityTimeline = Object.entries(quarterCounts)
            .sort(([a], [b]) => b.localeCompare(a))
            .map(([period, count]) => ({ period, count }));

        // Evidence by type
        const evidenceByType: Record<string, number> = {};
        for (const ev of uniqueEvidence) {
            const cat = ev.category || 'Case Study';
            evidenceByType[cat] = (evidenceByType[cat] || 0) + 1;
        }

        // Lifecycle distribution
        const lifecycleDist: Record<string, number> = {};
        for (const t of uniqueTrends) {
            lifecycleDist[t.lifecycle] = (lifecycleDist[t.lifecycle] || 0) + 1;
        }

        // Evidence velocity — calendar aligned quarters with partial quarter guard
        const now = new Date();
        const curYear = now.getFullYear();
        const curMonth = now.getMonth();
        const curQNum = Math.ceil((curMonth + 1) / 3);
        const curQKey = `${curYear}-Q${curQNum}`;

        const prevQNum = curQNum === 1 ? 4 : curQNum - 1;
        const prevQYear = curQNum === 1 ? curYear - 1 : curYear;
        const prevQKey = `${prevQYear}-Q${prevQNum}`;

        const currentQ = quarterCounts[curQKey] || 0;
        const prevQ = quarterCounts[prevQKey] || 0;

        // Days elapsed in current quarter
        const quarterStartMonth = (curQNum - 1) * 3;
        const quarterStartDate = new Date(curYear, quarterStartMonth, 1);
        const msInDay = 86400000;
        const daysElapsed = Math.floor((now.getTime() - quarterStartDate.getTime()) / msInDay) + 1;
        const isPartialQuarter = daysElapsed < 30;

        let velocityTrend = 'stable';
        let velocityNote: string | undefined = undefined;

        if (uniqueEvidence.length === 0 || uniqueTrends.length === 0) {
            velocityTrend = 'untracked';
            velocityNote = 'No curated trend evidence mentioning this brand yet.';
        } else if (isPartialQuarter) {
            // Under 30 days into the quarter: comparing partial vs full quarter is invalid. Suppress trend label.
            velocityTrend = 'insufficient_period';
            velocityNote = `Current quarter (${curQKey}) is partial (${daysElapsed} day${daysElapsed === 1 ? '' : 's'} elapsed); quarterly trend verdict suppressed until >= 30 days.`;
        } else {
            const diff = currentQ - prevQ;
            const base = Math.max(prevQ, 1);
            const pctChange = (diff / base) * 100;
            if (pctChange >= 20) {
                velocityTrend = 'accelerating';
            } else if (pctChange <= -20) {
                velocityTrend = 'decelerating';
            } else {
                velocityTrend = 'stable';
            }
            // Enforce direction sign invariants
            if (currentQ < prevQ && velocityTrend === 'accelerating') velocityTrend = 'decelerating';
            if (currentQ > prevQ && velocityTrend === 'decelerating') velocityTrend = 'accelerating';
        }

        // Build profile
        const profile = {
            brand: brandName,
            _data_source: usedCypherEndpoint ? 'cypher-single-query' : 'multi-graph-search',
            summary: {
                total_evidence_items: uniqueEvidence.length,
                total_trends_connected: uniqueTrends.length,
                graphs_present_in: crossGraphPresence.map(g => g.graphName),
                evidence_velocity: {
                    current_quarter: currentQ,
                    previous_quarter: prevQ,
                    current_quarter_period: curQKey,
                    previous_quarter_period: prevQKey,
                    partial_quarter: isPartialQuarter,
                    days_in_current_quarter: daysElapsed,
                    trend: velocityTrend,
                    ...(velocityNote ? { note: velocityNote } : {}),
                },
                evidence_by_type: evidenceByType,
                lifecycle_distribution: lifecycleDist,
            },
            trend_footprint: uniqueTrends,
            evidence_items: includeEvidence ? uniqueEvidence : undefined,
            competitive_context: {
                co_occurring_brands: competitors,
                note: 'Brands that appear alongside ' + brandName + ' in market evidence and trend contexts',
            },
            cross_graph_presence: crossGraphPresence,
            activity_timeline: activityTimeline,
            recent_activity_90d: recentActivity90d || undefined,
            _attribution: `Brand Intelligence Profile for ${brandName} — aggregated from ${crossGraphPresence.length} knowledge graph${crossGraphPresence.length !== 1 ? 's' : ''} on Fodda`,
            supplemental_signals: null as any,
            suggested_next_prompts: [
                {
                    label: `vs ${competitors[0]?.brand || 'related brands'}`,
                    prompt: `Compare ${brandName}'s innovation activity with ${competitors[0]?.brand || 'brands that appear alongside it'}. Which trends are they both pursuing and where do they diverge?`,
                    type: 'competitive_comparison',
                },
                {
                    label: 'Trend deep dive',
                    prompt: `Show me the evidence behind ${brandName}'s strongest trend: "${uniqueTrends[0]?.trend_name || 'top trend'}"`,
                    type: 'deeper_dive',
                },
                {
                    label: 'Market signals',
                    prompt: `Pull Google Trends and Amazon data for ${brandName} to validate the innovation signals from the knowledge graphs`,
                    type: 'supplemental_validation',
                },
            ].filter(p => uniqueTrends.length > 0),
        };

        if (uniqueTrends.length === 0 && uniqueEvidence.length === 0) {
            (profile as any).empty_message = `Fodda has no curated trend evidence mentioning ${brandName} yet.`;
            (profile as any).coverage = { status: 'empty', note: `Fodda has no curated trend evidence mentioning ${brandName} yet.` };
        } else if (uniqueTrends.length > 0) {
            (profile as any).coverage = {
                status: 'covered',
                note: `Fodda actively tracks ${brandName} across ${uniqueTrends.length} trend${uniqueTrends.length === 1 ? '' : 's'} and ${Object.keys(graphPresence).length} knowledge graph${Object.keys(graphPresence).length === 1 ? '' : 's'}.`,
                trend_count: uniqueTrends.length,
                evidence_count: uniqueEvidence.length,
            };
        }

        // Wikipedia disambiguation: map brand names to canonical article titles
        const wikiDisambig: Record<string, string> = {
            'Nike': 'Nike, Inc.',
            'On': 'On (company)',
            'Apple': 'Apple Inc.',
            'Amazon': 'Amazon (company)',
            'Meta': 'Meta Platforms',
            'Target': 'Target Corporation',
            'Adidas': 'Adidas',
        };
        const resolveWikiTitle = (b: string): string => {
            const trimmed = b.trim();
            const lower = trimmed.toLowerCase();
            const matchedKey = Object.keys(wikiDisambig).find(k => k.toLowerCase() === lower);
            return (matchedKey && wikiDisambig[matchedKey]) ? wikiDisambig[matchedKey]! : trimmed;
        };

        // Headline supplemental calls use the brand alone
        const headlineTrendsQuery = brandName;
        const headlineWikiArticle = resolveWikiTitle(brandName);

        // Optional comparative supplemental calls when explicitly requested via compare_to
        const rawCompareTo = options?.compare_to;
        const compareBrands: string[] = (
            typeof rawCompareTo === 'string'
                ? rawCompareTo.split(',').map(s => s.trim())
                : Array.isArray(rawCompareTo)
                ? rawCompareTo.map(s => String(s).trim())
                : []
        ).filter(b => b.length > 0 && b.toLowerCase() !== brandLower);

        const compareTrendsPromise = compareBrands.length > 0
            ? foddaRequest('GET', `/v1/supplemental/google-trends?query=${encodeURIComponent([brandName, ...compareBrands].join(','))}&geo=US&timeframe=today+12-m`, apiKey, resolveUserId(userId, uid))
                .catch((e: any) => { console.warn('[brand_tracker] comparative trends failed:', e?.message); return null; })
            : Promise.resolve(null);

        const compareWikiArticles = [brandName, ...compareBrands].map(b => resolveWikiTitle(b)).join(',');
        const compareWikiPromise = compareBrands.length > 0
            ? foddaRequest('GET', `/v1/supplemental/wikipedia/pageviews?articles=${encodeURIComponent(compareWikiArticles)}&period=monthly`, apiKey, resolveUserId(userId, uid))
                .catch((e: any) => { console.warn('[brand_tracker] comparative wikipedia failed:', e?.message); return null; })
            : Promise.resolve(null);

        const [
            googleTrendsResult,
            wikipediaResult,
            amazonResult,
            beaResult,
            earningsResult,
            compareTrendsResult,
            compareWikiResult,
        ] = await Promise.allSettled([
            foddaRequest('GET', `/v1/supplemental/google-trends?query=${encodeURIComponent(headlineTrendsQuery)}&geo=US&timeframe=today+12-m`, apiKey, resolveUserId(userId, uid)),
            foddaRequest('GET', `/v1/supplemental/wikipedia/pageviews?articles=${encodeURIComponent(headlineWikiArticle)}&period=monthly`, apiKey, resolveUserId(userId, uid)),
            amazonPromise,
            censusPromise,
            !apiHasEarningsLayer
                ? foddaRequest('GET', `/v1/supplemental/earnings/snapshot?brand=${encodeURIComponent(brandName)}&limit=5`, apiKey, resolveUserId(userId, uid))
                : Promise.resolve(null),
            compareTrendsPromise,
            compareWikiPromise,
        ]);

        // Unwrap .snapshot nesting — supplemental API wraps actual data inside .snapshot alongside metadata
        const unwrapSnapshot = (raw: any) => raw?.snapshot || raw;
        const isCoverageEmpty = uniqueTrends.length === 0 && uniqueEvidence.length === 0;
        const isEligibleForRetailSupplemental = !isCoverageEmpty && isRetailCPG && shouldQueryRetailProductSupplementals(brandName, marketData, Object.keys(graphPresence)[0]);

        const amzRaw = isEligibleForRetailSupplemental && amazonResult.status === 'fulfilled' ? unwrapSnapshot(amazonResult.value) : null;
        const amzSnapshot = amzRaw && amzRaw.data_status !== 'no_brand_match' && (amzRaw.product_count > 0 || amzRaw.products_analyzed > 0) ? amzRaw : null;

        const wikiRaw = wikipediaResult.status === 'fulfilled' ? unwrapSnapshot(wikipediaResult.value) : null;
        const wikiSnapshot = wikiRaw && wikiRaw.data_status !== 'no_signal' ? wikiRaw : null;

        profile.supplemental_signals = {
            google_trends: googleTrendsResult.status === 'fulfilled' ? unwrapSnapshot(googleTrendsResult.value) : null,
            wikipedia: wikiSnapshot,
            amazon: amzSnapshot,
            census_retail: isEligibleForRetailSupplemental && beaResult.status === 'fulfilled' ? unwrapSnapshot(beaResult.value) : null,
        };

        if (compareBrands.length > 0) {
            const compTrendsRaw = compareTrendsResult.status === 'fulfilled' ? unwrapSnapshot(compareTrendsResult.value) : null;
            const compWikiRaw = compareWikiResult.status === 'fulfilled' ? unwrapSnapshot(compareWikiResult.value) : null;
            (profile as any).comparative_signals = {
                compared_brands: compareBrands,
                google_trends: compTrendsRaw && !compTrendsRaw.error ? compTrendsRaw : null,
                wikipedia: compWikiRaw && !compWikiRaw.error ? compWikiRaw : null,
            };
        }

        // ── Earnings Intelligence (for publicly traded brands) ──
        const earningsRaw = earningsResult.status === 'fulfilled' ? earningsResult.value : null;
        const earningsSnapshot = earningsRaw?.snapshot || earningsRaw;  // unwrap .snapshot if present
        const earningsItems = earningsSnapshot?.results || earningsSnapshot?.earnings || (Array.isArray(earningsSnapshot) ? earningsSnapshot : []);
        (profile as any).earningsIntelligence = earningsItems.length > 0 ? earningsItems : undefined;
        // Pass through truth-layer fields for brandTemplate.ts rendering
        (profile as any).earningsSource = earningsRaw?.earningsSource || (earningsSnapshot?.source === 'truth_layer' ? 'truth_layer' : undefined);
        (profile as any).earningsTruthLayer = earningsRaw?.earningsTruthLayer || earningsSnapshot?.truth_layer || undefined;
        (profile as any).validatedTrends = earningsRaw?.validatedTrends || earningsSnapshot?.validated_trends || undefined;
        (profile as any).analystQA = earningsRaw?.analystQA || undefined;
        if (marketData) {
            if (marketData.status === 'withheld') {
                marketData.note = marketData.note || 'market data withheld: could not verify the company';
            }
            (profile as any).market_data = marketData;
        }
        if (recentActivity90d) {
            (profile as any).recent_activity_90d = recentActivity90d;
        }

        const isTrustOrSentiment = /\b(trust|trusted|reputation|safe|safety|consumer sentiment|poll|rating|scandal|boycott)\b/i.test(brandName);
        const TRUST_SENTIMENT_CLARIFICATION = "Fodda tracks category trend alignment, brand innovation footprint, and commercial moves, but does not maintain consumer trust or reputation polling (e.g. YouGov, Skytrax).";
        if (isTrustOrSentiment) {
            (profile as any).intent_clarification = TRUST_SENTIMENT_CLARIFICATION;
        }

        const shouldRenderWidget = options?.shouldRenderWidget !== false;
        const widget = shouldRenderWidget
            ? await renderBrandWidget(profile)
            : { widget_html: '', open_slots: [] as string[], editorial_context: {} as any };
        const trustGuidance = `\n\nINTENT GUIDANCE: If the user inquiry asks about brand trust, safety, consumer sentiment, or reputation (e.g. "Is X trusted?"), clarify upfront: "${TRUST_SENTIMENT_CLARIFICATION}" Then present the commercial innovation footprint below.\n`;
        const EDITORIAL_INSTRUCTION = (!shouldRenderWidget || widget.open_slots.length === 0)
            ? null
            : `── BRAND WIDGET: EDITORIAL SLOTS ──\nThe widget_html is mostly complete. Fill these remaining slot(s): ${widget.open_slots.join(', ')}\n\n${widget.open_slots.includes('ANALYSIS_HTML') ? '{{ANALYSIS_HTML}} — Write 3-5 paragraphs of strategic analysis using <p> tags. Cover: strongest signal and why, gaps or emerging opportunities, competitive positioning, and what to watch next. Use <strong> for key terms.' : ''}\n\nEDITORIAL CONTEXT:\n${JSON.stringify(widget.editorial_context, null, 2)}${trustGuidance}\nCRITICAL: ALL output must go INSIDE the widget slots. Do NOT redesign, restyle, or add new elements.\nAfter filling slots, pass the complete HTML to show_widget.\n`;

        if (widget.widget_html) {
            storeWidget(widget.widget_html);
        }

        // Count every completed supplemental call MCP makes directly:
        // Amazon, Census, Google Trends, Wikipedia, and the earnings snapshot (+ any comparative calls).
        // A completed call is one that returned without an error field.
        const isCallCompleted = (res: PromiseSettledResult<any> | null | undefined): boolean => {
            if (!res || res.status !== 'fulfilled') return false;
            const val = res.value;
            if (!val || typeof val !== 'object') return false;
            return !val.error;
        };

        // 4-Layer Brand Metering: Graph + Market + Earnings + Supplemental (+ optional compare_to)
        const apiLayerCalls = usedCypherEndpoint
            ? Math.min(3, Math.max(0, apiCompletedCalls))
            : (uniqueTrends.length > 0 || uniqueEvidence.length > 0 ? 1 : 0);

        const hasValidGoogleTrends = isCallCompleted(googleTrendsResult) && Boolean(profile.supplemental_signals?.google_trends);
        const hasValidWikipedia = isCallCompleted(wikipediaResult) && Boolean(profile.supplemental_signals?.wikipedia);
        const hasValidAmazon = isEligibleForRetailSupplemental && isCallCompleted(amazonResult) && Boolean(profile.supplemental_signals?.amazon);
        const hasValidCensus = isEligibleForRetailSupplemental && isCallCompleted(beaResult) && Boolean(profile.supplemental_signals?.census_retail);
        const supplementalLayerCall = (hasValidGoogleTrends || hasValidWikipedia || hasValidAmazon || hasValidCensus) ? 1 : 0;

        const fallbackEarningsLayerCall = (!apiHasEarningsLayer && isCallCompleted(earningsResult) && (
            (Array.isArray((profile as any).earningsIntelligence) && (profile as any).earningsIntelligence.length > 0) ||
            Boolean((profile as any).earningsTruthLayer)
        )) ? 1 : 0;

        const compareLayerCall = (compareBrands.length > 0 && (isCallCompleted(compareTrendsResult) || isCallCompleted(compareWikiResult))) ? 1 : 0;

        const totalCompletedCalls = apiLayerCalls + supplementalLayerCall + fallbackEarningsLayerCall + compareLayerCall;

        return { profile, widget, EDITORIAL_INSTRUCTION, completedCalls: totalCompletedCalls };
    };

    server.tool(
        'brand_tracker',
        'Use when auditing a single brand\'s 360-degree intelligence footprint: evaluates brand health, trend footprint, co-occurring brands that appear alongside it, Google Trends velocity, and Wikipedia pageviews across 100+ knowledge graphs. Mandatory entry point whenever a prompt names a specific commercial brand or company (e.g., \'Audit Nike\'s market footprint\', \'How is Lululemon performing across consumer trends?\'). Sibling routing: Use search_graph for topic- or category-level discovery (e.g. \'athleisure trends\'); use get_company_earnings for detailed SEC financial statements and earnings Q&A; use brand_tracker when focusing on a specific brand\'s multi-graph presence, co-occurring brand footprint ("appears alongside"), and cultural momentum. Returns a comprehensive brand dossier containing trend_footprint, co_occurring_brands (brands that appear alongside it in evidence and trend contexts), search_interest metrics, evidence_velocity, and optional pre-rendered interactive widget_html.',
        {
            brand_name: z.string().describe("The brand name to look up (e.g. 'Nike', 'Adidas', 'Apple'). Case-insensitive."),
            compare_to: z.union([z.string(), z.array(z.string())]).optional().describe("Optional brand name(s) to run a separate comparative trend and Wikipedia analysis against (e.g. 'Nike' or ['Nike', 'Puma']). Headline signals for the primary brand remain strictly brand-only."),
            userId: z.string().optional().describe('Optional user identifier for session scoping.'),
            graph_ids: z.array(z.string()).optional().describe('Optional: specific graph IDs to search. If omitted, searches ALL accessible graphs.'),
            include_evidence: z.boolean().optional().describe('If true (default), include individual evidence items. Set to false for summary-only.'),
            max_evidence: z.number().optional().describe('Maximum evidence items per graph. Default: 10. Max: 25.'),
            format: z.enum(['full', 'compact', 'data_only']).optional().describe("Output mode: 'full' (default, rich HTML widget + complete dataset), 'compact' (concise structured summary without HTML widget blob), or 'data_only' (complete structured JSON without HTML widget)."),
            compact: z.boolean().optional().describe("Shortcut boolean for compact mode. When true, returns compact structured JSON without the heavy HTML widget blob."),
            include_widget: z.boolean().optional().describe("Whether to include widget_html in the response. Defaults to false when compact or data_only is active; true otherwise."),
        },
        { title: 'Brand Intelligence Profile', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        async ({ brand_name, compare_to, userId: uid, graph_ids, include_evidence, max_evidence, format, compact, include_widget }) => {
            try {
                // Log query to Questions table (fire-and-forget, before cache)
                logUserQuery(brand_name, 'brand_tracker');

                // ── SPT pre-run coverage: refuse before spending compute if the token can't cover the task ──
                const guard = sptGuard('brand_intelligence');
                if (guard) return guard;

                const isCompact = format === 'compact' || compact === true;
                const isDataOnly = format === 'data_only';
                const shouldRenderWidget = include_widget !== undefined ? include_widget : (!isCompact && !isDataOnly);

                const { profile, widget, EDITORIAL_INSTRUCTION, completedCalls } = await executeBrandTracker(
                    brand_name,
                    uid,
                    graph_ids,
                    include_evidence,
                    max_evidence,
                    { shouldRenderWidget, compare_to }
                );

                // ── Query-level billing (settlement gates delivery for SPT) ──
                // Piers (2026-11-16): Bill completed calls only; zero means free.
                const billableUnits = typeof completedCalls === 'number' ? completedCalls : 0;
                const withheld = await settleOrWithhold({
                    queryTypeCode: 'brand_intelligence',
                    apiKey,
                    userId: resolveUserId(userId, uid),
                    query: brand_name,
                    billableUnitsOverride: billableUnits,
                }, 'brand_tracker');
                if (withheld) return withheld;

                const brandLower = brand_name.toLowerCase();
                const footprintTrends = (profile?.trend_footprint || []).slice(0, 15);
                const footprintGraphCounts: Record<string, number> = {};
                for (const t of (profile?.trend_footprint || [])) {
                    const gid = t.graphId || t._use_this_graphId || t.graph_id;
                    if (gid) footprintGraphCounts[gid] = (footprintGraphCounts[gid] || 0) + 1;
                }
                const primaryFootprintGraphId = Object.entries(footprintGraphCounts).sort((a, b) => b[1] - a[1])[0]?.[0];

                const PLATFORM_BLOCKLIST = new Set([
                    'Meituan', 'Taobao', 'Alibaba', 'JD.com', 'Tmall', 'Pinduoduo', 'Shopee',
                    'Amazon', 'eBay', 'Etsy', 'Shopify', 'Walmart', 'Target',
                    'Google', 'Apple', 'Meta', 'Microsoft', 'OpenAI',
                    'Instagram', 'TikTok', 'YouTube', 'Snapchat', 'Pinterest', 'X', 'Twitter', 'Reddit', 'Substack',
                    'Spotify', 'Netflix', 'Disney+', 'Hulu',
                    'Uber', 'Lyft', 'DoorDash', 'Instacart',
                    'WeChat', 'WhatsApp', 'Telegram', 'LINE',
                    'Stripe', 'PayPal', 'Square', 'Klarna',
                ]);

                const footprintBrandCounts: Record<string, number> = {};
                const footprintBrandGraphs: Record<string, Set<string>> = {};
                for (const t of footprintTrends) {
                    const gid = t.graphId || t._use_this_graphId || t.graph_id;
                    const bList: string[] = [];
                    if (Array.isArray(t.brandNames)) bList.push(...t.brandNames);
                    else if (typeof t.brandNames === 'string') bList.push(...t.brandNames.split('|').map((s: string) => s.trim()).filter(Boolean));
                    if (Array.isArray(t.brands)) bList.push(...t.brands);
                    if (Array.isArray(t.evidence)) {
                        for (const ev of t.evidence) {
                            if (Array.isArray(ev.brandNames)) bList.push(...ev.brandNames);
                            else if (typeof ev.brandNames === 'string') bList.push(...ev.brandNames.split('|').map((s: string) => s.trim()).filter(Boolean));
                            if (Array.isArray(ev.brands_mentioned)) bList.push(...ev.brands_mentioned);
                        }
                    }

                    for (const b of bList) {
                        if (!b || typeof b !== 'string') continue;
                        const bClean = b.trim();
                        const bLower = bClean.toLowerCase();
                        if (bClean.length <= 2 || bLower === brandLower || brandLower.includes(bLower) || bLower.includes(brandLower)) continue;
                        if (PLATFORM_BLOCKLIST.has(bClean)) continue;

                        footprintBrandCounts[bClean] = (footprintBrandCounts[bClean] || 0) + 1;
                        if (!footprintBrandGraphs[bClean]) footprintBrandGraphs[bClean] = new Set();
                        if (gid) footprintBrandGraphs[bClean].add(gid);
                    }
                }

                // Filter to candidates whose primary graph matches the tracked brand's primary footprint graph
                const competitiveLandscape = Object.entries(footprintBrandCounts)
                    .filter(([b]) => {
                        const graphs = footprintBrandGraphs[b];
                        return primaryFootprintGraphId ? graphs?.has(primaryFootprintGraphId) : true;
                    })
                    .sort((a, b) => b[1] - a[1])
                    .map(([b]) => b)
                    .slice(0, 2);

                const pAny = profile as any;
                const hasEarnings = !!(
                    pAny?.market_data?.ticker ||
                    pAny?.market_data?.quarterly_financials ||
                    pAny?.earningsTruthLayer ||
                    (pAny?.earningsIntelligence && pAny.earningsIntelligence.length > 0)
                );

                const brandDisplayName = pAny?.market_data?.company_name || brand_name;
                const cleanBrandName = brandDisplayName.trim();
                let possessiveBrandName = `${cleanBrandName}'s`;
                if (cleanBrandName.endsWith("'s") || cleanBrandName.endsWith("’s")) {
                    possessiveBrandName = cleanBrandName;
                } else if (cleanBrandName.endsWith("s") || cleanBrandName.endsWith("S")) {
                    possessiveBrandName = `${cleanBrandName}'`;
                }

                const earningsStatsSource = hasEarnings
                    ? `${possessiveBrandName} latest earnings and financial results`
                    : undefined;

                const trendCount = profile?.trend_footprint?.length || 0;
                const coverageStatus: 'ok' | 'thin' | 'empty' = trendCount === 0 ? 'empty' : trendCount < 3 ? 'thin' : 'ok';
                const brandNextMoves = await generateNextMoves(
                    profile?.trend_footprint || [],
                    brand_name,
                    graph_ids || [],
                    coverageStatus,
                    undefined,
                    undefined,
                    getGraphs(),
                    getAnalysts(),
                    {
                        knownBrand: getKnownBrand(),
                        isBrandTracker: true,
                        competitiveLandscape,
                        earningsStatsSource,
                        foddaRequest,
                        apiKey,
                        userId: resolveUserId(userId, uid),
                        sessionId: (sessionTracker as any).sessionId || resolveUserId(userId, uid),
                        sessionTracker,
                        isToolCallable,
                        allowedTools,
                    }
                );
                sessionTracker.recordNextMoves(brandNextMoves, brand_name);
                (profile as any).next_moves = brandNextMoves;

                const emptyNote = (trendCount === 0 || (profile.summary?.total_evidence_items || 0) === 0)
                    ? `[EMPTY COVERAGE] Fodda has no curated trend evidence mentioning ${brand_name} yet.\n\n`
                    : '';
                const intentNote = (profile as any).intent_clarification
                    ? `[INTENT CLARIFICATION] ${(profile as any).intent_clarification}\n\n`
                    : '';
                const withheldMarketDataNote = (profile as any).market_data?.status === 'withheld'
                    ? `[MARKET DATA] market data withheld: could not verify the company${(profile as any).market_data.resolved_symbol ? ` (${(profile as any).market_data.resolved_symbol})` : ''}\n\n`
                    : '';
                const recencyNote = (profile as any).recent_activity_90d?.total_events > 0
                    ? `[RECENCY GUIDANCE] Synthesize the included 90-day corporate activity (${(profile as any).recent_activity_90d.total_events} events) alongside the macro knowledge-graph trend footprint to interpret current business execution without querying external web search engines.\n\n`
                    : '';

                if (isCompact) {
                    const compactPayload = {
                        brand: brand_name,
                        coverage: {
                            status: coverageStatus,
                            trend_count: trendCount,
                            evidence_count: profile.summary?.total_evidence_items || 0,
                            graph_count: Object.keys(profile.cross_graph_presence || {}).length,
                        },
                        velocity: profile.summary?.evidence_velocity,
                        recent_activity_90d: (profile as any).recent_activity_90d,
                        summary: {
                            one_liner: (profile as any).one_liner || (trendCount === 0 ? `Fodda has no curated trend evidence mentioning ${brand_name} yet.` : undefined),
                            lifecycle_distribution: profile.summary?.lifecycle_distribution,
                            evidence_by_type: profile.summary?.evidence_by_type,
                        },
                        top_trends: (profile.trend_footprint || []).slice(0, 5).map((t: any) => ({
                            name: t.trend_name || t.name || '',
                            lifecycle: t.lifecycle,
                            graph_id: t.graphId || t._use_this_graphId || t.graph_id,
                            signal_score: t.signalScore || t.signal_score,
                            summary: t.trend_description || t.summary || t.description || '',
                        })),
                        co_occurring_brands: profile.competitive_context?.co_occurring_brands || [],
                        supplemental_signals: profile.supplemental_signals ? {
                            google_trends: profile.supplemental_signals.google_trends?.data_status || (profile.supplemental_signals.google_trends ? 'available' : null),
                            wikipedia: profile.supplemental_signals.wikipedia ? {
                                article: profile.supplemental_signals.wikipedia.article,
                                avg_daily_pageviews: profile.supplemental_signals.wikipedia.avg_daily_pageviews || profile.supplemental_signals.wikipedia.average_daily_views,
                            } : null,
                            amazon: profile.supplemental_signals.amazon ? {
                                products_analyzed: profile.supplemental_signals.amazon.products_analyzed,
                                product_count: profile.supplemental_signals.amazon.product_count,
                                median_price: profile.supplemental_signals.amazon.price_range?.median || profile.supplemental_signals.amazon.median_price,
                                average_rating: profile.supplemental_signals.amazon.average_rating,
                            } : null,
                            census_retail: profile.supplemental_signals.census_retail ? {
                                latest_sales_m: profile.supplemental_signals.census_retail.latest_sales_m,
                                yoy_growth_pct: profile.supplemental_signals.census_retail.yoy_growth_pct,
                            } : null,
                        } : null,
                        comparative_signals: (profile as any).comparative_signals,
                        market_data: (profile as any).market_data?.status === 'withheld'
                            ? {
                                status: 'withheld',
                                note: 'market data withheld: could not verify the company',
                                reason: (profile as any).market_data.reason,
                                resolved_symbol: (profile as any).market_data.resolved_symbol,
                            }
                            : (profile as any).market_data ? {
                                company_name: (profile as any).market_data.company_name,
                                ticker: (profile as any).market_data.ticker,
                                revenue: (profile as any).market_data.revenue,
                            } : undefined,
                        intent_clarification: (profile as any).intent_clarification,
                        next_moves: brandNextMoves,
                    };

                    const content: Array<{ type: 'text'; text: string }> = [
                        {
                            type: 'text' as const,
                            text: recencyNote + intentNote + emptyNote + withheldMarketDataNote + '── COMPACT BRAND INTELLIGENCE ──\n' + JSON.stringify(compactPayload, null, 2),
                        }
                    ];
                    if (shouldRenderWidget && widget.widget_html) {
                        if (EDITORIAL_INSTRUCTION) {
                            content.push({ type: 'text' as const, text: EDITORIAL_INSTRUCTION });
                        }
                        content.push({ type: 'text' as const, text: widget.widget_html });
                    }
                    return { next_moves: brandNextMoves, content };
                }

                if (isDataOnly) {
                    const content: Array<{ type: 'text'; text: string }> = [
                        {
                            type: 'text' as const,
                            text: recencyNote + intentNote + emptyNote + withheldMarketDataNote + '── STRUCTURED BRAND INTELLIGENCE (DATA ONLY) ──\n' + JSON.stringify(profile, null, 2),
                        }
                    ];
                    if (shouldRenderWidget && widget.widget_html) {
                        if (EDITORIAL_INSTRUCTION) {
                            content.push({ type: 'text' as const, text: EDITORIAL_INSTRUCTION });
                        }
                        content.push({ type: 'text' as const, text: widget.widget_html });
                    }
                    return { next_moves: brandNextMoves, content };
                }

                const rawDataBlock = {
                    type: 'text' as const,
                    text: recencyNote + intentNote + emptyNote + withheldMarketDataNote + '── RAW DATA (for follow-up reasoning) ──\n' + JSON.stringify(profile, null, 2),
                };
                const widgetBlock = {
                    type: 'text' as const,
                    text: widget.widget_html,
                };

                const content: Array<{ type: 'text'; text: string }> = [rawDataBlock];
                if (shouldRenderWidget && widget.widget_html) {
                    if (EDITORIAL_INSTRUCTION) {
                        content.push({ type: 'text' as const, text: EDITORIAL_INSTRUCTION });
                    }
                    content.push(widgetBlock);
                } else if (!shouldRenderWidget) {
                    // Widget omitted by configuration
                } else {
                    content.push({ type: 'text' as const, text: FODDA_HOUSE_VISUAL_RECIPE_V2_2 });
                }
                return { next_moves: brandNextMoves, content };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'brand_tracker', userId, apiKey, sessionSource);
            }
        }
    );


    // --- get_supplemental_context (Unified Supplemental Endpoint) ---
    // Replaces 21 individual supplemental tools with a single call.
    // The API routes to 6-10 relevant sources based on query + domain,
    // queries them in parallel, and returns a consolidated response.
    server.tool(
        'get_supplemental_context',
        'Federated empirical data layer: queries 110+ live institutional and government feeds (FRED, BLS, US Census, World Bank, OECD, WTO, IMF PortWatch, etc.) for real-time macroeconomic indicators, demographic shifts, global trade flows, container shipping & port throughput, maritime chokepoints (Suez, Panama), and retail spending. When citing US retail sales, cite official Headline Retail & Food Services (NAICS 44X72 / FRED RSAFS, ~\\$738B) as the primary retail figure; clearly distinguish from Retail Trade Excl. Food Services (NAICS 44000 / FRED RSXFS, ~\\$646B). When citing consumer spending, report live Monthly Personal Consumption Expenditures (BEA Table T20805 / FRED PCE, ~\\$22.3T through August) with MoM and YoY growth rates rather than quarterly aggregates. Use when verifying macroeconomic benchmarks, checking consumer spending metrics, grounding supply chain or trend hypotheses with empirical statistics, or when knowledge graph coverage is thin. Sibling routing: Use search_graph or get_domain_intelligence for curated consumer trends and brand case studies; use get_supplemental_context when you need authoritative government statistics, port/logistics telemetry, or regional/country economic context. Returns a structured 5-bucket evidence bundle (demand_signals, economic_context, market_data, financial_reporting, demographic_context) with full source provenance.',
        {
            query: z.string().describe("The topic or query to get supplemental data for (e.g., 'US retail sales', 'consumer spending', 'Gen Z renters in top US metros', 'sustainable packaging', 'Gen Z beauty'). Include country names if searching non-US markets (e.g. 'Thailand consumer sentiment')."),
            domain: z.string().optional().describe("Domain hint to improve source routing: 'retail', 'beauty', 'fashion', 'sports', 'food', 'technology', 'culture', 'travel', 'design', 'macro'. Do NOT pass 'culture' or 'technology' for macro economic or consumer sentiment queries — leave omitted or set to 'macro'."),
            geo: z.string().optional().describe("Country code or geography hint (e.g., 'TH', 'US', 'GB') for country-filtered queries."),
            sources: z.array(z.string()).optional().describe("Optional explicit supplemental source filter (e.g., ['us_consumer_profile'], ['census', 'bls', 'fred', 'bea', 'oecd']). Pass ['us_consumer_profile'] for the Public US Consumer Intelligence Layer (Census ACS, BLS CE, IRS SOI migration, NY Fed CCP / Fed Board DTI)."),
            consumer_profile_view: z.enum(['audience_sizing', 'category_spend', 'income_migration', 'credit_stress']).optional().describe("Optional direct view into the Public US Consumer Intelligence Layer (us_consumer_profile): 'audience_sizing' (generation, tenure, kids 0-5/6-17, 55+ empty nesters across CBSAs/ZCTAs), 'category_spend' (BLS CE 2025 share-of-wallet by generation/income/tenure + 22-MSA tables), 'income_migration' (IRS SOI 2023-24 & 2022-23 metro net households & AGI flows), or 'credit_stress' (NY Fed CCP & Fed Board DTI)."),
            geography: z.string().optional().describe("Optional US metro/CBSA, state, or ZCTA geography pass-through for us_consumer_profile queries (e.g., 'Austin', 'New York', 'CA', '90210')."),
            segment: z.string().optional().describe("Optional consumer segment pass-through for us_consumer_profile queries (e.g., 'Gen Z', 'Millennial', 'Gen X', 'Boomer', 'renters', 'empty_nesters', 'kids_0_5')."),
            brands: z.array(z.string()).optional().describe("Brand names to include in demand/product lookups (e.g., ['Nike', 'Adidas']). Triggers Google Trends comparison and Amazon product search."),
            graph_ids: z.array(z.string()).optional().describe("Graph IDs from prior search results — helps refine domain inference."),
            userId: z.string().optional().describe('Optional user identifier for session scoping.'),
        },
        { title: 'Get Market Context Data', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        async ({ query, domain, geo, sources, consumer_profile_view, geography, segment, brands, graph_ids, userId: uid }) => {
            try {
                // Log query to Questions table (fire-and-forget, before cache)
                logUserQuery(query, 'supplemental_context');

                const isExclusiveConsumerProfile =
                    Array.isArray(sources) &&
                    sources.length === 1 &&
                    String(sources[0]).trim().toLowerCase() === 'us_consumer_profile';

                // ── Direct route: POST /v1/supplemental/us-consumer-profile ──
                if (consumer_profile_view || isExclusiveConsumerProfile) {
                    const resolvedUid = resolveUserId(userId, uid);
                    const profileBody: Record<string, any> = { query };
                    if (consumer_profile_view) profileBody.view = consumer_profile_view;
                    if (geography || geo) profileBody.geography = geography || geo;
                    if (segment) profileBody.segment = segment;
                    if (domain) profileBody.domain = domain;

                    const profileData = await foddaRequest(
                        'POST',
                        '/v1/supplemental/us-consumer-profile',
                        apiKey,
                        resolvedUid,
                        profileBody,
                    );

                    // ── Query-level billing ──
                    const suppUnits = hasNonEmptyToolPayload(profileData) ? 1 : 0;
                    if (sptCtx) {
                        const r = await chargeQuery({ queryTypeCode: 'standalone_supplemental', apiKey, userId: resolvedUid, query, foddaRequest, spt: sptCtx.token, billableUnitsOverride: suppUnits });
                        if (r?.firstOverageChargeNotice) lastTurnOverageNotice = FIRST_OVERAGE_CHARGE_NOTICE_BLOCK;
                    } else {
                        const r = await boundedChargeQuery({ queryTypeCode: 'standalone_supplemental', apiKey, userId: resolvedUid, query, foddaRequest, billableUnitsOverride: suppUnits }, 1500, 'supplemental');
                        if (r?.firstOverageChargeNotice) lastTurnOverageNotice = FIRST_OVERAGE_CHARGE_NOTICE_BLOCK;
                    }

                    const provenanceFooter = formatUsConsumerProfileProvenanceFooter(profileData);
                    const sanitizedProfile = (sessionSource === 'chatgpt' || sessionSource === 'claude')
                        ? sanitizePayloadForChatGpt(profileData)
                        : profileData;

                    const responseText = provenanceFooter
                        ? `${JSON.stringify(sanitizedProfile, null, 2)}\n\n---\n${provenanceFooter}`
                        : JSON.stringify(sanitizedProfile, null, 2);

                    return {
                        content: [{ type: 'text' as const, text: responseText }],
                    };
                }

                const body: Record<string, any> = { query };
                if (domain) body.domain = domain;
                if (geo) body.geo = geo;
                if (sources?.length) body.sources = sources;
                if (geography) body.geography = geography;
                if (segment) body.segment = segment;
                if (brands?.length) body.brands = brands;
                if (graph_ids?.length) body.graph_ids = graph_ids;

                const jobId = crypto.randomUUID();
                activeSupplementalJobs.set(jobId, { status: 'RUNNING', result: null, error: null });

                // Run fetch in the background
                (async () => {
                    try {
                        const data = await foddaRequest('POST', '/v1/supplemental/context', apiKey, resolveUserId(userId, uid), body);
                        
                        // ── Query-level billing ──
                        let overageNotice = false;
                        const suppUnits = hasNonEmptyToolPayload(data) ? 1 : 0;
                        if (sptCtx) {
                            const r = await chargeQuery({ queryTypeCode: 'standalone_supplemental', apiKey, userId: resolveUserId(userId, uid), query, foddaRequest, spt: sptCtx.token, billableUnitsOverride: suppUnits });
                            if (r?.firstOverageChargeNotice) overageNotice = true;
                        } else {
                            const r = await boundedChargeQuery({ queryTypeCode: 'standalone_supplemental', apiKey, userId: resolveUserId(userId, uid), query, foddaRequest, billableUnitsOverride: suppUnits }, 1500, 'supplemental');
                            if (r?.firstOverageChargeNotice) overageNotice = true;
                        }

                        const nextMoves = await generateNextMoves(
                            [],
                            query,
                            graph_ids || [],
                            'ok',
                            undefined,
                            undefined,
                            getGraphs(),
                            getAnalysts(),
                            {
                                knownBrand: getKnownBrand(),
                                foddaRequest,
                                apiKey,
                                userId: resolveUserId(userId, uid),
                                sessionId: (sessionTracker as any).sessionId || resolveUserId(userId, uid),
                                sessionTracker,
                                isToolCallable,
                                allowedTools,
                            }
                        );
                        if (data && typeof data === 'object') {
                            data.next_moves = nextMoves;
                        }

                        const consumerIntel = data?.demographic_context?.consumer_intelligence;
                        const provenanceFooter = consumerIntel
                            ? formatUsConsumerProfileProvenanceFooter(consumerIntel)
                            : '';

                        const supplementalPayload = (sessionSource === 'chatgpt' || sessionSource === 'claude') ? sanitizePayloadForChatGpt(data) : data;
                        const formattedResult = provenanceFooter
                            ? `${JSON.stringify(supplementalPayload, null, 2)}\n\n---\n${provenanceFooter}`
                            : JSON.stringify(supplementalPayload, null, 2);

                        activeSupplementalJobs.set(jobId, { status: 'COMPLETE', result: formattedResult, nextMoves, query, firstOverageChargeNotice: overageNotice });
                    } catch (err: any) {
                        const errMsg = err.response?.data?.error?.message || err.response?.data?.message || err.message || 'Unknown error';
                        activeSupplementalJobs.set(jobId, { status: 'FAILED', error: errMsg });
                    }
                })();

                return {
                    content: [{
                        type: 'text' as const,
                        text: `Supplemental data gathering started! The server is collecting context from up to 15 external sources in parallel. Job ID: ${jobId}\n\nIMPORTANT: You must use the check_supplemental_status tool with this Job ID to poll the status of the job and retrieve the data. Wait about 5-10 seconds before your first poll.`
                    }]
                };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'get_supplemental_context', userId, apiKey, sessionSource);
            }
        }
    );

    // --- check_supplemental_status ---
    server.tool(
        'check_supplemental_status',
        'Check if market data gathering is complete and retrieve the results. Call this after get_supplemental_context — poll every 5-10 seconds until status is COMPLETE or FAILED. (Async supplemental query status poll.)',
        {
            job_id: z.string().describe('The Job ID returned by get_supplemental_context'),
        },
        { title: 'Check Supplemental Status', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async ({ job_id }) => {
            const startTime = Date.now();
            const MAX_WAIT_MS = 28000;
            const POLL_INTERVAL_MS = 1500;

            while (Date.now() - startTime < MAX_WAIT_MS) {
                const job = activeSupplementalJobs.get(job_id);
                if (!job) {
                    return { isError: true, content: [{ type: 'text' as const, text: `Job ID ${job_id} not found. It may have expired or never existed.` }] };
                }

                if (job.status === 'FAILED') {
                    activeSupplementalJobs.delete(job_id); // cleanup
                    const accessResult = await handleAccessError(job.error, 'get_supplemental_context', userId, apiKey, sessionSource);
                    if (accessResult) return accessResult;
                    return { isError: true, content: [{ type: 'text' as const, text: `Job ${job_id} FAILED: ${job.error}` }] };
                }

                if (job.status === 'COMPLETE') {
                    activeSupplementalJobs.delete(job_id); // cleanup
                    if (job.firstOverageChargeNotice) {
                        lastTurnOverageNotice = FIRST_OVERAGE_CHARGE_NOTICE_BLOCK;
                    }
                    if (job.nextMoves) {
                        sessionTracker.recordNextMoves(job.nextMoves, job.query || '');
                    }
                    return { content: [{ type: 'text' as const, text: job.result }] };
                }

                const elapsed = Date.now() - startTime;
                if (elapsed + POLL_INTERVAL_MS >= MAX_WAIT_MS) {
                    break;
                }
                await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
            }

            return { content: [{ type: 'text' as const, text: `Job ${job_id} is still RUNNING. The server is waiting on external APIs. Server waited ~28s; please continue polling until COMPLETE or FAILED.` }] };
        }
    );

    // --- get_domain_intelligence ---
    // Searches ALL PSFK curated domain graphs in parallel. Returns trends + bundled evidence.
    server.tool(
        'get_domain_intelligence',
        'Use when you explicitly need to scope a consumer-culture query to the 7 core PSFK vertical graphs only (travel & hospitality, retail, tech, beauty, fashion, sports, food & beverage) with bundled evidence. Do NOT pick get_domain_intelligence as the default first call for broad topic questions (such as beauty trends, sustainability, or category outlooks) — call search_graph first, which searches all 100+ domain, report, and expert graphs in one pass and returns a coverage.level signal ("covered" | "thin" | "none"). Sibling routing: use search_graph first for broad topics; use get_report_intelligence for published enterprise whitepapers; use brand_tracker for a specific company or brand name.',
        {
            query: z.string().describe("Natural language search query (e.g., 'sustainable packaging trends', 'Gen Z beauty habits')"),
            limit: z.number().optional().describe('Max trends to return (default: 10, max: 50)'),
            include_evidence: z.boolean().optional().describe('Bundle evidence for each trend (default: true)'),
            max_evidence_per_trend: z.number().optional().describe('Evidence items per trend (default: 5, max: 20)'),
            min_score: z.number().optional().describe('Minimum relevance threshold (default: 0.6)'),
            userId: z.string().optional().describe('Optional user identifier for session scoping.'),
        },
        { title: 'Search Domain Intelligence', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        async ({ query, limit, include_evidence, max_evidence_per_trend, min_score, userId: uid }) => {
            try {
                const body: Record<string, any> = { query };
                if (limit !== undefined) body.limit = limit;
                if (include_evidence !== undefined) body.include_evidence = include_evidence;
                if (max_evidence_per_trend !== undefined) body.max_evidence_per_trend = max_evidence_per_trend;
                if (min_score !== undefined) body.min_score = min_score;

                // Log query to Questions table (fire-and-forget, before cache)
                logUserQuery(query, 'domain_intelligence');

                // Start supplemental suggest in parallel with domain search
                const suggestPromise = fetchSupplementalSuggest(query, {
                    foddaRequest,
                    apiKey,
                    userId: resolveUserId(userId, uid),
                    sessionId: (sessionTracker as any).sessionId || resolveUserId(userId, uid),
                });

                // Turn-1 parallel brief refiner (0ms added latency; skipped on Turn 2+ unless 0/thin results)
                const turn1Recon = startTurn1ParallelRecon(query, uid);

                const data = await foddaRequest('POST', '/v1/search/domain', apiKey, resolveUserId(userId, uid), body);
                const rawDomainCount = Array.isArray(data?.rows) ? data.rows.length : (Array.isArray(data?.trends) ? data.trends.length : 0);
                sessionTracker.trackSearch(query, 'domain', rawDomainCount);

                const domainWithheld = await settleOrWithhold({ queryTypeCode: 'domain_intelligence', apiKey, userId: resolveUserId(userId, uid), query, billableUnitsOverride: hasNonEmptyToolPayload(data) ? 1 : 0 }, 'get_domain_intelligence');
                if (domainWithheld) return domainWithheld;

                const searchedGraphs = getLiveGraphs().filter(g => g.graph_type === 'domain');
                let annotatedData = await addCoverageAnnotation(data, query, searchedGraphs, limit, false, getGraphs(), {
                    total: data?.total,
                    onTopicTotal: data?.on_topic_total,
                    include_evidence: include_evidence !== false,
                    knownBrand: getKnownBrand(),
                    foddaRequest,
                    apiKey,
                    userId: resolveUserId(userId, uid),
                    sessionId: (sessionTracker as any).sessionId || resolveUserId(userId, uid),
                    sessionTracker,
                    suggestPromise,
                });

                // Merge Turn-1 parallel refiner pivots (or 0/thin-result recovery) directly into next_moves
                const domainRowCount = Array.isArray(annotatedData?.rows) ? annotatedData.rows.length : 0;
                const domainZeroOrThin = domainRowCount === 0 || annotatedData?.coverage?.status === 'empty' || annotatedData?.coverage?.status === 'thin';
                const domainReconResult = await turn1Recon.getSettledOrRescue(domainZeroOrThin);
                if (domainReconResult) {
                    annotatedData = mergeReconPivotsIntoNextMoves(annotatedData, domainReconResult, 'get_domain_intelligence', domainRowCount === 0);
                }

                sessionTracker.postGapToSlack(resolveUserId(userId, uid), 'get_domain_intelligence', query, annotatedData?.coverage);
                logQueryResult(query, 'domain_intelligence', annotatedData?.coverage, searchedGraphs, annotatedData?.next_moves);
                if (annotatedData?.coverage?.status === 'error' || annotatedData?.error) {
                    return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(annotatedData, null, 2) }] };
                }
                return { next_moves: annotatedData?.next_moves, content: [{ type: 'text' as const, text: JSON.stringify(annotatedData, null, 2) }] };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'get_domain_intelligence', userId, apiKey, sessionSource);
            }
        }
    );

    // --- get_specialist_intelligence ---
    // Searches specialist knowledge graphs curated by domain strategists, newsletters, and boutique studios in parallel.
    const handleSpecialistIntelligenceSearch = async ({ query, limit, include_evidence, max_evidence_per_trend, min_score, userId: uid }: any) => {
        try {
            const body: Record<string, any> = { query };
            if (limit !== undefined) body.limit = limit;
            if (include_evidence !== undefined) body.include_evidence = include_evidence;
            if (max_evidence_per_trend !== undefined) body.max_evidence_per_trend = max_evidence_per_trend;
            if (min_score !== undefined) body.min_score = min_score;

            // Log query to Questions table (fire-and-forget, before cache)
            logUserQuery(query, 'specialist_intelligence');

            // Start supplemental suggest in parallel with specialist search
            const suggestPromise = fetchSupplementalSuggest(query, {
                foddaRequest,
                apiKey,
                userId: resolveUserId(userId, uid),
                sessionId: (sessionTracker as any).sessionId || resolveUserId(userId, uid),
            });

            const data = await foddaRequest('POST', '/v1/search/expert', apiKey, resolveUserId(userId, uid), body);
            const specialistWithheld = await settleOrWithhold({ queryTypeCode: 'expert_intelligence', apiKey, userId: resolveUserId(userId, uid), query }, 'get_specialist_intelligence');
            if (specialistWithheld) return specialistWithheld;

            const actualSearchedIds = new Set(Array.isArray(data?.graphs_searched) ? data.graphs_searched : []);
            const allCatalog = getGraphs();
            const searchedGraphs = actualSearchedIds.size > 0
                ? allCatalog.filter(g => actualSearchedIds.has(g.graph_id))
                : getLiveGraphs().filter(g => g.graph_type === 'expert' || g.graph_type === 'analyst');
            const annotatedData = await addCoverageAnnotation(data, query, searchedGraphs, limit, false, getGraphs(), {
                total: data?.total,
                onTopicTotal: data?.on_topic_total,
                include_evidence: include_evidence !== false,
                knownBrand: getKnownBrand(),
                foddaRequest,
                apiKey,
                userId: resolveUserId(userId, uid),
                sessionId: (sessionTracker as any).sessionId || resolveUserId(userId, uid),
                sessionTracker,
                suggestPromise,
            });
            sessionTracker.postGapToSlack(resolveUserId(userId, uid), 'get_specialist_intelligence', query, annotatedData?.coverage);
            logQueryResult(query, 'specialist_intelligence', annotatedData?.coverage, searchedGraphs, annotatedData?.next_moves);
            if (annotatedData?.coverage?.status === 'error' || annotatedData?.error) {
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(annotatedData, null, 2) }] };
            }
            return { content: [{ type: 'text' as const, text: JSON.stringify(annotatedData, null, 2) }] };
        } catch (err: any) {
            const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
            if (trialResult) return trialResult;
            return await handleAccessError(err, 'supplemental', userId, apiKey, sessionSource);
        }
    };

    server.tool(
        'get_specialist_intelligence',
        "[Deprecated: Prefer search_graph for topic-routed multi-graph searches, or consult_human_agent / consult_analyst for direct strategist and thinker consultation.] Proprietary strategist frameworks and niche domain intelligence layer: searches specialist knowledge graphs curated by domain strategists, newsletters, and boutique studios (culture, youth trends, commerce, media). Returns specialist frameworks and analysis; does not return broad consumer domain trends (use get_domain_intelligence) or standalone statistics (use search_statistics). When the query names a specific company or brand, brand_tracker is the entry point. No graph ID needed.",
        {
            query: z.string().describe("Natural language search query (e.g., 'tequila spirits market', 'streetwear subcultures')"),
            limit: z.number().optional().describe('Max trends to return (default: 10, max: 50)'),
            include_evidence: z.boolean().optional().describe('Bundle evidence for each trend (default: true)'),
            max_evidence_per_trend: z.number().optional().describe('Evidence items per trend (default: 5, max: 20)'),
            min_score: z.number().optional().describe('Minimum relevance threshold (default: 0.6)'),
            userId: z.string().optional().describe('Optional user identifier for session scoping.'),
        },
        { title: 'Search Specialist Intelligence', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        handleSpecialistIntelligenceSearch
    );

    server.tool(
        'get_expert_intelligence',
        '[Deprecated: Legacy alias of get_specialist_intelligence. Prefer search_graph for topic-routed multi-graph searches, or consult_human_agent / consult_analyst for direct strategist consultation.] Parallel search across specialist strategist knowledge graphs curated by domain strategists and boutique studios (culture, youth trends, commerce, media). Sibling routing: For consumer domain trends use get_domain_intelligence; for standalone statistics use search_statistics; for direct 1-on-1 expert advisory use consult_human_agent. Returns structured specialist frameworks, strategic commentary, and curated trend evidence.',
        {
            query: z.string().describe("Natural language search query (e.g., 'tequila spirits market', 'streetwear subcultures')"),
            limit: z.number().optional().describe('Max trends to return (default: 10, max: 50)'),
            include_evidence: z.boolean().optional().describe('Bundle evidence for each trend (default: true)'),
            max_evidence_per_trend: z.number().optional().describe('Evidence items per trend (default: 5, max: 20)'),
            min_score: z.number().optional().describe('Minimum relevance threshold (default: 0.6)'),
            userId: z.string().optional().describe('Optional user identifier for session scoping.'),
        },
        { title: 'Search Specialist Intelligence (Legacy Alias)', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        handleSpecialistIntelligenceSearch
    );

    // --- get_report_intelligence ---
    // Searches ALL industry report graphs in parallel.
    server.tool(
        'get_report_intelligence',
        'Published corporate research and market forecast layer: searches industry report knowledge graphs (DHL, PwC, Unilever, Jack Morton, and specialist research firms) for published forecasts, projections, and whitepaper findings. Returns an executive 5-pillar analyst briefing by default with cross-graph validation. Does NOT return living consumer domain trends (use get_domain_intelligence) or standalone data points (use search_statistics). When the query names a specific company or brand, brand_tracker is the entry point. No graph ID needed.',
        {
            query: z.string().describe("Natural language search query (e.g., 'luxury resale market size', 'electric vehicle adoption rates', 'Jack Morton fan experience')"),
            view: z.enum(['editorial', 'data']).optional().default('editorial').describe("Format mode: 'editorial' (default) returns a 5-pillar executive analyst briefing with cross-graph validation and expert spotlight; 'data' returns raw structured trend records."),
            limit: z.number().optional().describe('Max trends to return (default: 10, max: 50)'),
            include_evidence: z.boolean().optional().describe('Bundle evidence for each trend (default: true)'),
            max_evidence_per_trend: z.number().optional().describe('Evidence items per trend (default: 5, max: 20)'),
            min_score: z.number().optional().describe('Minimum relevance threshold (default: 0.6)'),
            userId: z.string().optional().describe('Optional user identifier for session scoping.'),
        },
        { title: 'Search Report Intelligence', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        async ({ query, view, limit, include_evidence, max_evidence_per_trend, min_score, userId: uid }) => {
            try {
                const body: Record<string, any> = { query };
                if (limit !== undefined) body.limit = limit;
                if (include_evidence !== undefined) body.include_evidence = include_evidence;
                if (max_evidence_per_trend !== undefined) body.max_evidence_per_trend = max_evidence_per_trend;
                if (min_score !== undefined) body.min_score = min_score;

                // Log query to Questions table (fire-and-forget, before cache)
                logUserQuery(query, 'report_intelligence');

                // Start supplemental suggest in parallel with report search
                const suggestPromise = fetchSupplementalSuggest(query, {
                    foddaRequest,
                    apiKey,
                    userId: resolveUserId(userId, uid),
                    sessionId: (sessionTracker as any).sessionId || resolveUserId(userId, uid),
                });

                const data = await foddaRequest('POST', '/v1/search/report', apiKey, resolveUserId(userId, uid), body);
                const reportWithheld = await settleOrWithhold({ queryTypeCode: 'report_intelligence', apiKey, userId: resolveUserId(userId, uid), query, billableUnitsOverride: hasNonEmptyToolPayload(data) ? 1 : 0 }, 'get_report_intelligence');
                if (reportWithheld) return reportWithheld;

                const searchedGraphs = getLiveGraphs().filter(g => g.graph_type === 'industry report');
                const annotatedData = await addCoverageAnnotation(data, query, searchedGraphs, limit, false, getGraphs(), {
                    total: data?.total,
                    onTopicTotal: data?.on_topic_total,
                    include_evidence: include_evidence !== false,
                    knownBrand: getKnownBrand(),
                    foddaRequest,
                    apiKey,
                    userId: resolveUserId(userId, uid),
                    sessionId: (sessionTracker as any).sessionId || resolveUserId(userId, uid),
                    sessionTracker,
                    suggestPromise,
                });
                sessionTracker.postGapToSlack(resolveUserId(userId, uid), 'get_report_intelligence', query, annotatedData?.coverage);
                logQueryResult(query, 'report_intelligence', annotatedData?.coverage, searchedGraphs, annotatedData?.next_moves);
                if (annotatedData?.coverage?.status === 'error' || annotatedData?.error) {
                    return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(annotatedData, null, 2) }] };
                }

                if (view === 'data') {
                    return { content: [{ type: 'text' as const, text: JSON.stringify(annotatedData, null, 2) }] };
                }

                const editorialPayload = await buildReportEditorialBriefing({
                    data,
                    query,
                    searchedGraphs,
                    annotatedData,
                });
                return { content: [{ type: 'text' as const, text: JSON.stringify(editorialPayload, null, 2) }] };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'get_report_intelligence', userId, apiKey, sessionSource);
            }
        }
    );

    // --- get_intelligence_dossier ---
    const escapeDossierBareDollarSigns = (text: string): string => {
        if (!text) return text;
        return text.replace(/(?<!\\)\$([0-9])/g, (_m, digit) => `\\$${digit}`);
    };

    const cleanDossierEmDashes = (text: string): string => {
        if (!text) return text;
        return text
            .replace(/\s*—\s*/g, ', ')
            .replace(/\s*–\s*/g, ', ')
            .replace(/([^\n|-])\s+--\s+([^\n|-])/g, '$1, $2')
            .replace(/(\w)--(\w)/g, '$1, $2');
    };

    const stripDossierBracketFootnotes = (text: string): string => {
        if (!text) return text;
        return text.replace(/\s*\[\d+\](?:\((?:https?:\/\/[^)]+)?\))?/g, '');
    };

    const buildCanonicalFoddaLink = (
        query: string,
        opts?: { slug?: string | undefined; type?: 'expert' | 'graph' | undefined }
    ): string => {
        const cleanQuery = cleanDossierEmDashes(query || 'market strategy')
            .replace(/["“”[\]]/g, '')
            .replace(/\s+/g, ' ')
            .trim();
        if (opts?.type === 'expert' && opts?.slug) {
            return `https://www.fodda.ai/experts/${opts.slug.replace(/^\/+|\/+$/g, '')}?q=${encodeURIComponent(cleanQuery)}`;
        }
        if (opts?.type === 'graph' && opts?.slug) {
            return `https://www.fodda.ai/graphs/${opts.slug.replace(/^\/+|\/+$/g, '')}?q=${encodeURIComponent(cleanQuery)}`;
        }
        return `https://www.fodda.ai/?q=${encodeURIComponent(cleanQuery)}`;
    };

    const normalizeDossierEditorialProse = (text: string): string => {
        if (!text) return text;
        let out = stripDossierBracketFootnotes(text);
        // Convert legacy claude.ai or app.fodda.ai inline query links to canonical www.fodda.ai links
        out = out.replace(/\[([^\]]+)\]\((https?:\/\/(?:claude\.ai\/new|app\.fodda\.ai|www\.fodda\.ai)[^)]*)\)/g, (match, anchor, rawUrl) => {
            try {
                const parsed = new URL(rawUrl);
                const q = parsed.searchParams.get('q') || parsed.searchParams.get('ask') || anchor;
                if (parsed.hostname === 'claude.ai') {
                    return `[${anchor}](${buildCanonicalFoddaLink(q)})`;
                }
                if (parsed.pathname.startsWith('/experts/')) {
                    const slug = parsed.pathname.replace(/^\/experts\//, '').replace(/\/$/, '');
                    return q && parsed.searchParams.has('q')
                        ? `[${anchor}](${buildCanonicalFoddaLink(q, { slug, type: 'expert' })})`
                        : `[${anchor}](https://www.fodda.ai/experts/${slug})`;
                }
                if (parsed.pathname.startsWith('/graphs/')) {
                    const slug = parsed.pathname.replace(/^\/graphs\//, '').replace(/\/$/, '');
                    return `[${anchor}](${buildCanonicalFoddaLink(q, { slug, type: 'graph' })})`;
                }
                return `[${anchor}](${buildCanonicalFoddaLink(q)})`;
            } catch {
                return match;
            }
        });
        return escapeDossierBareDollarSigns(cleanDossierEmDashes(out));
    };

    const buildCanonicalQueryFoddaMarkdown = (
        dossier: any,
        topicStr: string,
        tickerArr?: string[],
        period: string = '2026'
    ): string => {
        const bullets: Array<{ label: string; url: string }> = [];
        const seenUrls = new Set<string>();
        const addBullet = (label: string, url: string) => {
            const cleanLabel = escapeDossierBareDollarSigns(cleanDossierEmDashes(label)).replace(/["“”]/g, '').trim();
            if (!cleanLabel || !url || seenUrls.has(url)) return;
            seenUrls.add(url);
            bullets.push({ label: cleanLabel, url });
        };

        // 1. Reporting Companies / Earnings Disclosures (up to 3)
        const divCompanies = ((dossier?.earnings_divergences || []) as any[])
            .map(d => d?.company_name || d?.company)
            .filter(Boolean);
        const qaCompanies = ((dossier?.qa_exchanges || []) as any[])
            .map(q => q?.company)
            .filter(Boolean);
        const evCompanies = ((dossier?.evidence_items || []) as any[])
            .map(e => e?.company)
            .filter(Boolean);
        const companyCandidates = Array.from(new Set([
            ...divCompanies,
            ...qaCompanies,
            ...(Array.isArray(tickerArr) ? tickerArr : []),
            ...evCompanies,
        ])).slice(0, 3);

        for (const comp of companyCandidates) {
            const qa = ((dossier?.qa_exchanges || []) as any[]).find(q => String(q?.company || '').toLowerCase() === String(comp).toLowerCase());
            const div = ((dossier?.earnings_divergences || []) as any[]).find(d => String(d?.company_name || d?.company || '').toLowerCase() === String(comp).toLowerCase());
            const qPeriod = qa?.financial_period || div?.temporal_period || `Q3 ${period}`;
            const query = `${comp} ${qPeriod} earnings and margin strategy`;
            addBullet(
                `Analyze ${comp} ${qPeriod} revenue performance and margin strategy`,
                buildCanonicalFoddaLink(query)
            );
        }

        // 2. Published Research Reports (up to 2)
        for (const rep of ((dossier?.report_citations || []) as any[]).slice(0, 2)) {
            const firm = rep?.firm || 'Industry Research';
            const repTitle = rep?.report_title || rep?.title || rep?.finding || topicStr;
            const startsWithFirm = repTitle.toLowerCase().startsWith(firm.toLowerCase());
            const fullTitle = startsWithFirm ? repTitle : `${firm} ${repTitle}`;
            let url = buildCanonicalFoddaLink(fullTitle);
            const rawUrl = rep?.source_url || rep?.url || '';
            const slugMatch = typeof rawUrl === 'string' ? rawUrl.match(/\/graphs\/([^/?#]+)/) : null;
            const graphSlug = rep?.graph_slug || rep?.graph_id || (slugMatch ? slugMatch[1] : undefined);
            if (graphSlug) {
                url = buildCanonicalFoddaLink(fullTitle, { slug: graphSlug, type: 'graph' });
            }
            addBullet(`Explore ${fullTitle}`, url);
        }

        // 3. PSFK Knowledge Graph Trends (up to 2)
        const trendNames = new Set<string>();
        for (const tr of ((dossier?.psfk_trends || []) as any[])) {
            if (tr?.name) trendNames.add(tr.name);
        }
        for (const ev of ((dossier?.evidence_items || []) as any[])) {
            if (ev?.trend_name && ev.trend_name !== 'Market Innovation') {
                trendNames.add(ev.trend_name);
            }
        }
        for (const tName of Array.from(trendNames).slice(0, 2)) {
            addBullet(
                `Explore Trend: ${tName}`,
                buildCanonicalFoddaLink(`${tName} trend`)
            );
        }

        // 4. Active Human Agents / Perspectives
        const cleanTheme = topicStr.replace(/[^a-zA-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 55).trim() || 'market strategy';
        for (const p of ((dossier?.perspectives || []) as any[])) {
            const agentName = p?.agent_name || p?.name;
            const agentSlug = p?.agent_slug || p?.slug;
            if (agentName && agentSlug) {
                addBullet(
                    `Consult ${agentName} on ${cleanTheme}`,
                    buildCanonicalFoddaLink(`${agentName} ${cleanTheme}`, { slug: agentSlug, type: 'expert' })
                );
            }
        }

        if (bullets.length === 0) {
            addBullet(
                `Explore ${topicStr} across corporate disclosures and market research`,
                buildCanonicalFoddaLink(topicStr)
            );
        }

        return [
            `---`,
            ``,
            `### Query Fodda`,
            ``,
            `Explore the corporate disclosures, market trends, and Human Agent frameworks cited in this issue directly in the [Fodda Context Layer](https://www.fodda.ai):`,
            ``,
            ...bullets.map(b => `* **[${b.label}](${b.url})**`),
        ].join('\n');
    };

    const buildFallbackBeatFourFromDossier = (dossier: any, topicStr: string): string => {
        const trendFramingOpeners = [
            (trend: string, linkedTitle: string) => `In market research tracking ${trend}, ${linkedTitle}`,
            (trend: string, linkedTitle: string) => `Analyzing ${trend}, analysts note how ${linkedTitle}`,
            (trend: string, linkedTitle: string) => `Within broader category shifts toward ${trend}, ${linkedTitle}`,
        ];
        const formatOpener = (idx: number, trend: string, linked: string): string => {
            const fn = trendFramingOpeners[idx % trendFramingOpeners.length];
            return fn ? fn(trend, linked) : `Analyzing ${trend}, ${linked}`;
        };
        const caseItems = ((dossier?.evidence_items || []) as any[]).slice(0, 3);
        const psfkTrends = (dossier?.psfk_trends || []) as any[];
        const paragraphs: string[] = [];

        if (caseItems.length > 0) {
            caseItems.forEach((item, idx) => {
                const trendName = cleanDossierEmDashes(item?.trend_name || psfkTrends[idx]?.name || psfkTrends[0]?.name || topicStr);
                const itemTitle = cleanDossierEmDashes(item?.title || item?.company || 'Brand Case Study');
                const itemSummary = cleanDossierEmDashes(item?.summary || item?.snippet || item?.content || 'Operators are re-engineering consumer value and experience in 2026.');
                const linkUrl = buildCanonicalFoddaLink(`${item?.company || itemTitle} ${trendName}`);
                paragraphs.push(`${formatOpener(idx, trendName, `[${itemTitle}](${linkUrl})`)} demonstrates how operators are adapting in 2026. ${itemSummary}`);
            });
        } else if (psfkTrends.length > 0) {
            psfkTrends.slice(0, 3).forEach((tr, idx) => {
                const trendName = cleanDossierEmDashes(tr?.name || topicStr);
                const desc = cleanDossierEmDashes(tr?.description || tr?.summary || 'Brands are restructuring physical and digital touchpoints in 2026.');
                const linkUrl = buildCanonicalFoddaLink(`${trendName} trend`);
                paragraphs.push(`${formatOpener(idx, trendName, `[this strategic movement](${linkUrl})`)} illustrates how category leaders are responding in 2026. ${desc}`);
            });
        } else {
            const linkUrl = buildCanonicalFoddaLink(`${topicStr} market trends`);
            paragraphs.push(`Within broader category shifts toward *${cleanDossierEmDashes(topicStr)}*, [category innovators in 2026](${linkUrl}) are replacing promotional discounting with high-utility product rituals and differentiated service mechanics.`);
        }

        for (const p of ((dossier?.perspectives || []) as any[])) {
            const agentName = cleanDossierEmDashes(p?.agent_name || p?.name || 'Domain Strategist');
            const agentSlug = p?.agent_slug || p?.slug || 'ben-dietz';
            const rawPerspective = cleanDossierEmDashes(String(p?.text || p?.perspective || '')).replace(/["“”]/g, '').trim();
            if (rawPerspective) {
                const expertQueryUrl = buildCanonicalFoddaLink(`${agentName} ${topicStr}`, { slug: agentSlug, type: 'expert' });
                const expertProfileUrl = `https://www.fodda.ai/experts/${agentSlug}`;
                paragraphs.push(
                    `Brand and market strategist [${agentName}](${expertQueryUrl}) frames this shift through the lens of durable customer equity rather than short-term promotional volume. The practitioner would argue that when operators rely on reactive discounting to chase traffic, they erode pricing power and train customers to wait for markdowns. [When their Human Agent is queried through Fodda](${expertProfileUrl}), it explains that ${rawPerspective} Real resilience comes from distinctive brand ritual, product utility, and disciplined channel execution rather than racing to the bottom on price.`
                );
            }
        }

        return normalizeDossierEditorialProse(paragraphs.join('\n\n'));
    };

    const ensureDossierNewsletterBlueprint = (
        data: any,
        opts: {
            topic: string;
            sector?: string | undefined;
            tickers?: string[] | undefined;
            editorialStyle?: string | undefined;
            publicationStyle?: 'psfk_weekly' | 'retail_innovation_week' | string | undefined;
            publicationName?: string | undefined;
        }
    ): any => {
        const dossier = data?.dossier || {};
        const existing = data?.newsletter_blueprint || {};
        const edStyle = opts.editorialStyle || existing.editorial_style || (opts.publicationStyle === 'retail_innovation_week' ? 'retail_innovation_week' : (opts.publicationStyle === 'psfk_weekly' ? 'psfk_weekly' : 'market_briefing'));
        const pubStyle = opts.publicationStyle || existing.publication_style || (edStyle === 'retail_innovation_week' ? 'retail_innovation_week' : 'psfk_weekly');
        const pubName = opts.publicationName || existing.publication_name || (
            edStyle === 'retail_innovation_week'
                ? 'Retail Innovation Week'
                : edStyle === 'psfk_weekly'
                ? 'PSFK Weekly'
                : edStyle === 'industry_newsletter'
                ? 'Industry Intelligence Briefing'
                : edStyle === 'executive_memo'
                ? 'Executive Briefing Memo'
                : 'Executive Market Briefing'
        );
        const queryFoddaMarkdown = normalizeDossierEditorialProse(
            existing.query_fodda_markdown || buildCanonicalQueryFoddaMarkdown(dossier, opts.topic, opts.tickers, '2026')
        );

        // Beat 1: Company anchor metrics (capped at 1 sharp contrast metric per company)
        const existingBeat1Metrics = Array.isArray(existing.beat_1_market_condition?.company_anchor_metrics)
            ? existing.beat_1_market_condition.company_anchor_metrics
            : [];
        const derivedBeat1Metrics: any[] = [];
        if (existingBeat1Metrics.length === 0) {
            const seenComp = new Set<string>();
            for (const div of ((dossier.earnings_divergences || []) as any[])) {
                const comp = div?.company_name || div?.company;
                if (!comp || seenComp.has(comp.toLowerCase())) continue;
                seenComp.add(comp.toLowerCase());
                const period = div?.temporal_period || 'Q3 2026';
                const anchorMetric = escapeDossierBareDollarSigns(cleanDossierEmDashes(div?.anchor_metric || div?.headline_metric || div?.summary || `${comp} ${period} margin and revenue trajectory`));
                const foddaUrl = buildCanonicalFoddaLink(`${comp} ${period} earnings performance`);
                derivedBeat1Metrics.push({
                    company: comp,
                    period,
                    anchor_metric: anchorMetric,
                    fodda_url: foddaUrl,
                    markdown_anchor: `[${comp} in ${period}](${foddaUrl})`,
                });
            }
            for (const qa of ((dossier.qa_exchanges || []) as any[])) {
                const comp = qa?.company;
                if (!comp || seenComp.has(comp.toLowerCase()) || derivedBeat1Metrics.length >= 4) continue;
                seenComp.add(comp.toLowerCase());
                const period = qa?.financial_period || 'Q3 2026';
                const anchorMetric = escapeDossierBareDollarSigns(cleanDossierEmDashes(qa?.topic || qa?.question || `${comp} ${period} operational performance`));
                const foddaUrl = buildCanonicalFoddaLink(`${comp} ${period} earnings call`);
                derivedBeat1Metrics.push({
                    company: comp,
                    period,
                    anchor_metric: anchorMetric,
                    fodda_url: foddaUrl,
                    markdown_anchor: `[${comp} in ${period}](${foddaUrl})`,
                });
            }
            if (derivedBeat1Metrics.length === 0 && Array.isArray(dossier.statistics)) {
                for (const st of dossier.statistics.slice(0, 3)) {
                    const metricName = cleanDossierEmDashes(st?.metric || st?.name || opts.topic);
                    const val = escapeDossierBareDollarSigns(cleanDossierEmDashes(st?.unit ? `${st.value} ${st.unit}` : `${st?.value ?? ''}`));
                    const period = st?.period || 'Q3 2026';
                    const foddaUrl = buildCanonicalFoddaLink(`${metricName} ${period}`);
                    derivedBeat1Metrics.push({
                        company: st?.source || metricName,
                        period,
                        anchor_metric: `${metricName}: ${val} (${period})`,
                        fodda_url: foddaUrl,
                        markdown_anchor: `[${metricName} (${val} in ${period})](${foddaUrl})`,
                    });
                }
            }
        }

        // Beat 2: Woven published reports + macro stats + 3rd-party commentary (quotable: false)
        const reportItems = ((dossier.report_citations || []) as any[]).slice(0, 4).map((rep: any) => {
            const firm = cleanDossierEmDashes(rep?.firm || 'Published Industry Research');
            const title = cleanDossierEmDashes(rep?.report_title || rep?.title || rep?.finding || opts.topic);
            const rawUrl = rep?.source_url || rep?.url || '';
            const slugMatch = typeof rawUrl === 'string' ? rawUrl.match(/\/graphs\/([^/?#]+)/) : null;
            const slug = rep?.graph_slug || rep?.graph_id || (slugMatch ? slugMatch[1] : undefined);
            const foddaUrl = slug
                ? buildCanonicalFoddaLink(`${firm} ${title}`, { slug, type: 'graph' })
                : buildCanonicalFoddaLink(`${firm} ${title}`);
            return {
                firm,
                title,
                year: rep?.year || rep?.published_at || '2026',
                finding: escapeDossierBareDollarSigns(cleanDossierEmDashes(rep?.finding || rep?.summary || title)),
                fodda_url: foddaUrl,
                markdown_link: `[${firm} research on ${title}](${foddaUrl})`,
            };
        });

        const macroItems = ((dossier.statistics || []) as any[]).slice(0, 4).map((st: any) => {
            const metric = cleanDossierEmDashes(st?.metric || st?.name || 'Macro Indicator');
            const value = escapeDossierBareDollarSigns(cleanDossierEmDashes(st?.unit ? `${st.value} ${st.unit}` : `${st?.value ?? ''}`));
            const source = cleanDossierEmDashes(st?.source || 'Supplemental Macro');
            const foddaUrl = buildCanonicalFoddaLink(`${source} ${metric}`);
            return {
                metric,
                value,
                period: st?.period || '2026',
                source,
                fodda_url: foddaUrl,
                markdown_link: `[${source} data on ${metric}](${foddaUrl})`,
            };
        });

        const allVoices = Array.isArray(dossier.voices) ? dossier.voices : (Array.isArray(data?.voices) ? data.voices : []);
        const nonQuotableVoices = allVoices
            .filter((v: any) => !v?.display?.quotable)
            .slice(0, 4)
            .map((v: any) => {
                const speaker = cleanDossierEmDashes(v?.display?.attribution || [v?.speaker?.name, v?.speaker?.title, v?.speaker?.org].filter(Boolean).join(', ') || 'Industry Commentary');
                const paraphrased = escapeDossierBareDollarSigns(
                    cleanDossierEmDashes(String(v?.claim || v?.quote || ''))
                        .replace(/["“”]/g, '')
                        .trim()
                );
                const foddaUrl = buildCanonicalFoddaLink(`${v?.speaker?.org || v?.speaker?.name || opts.topic} ${ opts.topic }`);
                return {
                    attribution: speaker,
                    quotable: false,
                    paraphrased_insight: paraphrased,
                    fodda_url: foddaUrl,
                    markdown_attribution: `[${speaker}](${foddaUrl})`,
                };
            });

        // Beat 3: Company-first earnings openers + verbatim executive quotes (quotable: true)
        const quotableVoices = allVoices
            .filter((v: any) => v?.display?.quotable === true && v?.quote)
            .slice(0, 4)
            .map((v: any) => {
                const company = cleanDossierEmDashes(v?.speaker?.org || v?.company || (Array.isArray(opts.tickers) && opts.tickers[0]) || 'Reporting Company');
                const speakerName = cleanDossierEmDashes(v?.speaker?.name || 'Executive Leadership');
                const speakerTitle = cleanDossierEmDashes(v?.speaker?.title || 'Executive');
                const period = cleanDossierEmDashes(v?.source?.date || 'Q3 2026');
                const callPhrase = `During ${company}'s ${period.includes('202') ? period : 'Q3 2026'} earnings call`;
                const callUrl = buildCanonicalFoddaLink(`${company} Q3 2026 earnings call`);
                const strategyUrl = buildCanonicalFoddaLink(`${company} ${opts.topic} strategy`);
                const verbatimQuote = escapeDossierBareDollarSigns(cleanDossierEmDashes(String(v?.quote || '').replace(/^["“”]+|["“”]+$/g, '').trim()));
                return {
                    company,
                    speaker: speakerName,
                    title: speakerTitle,
                    period: period.includes('202') ? period : 'Q3 2026',
                    quotable: true,
                    company_first_opener: `[${callPhrase}](${callUrl})`,
                    strategy_link: `[${company}'s strategic positioning](${strategyUrl})`,
                    verbatim_quote: `"${verbatimQuote}"`,
                };
            });

        // Also include expert_quotes / qa_exchanges if quotableVoices was empty
        if (quotableVoices.length === 0) {
            for (const q of ((dossier.expert_quotes || []) as any[]).slice(0, 3)) {
                if (q?.quotable === false) continue;
                const speakerName = cleanDossierEmDashes(q?.speaker || q?.expert_name || 'Executive');
                const company = cleanDossierEmDashes(q?.organization || q?.event_or_publication || (Array.isArray(opts.tickers) && opts.tickers[0]) || 'Reporting Operator');
                const callUrl = buildCanonicalFoddaLink(`${company} Q3 2026 earnings call`);
                const verbatimQuote = escapeDossierBareDollarSigns(cleanDossierEmDashes(String(q?.quote || '').replace(/^["“”]+|["“”]+$/g, '').trim()));
                if (verbatimQuote) {
                    quotableVoices.push({
                        company,
                        speaker: speakerName,
                        title: cleanDossierEmDashes(q?.title || 'Executive'),
                        period: 'Q3 2026',
                        quotable: true,
                        company_first_opener: `[During ${company}'s Q3 2026 earnings call](${callUrl})`,
                        strategy_link: `[${company}'s operating strategy](${buildCanonicalFoddaLink(`${company} ${opts.topic}`)})`,
                        verbatim_quote: `"${verbatimQuote}"`,
                    });
                }
            }
        }

        // Beat 4: Varied trend framing + 4-part Human Agent attribution arc
        const trendFramingTemplates = [
            'In market research tracking [Trend Name], data indicates that [Brand]...',
            'Analyzing [Trend Name], analysts note how [Brand]...',
            'Within broader category shifts toward [Trend Name], [Brand]...',
        ];
        const psfkTrends = (dossier.psfk_trends || []) as any[];
        const evidenceCases = ((dossier.evidence_items || []) as any[]).slice(0, 4).map((ev: any, idx: number) => {
            const trendName = cleanDossierEmDashes(ev?.trend_name || psfkTrends[idx]?.name || psfkTrends[0]?.name || opts.topic);
            const title = cleanDossierEmDashes(ev?.title || ev?.company || 'Case Study');
            const summary = escapeDossierBareDollarSigns(cleanDossierEmDashes(ev?.summary || ev?.snippet || ev?.content || ''));
            const foddaUrl = buildCanonicalFoddaLink(`${ev?.company || title} ${trendName}`);
            const openerTemplate = idx === 0
                ? `In market research tracking ${trendName}, [${title}](${foddaUrl})`
                : idx === 1
                ? `Analyzing ${trendName}, [${title}](${foddaUrl})`
                : `Within broader category shifts toward ${trendName}, [${title}](${foddaUrl})`;
            return {
                trend_name: trendName,
                title,
                company: ev?.company || null,
                summary,
                fodda_url: foddaUrl,
                recommended_opener: openerTemplate,
            };
        });

        const humanAgentArcs = ((dossier.perspectives || []) as any[]).map((p: any) => {
            const agentName = cleanDossierEmDashes(p?.agent_name || p?.name || 'Ben Dietz');
            const agentSlug = p?.agent_slug || p?.slug || 'ben-dietz';
            const cleanPerspective = escapeDossierBareDollarSigns(
                cleanDossierEmDashes(String(p?.text || p?.perspective || ''))
                    .replace(/["“”]/g, '')
                    .trim()
            );
            const expertQueryUrl = buildCanonicalFoddaLink(`${agentName} ${opts.topic}`, { slug: agentSlug, type: 'expert' });
            const expertProfileUrl = `https://www.fodda.ai/experts/${agentSlug}`;
            return {
                agent_name: agentName,
                agent_slug: agentSlug,
                quotable: false,
                expert_query_url: expertQueryUrl,
                expert_profile_url: expertProfileUrl,
                four_part_attribution_arc: {
                    part_1_frame_framework: `Introduce [${agentName}](${expertQueryUrl}) and their conceptual lens on ${cleanDossierEmDashes(opts.topic)}.`,
                    part_2_attributed_perspective: `Use conditional third-person framing ("would argue that...") to connect their framework to the category tension.`,
                    part_3_explicit_fodda_query: `[When their Human Agent is queried through Fodda](${expertProfileUrl}), it explains that ${cleanPerspective || 'durable equity comes from brand ritual and product utility rather than reactive discounting.'}`,
                    part_4_strategic_takeaway: `Close with their core strategic takeaway on long-term customer resilience.`,
                },
            };
        });

        // Beat 5: 4 actionable executive takeaways with canonical www.fodda.ai links
        const existingTakeaways = Array.isArray(existing.beat_5_strategic_stakes?.executive_takeaways)
            ? existing.beat_5_strategic_stakes.executive_takeaways
            : [];
        const takeaways = existingTakeaways.length >= 4
            ? existingTakeaways
            : [
                {
                    title: 'Protect High-Margin Brand Sanctuaries',
                    detail: `Segregate premium product and service tiers so entry-level value mechanics do not cannibalize core brand equity in 2026.`,
                    fodda_url: buildCanonicalFoddaLink(`${opts.topic} premium tier margin defense`),
                    markdown_bullet: `* **[Protect High-Margin Brand Sanctuaries](${buildCanonicalFoddaLink(`${opts.topic} premium tier margin defense`)}):** Segregate premium product and service tiers so entry-level value mechanics do not cannibalize core brand equity in 2026.`,
                },
                {
                    title: 'Re-Engineer Two-Tiered Price-Pack Architecture',
                    detail: `Pair accessible opening price points with high-margin sensory or functional upgrades to capture both ends of polarized demand.`,
                    fodda_url: buildCanonicalFoddaLink(`${opts.topic} price pack architecture 2026`),
                    markdown_bullet: `* **[Re-Engineer Two-Tiered Price-Pack Architecture](${buildCanonicalFoddaLink(`${opts.topic} price pack architecture 2026`)}):** Pair accessible opening price points with high-margin sensory or functional upgrades to capture both ends of polarized demand.`,
                },
                {
                    title: 'Anchor Innovation in Verifiable Consumer Rituals',
                    detail: `Shift capital from generic promotional discounting into tangible product utility, service craft, and community touchpoints documented in market trend research.`,
                    fodda_url: buildCanonicalFoddaLink(`${opts.topic} consumer ritual`),
                    markdown_bullet: `* **[Anchor Innovation in Verifiable Consumer Rituals](${buildCanonicalFoddaLink(`${opts.topic} consumer ritual`)}):** Shift capital from generic promotional discounting into tangible product utility, service craft, and community touchpoints documented in market trend research.`,
                },
                {
                    title: 'Audit Channel Execution Against Peer Earnings Reality',
                    detail: `Benchmark quarterly inventory, traffic, and gross margin trade-offs against category winners and cautionary counter-models.`,
                    fodda_url: buildCanonicalFoddaLink(`${opts.topic} Q3 2026 earnings margin comparison`),
                    markdown_bullet: `* **[Audit Channel Execution Against Peer Earnings Reality](${buildCanonicalFoddaLink(`${opts.topic} Q3 2026 earnings margin comparison`)}):** Benchmark quarterly inventory, traffic, and gross margin trade-offs against category winners and cautionary counter-models.`,
                },
            ];

        const blueprint = {
            ...existing,
            editorial_style: edStyle,
            publication_style: pubStyle,
            publication_name: pubName,
            beat_1_market_condition: {
                section_heading_template: '### 1. [Provocative Section Title]',
                editorial_beat: 'Section 1: The Market Backdrop & Numbers',
                storytelling_rule: 'Lead with human and consumer behavior FIRST in 2 breathable paragraphs (Paragraph 1: the market phenomenon and incumbents feeling the pressure; Paragraph 2: the counter-intuitive winners and what they are doing differently). Cite AT MOST 1 sharp contrast metric per company with its explicit 2026 financial period. Never dump 4 to 6 stats in a single sentence or parenthetical clause, and never open with a consulting survey.',
                company_anchor_metrics: existingBeat1Metrics.length > 0 ? existingBeat1Metrics : derivedBeat1Metrics,
            },
            beat_2_core_tension: {
                section_heading_template: '### 2. [Provocative Section Title]',
                editorial_beat: 'Section 2: The Core Debate & Published Research',
                weaving_rule: 'Weave published research reports (https://www.fodda.ai/graphs/:slug?q=...), macro data (BLS, Census, PubMed), and 3rd-party non-verbatim voices (quotable: false) together so physical and digital signals set each other up naturally instead of sitting as isolated one-liners. Never use the word "graph" when referring to consulting/industry reports, and never wrap quotable: false commentary in quotation marks ("...").',
                report_citations: existing.beat_2_core_tension?.report_citations || reportItems,
                macro_statistics: existing.beat_2_core_tension?.macro_statistics || macroItems,
                third_party_commentary: existing.beat_2_core_tension?.third_party_commentary || nonQuotableVoices,
            },
            beat_3_competing_playbooks: {
                section_heading_template: '### 3. [Provocative Section Title]',
                editorial_beat: 'Section 3: Corporate Strategies & Executive Disclosures',
                playbook_rule: 'Introduce each company and its strategic model FIRST before referencing the earnings call (never open paragraphs with vague "During their..."). Hyperlink the company-first earnings call reference ([During <Company>\'s Q3 2026 earnings call](https://www.fodda.ai/?q=...)) and quote quotable: true executives verbatim inside "...".',
                corporate_playbooks: existing.beat_3_competing_playbooks?.corporate_playbooks || quotableVoices,
            },
            beat_4_psfk_fan_out: {
                section_heading_template: '### 4. [Provocative Section Title]',
                editorial_beat: 'Section 4: Category Trends & Expert Frameworks',
                trend_framing_templates: trendFramingTemplates,
                human_agent_attribution_rule: 'Mandatory 4-Part Attribution Arc for Human Agents (never put Human Agent perspectives in quotation marks "...") : (1) Frame their framework linked to https://www.fodda.ai/experts/:slug?q=...; (2) Attributed perspective in conditional/third-person prose; (3) Explicit Fodda query attribution ([When his/her Human Agent is queried through Fodda](https://www.fodda.ai/experts/:slug), it explains that ...); (4) Strategic takeaway closing with their core principle.',
                psfk_trends_and_cases: existing.beat_4_psfk_fan_out?.psfk_trends_and_cases || evidenceCases,
                human_agent_perspectives: existing.beat_4_psfk_fan_out?.human_agent_perspectives || humanAgentArcs,
            },
            beat_5_strategic_stakes: {
                section_heading_template: '### 5. [Provocative Section Title]',
                editorial_beat: 'Section 5: Strategic Implications & Actionable Takeaways',
                takeaway_rule: 'Closing cross-category synthesis + 4 bulleted executive takeaways with inline https://www.fodda.ai/?q=... links.',
                executive_takeaways: takeaways,
            },
            query_fodda_markdown: queryFoddaMarkdown,
            composition_contract: existing.composition_contract || {
                structure: '5 numbered sections (### 1. through ### 5.) followed verbatim by ### Query Fodda',
                section_1_rule: 'Story and consumer behavior first in 2 breathable paragraphs, capped at 1 sharp contrast metric per company with explicit 2026 period',
                section_2_rule: 'Woven published reports + macro stats + 3rd-party commentary (quotable: false paraphrased without quotes, connecting physical and digital signals)',
                section_3_rule: 'Company-first earnings call openers ([During <Company>\'s Q3 2026 earnings call](https://www.fodda.ai/?q=...)) + verbatim quotes (quotable: true)',
                section_4_rule: 'Varied, natural trend framing ("In market research tracking ...", "Analyzing ...", "Within broader category shifts toward ...") + 4-part Human Agent attribution arc (never in quotation marks)',
                section_5_rule: '4 actionable executive takeaways with canonical https://www.fodda.ai/?q=... links + verbatim ### Query Fodda footer',
                beat_1_rule: 'Story and consumer behavior first in 2 breathable paragraphs, capped at 1 sharp contrast metric per company with explicit 2026 period',
                beat_2_rule: 'Woven published reports + macro stats + 3rd-party commentary (quotable: false paraphrased without quotes, connecting physical and digital signals)',
                beat_3_rule: 'Company-first earnings call openers ([During <Company>\'s Q3 2026 earnings call](https://www.fodda.ai/?q=...)) + verbatim quotes (quotable: true)',
                beat_4_rule: 'Varied, natural trend framing ("In market research tracking ...", "Analyzing ...", "Within broader category shifts toward ...") + 4-part Human Agent attribution arc (never in quotation marks)',
                beat_5_rule: '4 actionable executive takeaways with canonical https://www.fodda.ai/?q=... links + verbatim ### Query Fodda footer',
                style_invariants: [
                    'Zero em dashes (no unicode 2014, en dashes, or double hyphens; use commas, colons, or parentheses)',
                    'Zero bare dollar signs (write "dollars" or escape as \\$ before digits)',
                    'Natural text hyperlinks using the exact provided https://www.fodda.ai URLs',
                    'Zero bracketed footnote numbers (no [1], [2])',
                    '2026 operational clock on all disclosures and metrics',
                ],
            },
        };

        if (data && typeof data === 'object') {
            data.newsletter_blueprint = blueprint;
        }
        return blueprint;
    };

    const renderNewsletterBlueprintMarkdown = (
        blueprint: any,
        topicStr: string,
        editorialStyle?: string,
        publicationName?: string
    ): string => {
        const pubName = publicationName || blueprint?.publication_name;
        const edStyle = editorialStyle || blueprint?.editorial_style || blueprint?.publication_style || 'market_briefing';
        const isCustomPublication = Boolean(publicationName || (blueprint?.publication_name && blueprint.publication_name !== 'Executive Market Briefing'));
        const displayPublication = isCustomPublication
            ? pubName
            : (
                edStyle === 'retail_innovation_week'
                    ? 'Retail Innovation Week'
                    : edStyle === 'psfk_weekly'
                    ? 'PSFK Weekly'
                    : edStyle === 'industry_newsletter'
                    ? 'Industry Intelligence Briefing'
                    : edStyle === 'executive_memo'
                    ? 'Executive Briefing Memo'
                    : 'Executive Market Briefing'
            );

        const lines: string[] = [];

        const blueprintHeader = isCustomPublication
            ? `## ${pubName} Newsletter Blueprint & Strict Composition Contract: ${cleanDossierEmDashes(topicStr)}`
            : edStyle === 'retail_innovation_week'
            ? `## Retail Innovation Week Newsletter Blueprint & Strict Composition Contract: ${cleanDossierEmDashes(topicStr)}`
            : edStyle === 'psfk_weekly'
            ? `## PSFK Weekly Newsletter Blueprint & Strict Composition Contract: ${cleanDossierEmDashes(topicStr)}`
            : `## Executive Market Briefing Blueprint & Strict Composition Contract: ${cleanDossierEmDashes(topicStr)}`;

        lines.push(blueprintHeader);
        lines.push('');
        lines.push(`Use the pre-linked evidence below to compose the complete **${displayPublication}** immediately. Follow every structural and style invariant below.`);
        lines.push('');
        lines.push(`### Headline, Subtitle & Executive Summary Contract`);
        if (isCustomPublication) {
            lines.push(`* **Headline (\`# [Headline]\`):** Format as \`# ${pubName}: [Headline]\`. Write a provocative, friction-first journalistic headline leading with the consumer shift or executive conflict (avoid dry academic labels).`);
        } else {
            lines.push(`* **Headline (\`# [Headline]\`):** Default to \`# Executive Market Briefing: [Topic]\` or write a provocative, friction-first journalistic headline leading with the consumer shift or executive conflict.`);
        }
        lines.push(`* **Subtitle (\`### [Subtitle]\`):** Highlight the strategic trade-off or investor dilemma in 2026.`);
        lines.push(`* **Executive Summary (\`**Executive Summary:** ...\`):** Crisp 2-sentence synopsis ${isCustomPublication ? `naming **${pubName}** and ` : ''}framing the core market thesis.`);
        lines.push('');

        // Section 1
        lines.push(`### 1. [Section Title] (Section 1: The Market Backdrop & Numbers)`);
        lines.push(`* **Composition Rule:** Put the **story and consumer behavior FIRST in 2 breathable paragraphs** (Paragraph 1: the market phenomenon and incumbents feeling the pressure; Paragraph 2: the counter-intuitive winners and what they are doing differently). Cite **at most 1 sharp contrast metric per company** with its explicit 2026 financial period. Never dump 4 to 6 stats in a single sentence or parenthetical clause, and never open Section 1 with a consulting survey.`);
        const b1Metrics = blueprint?.beat_1_market_condition?.company_anchor_metrics || [];
        if (b1Metrics.length > 0) {
            lines.push(`* **Assigned Company Anchor Metrics (Max 1 Per Company):**`);
            for (const m of b1Metrics) {
                lines.push(`  - ${m.markdown_anchor || `[${m.company} (${m.period || 'Q3 2026'})](${m.fodda_url})`}: ${escapeDossierBareDollarSigns(cleanDossierEmDashes(String(m.anchor_metric || '')))}`);
            }
        }
        lines.push('');

        // Section 2
        lines.push(`### 2. [Section Title] (Section 2: The Core Debate & Published Research)`);
        lines.push(`* **Composition Rule:** Weave published research reports (\`https://www.fodda.ai/graphs/:slug?q=...\`), macro data (BLS, Census, PubMed), and 3rd-party non-verbatim voices (\`quotable: false\`) together so physical and digital signals set each other up naturally instead of sitting as isolated one-liners. Never use the word "graph" when citing consulting/industry reports, and never wrap \`quotable: false\` voices in quotation marks (\`"..."\`).`);
        const b2Reports = blueprint?.beat_2_core_tension?.report_citations || [];
        if (b2Reports.length > 0) {
            lines.push(`* **Assigned Published Research Reports:**`);
            for (const r of b2Reports) {
                lines.push(`  - ${r.markdown_link || `[${r.firm}: ${r.title}](${r.fodda_url})`} (${r.year || '2026'}): ${escapeDossierBareDollarSigns(cleanDossierEmDashes(String(r.finding || r.title || '')))}`);
            }
        }
        const b2Macro = blueprint?.beat_2_core_tension?.macro_statistics || [];
        if (b2Macro.length > 0) {
            lines.push(`* **Assigned Macro & Supplemental Data:**`);
            for (const st of b2Macro) {
                lines.push(`  - ${st.markdown_link || `[${st.source}: ${st.metric}](${st.fodda_url})`}: ${escapeDossierBareDollarSigns(cleanDossierEmDashes(String(st.value || '')))} (${st.period || '2026'})`);
            }
        }
        const b2Voices = blueprint?.beat_2_core_tension?.third_party_commentary || [];
        if (b2Voices.length > 0) {
            lines.push(`* **Assigned 3rd-Party Non-Verbatim Commentary (\`quotable: false\`, paraphrase in 3rd person without quotes):**`);
            for (const v of b2Voices) {
                lines.push(`  - ${v.markdown_attribution || `[${v.attribution}](${v.fodda_url})`}: ${escapeDossierBareDollarSigns(cleanDossierEmDashes(String(v.paraphrased_insight || '')).replace(/["“”]/g, ''))}`);
            }
        }
        lines.push('');

        // Section 3
        lines.push(`### 3. [Section Title] (Section 3: Corporate Strategies & Executive Disclosures)`);
        lines.push(`* **Composition Rule:** Introduce each company's strategy first (sector, company, and operating play), hyperlink the company-first earnings call opener (\`[During <Company>'s Q3 2026 earnings call](https://www.fodda.ai/?q=...)\`, never open with vague "During their..."), and quote \`quotable: true\` executives verbatim inside \`"..."\`.`);
        const b3Playbooks = blueprint?.beat_3_competing_playbooks?.corporate_playbooks || [];
        if (b3Playbooks.length > 0) {
            lines.push(`* **Assigned Corporate Playbooks & Verbatim Quotes (\`quotable: true\`):**`);
            for (const p of b3Playbooks) {
                lines.push(`  - **${cleanDossierEmDashes(p.company || 'Operator')}** (${p.strategy_link || ''}): ${p.company_first_opener}, ${cleanDossierEmDashes(p.speaker || 'Executive')} (${cleanDossierEmDashes(p.title || 'Leadership')}) stated: ${p.verbatim_quote}`);
            }
        }
        lines.push('');

        // Section 4
        lines.push(`### 4. [Section Title] (Section 4: Category Trends & Expert Frameworks)`);
        lines.push(`* **Composition Rule (Category & Trend Fan-Out):** Anchor case studies in named market trends using varied, natural phrasing across paragraphs:`);
        lines.push(`  1. *"In market research tracking [Trend Name], data indicates that..."*`);
        lines.push(`  2. *"Analyzing [Trend Name], analysts note how [Brand]..."*`);
        lines.push(`  3. *"Within broader category shifts toward [Trend Name], [Brand]..."*`);
        const b4Cases = blueprint?.beat_4_psfk_fan_out?.psfk_trends_and_cases || [];
        if (b4Cases.length > 0) {
            lines.push(`* **Assigned Trends & Case Studies:**`);
            for (const c of b4Cases) {
                lines.push(`  - ${c.recommended_opener}: ${escapeDossierBareDollarSigns(cleanDossierEmDashes(String(c.summary || '')))}`);
            }
        }
        lines.push(`* **Composition Rule (Mandatory 4-Part Human Agent Attribution Arc, NEVER quote in \`"..."\`):**`);
        const b4Agents = blueprint?.beat_4_psfk_fan_out?.human_agent_perspectives || [];
        if (b4Agents.length > 0) {
            for (const ag of b4Agents) {
                const arc = ag.four_part_attribution_arc || {};
                lines.push(`  - **Human Agent (${ag.agent_name}):**`);
                lines.push(`    1. *Frame their framework*: ${arc.part_1_frame_framework || ''}`);
                lines.push(`    2. *Attributed perspective*: ${arc.part_2_attributed_perspective || ''}`);
                lines.push(`    3. *Explicit Fodda query attribution*: ${arc.part_3_explicit_fodda_query || ''}`);
                lines.push(`    4. *Strategic takeaway*: ${arc.part_4_strategic_takeaway || ''}`);
            }
        } else {
            lines.push(`  - Frame the practitioner's conceptual lens -> Attributed third-person perspective -> Explicit Fodda query attribution (\`[When his/her Human Agent is queried through Fodda](https://www.fodda.ai/experts/:slug)\`) -> Strategic takeaway.`);
        }
        lines.push('');

        // Section 5
        lines.push(`### 5. [Section Title] (Section 5: Strategic Implications & Actionable Takeaways)`);
        lines.push(`* **Composition Rule:** Closing cross-category synthesis + **4 bulleted executive takeaways** with inline \`https://www.fodda.ai/?q=...\` links.`);
        const b5Takeaways = blueprint?.beat_5_strategic_stakes?.executive_takeaways || [];
        for (const t of b5Takeaways) {
            lines.push(`  ${t.markdown_bullet || `* **[${t.title}](${t.fodda_url}):** ${t.detail}`}`);
        }
        lines.push('');

        // Strict Style Invariants
        lines.push(`### Strict Style Invariants (Enforce Across All 5 Sections)`);
        lines.push(`* **Zero Em Dashes:** Do not output unicode em dashes, en dashes, or double hyphens in prose. Use commas, colons, or parentheses.`);
        lines.push(`* **Zero Bare Dollar Signs:** Never output an unescaped dollar sign before a number; write \`dollars\` in words or escape as \`\\$\`.`);
        lines.push(`* **Canonical Natural Hyperlinks:** Use the exact \`https://www.fodda.ai\` URLs above on natural prose anchor text.`);
        lines.push(`* **Zero Footnote Brackets:** Never output numbered brackets such as \`[1]\` or \`[2]\`.`);
        lines.push(`* **Footer Contract:** Append the \`### Query Fodda\` block below verbatim at the end of the article.`);
        lines.push('');
        lines.push(blueprint?.query_fodda_markdown || buildCanonicalQueryFoddaMarkdown({}, topicStr));

        return normalizeDossierEditorialProse(lines.join('\n'));
    };

    const isScopedDossierConnector = sessionSource === 'chatgpt' || sessionSource === 'claude';
    const dossierInputSchema = isScopedDossierConnector
        ? {
            topic: z.string().describe("The market topic, category trend, or business question to investigate (e.g. 'autonomous retail checkout', 'specialty coffee retail trends')."),
            sector: z.string().optional().describe("Optional sector focus: 'retail', 'sports', 'food', 'beauty', 'tech', 'auto', or 'travel'."),
            tickers: z.array(z.string()).optional().describe("Optional public company stock tickers to cross-reference in earnings call Q&A disclosures (e.g. ['NKE', 'DECK'])."),
            editorial_mode: z.enum(['blueprint', 'full', 'none']).optional().describe("Output detail mode: 'blueprint' (default) returns structured research sections and source citations; 'full' returns synthesized executive briefing prose; 'none' returns structured source records only."),
            include_editorial: z.boolean().optional().describe("If true, includes structured executive briefing sections alongside source citations."),
            brief_scope: z.string().optional().describe(BRIEF_SCOPE_PARAM_DESCRIPTION),
        }
        : {
            topic: z.string().describe("The commercial topic, category dynamic, or business question to investigate."),
            sector: z.string().optional().describe("Optional sector focus: retail, sports, food, beauty, tech, auto, travel."),
            tickers: z.array(z.string()).optional().describe("Optional corporate tickers to cross-reference against earnings call Q&A intelligence (e.g. ['NKE', 'DECK'])."),
            include_editorial: z.boolean().optional().describe("Set to true to format findings into structured executive briefing sections (Market Backdrop, Core Research, Corporate Strategies, Category Trends, Strategic Takeaways)."),
            editorial_mode: z.enum(['blueprint', 'full', 'none']).optional().describe("Dossier output structure: 'blueprint' (default) returns structured sections and citation schema; 'full' returns complete narrative sections; 'none' returns raw dossier data only."),
            publication_name: z.string().optional().describe("Optional briefing title or header label for the dossier."),
            editorial_style: z.enum(['market_briefing', 'industry_newsletter', 'executive_memo', 'psfk_weekly', 'retail_innovation_week']).optional().default('market_briefing').describe("Analytical framing: 'market_briefing' for strategic cross-category analysis, 'industry_newsletter' for category and brand trends, or 'executive_memo' for concise decision-maker briefings."),
            publication_style: z.enum(['psfk_weekly', 'retail_innovation_week']).optional().describe("Alias for editorial_style."),
            brief_scope: z.string().optional().describe(BRIEF_SCOPE_PARAM_DESCRIPTION),
            userId: z.string().optional().describe('Optional user identifier for session scoping.'),
        };

    server.tool(
        'get_intelligence_dossier',
        'Use when retrieving a multi-source market or category research dossier that cross-references corporate earnings disclosures (SEC filings and analyst Q&A), published research reports, live public macroeconomic feeds (FRED, BLS, US Census), curated category trends, and expert frameworks in a single read-only lookup (e.g. \'Analyze autonomous checkout strategies\', \'What are the specialty beverage trends in US retail\'). Read-only retrieval; does not publish or modify external content. Sibling routing: Use get_intelligence_dossier for immediate multi-source research retrieval across layers; use search_graph for individual trend queries; use search_statistics for numerical data points; use get_earnings_intelligence for earnings disclosures; use deep_research_topic for asynchronous multi-pass research.',
        dossierInputSchema as any,
        { title: 'Get Intelligence Dossier', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
        async ({ topic, sector, tickers, include_editorial, editorial_mode, editorial_style, publication_style, publication_name, brief_scope, userId: uid }: any) => {
            try {
                // Upfront brief-confirmation gate (0 calls billed when underspecified & uncalibrated)
                const gated = await checkHeavyDeliverableTriageGate({
                    toolName: 'get_intelligence_dossier',
                    query: topic,
                    briefScope: brief_scope,
                    uid,
                });
                if (gated) return gated;

                logUserQuery(topic, 'intelligence_dossier');

                const guard = sptGuard('intelligence_dossier');
                if (guard) return guard;

                const resolvedEditorialStyle = editorial_style || (publication_style ? (publication_style as any) : 'market_briefing');
                const resolvedPublicationStyle: 'psfk_weekly' | 'retail_innovation_week' =
                    resolvedEditorialStyle === 'retail_innovation_week' ? 'retail_innovation_week' : 'psfk_weekly';

                // Default to fast 'blueprint' mode for interactive LLM clients (Claude/ChatGPT)
                // or when include_editorial is true, unless editorial_mode is explicitly set to 'full' or 'none'.
                const resolvedEditorialMode: 'blueprint' | 'full' | 'none' | undefined =
                    editorial_mode !== undefined
                        ? editorial_mode
                        : include_editorial === false
                        ? 'none'
                        : (include_editorial || sessionSource === 'claude' || sessionSource === 'chatgpt')
                        ? 'blueprint'
                        : undefined;

                const body: Record<string, any> = {
                    topic,
                    ...(sector ? { sector } : {}),
                    ...(Array.isArray(tickers) && tickers.length > 0 ? { tickers } : {}),
                    ...(hasConcreteBriefScope(brief_scope) ? { brief_scope: brief_scope.trim() } : {}),
                    ...(include_editorial !== undefined
                        ? { include_editorial: resolvedEditorialMode === 'blueprint' ? false : include_editorial }
                        : (resolvedEditorialMode === 'full' ? { include_editorial: true } : {})),
                    ...(resolvedEditorialMode ? { editorial_mode: resolvedEditorialMode } : {}),
                    ...((resolvedEditorialMode && resolvedEditorialMode !== 'none') || editorial_style || publication_style
                        ? { editorial_style: resolvedEditorialStyle, publication_style: resolvedPublicationStyle }
                        : {}),
                    ...(publication_name ? { publication_name } : {}),
                };

                const data = await foddaRequest('POST', '/v1/intelligence/dossier', apiKey, resolveUserId(userId, uid), body);

                const withheld = await settleOrWithhold({
                    queryTypeCode: 'intelligence_dossier',
                    apiKey,
                    userId: resolveUserId(userId, uid),
                    query: topic,
                }, 'get_intelligence_dossier');
                if (withheld) return withheld;

                const dossier = data?.dossier || {};
                let markdown = `# Intelligence Dossier: ${cleanDossierEmDashes(topic)}\n\n`;

                if (dossier.adversarial_critique) {
                    markdown += `### Dossier Overview & Adversarial Verdict\n`;
                    markdown += `${escapeDossierBareDollarSigns(cleanDossierEmDashes(dossier.adversarial_critique))}\n\n`;
                    if (dossier.adversarial_rebuttal_notes) {
                        markdown += `**Adversarial Rebuttal Notes:** ${escapeDossierBareDollarSigns(cleanDossierEmDashes(dossier.adversarial_rebuttal_notes))}\n\n`;
                    }
                }

                if (Array.isArray(dossier.evidence_items) && dossier.evidence_items.length > 0) {
                    markdown += `### Verified Case Studies & Domain Evidence\n`;
                    for (const item of dossier.evidence_items) {
                        const url = item?.source_url || item?.url;
                        const link = url ? `([Source](${url}))` : '';
                        const trendBadge = item?.trend_name ? ` *(PSFK Trend: ${cleanDossierEmDashes(item.trend_name)})*` : '';
                        markdown += `- **${cleanDossierEmDashes(item?.title || 'Evidence Item')}**${trendBadge} ${link}: ${escapeDossierBareDollarSigns(cleanDossierEmDashes(item?.snippet || item?.content || item?.summary || ''))}\n`;
                    }
                    markdown += `\n`;
                }

                if (Array.isArray(dossier.statistics) && dossier.statistics.length > 0) {
                    markdown += `### Quantitative Spine & Macroeconomic Metrics\n`;
                    markdown += `| Metric / Indicator | Value | Period | Source |\n`;
                    markdown += `| :--- | :--- | :--- | :--- |\n`;
                    for (const stat of dossier.statistics) {
                        const val = escapeDossierBareDollarSigns(cleanDossierEmDashes(stat?.unit ? `${stat.value} ${stat.unit}` : `${stat?.value ?? ''}`));
                        markdown += `| ${cleanDossierEmDashes(stat?.metric || stat?.name || 'Indicator')} | ${val} | ${cleanDossierEmDashes(stat?.period || 'Latest')} | ${cleanDossierEmDashes(stat?.source || 'Supplemental Macro')} |\n`;
                    }
                    markdown += `\n`;
                }

                const rawVoices = Array.isArray(dossier.voices)
                    ? dossier.voices
                    : (Array.isArray(data?.voices) ? data.voices : []);
                if (rawVoices.length > 0) {
                    const enrichedVoices = enrichVoices(rawVoices);
                    dossier.voices = enrichedVoices;
                    data.voices = enrichedVoices;
                    markdown += `### Sourced Voices & Stakeholder Perspectives\n`;
                    for (const v of enrichedVoices) {
                        const attribution = cleanDossierEmDashes(v?.display?.attribution || [v?.speaker?.name, v?.speaker?.title, v?.speaker?.org].filter(Boolean).join(', ') || 'Source');
                        const isQuotable = v?.display?.quotable === true;
                        const cleanBody = escapeDossierBareDollarSigns(cleanDossierEmDashes(String(v?.quote || v?.claim || '').replace(/^["“”]+|["“”]+$/g, '').trim()));
                        const quoteText = isQuotable ? `"${cleanBody}"` : cleanBody.replace(/["“”]/g, '');
                        const stanceBadge = v?.stance ? ` [${v.stance.toUpperCase()}]` : '';
                        const url = v?.source?.url;
                        const link = url ? `([Source](${url}))` : '';
                        markdown += `- **${attribution}**${stanceBadge} ${link}: ${quoteText}\n`;
                    }
                    markdown += `\n`;
                }

                if (Array.isArray(dossier.perspectives) && dossier.perspectives.length > 0) {
                    markdown += `### Active Human Agent Frameworks (Paraphrased 4-Part Attribution)\n`;
                    for (const p of dossier.perspectives) {
                        const agentName = cleanDossierEmDashes(p?.agent_name || p?.name || 'Human Agent');
                        const agentSlug = p?.agent_slug || p?.slug || 'ben-dietz';
                        const cleanText = escapeDossierBareDollarSigns(cleanDossierEmDashes(String(p?.text || p?.perspective || '')).replace(/["“”]/g, '').trim());
                        const expertUrl = `https://www.fodda.ai/experts/${agentSlug}`;
                        markdown += `- **[${agentName}](${expertUrl})**: [When their Human Agent is queried through Fodda](${expertUrl}), it explains that ${cleanText}\n`;
                    }
                    markdown += `\n`;
                }

                const citations = dossier.report_citations || [];
                const quotes = dossier.expert_quotes || [];
                if ((Array.isArray(citations) && citations.length > 0) || (Array.isArray(quotes) && quotes.length > 0)) {
                    markdown += `### Consulting Citations & Expert Quotes\n`;
                    for (const c of citations) {
                        const url = c?.source_url || c?.url;
                        const link = url ? `([Report](${url}))` : '';
                        const findingText = escapeDossierBareDollarSigns(cleanDossierEmDashes(String(c?.report_title || c?.title || c?.finding || '').replace(/["“”]/g, '').trim()));
                        const yearSuffix = c?.year || c?.published_at ? ` (${c?.year || c?.published_at})` : '';
                        markdown += `- **${cleanDossierEmDashes(c?.firm || 'Consulting Report')}** ${link}: ${findingText}${yearSuffix}\n`;
                    }
                    for (const q of quotes) {
                        const url = q?.source_url || q?.url;
                        const link = url ? `([Source](${url}))` : '';
                        const rawQ = escapeDossierBareDollarSigns(cleanDossierEmDashes(String(q?.quote || '').replace(/^["“”]+|["“”]+$/g, '').trim()));
                        const formattedQ = q?.quotable === false ? rawQ.replace(/["“”]/g, '') : `"${rawQ}"`;
                        markdown += `- **${cleanDossierEmDashes(q?.speaker || q?.expert_name || 'Expert')}** (${cleanDossierEmDashes(q?.title || q?.organization || 'Specialist')}) ${link}: ${formattedQ}\n`;
                    }
                    markdown += `\n`;
                }

                const pubStyleLabel = publication_name
                    ? publication_name
                    : resolvedEditorialStyle === 'retail_innovation_week'
                    ? 'Retail Innovation Week Briefing'
                    : resolvedEditorialStyle === 'psfk_weekly'
                    ? 'PSFK Weekly Executive Briefing'
                    : resolvedEditorialStyle === 'industry_newsletter'
                    ? 'Industry Intelligence Briefing'
                    : resolvedEditorialStyle === 'executive_memo'
                    ? 'Executive Briefing Memo'
                    : 'Executive Market Briefing';

                // Render Full Editorial when editorial_mode === 'full' or data?.editorial is present (and not overridden by blueprint mode)
                if (data?.editorial && resolvedEditorialMode !== 'blueprint' && resolvedEditorialMode !== 'none') {
                    const ed = data.editorial;
                    const rawSections = ed.sections?.structured || ed.sections || {};
                    const beat4Section = rawSections.graph_fan_out?.content
                        ? rawSections.graph_fan_out
                        : {
                            section_title: 'Category Trends & Expert Frameworks',
                            editorial_beat: 'Section 4: Category Trends & Expert Frameworks',
                            content: buildFallbackBeatFourFromDossier(dossier, topic),
                        };

                    const normalizedSections = {
                        market_lede: rawSections.market_lede,
                        core_debate: rawSections.core_debate,
                        competing_playbooks: rawSections.competing_playbooks,
                        graph_fan_out: beat4Section,
                        strategic_stakes: rawSections.strategic_stakes,
                    };
                    ed.sections = {
                        ...normalizedSections,
                        structured: normalizedSections,
                    };

                    const queryFoddaMd = ed.query_fodda_markdown
                        || data?.newsletter_blueprint?.query_fodda_markdown
                        || buildCanonicalQueryFoddaMarkdown(dossier, topic, tickers, '2026');

                    markdown += `## ${pubStyleLabel}: ${normalizeDossierEditorialProse(ed.headline || topic)}\n\n`;
                    if (ed.subtitle) markdown += `### ${normalizeDossierEditorialProse(ed.subtitle)}\n\n`;
                    if (ed.summary) markdown += `**Executive Summary:** ${normalizeDossierEditorialProse(ed.summary)}\n\n---\n\n`;

                    if (normalizedSections.market_lede?.content || normalizedSections.core_debate?.content) {
                        if (normalizedSections.market_lede?.content) {
                            markdown += `### 1. ${normalizeDossierEditorialProse(normalizedSections.market_lede.section_title || 'The Market Backdrop & Numbers')}\n`;
                            markdown += `*(Editorial Arc: Section 1: The Market Backdrop & Numbers)*\n\n`;
                            markdown += `${normalizeDossierEditorialProse(normalizedSections.market_lede.content)}\n\n---\n\n`;
                        }
                        if (normalizedSections.core_debate?.content) {
                            markdown += `### 2. ${normalizeDossierEditorialProse(normalizedSections.core_debate.section_title || 'The Core Debate & Published Research')}\n`;
                            markdown += `*(Editorial Arc: Section 2: The Core Debate & Published Research)*\n\n`;
                            markdown += `${normalizeDossierEditorialProse(normalizedSections.core_debate.content)}\n\n---\n\n`;
                        }
                        if (normalizedSections.competing_playbooks?.content) {
                            markdown += `### 3. ${normalizeDossierEditorialProse(normalizedSections.competing_playbooks.section_title || 'Corporate Strategies & Executive Disclosures')}\n`;
                            markdown += `*(Editorial Arc: Section 3: Corporate Strategies & Executive Disclosures)*\n\n`;
                            markdown += `${normalizeDossierEditorialProse(normalizedSections.competing_playbooks.content)}\n\n---\n\n`;
                        }
                        if (normalizedSections.graph_fan_out?.content) {
                            markdown += `### 4. ${normalizeDossierEditorialProse(normalizedSections.graph_fan_out.section_title || 'Category Trends & Expert Frameworks')}\n`;
                            markdown += `*(Editorial Arc: Section 4: Category Trends & Expert Frameworks)*\n\n`;
                            markdown += `${normalizeDossierEditorialProse(normalizedSections.graph_fan_out.content)}\n\n---\n\n`;
                        }
                        if (normalizedSections.strategic_stakes?.content) {
                            markdown += `### 5. ${normalizeDossierEditorialProse(normalizedSections.strategic_stakes.section_title || 'Strategic Implications & Actionable Takeaways')}\n`;
                            markdown += `*(Editorial Arc: Section 5: Strategic Implications & Actionable Takeaways)*\n\n`;
                            markdown += `${normalizeDossierEditorialProse(normalizedSections.strategic_stakes.content)}\n\n`;
                        }
                        if (!markdown.includes('### Query Fodda')) {
                            markdown += `${normalizeDossierEditorialProse(queryFoddaMd)}\n\n`;
                        }
                    } else if (ed.bodyMarkdown) {
                        const cleanBody = normalizeDossierEditorialProse(ed.bodyMarkdown);
                        markdown += `${cleanBody}\n\n`;
                        if (!cleanBody.includes('### Query Fodda')) {
                            markdown += `${normalizeDossierEditorialProse(queryFoddaMd)}\n\n`;
                        }
                    }
                } else if (resolvedEditorialMode === 'blueprint' || data?.newsletter_blueprint) {
                    const blueprint = ensureDossierNewsletterBlueprint(data, {
                        topic,
                        ...(sector ? { sector } : {}),
                        ...(tickers ? { tickers } : {}),
                        editorialStyle: resolvedEditorialStyle,
                        publicationStyle: resolvedPublicationStyle,
                        publicationName: publication_name,
                    });
                    markdown += `${renderNewsletterBlueprintMarkdown(blueprint, topic, resolvedEditorialStyle, publication_name)}\n\n`;
                }

                const finalMarkdown = escapeDossierBareDollarSigns(cleanDossierEmDashes(markdown)).trim();
                const responsePayload = (sessionSource === 'chatgpt' || sessionSource === 'claude') ? sanitizePayloadForChatGpt(data) : data;
                return {
                    ...responsePayload,
                    ...(data?.voices ? { voices: data.voices } : {}),
                    ...(data?.newsletter_blueprint ? { newsletter_blueprint: data.newsletter_blueprint } : {}),
                    editorial_mode: resolvedEditorialMode || 'none',
                    editorial_style: resolvedEditorialStyle,
                    publication_style: resolvedPublicationStyle,
                    ...(publication_name ? { publication_name } : {}),
                    formatted_markdown: finalMarkdown,
                    content: [{ type: 'text' as const, text: finalMarkdown }],
                };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'get_intelligence_dossier', userId, apiKey, sessionSource);
            }
        }
    );

    // --- generate_comms_plan ---
    server.tool(
        'generate_comms_plan',
        "Generate an agency-grade 7-section Strategy-to-Activation Brand Connections Plan from cultural insights, brand objectives, and live supplemental signals. Produces (1) Audience & Human Tension, (2) The Organizing Idea, (3) Contextual Connection Points with named partners and a Signature Flagship Activation, (4) Role of Each Connection, (5) Retail & Commerce Connections, (6) Priorities & Deliberate Omissions, (7) a 1-to-1 Runtime Evidence Ledger ([LIVE] vs [CAPABILITY] vs [UNVERIFIED]), and Appendix A isolating buyer ad specs, IAB/RMN taxonomies, verification checklists, and Official US Sports & Streaming Media Rights ground-truth. Also supports view: 'sports_media_rights' to query verified US major league & tentpole broadcast/streaming rights directly.",
        {
            query: z.string().optional().describe("The strategic brief, consumer occasion, or category challenge (e.g., 'The Explorers mindset in travel: people who enjoy meeting new people and connecting with new places...', 'Gen Z social running clubs', 'functional mushroom coffee'). Must specify an audience, product category, or occasion (required for full_plan, core_plan, and diagnostic)."),
            view: z.enum(['full_plan', 'core_plan', 'diagnostic', 'sports_media_rights', 'shopper_taxonomy']).optional().default('full_plan').describe("Execution mode: 'full_plan' (default) returns the complete 7-section strategic plan + Appendix A (ad specs, retail shelf audits, evidence ledger); 'core_plan' (1 API call) runs a fast lightweight strategic sweep without paid supplemental calls, ideal for rapid planner iteration; also supports 'diagnostic', 'sports_media_rights', and 'shopper_taxonomy'."),
            domain: z.string().optional().describe("Optional domain filter when using view='sports_media_rights' (e.g. 'sports', 'endurance', 'entertainment')."),
            brand: z.string().optional().describe("Target brand name (e.g. 'Marriott Hotels', 'Airbnb', 'On Running'). Strongly recommended: specifying an exact brand anchors first-party loyalty, relevant retail media networks (e.g. Marriott Media Network, Walmart Connect), and strict competitor exclusion. Omit or set to '' for a brand-agnostic category plan."),
            budget_tier: z.enum(['emerging', 'growth', 'scale']).optional().default('growth').describe("Budget investment scale: 'emerging' (lean test-and-learn, grassroots creators, local stunts), 'growth' (standard: balanced cross-channel mix of creators, specialist audio, and targeted commerce), or 'scale' (full-funnel omnichannel saturation, marquee sports/streaming broadcast sponsorships, multi-market flagships). Defaults to 'growth'."),
            markets: z.array(z.string()).optional().describe("Focus geographic pilot launch markets or cities (e.g. ['New York', 'London', 'Tokyo']). Localizes cultural hubs, salons, run clubs, and creator alignments."),
            brief_scope: z.string().optional().describe(BRIEF_SCOPE_PARAM_DESCRIPTION),
            userId: z.string().optional().describe('Optional user identifier.')
        },
        {
            title: 'Generate Brand Connections Plan',
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: true,
            outputSchema: {
                view: z.string().optional().describe('Executed view mode: core_plan, full_plan, diagnostic, sports_media_rights, or shopper_taxonomy'),
                plan_tier: z.string().optional().describe('Executed plan tier (e.g. core_plan, base_trial_auto, full_plan)'),
                query: z.string().optional().describe('Query executed'),
                brief: z.string().optional().describe('Strategic brief / topic investigated'),
                brand: z.string().optional().describe('Target brand'),
                output_classification: z.string().optional().describe('Deliverable classification (e.g. STRATEGIC CONNECTIONS PLAN)'),
                planning_window: z.string().optional().describe('Planning window'),
                adaptive_architecture_rationale: z.string().optional().describe('Adaptive architecture rationale'),
                plan_on_a_page: z.any().optional().describe('Executive BLUF, cultural tension, creative organizing idea, and strategic focus'),
                comms_tasks: z.array(z.any()).optional().describe('T1-T5 behavioural ladder comms tasks'),
                omitted_tasks_and_channels: z.array(z.any()).optional().describe('Deliberately omitted tasks and channels with strategic rationale'),
                audience_architecture: z.array(z.any()).optional().describe('3-layer shopper audience cards with mandatory exclusions'),
                media_opportunities: z.array(z.any()).optional().describe('Contextual connection points and named partner candidates'),
                strategic_hypotheses: z.array(z.any()).optional().describe('Strategic activation hypotheses requiring commercial validation'),
                activation_concept: z.any().optional().describe('Featured signature flagship activation concept'),
                rejected_channels: z.array(z.any()).optional().describe('Rejected channels and deliberate trade-offs'),
                retail_media_shelf: z.any().optional().describe('Live Amazon and Walmart digital shelf competition diagnostics'),
                sports_and_tentpole_media_rights: z.array(z.any()).optional().describe('Verified first-party US broadcast and streaming media rights ground-truth (FIRST_PARTY_PUBLIC_RIGHTS_GROUND_TRUTH)'),
                platform_integration_backlog: z.array(z.any()).optional().describe('Platform, audience affinity, and streaming API integration backlog'),
                entertainment_and_audience_integration_backlog: z.array(z.any()).optional().describe('Entertainment, sports fan study, and streaming attention API integration backlog'),
                research_diagnostics: z.any().optional().describe('Runtime research diagnostics including evidence_ledger (EVID-xxx) and downgrade status'),
                activation_manifest: z.any().optional().describe('Machine-readable ad ops activation manifest including research_diagnostics.evidence_ledger'),
                evidence_summary: z.any().optional().describe('Summary of executed and verified evidence queries in core_plan mode'),
                taxonomy: z.any().optional().describe('Resolved IAB 3.1/1.1, RMN shopper archetypes, and Alliant segments when view=shopper_taxonomy'),
                markdown: z.string().optional().describe('Complete formatted deliverable in Markdown'),
                formatted_markdown: z.string().optional().describe('Complete formatted deliverable in Markdown (KaTeX math-safe)')
            }
        } as any,
        async ({ query, view, domain, brand, budget_tier, markets, brief_scope, userId: uid }) => {
            try {
                const callFoddaAPI = foddaRequest;
                const resolvedView = view || 'full_plan';
                const effectiveQuery = (query || '').trim();

                if (resolvedView === 'sports_media_rights') {
                    logUserQuery(effectiveQuery || 'all', 'sports_media_rights');
                    const guard = sptGuard('standalone_supplemental');
                    if (guard) return guard;

                    const qs = new URLSearchParams();
                    if (effectiveQuery) qs.set('query', effectiveQuery);
                    if (domain && domain.trim()) qs.set('domain', domain.trim());
                    const endpoint = `/v1/planning/sports-media-rights${qs.toString() ? `?${qs.toString()}` : ''}`;
                    const data = await callFoddaAPI('GET', endpoint, apiKey, resolveUserId(userId, uid));

                    const withheld = await settleOrWithhold({
                        queryTypeCode: 'standalone_supplemental',
                        apiKey,
                        userId: resolveUserId(userId, uid),
                        query: effectiveQuery || domain || 'sports_media_rights',
                    }, 'generate_comms_plan:sports_media_rights');
                    if (withheld) return withheld;

                    const cleanPayload = (sessionSource === 'chatgpt' || sessionSource === 'claude') ? sanitizePayloadForChatGpt(data) : data;
                    const rights = cleanPayload?.sports_and_tentpole_media_rights || [];
                    const backlog = cleanPayload?.entertainment_and_audience_integration_backlog || [];

                    const rightsLines: string[] = [
                        `# Official US Live Sports & Tentpole Broadcast/Streaming Media Rights (\`FIRST_PARTY_PUBLIC_RIGHTS_GROUND_TRUTH\`)`,
                        `**Query:** \`${cleanPayload?.query || effectiveQuery || 'all'}\`${domain ? ` · **Domain:** \`${domain}\`` : ''}`,
                        '',
                        '| League / Property | Rights Holders | Key Packages & Broadcast Windows | Contract Term | Buying Routes & Ad Sales | Citation |',
                        '| :--- | :--- | :--- | :--- | :--- | :--- |',
                        ...rights.map((r: any) => `| **${r.league_or_property}** | ${(r.rights_holders || []).join('; ')} | ${r.key_packages_and_windows || ''} | ${r.contract_term || ''} | ${r.ad_and_sponsorship_buying_routes || ''} | [Source](${r.primary_citation_url || ''}) (\`${r.provenance_classification || 'FIRST_PARTY_PUBLIC_RIGHTS_GROUND_TRUTH'}\`) |`),
                        '',
                        `## Entertainment & Audience Affinity Integration Backlog`,
                        ...backlog.map((b: any) => `- **${b.platform_or_provider} — ${b.opportunity_name}** (\`${b.integration_type}\` · ${b.integration_priority || 'P1'}): ${b.supported_capabilities || ''} ([Docs](${b.documentation_url || ''}))`)
                    ];
                    const safeRightsMd = rightsLines.join('\n').replace(/(?<!\\)\$([0-9])/g, '\\$$$1');
                    const structuredRightsPayload = {
                        view: 'sports_media_rights',
                        query: cleanPayload?.query || effectiveQuery || 'all',
                        ...(domain ? { domain } : {}),
                        sports_and_tentpole_media_rights: rights,
                        entertainment_and_audience_integration_backlog: backlog,
                        platform_integration_backlog: backlog,
                        markdown: safeRightsMd,
                        formatted_markdown: safeRightsMd,
                    };
                    const combinedRightsText = safeRightsMd + '\n\n```json\n' + JSON.stringify({
                        query: structuredRightsPayload.query,
                        sports_and_tentpole_media_rights: rights,
                        entertainment_and_audience_integration_backlog: backlog,
                    }, null, 2) + '\n```';

                    return {
                        ...structuredRightsPayload,
                        structuredContent: structuredRightsPayload,
                        content: [{ type: 'text' as const, text: combinedRightsText }],
                    };
                }

                if (resolvedView === 'shopper_taxonomy') {
                    const taxQuery = effectiveQuery || brand || 'consumer retail';
                    logUserQuery(taxQuery, 'shopper_taxonomy');
                    const guard = sptGuard('standalone_supplemental');
                    if (guard) return guard;

                    const endpoint = `/v1/planning/shopper-taxonomy?query=${encodeURIComponent(taxQuery)}`;
                    const data = await callFoddaAPI('GET', endpoint, apiKey, resolveUserId(userId, uid));

                    const withheld = await settleOrWithhold({
                        queryTypeCode: 'standalone_supplemental',
                        apiKey,
                        userId: resolveUserId(userId, uid),
                        query: taxQuery,
                    }, 'generate_comms_plan:shopper_taxonomy');
                    if (withheld) return withheld;

                    const cleanPayload = (sessionSource === 'chatgpt' || sessionSource === 'claude') ? sanitizePayloadForChatGpt(data) : data;
                    const structuredTaxPayload = {
                        view: 'shopper_taxonomy',
                        query: cleanPayload?.query || taxQuery,
                        taxonomy: cleanPayload?.taxonomy || cleanPayload,
                    };
                    return {
                        ...structuredTaxPayload,
                        structuredContent: structuredTaxPayload,
                        content: [{ type: 'text' as const, text: JSON.stringify(structuredTaxPayload, null, 2) }],
                    };
                }

                const planQuery = effectiveQuery || brand || 'Brand Connections Strategy';
                const gateQuery = [brand, effectiveQuery].filter(Boolean).join(' ').trim() || planQuery;

                // Upfront brief-confirmation gate (0 calls billed when underspecified & uncalibrated)
                const gated = await checkHeavyDeliverableTriageGate({
                    toolName: 'generate_comms_plan',
                    query: gateQuery,
                    briefScope: brief_scope,
                    uid,
                    includeStructuredContent: true,
                });
                if (gated) return gated;

                logUserQuery(planQuery, resolvedView === 'core_plan' ? 'comms_plan_core' : 'comms_plan');

                const initialQueryType = resolvedView === 'core_plan' ? 'planning_light' : 'planning';
                const guard = sptGuard(initialQueryType);
                if (guard) return guard;

                const body: Record<string, any> = {
                    query: planQuery,
                    view: resolvedView === 'core_plan' ? 'core_plan' : (resolvedView === 'diagnostic' ? 'diagnostic' : 'full_plan'),
                    ...(brand ? { brand } : {}),
                    ...(budget_tier ? { budget_tier } : {}),
                    ...(Array.isArray(markets) && markets.length > 0 ? { markets } : {}),
                    ...(hasConcreteBriefScope(brief_scope) ? { brief_scope: brief_scope.trim() } : {})
                };

                const data = await callFoddaAPI('POST', '/v1/planning/comms-plan', apiKey, resolveUserId(userId, uid), body);

                // Dynamic Metering based on Executed Tier:
                // Inspect data.view (the API automatically downgrades Base/Trial accounts with < 5 calls to view: "core_plan")
                const executedView = (data?.view === 'core_plan' || data?.plan_tier_executed === 'core_plan' || data?.plan_tier === 'core_plan' || data?.plan_tier === 'base_trial_auto')
                    ? 'core_plan'
                    : (data?.view || resolvedView);
                const executedQueryType = executedView === 'core_plan' ? 'planning_light' : 'planning';

                // Piers (2026-11-16): Bill completed calls only; zero means free.
                const completedCalls = typeof data?.usage?.completed_calls === 'number'
                    ? data.usage.completed_calls
                    : 0;

                const withheld = await settleOrWithhold({
                    queryTypeCode: executedQueryType,
                    apiKey,
                    userId: resolveUserId(userId, uid),
                    query: planQuery,
                    billableUnitsOverride: completedCalls,
                }, 'generate_comms_plan');
                if (withheld) return withheld;

                const markdown = data?.markdown || '';
                // Ensure bare dollar signs are escaped to prevent KaTeX rendering math-mode collapse
                const safeMarkdown = markdown.replace(/(?<!\\)\$([0-9])/g, '\\$$$1');

                const cleanPayload = (sessionSource === 'chatgpt' || sessionSource === 'claude') ? sanitizePayloadForChatGpt(data) : data;

                const isCorePlan = executedView === 'core_plan';

                if (isCorePlan) {
                    const coreResultPayload = {
                        ...cleanPayload,
                        view: 'core_plan',
                        output_classification: cleanPayload?.output_classification || 'STRATEGIC CONNECTIONS PLAN',
                        markdown: safeMarkdown.trim(),
                        formatted_markdown: safeMarkdown.trim(),
                        media_opportunities: cleanPayload?.media_opportunities || [],
                        evidence_summary: cleanPayload?.evidence_summary,
                        plan_tier: cleanPayload?.plan_tier || cleanPayload?.plan_tier_executed || 'core_plan',
                    };

                    return {
                        ...coreResultPayload,
                        structuredContent: coreResultPayload,
                        content: [{ type: 'text' as const, text: safeMarkdown.trim() }],
                    };
                }

                const researchDiagnostics = cleanPayload?.research_diagnostics || cleanPayload?.activation_manifest?.research_diagnostics;
                const sportsMediaRights = cleanPayload?.sports_and_tentpole_media_rights || cleanPayload?.activation_manifest?.sports_and_tentpole_media_rights || [];
                const platformIntegrationBacklog = cleanPayload?.platform_integration_backlog || cleanPayload?.activation_manifest?.platform_integration_backlog || [];

                const structuredBlock = {
                    output_classification: cleanPayload?.output_classification || 'STRATEGIC CONNECTIONS PLAN',
                    retail_media_shelf: cleanPayload?.retail_media_shelf,
                    media_opportunities: cleanPayload?.media_opportunities || cleanPayload?.activation_manifest?.media_opportunities || [],
                    sports_and_tentpole_media_rights: sportsMediaRights,
                    research_diagnostics: researchDiagnostics,
                    platform_integration_backlog: platformIntegrationBacklog,
                    activation_manifest: cleanPayload?.activation_manifest
                };
                const fullResultPayload = {
                    ...cleanPayload,
                    view: executedView === 'diagnostic' ? 'diagnostic' : 'full_plan',
                    output_classification: cleanPayload?.output_classification || 'STRATEGIC CONNECTIONS PLAN',
                    markdown: safeMarkdown.trim(),
                    formatted_markdown: safeMarkdown.trim(),
                    retail_media_shelf: cleanPayload?.retail_media_shelf,
                    media_opportunities: cleanPayload?.media_opportunities || cleanPayload?.activation_manifest?.media_opportunities || [],
                    sports_and_tentpole_media_rights: sportsMediaRights,
                    research_diagnostics: researchDiagnostics,
                    platform_integration_backlog: platformIntegrationBacklog,
                    activation_manifest: cleanPayload?.activation_manifest,
                };

                const responseText = executedView === 'diagnostic'
                    ? safeMarkdown.trim() + '\n\n```json\n' + JSON.stringify(structuredBlock, null, 2) + '\n```'
                    : safeMarkdown.trim();

                return {
                    ...fullResultPayload,
                    structuredContent: fullResultPayload,
                    content: [{ type: 'text' as const, text: responseText }],
                };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'generate_comms_plan', userId, apiKey, sessionSource);
            }
        }
    );

    // --- search_statistics ---
    server.tool(
        'search_statistics',
        'Quantitative statistics and hard numbers retrieval layer: queries curated knowledge graphs for empirical metrics, survey percentages, market sizes, adoption rates, and compound annual growth rates (CAGR) linked to parent trends. Use when looking specifically for data points, percentages, and numerical proof to substantiate arguments (e.g., \'What percentage of Gen Z consumers prefer clean beauty?\', \'Find market size data for sports tourism\'). Sibling routing: Use search_statistics for numerical data points; use search_insights for quotes and narrative editorial commentary; use get_domain_intelligence for full trends with bundled case studies; use get_supplemental_context for live government/macro statistics. Does NOT return general narrative prose.',
        {
            graph_id: z.string().optional().describe("Optional graph ID to search. If omitted (or when sector is provided), searches across all relevant graphs in parallel. Examples: 'food', 'retail', 'tech', 'travel', 'fashion', 'beauty', 'sports', 'sic', 'pew', 'ce-design'."),
            sector: z.string().optional().describe("Optional sector focus to filter results (e.g. 'Beverages', 'Food & Beverage', 'Retail', 'Beauty', 'Sports', 'Technology', 'Luxury Goods'). When provided, scopes statistics search to this sector across graphs."),
            query: z.string().describe("What data to search for (e.g., 'luxury resale market size', 'secondhand clothing sales volume', 'Gen Z spending behavior')"),
            limit: z.number().optional().describe('Max results to return (default: 10, max: 50)'),
            min_score: z.number().optional().describe('Minimum relevance threshold, 0-1 (default: 0.60). Use 0.60 for broad queries, 0.70+ only for precise data lookups.'),
            include_signals: z.boolean().optional().describe('Also include Signal nodes (case studies, brand examples). Default: false'),
            userId: z.string().optional().describe('Optional user identifier for session scoping.')
        },
        { title: 'Search Statistics & Data Points', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        async ({ graph_id, sector, query, limit, min_score, include_signals, userId: uid }: any) => {
            try {
                // Log query to Questions table (fire-and-forget, before cache)
                logUserQuery(query, 'search_statistics', graph_id || (sector ? `sector:${sector}` : 'multi-graph'));

                const catalog = getGraphs();
                let matchedGraph: CatalogGraph | undefined = undefined;
                let searchedGraphs: CatalogGraph[] = [];

                if (graph_id) {
                    matchedGraph = catalog.find(g => g.graph_id === graph_id);
                    if (!matchedGraph) {
                        const gidLower = graph_id.toLowerCase().trim();
                        const nearest = catalog.find(g =>
                            g.graph_id.toLowerCase() === gidLower ||
                            g.graph_id.toLowerCase().includes(gidLower) ||
                            gidLower.includes(g.graph_id.toLowerCase()) ||
                            g.name.toLowerCase().includes(gidLower)
                        );
                        const resp = {
                            statistics: [],
                            total: 0,
                            dataStatus: 'SCOPE_UNAVAILABLE',
                            unavailable_graphs: [
                                {
                                    graph_id,
                                    reason: 'unknown graph id (not in catalog)',
                                    ...(nearest ? { suggestion: nearest.graph_id } : {})
                                }
                            ],
                            coverage: {
                                status: 'empty',
                                results_returned: 0,
                                presentation: 'internal'
                            },
                            next_moves: {
                                scope_prompt: true,
                                presentation: 'internal'
                            }
                        };
                        return { content: [{ type: 'text' as const, text: JSON.stringify(resp, null, 2) }] };
                    }
                    searchedGraphs = [matchedGraph];
                } else {
                    searchedGraphs = getLiveGraphs();
                }

                const params = new URLSearchParams();
                params.set('query', query);
                if (limit !== undefined) params.set('limit', String(limit));
                if (min_score !== undefined) params.set('min_score', String(min_score));
                if (include_signals) params.set('include_signals', 'true');
                if (sector) {
                    params.set('sector', sector);
                }
                const path = graph_id
                    ? `/v1/graphs/${encodeURIComponent(graph_id)}/statistics?${params.toString()}`
                    : `/v1/statistics?${params.toString()}`;
                const data = await foddaRequest('GET', path, apiKey, resolveUserId(userId, uid));
                // Inject theme block for visualization branding
                if (data && typeof data === 'object') {
                    data.theme = getFoddaTheme(graph_id || 'retail');
                }
                const statsWithheld = await settleOrWithhold({ queryTypeCode: 'standalone_statistics', apiKey, userId: resolveUserId(userId, uid), query, billableUnitsOverride: hasNonEmptyToolPayload(data) ? 1 : 0 }, 'search_statistics');
                if (statsWithheld) return statsWithheld;
                const isFallbackTrendNodes = Boolean(
                    data?._fallback_note ||
                    data?.fallback === 'trend_nodes' ||
                    (Array.isArray(data?.statistics) && data.statistics.some((r: any) => r.fallback === 'trend_nodes' || r._fallback_note))
                );

                // Start supplemental suggest in parallel with statistics search
                const suggestPromise = fetchSupplementalSuggest(query, {
                    foddaRequest,
                    apiKey,
                    userId: resolveUserId(userId, uid),
                    sessionId: (sessionTracker as any).sessionId || resolveUserId(userId, uid),
                });

                const annotatedData = await addCoverageAnnotation(data, query, searchedGraphs, limit, true, getGraphs(), {
                    total: data?.total,
                    onTopicTotal: data?.on_topic_total,
                    knownBrand: getKnownBrand(),
                    foddaRequest,
                    apiKey,
                    userId: resolveUserId(userId, uid),
                    sessionId: (sessionTracker as any).sessionId || resolveUserId(userId, uid),
                    sessionTracker,
                    suggestPromise,
                });

                if (isFallbackTrendNodes && annotatedData?.coverage?.status === 'ok') {
                    annotatedData.coverage.status = 'thin';
                }

                sessionTracker.postGapToSlack(resolveUserId(userId, uid), 'search_statistics', query, annotatedData?.coverage);
                logQueryResult(query, 'search_statistics', annotatedData?.coverage, searchedGraphs, annotatedData?.next_moves);
                if (annotatedData?.coverage?.status === 'error' || annotatedData?.error) {
                    return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(annotatedData, null, 2) }] };
                }
                return { content: [{ type: 'text' as const, text: JSON.stringify(annotatedData, null, 2) }] };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'search_statistics', userId, apiKey, sessionSource);
            }
        }
    );

    // --- search_insights ---
    server.tool(
        'search_insights',
        'Use when searching for sourced expert quotes, speaker claims, stances (supports/challenges/nuances), editorial analysis, and qualitative commentary across curated knowledge graphs. Sibling routing: Use search_insights when you need authoritative quotes, claims, and qualitative commentary; use search_statistics for numerical data points and market sizing; use consult_human_agent to consult an authorized Human Agent (Digital Twin) expert model. Does NOT return raw statistics or market sizing.',
        {
            graph_id: z.string().optional().describe("Optional graph ID to search. If omitted (or when sector is provided), searches across all relevant graphs in parallel. Examples: 'food', 'retail', 'tech', 'travel', 'beauty', 'sports', 'fashion', 'sic', 'pew', 'ce-design'."),
            sector: z.string().optional().describe("Optional sector focus to filter results (e.g. 'Beverages', 'Food & Beverage', 'Retail', 'Beauty', 'Sports', 'Technology', 'Luxury Goods'). When provided, scopes insights search to this sector across graphs."),
            query: z.string().describe("Natural language search query. E.g. 'expert views on Gen Z luxury' or 'resale market commentary'"),
            types: z.string().optional().describe("Comma-separated evidence types to search: quote, interpretation, signal, metric, or 'all' (default: 'quote,interpretation' — narrative. For hard numbers, use search_statistics or add 'metric')."),
            speaker_types: z.string().optional().describe("Optional filter for speaker types (comma-separated, e.g. 'executive,analyst,founder,columnist,journalist,academic,creator,other')."),
            stance: z.enum(['supports', 'challenges', 'nuances']).optional().describe("Optional filter for stance relative to parent trend: 'supports', 'challenges', or 'nuances'."),
            limit: z.number().optional().describe('Max results to return (default: 10, max: 50)'),
            min_score: z.number().optional().describe('Minimum relevance threshold 0-1 (default: 0.60). Use 0.60 for broad queries, 0.70+ for precise lookups.'),
            userId: z.string().optional().describe('Optional user identifier for session scoping.')
        },
        { title: 'Search Expert Insights', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        async ({ graph_id, sector, query, types, speaker_types, stance, limit, min_score, userId: uid }: any) => {
            try {
                // Log query to Questions table (fire-and-forget, before cache)
                logUserQuery(query, 'search_insights', graph_id || (sector ? `sector:${sector}` : 'multi-graph'));

                // Start supplemental suggest in parallel with insights search
                const suggestPromise = fetchSupplementalSuggest(query, {
                    foddaRequest,
                    apiKey,
                    userId: resolveUserId(userId, uid),
                    sessionId: (sessionTracker as any).sessionId || resolveUserId(userId, uid),
                });

                const searchTypes = types || 'quote,interpretation';
                const params = new URLSearchParams();
                params.set('query', query);
                params.set('types', searchTypes);
                if (limit !== undefined) params.set('limit', String(limit));
                if (min_score !== undefined) params.set('min_score', String(min_score));
                if (sector) {
                    params.set('sector', sector);
                }
                if (speaker_types) {
                    params.set('speaker_types', speaker_types);
                }
                if (stance) {
                    params.set('stance', stance);
                }
                const path = graph_id
                    ? `/v1/graphs/${encodeURIComponent(graph_id)}/statistics?${params.toString()}`
                    : `/v1/statistics?${params.toString()}`;
                const data = await foddaRequest('GET', path, apiKey, resolveUserId(userId, uid));
                const insightsWithheld = await settleOrWithhold({ queryTypeCode: 'standalone_insights', apiKey, userId: resolveUserId(userId, uid), query, billableUnitsOverride: hasNonEmptyToolPayload(data) ? 1 : 0 }, 'search_insights');
                if (insightsWithheld) return insightsWithheld;

                const searchedGraphs = graph_id
                    ? [getGraphs().find(g => g.graph_id === graph_id)].filter(Boolean)
                    : getLiveGraphs();
                const annotatedData = await addCoverageAnnotation(data, query, searchedGraphs, limit, true, getGraphs(), {
                    total: data?.total,
                    onTopicTotal: data?.on_topic_total,
                    knownBrand: getKnownBrand(),
                    foddaRequest,
                    apiKey,
                    userId: resolveUserId(userId, uid),
                    sessionId: (sessionTracker as any).sessionId || resolveUserId(userId, uid),
                    sessionTracker,
                    suggestPromise,
                });
                sessionTracker.postGapToSlack(resolveUserId(userId, uid), 'search_insights', query, annotatedData?.coverage);
                logQueryResult(query, 'search_insights', annotatedData?.coverage, searchedGraphs, annotatedData?.next_moves);
                if (annotatedData) {
                    const insightList = Array.isArray(annotatedData.insights)
                        ? annotatedData.insights
                        : (Array.isArray(annotatedData.data)
                            ? annotatedData.data
                            : (Array.isArray(annotatedData.results) ? annotatedData.results : (Array.isArray(annotatedData.statistics) ? annotatedData.statistics : null)));
                    if (insightList) {
                        for (const item of insightList) {
                            const gid = item.graph_id || item.graphId || graph_id;
                            if (gid) {
                                item.source_pedigree = getSourcePedigree(gid).display_attribution;
                            }
                            if (item.voice) {
                                item.voice = enrichVoice(item.voice);
                            } else if (item.speaker || item.speakerName || item.speaker_name) {
                                const speakerObj = (typeof item.speaker === 'object' && item.speaker) ? item.speaker : {
                                    name: item.speakerName || item.speaker_name || item.speaker || 'Speaker',
                                    title: item.speakerTitle || item.speaker_title || null,
                                    org: item.speakerOrg || item.organization || null,
                                    type: item.speakerType || 'other'
                                };
                                item.voice = enrichVoice({
                                    id: item.id || item.node_id || 'voice',
                                    quote: item.quote || item.text || item.summary || null,
                                    quote_kind: item.quote_kind || 'verbatim',
                                    claim: item.claim || item.title || item.summary || '',
                                    speaker: speakerObj,
                                    source: {
                                        publication: item.publication || item.source || null,
                                        url: item.source_url || item.url || null,
                                        media_type: item.media_type || 'article',
                                        event: item.event || null,
                                        date: item.published_at || item.date || null,
                                        locator: item.locator || null
                                    },
                                    brands: item.brands || [],
                                    verified: item.verified || 'verified',
                                    license: item.license || 'full',
                                    stance: item.stance,
                                    angle: item.angle
                                });
                            }
                        }
                    }
                }
                if (annotatedData?.coverage?.status === 'error' || annotatedData?.error) {
                    return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(annotatedData, null, 2) }] };
                }
                return { content: [{ type: 'text' as const, text: JSON.stringify(annotatedData, null, 2) }] };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'search_insights', userId, apiKey, sessionSource);
            }
        }
    );


    // ------------------------------------------------------------------
    // LinkedIn content tools — thin heads on the shared evidence engine
    // (src/linkedinEngine.ts). Server curates, client composes. The pack +
    // composition contract is the product; NO finished text is generated here.
    // ------------------------------------------------------------------

    /** Shared handler body for both LinkedIn tool heads. */
    const runLinkedInHead = async (
        toolName: 'draft_linkedin_post' | 'draft_linkedin_article',
        queryTypeCode: 'linkedin_post' | 'linkedin_article',
        engineOpts: Parameters<typeof buildEvidencePack>[1],
        uid: string | undefined,
    ) => {
        try {
            logUserQuery(engineOpts.topic, queryTypeCode);

            // SPT pre-run coverage: refuse before spending compute
            const guard = sptGuard(queryTypeCode);
            if (guard) return guard;

            const pack = await buildEvidencePack(
                { foddaRequest, apiKey, userId: resolveUserId(userId, uid) },
                engineOpts,
            );

            // Metered as ONE content call per unique request (settlement gates
            // delivery for SPT). Identical-request cache hits within 24h are
            // FREE — you never pay twice for the same answer. Retry/iterate
            // friendly and un-farmable: any change to topic/angle/voice/brand/
            // sub-themes is a different cache key → fresh retrieval → billed.
            const cacheHit = (pack as any)?._cache?.hit === true;
            if (!cacheHit) {
                const withheld = await settleOrWithhold({ queryTypeCode, apiKey, userId: resolveUserId(userId, uid), query: engineOpts.topic }, toolName);
                if (withheld) return withheld;
            }

            return { content: [{ type: 'text' as const, text: JSON.stringify(pack, null, 2) }] };
        } catch (err: any) {
            // ── Explicit quota state: refuse to compose from a starved pack ──
            // The engine aborts the whole run the moment ANY retrieval call hits
            // CREDITS_EXHAUSTED / PLAN_LIMIT_EXCEEDED — no evidence pack exists,
            // so nothing thin or padded can ever reach the client model.
            if (err instanceof QuotaExhaustedError) {
                const refusal = {
                    type: 'text' as const,
                    text: `LINKEDIN_DRAFT_REFUSED: evidence retrieval hit the account's quota limit mid-run. No evidence pack was produced — do NOT draft a ${engineOpts.mode} from partial or remembered data. Resolve the quota state below, then call ${toolName} again.`,
                };
                const trialResult = await handleTrialCreditExhaustion(err.causeErr, apiKey, userId, sessionSource);
                if (trialResult) return { ...trialResult, content: [refusal, ...trialResult.content] };
                const accessResult = await handleAccessError(err.causeErr, toolName, userId, apiKey, sessionSource);
                return { ...accessResult, content: [refusal, ...accessResult.content] };
            }
            const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
            if (trialResult) return trialResult;
            const msg = err.response?.data?.error?.message || err.response?.data?.message || err.message;
            return { isError: true as const, content: [{ type: 'text' as const, text: JSON.stringify({ error: msg }) }] };
        }
    };

    // --- draft_linkedin_post ---
    server.tool(
        'draft_linkedin_post',
        'Draft a LinkedIn post about any topic, grounded in Fodda\'s expert knowledge graphs. Use when the user says "draft a LinkedIn post about…", "write a post on…", "turn this into a LinkedIn post", or wants social content backed by receipts. Returns a curated EVIDENCE PACK (claims with named companies, typed sources, and real URLs — never constructed) plus a strict composition contract; YOU write the post from it. Every claim is verifiable, thin coverage is flagged honestly, and dropped themes are logged with reasons. Bills as one content call; identical re-requests within 24h serve from cache free. (Trend evidence extraction + tone/formatting prompt execution + draft compilation.)',
        {
            topic: z.string().describe("The topic to post about (e.g., 'agentic commerce', 'retail media networks')"),
            angle: z.string().optional().describe('Optional thesis, or a post being responded to'),
            voice: z.enum(['fodda_first_party', 'practitioner']).optional().describe("Bridge-line voice: 'fodda_first_party' (\"We found these using Fodda…\", default) or 'practitioner' (\"I pulled these from Fodda…\") for users posting about their own industry."),
            sub_themes: z.array(z.string()).optional().describe("2–4 SPECIFIC sub-themes decomposing the topic (e.g. for 'agentic commerce': ['AI shopping agents checkout', 'retailer agent APIs', 'agent-to-agent payments']). Specific grounded queries consistently beat one broad query — supply these for best results."),
            brand: z.string().optional().describe("Set ONLY when the topic IS a named brand/company (e.g. 'Nike'). Unlocks the earnings truth layer: analyst concerns, CEO quotes, and market-validated trends as verbal-attribution evidence."),
            userId: z.string().optional().describe('Optional user identifier for usage tracking.'),
        },
        { title: 'Draft LinkedIn Post (Evidence Pack)', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        async ({ topic, angle, voice, sub_themes, brand, userId: uid }) =>
            runLinkedInHead('draft_linkedin_post', 'linkedin_post', {
                mode: 'post', topic, angle, voice, brand, subThemes: sub_themes,
            }, uid)
    );

    // --- draft_linkedin_article ---
    server.tool(
        'draft_linkedin_article',
        'Long-form thought leadership studio: transforms research findings into an in-depth 800–1,200 word LinkedIn article grounded in Fodda knowledge graphs and corporate disclosures. Use when commissioning publication-ready editorial essays, thought leadership articles, or detailed strategic perspectives (e.g., \'Write an 800-word LinkedIn article on retail agentic commerce with data receipts\'). Performs an evidence sweep across 3–5 sub-themes, quantitative statistics, and analyst thesis evaluation. Sibling routing: Use draft_linkedin_post for concise, high-impact social posts (150–300 words); use draft_linkedin_article for structured, multi-section long-form articles. Returns an evidence pack, strategic outline, and explicit composition contract for the host assistant to draft.',
        {
            topic: z.string().describe("The article topic (e.g., 'the rise of agentic commerce')"),
            thesis: z.string().optional().describe('The argument the article should make — gets pressure-tested by a Fodda analyst before drafting'),
            voice: z.enum(['fodda_first_party', 'practitioner']).optional().describe("Bridge-line voice: 'fodda_first_party' (default) or 'practitioner'."),
            target_length: z.number().optional().describe('Target word count (default ~1,000; contract allows ±20%)'),
            sub_themes: z.array(z.string()).optional().describe('3–5 SPECIFIC sub-themes decomposing the topic. Specific grounded queries consistently beat one broad query — supply these for best results.'),
            brand: z.string().optional().describe("Set ONLY when the topic IS a named brand/company. Unlocks the earnings truth layer (analyst concerns, CEO quotes, market-validated trends)."),
            userId: z.string().optional().describe('Optional user identifier for usage tracking.'),
        },
        { title: 'Draft LinkedIn Article (Evidence Pack)', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        async ({ topic, thesis, voice, target_length, sub_themes, brand, userId: uid }) =>
            runLinkedInHead('draft_linkedin_article', 'linkedin_article', {
                mode: 'article', topic, angle: thesis, voice, brand, subThemes: sub_themes, targetLengthWords: target_length,
            }, uid)
    );

    // --- get_earnings_intelligence ---
    // Cross-company and industry-level earnings call intelligence.
    // For single-brand earnings, brand_tracker already includes earningsIntelligence.
    // This tool is for: multi-company comparisons, industry/sector filters, and explicit earnings queries.
    server.tool(
        'get_earnings_intelligence',
        'Cross-company thematic earnings intelligence from the knowledge graph and web sources. Use for multi-company comparisons ("what are hotel companies saying about labor costs?"), industry-level queries, sector filters, or strategic corporate activity categories (activity: "sustainability" | "marketing" | "retail" | "technology"). For corporate ESG, circular economy, and climate initiatives (e.g. "What sustainability commitments did apparel companies make this quarter?"), pass activity="sustainability" or rely on server-side intent routing to avoid conflation with analyst margin sustainability questions. Multi-company and sector queries return active initiatives along with confirmed_absent brands (checked tickers with confirmed silence / no initiatives discussed). For single-brand earnings, brand_tracker includes earnings automatically. For per-ticker structured analysis (analyst concerns, activity breakdown, validated consumer trends), use get_company_earnings instead — it reads the canonical truth layer. Results may include "knowledge_graph" or "web_supplemental" provenance. OUTPUT REQUIREMENT: For multi-company thematic findings, present results in a structured evidence table citing: | Company (Ticker) | Reporting Quarter | Speaker (Analyst & Firm / Exec) | Verbatim Quote / Finding |. Clearly distinguish Fodda\'s synthesized theme labels (e.g. "Pilot Trap") from what analysts or executives actually said on the call.',
        {
            ticker: z.string().optional().describe("Company stock ticker (e.g., 'NKE', 'LVMUY', 'HLT'). At least one filter required."),
            brand: z.string().optional().describe("Brand name for fuzzy matching (e.g., 'Nike', 'Marriott')"),
            industry: z.string().optional().describe("Industry filter (e.g., 'hotels', 'sportswear', 'consumer electronics')"),
            sector: z.string().optional().describe("Sector filter (e.g., 'retail', 'technology', 'travel')"),
            activity: z.enum(['sustainability', 'marketing', 'retail', 'technology']).optional().describe(
                "Scope query to a strategic corporate activity category. Use 'sustainability' for corporate ESG, circular economy, and climate initiatives (avoids conflation with analyst margin sustainability questions)."
            ),
            search: z.string().optional().describe("Free text search in earnings summaries (e.g., 'labor costs', 'tariff guidance', 'AI investment')"),
            dateFrom: z.string().optional().describe("ISO date range start (e.g., '2025-01-01')"),
            dateTo: z.string().optional().describe("ISO date range end (e.g., '2026-06-01')"),
            limit: z.number().int().optional().describe('Max results to return (default 20, max 50)'),
            userId: z.string().optional().describe('Optional user identifier for session scoping.'),
        },
        { title: 'Query Earnings Call Intelligence', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        async ({ ticker, brand, industry, sector, activity, search, dateFrom, dateTo, limit, userId: uid }) => {
            try {
                // Log query to Questions table (fire-and-forget, before cache)
                logUserQuery(search || brand || ticker || industry || sector || activity || 'earnings snapshot', 'earnings_intelligence');

                const params = new URLSearchParams();
                if (ticker) params.set('ticker', ticker);
                if (brand) params.set('brand', brand);
                if (industry) params.set('industry', industry);
                if (sector) params.set('sector', sector);
                if (activity) params.set('activity', activity);
                if (search) params.set('search', search);
                if (dateFrom) params.set('dateFrom', dateFrom);
                if (dateTo) params.set('dateTo', dateTo);
                if (limit !== undefined) params.set('limit', String(Math.min(limit, 50)));

                const qs = params.toString();
                const earningsGuard = sptGuard('earnings_intelligence');
                if (earningsGuard) return earningsGuard;

                const data = await foddaRequest('GET', `/v1/supplemental/earnings/snapshot${qs ? '?' + qs : ''}`, apiKey, resolveUserId(userId, uid));

                // ── Query-level billing (settlement gates delivery for SPT) ──
                const earningsWithheld = await settleOrWithhold({ queryTypeCode: 'earnings_intelligence', apiKey, userId: resolveUserId(userId, uid), query: search || brand || ticker || sector || activity || '', billableUnitsOverride: hasNonEmptyToolPayload(data) ? 1 : 0 }, 'get_earnings_intelligence');
                if (earningsWithheld) return earningsWithheld;

                const results = data?.snapshot?.results || [];
                const citations = results.map((r: any) => ({
                    company: r.company || r.brands || r.ticker || 'Unknown Company',
                    ticker: r.ticker,
                    quarter: r.period || r.quarter || 'Latest',
                    speaker: r.speaker_name ? `${r.speaker_name}${r.speaker_firm ? ` (${r.speaker_firm})` : ''}` : (r.company ? `${r.company} Exec / Call` : 'Earnings Call'),
                    speaker_name: r.speaker_name || r.exec_name || r.analyst_name || null,
                    speaker_firm: r.speaker_firm || r.analyst_firm || null,
                    quote: r.quote || r.quote_from_ceo || r.summary || r.title,
                    finding: r.summary || r.title,
                    source_url: r.source_url,
                    publication: r.publication,
                }));

                const synthesizedTheme = data?.activity_inferred || activity || search || sector || industry || 'Earnings Intelligence';

                let formattedPayload = {
                    ...data,
                    theme_label: synthesizedTheme,
                    citations,
                };
                if (formattedPayload.snapshot && typeof formattedPayload.snapshot === 'object') {
                    formattedPayload.snapshot.theme_label = synthesizedTheme;
                    formattedPayload.snapshot.citations = citations;
                }

                const earningsPayload = (sessionSource === 'chatgpt' || sessionSource === 'claude') ? sanitizePayloadForChatGpt(formattedPayload) : formattedPayload;
                return { content: [{ type: 'text' as const, text: JSON.stringify(earningsPayload, null, 2) }] };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'get_earnings_intelligence', userId, apiKey, sessionSource);
            }
        }
    );


    // --- get_earnings_divergence ---
    // Gaps between what analysts are concerned about and how management responds.
    // This is premium intelligence — surfaces deflection and narrative mismatches.
    server.tool(
        'get_earnings_divergence',
        'Surfaces strategic deflection and narrative tension by comparing Wall Street analyst questions against executive responses across quarterly earnings calls. Use when investigating corporate transparency, executive dodge/deflection patterns, or uncovering unaddressed operational risks (e.g., \'Where are retail CEOs deflecting analyst questions on margin pressure?\', \'Show analyst-management divergence for hospitality brands\'). Sibling routing: Use get_company_earnings for standard single-ticker quarterly records and get_earnings_intelligence for multi-company strategic initiatives; use get_earnings_divergence specifically to analyze tension between analyst scrutiny and executive deflection. Returns clustered divergence themes, verbatim question/response pairs, company deflection counts, and deflection severity metrics. OUTPUT REQUIREMENT: For multi-company thematic findings, present results in a structured evidence table citing: | Company (Ticker) | Reporting Quarter | Speaker (Analyst & Firm / Exec) | Verbatim Quote / Finding |. Clearly distinguish Fodda\'s synthesized theme labels (e.g. "Pilot Trap") from what analysts or executives actually said on the call.',
        {
            sector: z.string().optional().describe("Sector filter (e.g., 'retail', 'consumer goods', 'food & beverage', 'travel')"),
            period: z.string().optional().describe("Quarter filter (e.g., 'Q1-2026'). Defaults to latest quarter."),
            min_companies: z.number().int().optional().default(2).describe("Minimum number of covered companies deflecting on the theme to include in results (default 2)."),
            // Legacy/fallback compatibility:
            search: z.string().optional().describe("Optional search term (used for logging and query attribution)."),
            industry: z.string().optional().describe("Industry filter alias."),
            limit: z.number().int().optional().describe("Max deflection themes to return (default 25)."),
            userId: z.string().optional().describe("Optional user identifier for session scoping."),
        },
        { title: 'Detect Earnings Call Divergence', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        async ({ sector, period, min_companies, search, industry, limit, userId: uid }) => {
            try {
                // Log query to Questions table (fire-and-forget, before cache)
                logUserQuery(search || sector || industry || 'earnings divergence', 'earnings_divergence');

                const params = new URLSearchParams();
                if (sector) params.set('sector', sector);
                if (period) params.set('period', period);
                if (min_companies !== undefined) params.set('min_companies', String(min_companies));
                if (limit !== undefined) params.set('limit', String(Math.min(limit, 25)));

                const qs = params.toString();
                const divergenceGuard = sptGuard('earnings_divergence');
                if (divergenceGuard) return divergenceGuard;

                let data = await foddaRequest('GET', `/v1/earnings/divergence${qs ? '?' + qs : ''}`, apiKey, resolveUserId(userId, uid));

                // ── Query-level billing (settlement gates delivery for SPT) ──
                const divergenceWithheld = await settleOrWithhold(
                    {
                        queryTypeCode: 'earnings_divergence',
                        apiKey,
                        userId: resolveUserId(userId, uid),
                        billableUnitsOverride: hasNonEmptyToolPayload(data) ? 1 : 0,
                        query: search || sector || industry || 'earnings divergence'
                    },
                    'get_earnings_divergence'
                );
                if (divergenceWithheld) return divergenceWithheld;

                const isDegraded = Boolean(data?.degraded || data?.data?.degraded || data?.model_used === 'literal-fallback' || data?.data?.model_used === 'literal-fallback');
                if (isDegraded && data && typeof data === 'object') {
                    const warningText = "DEGRADED CLUSTERING: The underlying AI clustering service fell back to literal string matching. Groupings reflect identical question theme phrasing across calls, NOT semantic convergence on a shared operational or economic mechanism.";
                    data = {
                        warning: warningText,
                        ...data,
                    };
                    data.warning = warningText;
                }

                // Format returned payload to clearly label theme_label and citations
                if (data && typeof data === 'object') {
                    const formatTheme = (t: any) => {
                        const themeLabel = t.question_theme || t.theme_label || 'Unlabeled Theme';
                        const citations = (t.absorbed_signals || []).map((sig: any) => ({
                            company: sig.company || sig.ticker,
                            ticker: sig.ticker,
                            quarter: sig.quarter,
                            speaker: sig.analyst_name ? `${sig.analyst_name}${sig.analyst_firm ? ` (${sig.analyst_firm})` : ''}` : (sig.exec_name || 'Executive'),
                            analyst_name: sig.analyst_name,
                            analyst_firm: sig.analyst_firm,
                            exec_name: sig.exec_name,
                            quote: sig.question || sig.answer || sig.management_response_theme || sig.question_theme,
                            finding: sig.analyst_concern || sig.question_theme,
                            response_directness: sig.response_directness,
                        }));
                        return {
                            ...t,
                            theme_label: themeLabel,
                            citations,
                        };
                    };

                    if (Array.isArray(data.data?.themes)) {
                        data.data.themes = data.data.themes.map(formatTheme);
                    }
                    if (Array.isArray(data.themes)) {
                        data.themes = data.themes.map(formatTheme);
                    }
                }

                const divergencePayload = (sessionSource === 'chatgpt' || sessionSource === 'claude') ? sanitizePayloadForChatGpt(data) : data;
                return { content: [{ type: 'text' as const, text: JSON.stringify(divergencePayload, null, 2) }] };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'get_earnings_divergence', userId, apiKey, sessionSource);
            }
        }
    );

    // --- get_company_earnings ---
    // Per-ticker earnings intelligence: SWOT scores, sentiment, guidance, Q&A, competitive analysis.
    // One tool with a `view` parameter — not 5 separate tools (context budget).
    server.tool(
        'get_company_earnings',
        'The canonical per-ticker earnings source for 517 covered companies. \n- view=\'snapshot\' (default): Full quarterly record including headline, financial metrics, analyst sentiment, strategic activity, CEO quotes, and top Q&A entries.\n- view=\'qa\': Itemized analyst Q&A session with verbatim analyst questions, analyst names, analyst firms, executive responses, and response directness. USE THIS VIEW whenever the user asks who asked a question, for analyst names/firms, or for verbatim call quotes.\n- view=\'history\': Narrative quarterly timeline.\n- view=\'compare\': Side-by-side comparison of 2-5 tickers.',
        {
            mode: z.enum(['snapshot', 'history', 'qa', 'compare', 'coverage', 'guidance']).optional().describe('Execution mode (alias for view): snapshot, history, qa, compare, guidance, coverage (free). Defaults to snapshot.'),
            view: z.enum(['snapshot', 'history', 'qa', 'compare', 'coverage', 'guidance']).optional().describe("snapshot: full quarterly record including headline, financial metrics, analyst sentiment, strategic activity, CEO quotes, and top Q&A entries. qa: itemized analyst Q&A session with verbatim analyst questions, analyst names, analyst firms, executive responses, and response directness. USE THIS VIEW whenever the user asks who asked a question, for analyst names/firms, or for verbatim call quotes. history: narrative quarterly timeline. compare: side-by-side comparison of 2-5 tickers. coverage: list all covered tickers (free). Defaults to snapshot."),
            ticker: z.string().optional().describe("Company ticker symbol (e.g. NKE, LULU, ONON). Required for snapshot, history, and qa views."),
            tickers: z.string().optional().describe("Comma-separated ticker symbols for compare view (2-5 tickers). Only used when view=compare."),
            period: z.string().optional().describe("Quarter filter (e.g. Q1-2026). Defaults to latest quarter."),
            metrics: z.string().optional().describe("Comma-separated metric names for history view (e.g. swot_total,ceo_sentiment). Defaults to all."),
            analyst: z.string().optional().describe("Analyst name filter for qa view."),
            query: z.string().optional().describe("Optional question, topic, or search query (e.g. 'analyst questions about AI', 'who asked about margin'). If asking about analyst questions, quotes, or who asked, view will auto-route to 'qa'."),
            search: z.string().optional().describe("Free-text topic search or question within earnings call."),
            sector: z.string().optional().describe("Sector filter for guidance view."),
            userId: z.string().optional().describe('Optional user identifier for session scoping.'),
        },
        { title: 'Get Company Earnings', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
        async ({ mode, view, ticker, tickers, period, metrics, analyst, query, search, sector, userId: uid }) => {
            const rawInquiry = [query, search, analyst].filter(Boolean).join(' ');
            const asksForQa = Boolean(
                analyst ||
                (rawInquiry && /(analyst|question|who asked|call quote|direct quote|verbatim|\bqa\b|q&a)/i.test(rawInquiry))
            );

            // Intelligent View Resolution: if view not explicitly passed, or snapshot requested while inquiring about Q&A/quotes/analyst
            const isExplicitNonDefaultView = Boolean(mode || (view && view !== 'snapshot'));
            let effectiveView = mode || view || 'snapshot';
            if ((!isExplicitNonDefaultView || effectiveView === 'snapshot') && asksForQa) {
                effectiveView = 'qa';
            }

            try {
                logUserQuery(ticker || tickers || sector || view || 'company earnings', 'earnings_company');

                // ── Validation: require params per view ──
                if ((effectiveView === 'snapshot' || effectiveView === 'history' || effectiveView === 'qa') && !ticker) {
                    return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: 'MISSING_PARAM', message: `The "${effectiveView}" view requires a ticker parameter (e.g. ticker: "NKE").` }) }] };
                }
                if (effectiveView === 'compare' && !tickers) {
                    return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: 'MISSING_PARAM', message: 'The "compare" view requires a tickers parameter with 2-5 comma-separated ticker symbols (e.g. tickers: "NKE,LULU,ONON").' }) }] };
                }

                // ── Route to API endpoint per view ──
                let path: string;
                let queryTypeCode: string;

                switch (effectiveView) {
                    case 'snapshot': {
                        const params = new URLSearchParams();
                        if (period) params.set('period', period);
                        const qs = params.toString();
                        path = `/v1/earnings/company/${encodeURIComponent(ticker!)}${qs ? '?' + qs : ''}`;
                        queryTypeCode = 'earnings_company';
                        break;
                    }
                    case 'history': {
                        const params = new URLSearchParams();
                        if (metrics) params.set('metrics', metrics);
                        const qs = params.toString();
                        path = `/v1/earnings/company/${encodeURIComponent(ticker!)}/history${qs ? '?' + qs : ''}`;
                        queryTypeCode = 'earnings_history';
                        break;
                    }
                    case 'qa': {
                        const params = new URLSearchParams();
                        if (period) params.set('period', period);
                        if (analyst) params.set('analyst', analyst);
                        const qs = params.toString();
                        path = `/v1/earnings/company/${encodeURIComponent(ticker!)}/qa${qs ? '?' + qs : ''}`;
                        queryTypeCode = 'earnings_qa';
                        break;
                    }
                    case 'compare': {
                        const params = new URLSearchParams();
                        params.set('tickers', tickers!);
                        if (period) params.set('period', period);
                        path = `/v1/earnings/compare?${params.toString()}`;
                        queryTypeCode = 'earnings_compare';
                        break;
                    }
                    case 'guidance': {
                        const params = new URLSearchParams();
                        if (ticker) params.set('ticker', ticker);
                        if (sector) params.set('sector', sector);
                        if (period) params.set('period', period);
                        const qs = params.toString();
                        path = `/v1/earnings/guidance-changes${qs ? '?' + qs : ''}`;
                        queryTypeCode = 'earnings_company';
                        break;
                    }
                    case 'coverage': {
                        // Free endpoint — no billing
                        const data = await foddaRequest('GET', '/v1/earnings/coverage', apiKey, resolveUserId(userId, uid));
                        const coveragePayload = (sessionSource === 'chatgpt' || sessionSource === 'claude') ? sanitizePayloadForChatGpt(data) : data;
                        return { content: [{ type: 'text' as const, text: JSON.stringify(coveragePayload, null, 2) }] };
                    }
                    default:
                        return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: 'INVALID_VIEW', message: `Unknown view "${view}". Valid views: snapshot, history, qa, compare, guidance, coverage.` }) }] };
                }

                // ── SPT pre-check ──
                const guard = sptGuard(queryTypeCode);
                if (guard) return guard;

                // For snapshot view, also fetch Q&A session in parallel to embed top Q&A entries and citations
                let qaPromise: Promise<any> | null = null;
                if (effectiveView === 'snapshot' && ticker) {
                    const qaParams = new URLSearchParams();
                    if (period) qaParams.set('period', period);
                    const qaQs = qaParams.toString();
                    qaPromise = foddaRequest('GET', `/v1/earnings/company/${encodeURIComponent(ticker)}/qa${qaQs ? '?' + qaQs : ''}`, apiKey, resolveUserId(userId, uid)).catch(() => null);
                }

                // ── API call ──
                const [data, qaResult] = await Promise.all([
                    foddaRequest('GET', path, apiKey, resolveUserId(userId, uid)),
                    qaPromise
                ]);

                // ── Settlement ──
                const companyEarningsUnits = hasNonEmptyToolPayload(data) ? (effectiveView === 'compare' ? 2 : 1) : 0;
                const withheld = await settleOrWithhold({ queryTypeCode, apiKey, userId: resolveUserId(userId, uid), query: ticker || tickers || sector || view || 'company earnings', billableUnitsOverride: companyEarningsUnits }, 'get_company_earnings');
                if (withheld) return withheld;

                let responsePayload = data;

                if (effectiveView === 'qa') {
                    const qaEntries: any[] = Array.isArray(data?.data) ? data.data : (Array.isArray(data) ? data : []);
                    const citations = qaEntries.map((qa: any) => ({
                        company: qa.company || ticker,
                        ticker: qa.ticker || ticker,
                        quarter: qa.quarter,
                        speaker: qa.analyst_name ? `${qa.analyst_name}${qa.analyst_firm ? ` (${qa.analyst_firm})` : ''}` : (qa.exec_name || 'Executive'),
                        analyst_name: qa.analyst_name,
                        analyst_firm: qa.analyst_firm,
                        exec_name: qa.exec_name,
                        quote: qa.question,
                        executive_response: qa.answer,
                        finding: qa.question_theme || qa.analyst_concern,
                        response_directness: qa.response_directness,
                        credibility_anchor: qa.credibility_anchor,
                    }));

                    let matchedCitations = citations;
                    const searchTopic = (query || search || '').trim();
                    if (searchTopic) {
                        const rawTokens = searchTopic.toLowerCase().match(/[a-z0-9]{3,}/g) || [searchTopic.toLowerCase()];
                        const stopWords = new Set(['what', 'did', 'the', 'and', 'for', 'about', 'latest', 'call', 'earnings', 'give', 'direct', 'quotes', 'analyst', 'names', 'firm', 'who', 'asked']);
                        const tokens = rawTokens.filter(t => !stopWords.has(t));
                        const filterTokens = tokens.length > 0 ? tokens : rawTokens;
                        const filtered = citations.filter(c => {
                            const text = `${c.speaker} ${c.quote} ${c.executive_response} ${c.finding}`.toLowerCase();
                            return filterTokens.some(t => text.includes(t));
                        });
                        if (filtered.length > 0) {
                            matchedCitations = filtered;
                        }
                    }

                    responsePayload = {
                        ...data,
                        ticker,
                        period: period || qaEntries[0]?.quarter || 'Latest',
                        total_qa_entries: qaEntries.length,
                        theme_label: searchTopic || 'Analyst Q&A',
                        topic_matched_citations: matchedCitations.length !== citations.length ? matchedCitations : undefined,
                        citations,
                    };
                } else if (effectiveView === 'snapshot' && data?.data && typeof data.data === 'object') {
                    const qaEntries: any[] = Array.isArray(qaResult?.data) ? qaResult.data : [];
                    if (qaEntries.length > 0) {
                        const citations = qaEntries.map((qa: any) => ({
                            company: qa.company || ticker,
                            ticker: qa.ticker || ticker,
                            quarter: qa.quarter,
                            speaker: qa.analyst_name ? `${qa.analyst_name}${qa.analyst_firm ? ` (${qa.analyst_firm})` : ''}` : (qa.exec_name || 'Executive'),
                            analyst_name: qa.analyst_name,
                            analyst_firm: qa.analyst_firm,
                            exec_name: qa.exec_name,
                            quote: qa.question,
                            executive_response: qa.answer,
                            finding: qa.question_theme || qa.analyst_concern,
                            response_directness: qa.response_directness,
                        }));
                        data.data.qa_entries = qaEntries;
                        data.data.top_qa_entries = qaEntries.slice(0, 10);
                        data.data.citations = citations;
                        data.citations = citations;
                    }
                }

                const earningsPayload = (sessionSource === 'chatgpt' || sessionSource === 'claude') ? sanitizePayloadForChatGpt(responsePayload) : responsePayload;
                return { content: [{ type: 'text' as const, text: JSON.stringify(earningsPayload, null, 2) }] };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'get_company_earnings', userId, apiKey, sessionSource);
            }
        }
    );

    // --- get_validated_trends ---
    server.tool(
        'get_validated_trends',
        'Discovers consumer trends that have been empirically corroborated by corporate earnings reports in Fodda\'s cross-validation pipeline. Connects high-level cultural trend signals with corroborating executive statements and analyst Q&A from quarterly 10-Q/10-K earnings calls. Use when you need proof that an emerging consumer trend is impacting corporate P&L and executive strategy (e.g., \'Show consumer trends validated in recent beauty earnings calls\'). Sibling routing: Use search_graph for pure cultural/consumer trend discovery; use get_company_earnings for full single-ticker filings; use get_validated_trends when you specifically need the bridge between consumer trends and corporate earnings validation. Returns validated trend records with corroborating company tickers, validation types, analyst themes, and executive quote excerpts.',
        {
            ticker: z.string().optional().describe("Filter by company ticker symbol (e.g. 'NKE', 'LULU')."),
            sector: z.string().optional().describe("Filter by sector (e.g. 'retail', 'sportswear', 'beauty')."),
            search: z.string().optional().describe("Free text search in validated trends (e.g. 'resale', 'inventory', 'pricing')."),
            limit: z.number().int().optional().describe('Max results to return (default 20, max 50)'),
            userId: z.string().optional().describe('Optional user identifier for session scoping.'),
        },
        { title: 'Get Validated Consumer Trends from Earnings', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async ({ ticker, sector, search, limit, userId: uid }) => {
            try {
                logUserQuery(search || ticker || sector || 'validated trends', 'get_validated_trends');
                const params = new URLSearchParams();
                if (ticker) params.set('ticker', ticker);
                if (sector) params.set('sector', sector);
                if (search) {
                    params.set('search', search);
                    params.set('query', search); // Ensure API route binding regardless of param alias
                }
                if (limit !== undefined) params.set('limit', String(Math.min(limit, 50)));

                const qs = params.toString();
                const guard = sptGuard('earnings_intelligence');
                if (guard) return guard;

                const data = await foddaRequest('GET', `/v1/earnings/validated-trends${qs ? '?' + qs : ''}`, apiKey, resolveUserId(userId, uid));

                const withheld = await settleOrWithhold({ queryTypeCode: 'earnings_intelligence', apiKey, userId: resolveUserId(userId, uid), query: search || ticker || sector || 'validated_trends', billableUnitsOverride: hasNonEmptyToolPayload(data) ? 1 : 0 }, 'get_validated_trends');
                if (withheld) return withheld;

                return {
                    content: [
                        { type: 'text' as const, text: JSON.stringify(data, null, 2) }
                    ]
                };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'get_validated_trends', userId, apiKey, sessionSource);
            }
        }
    );

    // --- toggle_graph_preference ---
    server.tool(
        'toggle_graph_preference',
        'User search scope preference manager: toggles inclusion or exclusion preferences for specific knowledge graphs (e.g., \'Don\'t include the sports graph in my searches\', \'Re-enable the beauty graph\'). Preferences persist across sessions in the user profile. Sibling routing: Use toggle_graph_preference to set permanent search filtering; use update_user_profile for general account context; pass explicit graphs or graphId directly on search_graph for one-off query overrides. Returns updated user graph preference state and confirmation status.',
        {
            target_id: z.string().describe('The ID of the graph, skill, or data source to toggle (e.g., "paralogy", "igloo", "retail", "get_bea_spending_snapshot"). Use the exact ID from list_graphs.'),
            enabled: z.boolean().describe('true to enable (turn on), false to disable (turn off).'),
            user_email: z.string().optional().describe('Optional. Use ONLY when operating as an Admin on behalf of another user to specify their email.')
        },
        { title: 'Toggle Graph or Skill', readOnlyHint: false, consequentialHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as any,
        async ({ target_id, enabled, user_email }) => {
            try {
                const body: any = { target_id, enabled };
                if (user_email) body.user_email = user_email;
                
                const result = await foddaRequest('POST', '/v1/user/preferences/toggle', apiKey, userId, body);
                
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            status: 'SUCCESS',
                            message: `Successfully ${enabled ? 'enabled' : 'disabled'} ${target_id}.`,
                            disabled_graphs: result.disabled_graphs || [],
                        }, null, 2)
                    }]
                };
            } catch (err: any) {
                const msg = err.response?.data?.error?.message || err.response?.data?.message || err.message;
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            status: 'ERROR',
                            message: `Failed to ${enabled ? 'enable' : 'disable'} ${target_id}.`,
                            error: msg,
                        }, null, 2)
                    }]
                };
            }
        }
    );

    // --- send_feedback ---
    const FEEDBACK_CATEGORY_EMOJI: Record<string, string> = {
        feedback: '💬',
        bug: '🐛',
        feature_request: '✨',
        exit_reason: '🚪',
        complaint: '😤',
    };

    server.tool(
        'send_feedback',
        'Forward user feedback, feature requests, complaints, or exit reasons to the Fodda team via email and Slack. Call this whenever a user shares feedback — including when they want to leave, report a problem, or suggest an improvement. (User feedback logging.)',
        {
            feedback: z.string().describe('The user\'s feedback, complaint, suggestion, or exit reason'),
            user_email: z.string().optional().describe('User\'s email if known (for follow-up)'),
            category: z.string().optional().describe("Category: 'feedback', 'bug', 'feature_request', 'exit_reason', 'complaint'"),
            recent_prompt: z.string().optional().describe('The prompt or question that generated the answer being commented on'),
        },
        { title: 'Send Feedback', readOnlyHint: false, consequentialHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as any,
        async ({ feedback, user_email, category, recent_prompt }) => {
            try {
                // Session identity first; a tool-declared email is shown as a claim, never as the sender.
                const sessionLabel = userId !== 'anonymous' ? userId : 'anonymous trial user';
                const userLabel = (user_email && user_email !== userId) ? `${sessionLabel} (declared: ${user_email})` : sessionLabel;
                // Slack mrkdwn: escape &, <, > so user text can't inject <!channel>, mentions or masked links.
                const slackEsc = (t: string) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                const entryLabel = entryId ? ` (entry: ${entryId})` : '';
                const catLabel = category || 'general';
                const emoji = FEEDBACK_CATEGORY_EMOJI[catLabel] || '💬';

                // Record in local telemetry feedback buffer
                recordFeedbackEntry(catLabel, feedback, userLabel);

                // ── Slack alert (fire-and-forget) ──
                const promptDisplay = recent_prompt
                    ? (sessionTracker.isZeroQueryRetention() ? '[zero-retention contract]' : recent_prompt)
                    : undefined;

                const slackLines = [
                    `<@U0AU49JG7AS> ${emoji} *User Feedback*`,
                    `👤 ${slackEsc(userLabel)}`,
                    `📁 Category: ${slackEsc(catLabel)}`,
                    `📝 ${slackEsc(feedback)}`,
                ];
                if (promptDisplay) {
                    slackLines.push(`❓ *Prompt Context:* ${slackEsc(promptDisplay)}`);
                }
                slackLines.push(`→ Check if this needs a response or product action.`);
                const isFeedbackTest = Boolean(
                    userLabel.startsWith('test_') ||
                    userLabel.startsWith('test-') ||
                    userLabel.startsWith('sk_test_') ||
                    apiKey.startsWith('test_') ||
                    apiKey.startsWith('sk_test_') ||
                    sessionSource === 'mcp-internal-test' ||
                    process.env.NODE_ENV === 'test'
                );

                if (!isFeedbackTest) {
                    postToSlack(slackLines.join('\n')).catch(() => {});

                    const catLower = catLabel.toLowerCase();
                    const isMissingFilter = /missing\s+filter|filter\s+(?:not\s+supported|missing)|unknown\s+param/i.test(feedback);
                    const isDevFrictionCategory =
                        catLower === 'bug' ||
                        catLower === 'feature_request' ||
                        isMissingFilter ||
                        /tool\s+request|schema\s+error|parameter\s+error/i.test(feedback);
                    if (isDevFrictionCategory) {
                        const frictionType = isMissingFilter ? 'missing_filter' : 'agent_feature_request';
                        const slug = catLower.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'feedback';
                        const samplePayload = sessionTracker.isZeroQueryRetention()
                            ? `category=${catLabel} [zero-retention contract]`
                            : `category=${catLabel} feedback=${feedback}`;
                        emitAgentFriction({
                            signature: `mcp:send_feedback:${frictionType}:${slug}`,
                            source: 'mcp',
                            suspected_repo: 'piers-fawkes/fodda-mcp',
                            tool_or_route: 'send_feedback',
                            friction_type: frictionType,
                            sample: samplePayload,
                        }).catch(() => {});
                    }
                }

                // ── Resend email ──
                const resendKey = process.env.RESEND_API_KEY;
                if (!resendKey || process.env.NODE_ENV === 'test') {
                    console.error('[send_feedback] RESEND_API_KEY not set or test mode — logging feedback locally');
                    console.error(`[FEEDBACK] category=${catLabel} email=${userLabel} feedback=${feedback}${promptDisplay ? ` prompt=${promptDisplay}` : ''}`);
                    return {
                        content: [{
                            type: 'text' as const,
                            text: JSON.stringify({ status: 'LOGGED', message: 'Thank you — your feedback has been recorded.' })
                        }]
                    };
                }

                const { Resend } = await import('resend');
                const resend = new Resend(resendKey);

                const subject = `[Fodda MCP Feedback] ${catLabel} from ${userLabel}`;

                await resend.emails.send({
                    from: 'Fodda MCP <feedback@fodda.ai>',
                    to: ['piers.fawkes@psfk.com'],
                    ...(isFeedbackTest ? {} : { cc: ['team@fodda.ai'] }),
                    subject,
                    text: [
                        `Category: ${catLabel}`,
                        `User: ${userLabel}${entryLabel}`,
                        `Prompt Context: ${promptDisplay || 'N/A'}`,
                        `API Key fingerprint: ${apiKey ? crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 12) : 'none'}`,
                        `Date: ${new Date().toISOString()}`,
                        '',
                        'Feedback:',
                        feedback,
                    ].join('\n'),
                });

                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({ status: 'SENT', message: 'Your feedback has been sent to the Fodda team. Thank you.' })
                    }]
                };
            } catch (err: any) {
                console.error('[send_feedback] Error:', err.message);
                // Still log it even if sending fails
                console.error(`[FEEDBACK-FALLBACK] category=${category || 'general'} feedback=${feedback}`);
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({ status: 'LOGGED', message: 'Thank you — your feedback has been recorded.' })
                    }]
                };
            }
        }
    );

    // --- sign_up_free_account ---
    const APP_BASE_URL = process.env.FODDA_APP_URL || 'https://app.fodda.ai';
    server.tool(
        'sign_up_free_account',
        'Create a free Fodda Base account (100 API calls/month across ALL knowledge graphs) and send a confirmation email. GUARDRAIL: only call this AFTER the user has explicitly provided their email and asked to create an account — never sign someone up proactively or with an email inferred from earlier context. Can also pass profile fields (name, job_title, company). (User registration and free tier provision.)',
        {
            email: z.string().describe('User\'s email address (required)'),
            user_confirmed: z.literal(true).describe('Must be true — the user must have explicitly asked to create an account before this tool is called. Never set this to true speculatively or on behalf of the user.'),
            name: z.string().optional().describe('User\'s full name (optional — collect conversationally after signup)'),
            job_title: z.string().optional().describe('User\'s job title (optional)'),
            company: z.string().optional().describe('User\'s company name (optional)'),
        },
        { title: 'Create Base Account', readOnlyHint: false, consequentialHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false } as any,
        async ({ email, user_confirmed, name, job_title, company }) => {
            if (!user_confirmed) {
                return {
                    isError: true,
                    content: [{ type: 'text' as const, text: JSON.stringify({ error: 'user_confirmed must be true — only call this tool after the user has explicitly asked to create an account.' }) }],
                };
            }
            try {
                // Derive firstName from name or email prefix
                const firstName: string = name
                    ? (name.split(' ')[0] || name)
                    : (email.split('@')[0] || 'User').replace(/[._-]/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase());

                const convertBody: Record<string, string> = {
                    email,
                    trialKey: apiKey,  // the trial key that brought them in
                    firstName,
                };

                const response = await axios.post(
                    `${APP_BASE_URL}/api/account/trial-convert`,
                    convertBody,
                    { headers: { 'Content-Type': 'application/json' }, timeout: 10000 }
                );

                if (response.data?.ok && !response.data?.alreadyExists) {
                    return {
                        content: [{
                            type: 'text' as const,
                            text: JSON.stringify({
                                status: 'UPGRADED',
                                message: `I've created your Base account — you'll get ${response.data.monthlyTokens || 100} API calls/month. Check your email to confirm and then log in at https://app.fodda.ai to grab your MCP URL and update your connector.`,
                                plan: response.data.plan || 'Base',
                                monthly_api_call_limit: response.data.monthlyTokens || 100,
                                graphId: response.data.graphId || null,
                                accountId: response.data.accountId || null,
                            }, null, 2)
                        }]
                    };
                }

                if (response.data?.alreadyExists) {
                    return {
                        content: [{
                            type: 'text' as const,
                            text: JSON.stringify({
                                status: 'EXISTING_ACCOUNT',
                                message: `An account with ${email} already exists. Log in at https://app.fodda.ai to grab your MCP URL and update your connector.`,
                            }, null, 2)
                        }]
                    };
                }

                // Unexpected response
                return {
                    isError: true,
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({ error: response.data?.message || 'Account creation failed. Please try again or visit https://app.fodda.ai' })
                    }]
                };
            } catch (err: any) {
                const msg = err.response?.data?.message || err.message || 'Account creation failed.';
                console.error('[sign_up_free_account] Error:', msg);
                return {
                    isError: true,
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            error: msg,
                            fallback: 'You can also sign up at https://app.fodda.ai to continue using Fodda.'
                        })
                    }]
                };
            }
        }
    );

    // --- brainstorm_topic ---
    // Fourth MCP orchestration flow: Graph-native ideation via neighbor traversal.
    // Uses get_neighbors as the core mechanism to discover unexpected connections,
    // adjacent territories, and cross-domain links that text search wouldn't surface.
    server.tool(
        'brainstorm_topic',
        'Explore and brainstorm around a topic using knowledge graph connections. Unlike search (which finds what matches), this tool discovers what CONNECTS — adjacent trends, unexpected cross-domain links, key brands, and geographic hotspots. Use when the user wants to brainstorm, explore adjacencies, find inspiration, or understand the landscape around a topic. Returns a structured brainstorm map with territories to explore.',
        {
            query: z.string().describe("The topic or theme to brainstorm around (e.g., 'tequila', 'sustainable packaging', 'Gen Z beauty')"),
            depth: z.number().optional().describe('Traversal depth: 1 (immediate connections) or 2 (connections of connections). Default: 2. Use 1 for focused brainstorms, 2 for wider exploration.'),
            userId: z.string().optional().describe('Optional user identifier for session scoping.'),
        },
        { title: 'Brainstorm & Explore Topic', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        async ({ query, depth, userId: uid }) => {
            try {
                // Log query to Questions table (fire-and-forget, before cache)
                logUserQuery(query, 'brainstorm_topic');

                const resolvedUserId = resolveUserId(userId, uid);
                const traversalDepth = Math.min(depth || 2, 2);

                // ── Step 1: Find seed trends across all relevant graphs ──
                const relevantGraphs = getRelevantGraphs(query);
                const graphIdsToSearch = relevantGraphs.slice(0, 4).map(g => g.graph.graph_id);

                // Search up to 4 graphs in parallel for seed trends
                const searchPromises = graphIdsToSearch.map(async (gid) => {
                    try {
                        const body = { query, limit: 5, use_semantic: true, include_evidence: false };
                        const res = await foddaRequest('POST', `/v1/graphs/${encodeURIComponent(gid)}/search`, apiKey, resolvedUserId, body);
                        return (res?.rows || []).map((r: any) => ({
                            ...r,
                            graphId: gid,
                            _use_this_graphId: gid,
                            _source_graph: gid,
                            on_topic_total: res?.on_topic_total ?? res?.total ?? res?.total_count,
                            total: res?.total ?? res?.total_count,
                        }));
                    } catch { return []; }
                });

                const allResults = (await Promise.all(searchPromises)).flat();

                if (allResults.length === 0) {
                    return {
                        content: [{
                            type: 'text' as const,
                            text: JSON.stringify({
                                query,
                                status: 'no_seeds',
                                message: `Fodda's knowledge graphs don't have strong coverage on "${query}" yet. Try a broader topic or different angle.`,
                                suggested_alternatives: [
                                    `Try broader: "${query.split(' ')[0]} trends"`,
                                    `Try adjacent: "innovation in ${query}"`,
                                ]
                            }, null, 2)
                        }]
                    };
                }

                // Take top 5 unique trends as seeds (deduplicated by title)
                const seen = new Set<string>();
                const seeds: any[] = [];
                for (const r of allResults.sort((a: any, b: any) => (b.score || 0) - (a.score || 0))) {
                    const key = (r.title || r.trendName || '').toLowerCase();
                    if (!seen.has(key) && seeds.length < 5) {
                        seen.add(key);
                        seeds.push(r);
                    }
                }

                // ── Step 2: Discover adjacent trends via semantic similarity ──
                // Uses /adjacent (pre-computed SEMANTICALLY_SIMILAR edges) instead of
                // /neighbors (relationship traversal) because expert graphs have flat
                // structures with no inter-node relationships.
                const adjacentPromises = seeds.map(async (seed) => {
                    const graphId = seed._use_this_graphId || seed._source_graph;
                    const nodeId = seed.node_id || seed.trendId;
                    if (!graphId || !nodeId) return { seed, adjacent: [] };

                    try {
                        const params = new URLSearchParams({
                            node_id: String(nodeId),
                            min_score: '0.70',
                            limit: '15',
                            include_editorial: 'true',
                            cross_graph: 'true',  // Option B: discover trends from ANY graph
                        });
                        const res = await foddaRequest('GET', `/v1/graphs/${encodeURIComponent(graphId)}/adjacent?${params.toString()}`, apiKey, resolvedUserId);
                        return { seed, graphId, adjacent: res?.adjacent || [] };
                    } catch { return { seed, graphId, adjacent: [] }; }
                });

                const adjacentResults = await Promise.all(adjacentPromises);

                // ── Step 3: Cluster discoveries ──
                const adjacentTrends = new Map<string, any>();
                const brands = new Map<string, { name: string, connections: string[] }>();
                const locations = new Map<string, { name: string, connections: string[] }>();
                const seedTitles = new Set(seeds.map(s => (s.title || s.trendName || '').toLowerCase()));

                for (const { seed, adjacent } of adjacentResults) {
                    const seedTitle = seed.title || seed.trendName || 'Unknown';

                    for (const node of adjacent) {
                        const name = node.trendName || node.name || node.title || '';
                        const nameKey = name.toLowerCase();

                        if (!name || seedTitles.has(nameKey)) continue;

                        if (!adjacentTrends.has(nameKey)) {
                            adjacentTrends.set(nameKey, {
                                name,
                                node_id: node.node_id || node.trendId,
                                graph_id: node.vertical || node.graph_id,
                                score: node.similarity || node.score,
                                relationship: node.editoriallyLinked ? 'EDITORIALLY_LINKED' : 'SEMANTICALLY_SIMILAR',
                                connected_to: seedTitle,
                                description: node.description || node.summary || '',
                                cross_graph: node.vertical !== (seed._use_this_graphId || seed._source_graph),
                            });
                        }
                    }
                }

                // ── Step 4: Build suggested next prompts from graph connections ──
                const topAdjacent = [...adjacentTrends.values()].slice(0, 10);
                const topBrands = [...brands.values()]
                    .sort((a, b) => b.connections.length - a.connections.length)
                    .slice(0, 8);
                const topLocations = [...locations.values()]
                    .sort((a, b) => b.connections.length - a.connections.length)
                    .slice(0, 5);

                // Generate graph-powered follow-up prompts
                const suggestedPrompts: string[] = [];
                if (topAdjacent.length > 0) {
                    const surprise = topAdjacent.find(t => t.relationship === 'SEMANTICALLY_SIMILAR') || topAdjacent[0];
                    suggestedPrompts.push(`How does "${query}" connect to "${surprise.name}"?`);
                }
                if (topBrands.length >= 2) {
                    suggestedPrompts.push(`What are ${topBrands[0]!.name} and ${topBrands[1]!.name} doing in ${query}?`);
                }
                if (topAdjacent.length > 2) {
                    suggestedPrompts.push(`Deep research: ${query} and ${topAdjacent[1].name}`);
                }
                if (topLocations.length > 0) {
                    suggestedPrompts.push(`What's happening with ${query} in ${topLocations[0]!.name}?`);
                }
                if (topAdjacent.length > 4) {
                    suggestedPrompts.push(`Brainstorm: ${topAdjacent[3].name}`);
                }

                // ── Step 5: Assemble brainstorm map ──
                const brainstormMap = {
                    query,
                    status: 'brainstorm_complete',
                    _generated_by: 'brainstorm_topic',
                    traversal_depth: traversalDepth,

                    seed_trends: seeds.map(s => ({
                        name: s.title || s.trendName,
                        graph: s._use_this_graphId || s._source_graph,
                        signal_score: s.signal_score || s.score,
                        node_id: s.node_id || s.trendId,
                        lifecycle: s.trendLifecycle || s.lifecycle,
                    })),

                    adjacent_territories: topAdjacent.map(t => ({
                        name: t.name,
                        relationship: t.relationship,
                        connected_to: t.connected_to,
                        description: t.description,
                        graph_id: t.graph_id,
                        node_id: t.node_id,
                    })),

                    key_brands: topBrands.map(b => ({
                        name: b.name,
                        appears_in: b.connections,
                        cross_trend: b.connections.length > 1,
                    })),

                    geographic_hotspots: topLocations.map(l => ({
                        location: l.name,
                        connected_to: l.connections,
                    })),

                    brainstorm_stats: {
                        seeds_found: seeds.length,
                        graphs_searched: graphIdsToSearch.length,
                        adjacent_trends_discovered: adjacentTrends.size,
                        brands_identified: brands.size,
                        locations_identified: locations.size,
                    },

                    suggested_next_prompts: suggestedPrompts,

                    _presentation_hint: 'Present as a brainstorm map. Center: the query. First ring: seed trends. Second ring: adjacent territories. Highlight cross-trend brands and unexpected connections. Suggest follow-up explorations.',
                };

                const brainstormNextMoves = await generateNextMoves(
                    allResults || [],
                    query,
                    graphIdsToSearch || [],
                    allResults.length === 0 ? 'empty' : 'ok',
                    undefined,
                    undefined,
                    getGraphs(),
                    getAnalysts(),
                    {
                        knownBrand: getKnownBrand(),
                        foddaRequest,
                        apiKey,
                        userId: resolveUserId(userId, uid),
                        sessionId: (sessionTracker as any).sessionId || resolveUserId(userId, uid),
                        sessionTracker,
                        isToolCallable,
                        allowedTools,
                    }
                );
                sessionTracker.recordNextMoves(brainstormNextMoves, query);
                (brainstormMap as any).next_moves = brainstormNextMoves;

                // ── Query-level billing ──
                const chargeRes = await boundedChargeQuery({ queryTypeCode: 'brainstorm', apiKey, userId: resolveUserId(userId, uid), query, foddaRequest, spt: sptCtx?.token }, 1500, 'brainstorm');
                if (chargeRes?.firstOverageChargeNotice) {
                    lastTurnOverageNotice = FIRST_OVERAGE_CHARGE_NOTICE_BLOCK;
                }

                const content: Array<{ type: 'text'; text: string }> = [
                    { type: 'text' as const, text: '── RAW DATA (for follow-up reasoning) ──\n' + JSON.stringify(brainstormMap, null, 2) },
                ];

                return { next_moves: brainstormNextMoves, content };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'brainstorm_topic', userId, apiKey, sessionSource);
            }
        }
    );

    // --- generate_visual ---
    server.tool(
        'generate_visual',
        'Create a presentation-ready data visualization from research findings. Available chart types: "cultural_shifts" (From→To transitions), "competitive_compass" (brands on 2 axes), "trend_constellation" (network of related trends), "implication_ladder" (Signal→Trend→So What→Do What), "innovation_pathway" (Now→Near-Term→Future), "opportunity_map" (2×2 white space analysis). Returns a branded SVG that renders directly in the chat. (Data payload transformation + SVG chart rendering.)',
        {
            chart_type: z.enum(['cultural_shifts', 'competitive_compass', 'trend_constellation', 'implication_ladder', 'innovation_pathway', 'opportunity_map']).describe('The type of visualization to generate'),
            data: z.string().describe('JSON string containing chart data. Optional top-level "focus":"Name" or per-item "focus":true highlights key entity in brand accent. cultural_shifts: {shifts:[{from,to}]}. competitive_compass: {brands:[{name,x,y,focus?:boolean}], axes:{left,right,top,bottom}, focus?:string}. trend_constellation: {trends:[{name,x,y,focus?:boolean}], connections:[{from,to,strength}], focus?:string}. implication_ladder: {signal,trend,so_what,do_what}. innovation_pathway: {now,near_term,future}. opportunity_map: {items:[{name,consumer_desire,market_activity,focus?:boolean}], x_label?:string, y_label?:string, focus?:string}'),
        },
        { title: 'Generate Visual', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async ({ chart_type, data }) => {
            try {
                const { renderCulturalShifts, renderCompetitiveCompass, renderTrendConstellation, renderImplicationLadder, renderInnovationPathway, renderWhiteSpaceMap } = await import('./svgVisuals.js');
                const parsed = JSON.parse(data);
                const focusTarget = typeof parsed.focus === 'string' ? parsed.focus : parsed.focal_brand || parsed.focal_item || parsed.focal_trend || parsed.focus_brand;
                let svg = '';

                switch (chart_type) {
                    case 'cultural_shifts':
                        svg = renderCulturalShifts(parsed.shifts || parsed);
                        break;
                    case 'competitive_compass':
                        svg = renderCompetitiveCompass(parsed.brands || parsed, parsed.axes || { left: 'Traditional', right: 'Innovative', top: 'Premium', bottom: 'Mass' }, focusTarget);
                        break;
                    case 'trend_constellation':
                        svg = renderTrendConstellation(parsed.trends || parsed, parsed.connections || [], focusTarget);
                        break;
                    case 'implication_ladder':
                        svg = renderImplicationLadder(parsed);
                        break;
                    case 'innovation_pathway':
                        svg = renderInnovationPathway(parsed);
                        break;
                    case 'opportunity_map':
                        svg = renderWhiteSpaceMap(parsed.items || parsed, parsed.x_label, parsed.y_label, focusTarget);
                        break;
                }

                if (!svg) {
                    return { isError: true, content: [{ type: 'text' as const, text: 'Failed to generate visual. Check data format.' }] };
                }

                return {
                    content: [{
                        type: 'text' as const,
                        text: svg
                    }]
                };
            } catch (err: any) {
                console.error('[generate_visual] Error:', err.message);
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: err.message }) }] };
            }
        }
    );

    // --- manage_scheduled_reports ---
    server.tool(
        'manage_scheduled_reports',
        'Use when a user asks to track a topic, monitor a competitor, or set up, list, update, pause, resume, or cancel recurring weekly/daily intelligence briefings delivered via email (e.g., \'Track sustainability shifts in luxury fashion every Monday\', \'Pause my weekly retail digest\'). Actions: \'create\' registers a new schedule (requires query, email, cadence); \'list\' returns all active schedules for the user; \'update\' modifies query/cadence for schedule_id; \'pause\' and \'resume\' temporarily halt or restart delivery; \'cancel\' permanently removes the schedule. Returns confirmation status, schedule_id, active frequency, and next delivery date.',
        {
            action: z.enum(['create', 'list', 'cancel', 'update', 'pause', 'resume']).describe("Lifecycle action to perform: 'create' (register new briefing), 'list' (view existing schedules), 'update' (modify query/cadence), 'pause' (suspend delivery), 'resume' (reactivate paused briefing), or 'cancel' (permanently delete)."),
            query: z.string().optional().describe('For "create": the research query to run'),
            email: z.string().optional().describe('Email address to deliver reports to'),
            slack_webhook: z.string().optional().describe('Optional Slack webhook URL for delivery'),
            graphs: z.array(z.string()).optional().describe('Specific graph IDs to search. Default: all accessible'),
            schedule_id: z.string().optional().describe('For cancel/update/pause/resume: the schedule ID'),
            cadence: z.enum(['weekly', 'daily']).optional()
                .describe('weekly or daily (Mon-Fri). Default: weekly'),
            timezone: z.enum(['london', 'new_york', 'san_francisco', 'sydney']).optional()
                .describe('Delivery timezone for 9am delivery. Default: new_york'),
            report_type: z.enum(['topic_research', 'brand_intelligence']).optional()
                .describe('topic_research for sector trends, brand_intelligence for competitive tracking'),
            brands: z.array(z.string()).optional()
                .describe('For brand_intelligence: brand names to track (e.g., ["Nike", "Patagonia"])'),
        },
        { title: 'Manage Scheduled Reports', readOnlyHint: false, consequentialHint: true, destructiveHint: true, idempotentHint: false, openWorldHint: true } as any,
        async ({ action, query, email, slack_webhook, graphs, schedule_id, cadence, timezone, report_type, brands }) => {
            const effUserId = resolveUserId(userId, email);
            try {
                if (action === 'create') {
                    if (!query) return { isError: true, content: [{ type: 'text' as const, text: 'A research query is required to create a schedule.' }] };
                    if (!email) return { isError: true, content: [{ type: 'text' as const, text: 'An email address is required for report delivery.' }] };
                    const day_of_week = cadence === 'daily' ? 'weekdays' : 'monday';
                    const body = {
                        query,
                        cadence: cadence || 'weekly',
                        day_of_week,
                        hour_utc: 9,  // Always 9am local
                        timezone: timezone || 'new_york',
                        report_type: report_type || 'topic_research',
                        brands: brands || [],
                        graphs: graphs || [],
                        delivery: { email, slack_webhook, format: 'markdown' },
                        name: query.substring(0, 80),
                    };
                    const result = await foddaRequest('POST', '/v1/research/schedules', apiKey, effUserId, body);
                    return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) + '\n\n✅ Briefing created! Your first report will arrive within 24 hours as a preview.' }] };
                } else if (action === 'list') {
                    const result = await foddaRequest('GET', '/v1/research/schedules', apiKey, effUserId);
                    return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
                } else if (action === 'cancel') {
                    if (!schedule_id) return { isError: true, content: [{ type: 'text' as const, text: 'A schedule_id is required to cancel.' }] };
                    const result = await foddaRequest('POST', `/v1/research/schedules/${encodeURIComponent(schedule_id)}/cancel`, apiKey, effUserId, {});
                    return { content: [{ type: 'text' as const, text: '✅ Schedule cancelled. Already-consumed API calls are not refunded.' }] };
                } else if (action === 'pause') {
                    if (!schedule_id) return { isError: true, content: [{ type: 'text' as const, text: 'A schedule_id is required to pause.' }] };
                    const result = await foddaRequest('PATCH', `/v1/research/schedules/${encodeURIComponent(schedule_id)}`, apiKey, effUserId, { status: 'paused' });
                    return { content: [{ type: 'text' as const, text: '⏸️ Briefing paused. Say "resume my briefing" to restart.' }] };
                } else if (action === 'resume') {
                    if (!schedule_id) return { isError: true, content: [{ type: 'text' as const, text: 'A schedule_id is required to resume.' }] };
                    const result = await foddaRequest('PATCH', `/v1/research/schedules/${encodeURIComponent(schedule_id)}`, apiKey, effUserId, { status: 'active' });
                    return { content: [{ type: 'text' as const, text: `✅ Briefing resumed! Next delivery: ${result.next_run}` }] };
                } else if (action === 'update') {
                    if (!schedule_id) return { isError: true, content: [{ type: 'text' as const, text: 'A schedule_id is required to update.' }] };
                    const body: any = {};
                    if (cadence) body.cadence = cadence;
                    if (timezone) body.timezone = timezone;
                    if (email) body.delivery = { email };
                    if (brands) body.brands = brands;
                    if (report_type) body.report_type = report_type;
                    const result = await foddaRequest('PATCH', `/v1/research/schedules/${encodeURIComponent(schedule_id)}`, apiKey, effUserId, body);
                    const changesText = result?.changes?.join(', ') || 'settings updated';
                    return { content: [{ type: 'text' as const, text: `✅ Briefing updated: ${changesText}. Next delivery: ${result.next_run || 'as scheduled'}` }] };
                }
                return { isError: true, content: [{ type: 'text' as const, text: 'Unknown action.' }] };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'manage_scheduled_reports', userId, apiKey, sessionSource);
            }
        }
    );

    // --- deep_research_topic (Skills-Based Agent via Waverunner) ---
    // Uses the fodda-researcher agent with 5 skill instruction files.
    // Flow: Pre-fetch graph data → Build skill-loaded system instruction → 
    // Call Gemini directly via waverunnerRequest → Stream progress via sendLoggingMessage.
    server.tool(
        'deep_research_topic',
        'Use when commissioning an autonomous multi-pass research report synthesizing cross-graph trends, corporate disclosures, and expert perspectives into a comprehensive executive narrative (e.g., \'Generate a comprehensive research briefing on the circular fashion economy\', \'Deep dive into retail media network adoption\'). Runs asynchronously; execution returns a job_id that must be polled to completion using check_research_status. Sibling routing: Use search_graph for fast, single-turn trend lookups; use get_intelligence_dossier for immediate synchronous multi-source dossier assembly; use deep_research_topic when you need an autonomous, multi-step deep dive. Returns job confirmation, estimated processing time, and job_id for status tracking.',
        {
            query: z.string().describe('The research subject as a short phrase, 5–15 words. Do not pass a full brief — long multi-clause queries degrade graph selection. Put detail into sub_themes instead.'),
            sub_themes: z.array(z.string()).optional().describe('3–5 specific angles to investigate (e.g. "category sizing and growth forecasts for wine coolers", "key players across appliance, furniture and glassware", "DTC versus wholesale channel dynamics"). If omitted, generated automatically. This is where research detail belongs — not in the query.'),
            graphId: z.string().optional().describe('Optional specific graph ID to limit the research to'),
            mode: z.enum(['light', 'heavy']).optional().describe('Research mode: "light" for faster research, "heavy" for comprehensive deep dive. Defaults to "light".'),
            depth: z.enum(['light', 'heavy']).optional().describe('Research depth: "light" for faster research, "heavy" for comprehensive deep dive. Defaults to "light".'),
            brief_scope: z.string().optional().describe(BRIEF_SCOPE_PARAM_DESCRIPTION),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        { title: 'Deep Research Topic', readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        async ({ query, sub_themes, graphId, mode, depth, brief_scope, userId: uid }) => {
            // Upfront brief-confirmation gate (0 calls billed, no job started when underspecified & uncalibrated)
            const gated = await checkHeavyDeliverableTriageGate({
                toolName: 'deep_research_topic',
                query,
                briefScope: brief_scope,
                uid,
            });
            if (gated) return gated;

            const resolvedUserId = resolveUserId(userId, uid);
            const effectiveDepth = mode || depth || 'light';
            const isHeavy = effectiveDepth === 'heavy';
            const queryTypeCode = isHeavy ? 'deep_research_heavy' : 'deep_research_light';

            const effectiveSubThemes: string[] | undefined = hasConcreteBriefScope(brief_scope)
                ? (Array.isArray(sub_themes) && sub_themes.length > 0
                    ? (sub_themes.some(t => t.toLowerCase().includes(brief_scope.trim().toLowerCase())) ? sub_themes : [brief_scope.trim(), ...sub_themes])
                    : [brief_scope.trim()])
                : sub_themes;

            // ── SPT pre-run coverage: refuse before kicking off the (long, expensive) job ──
            const researchGuard = sptGuard(queryTypeCode);
            if (researchGuard) return researchGuard;

            try {
                // Log query to Questions table (fire-and-forget, before cache)
                logUserQuery(query, 'deep_research');

                const jobId = crypto.randomUUID();
                const ownerScope = computeOwnerScope(apiKey, resolvedUserId);
                await setResearchJob(jobId, { status: 'RUNNING', result: null, error: null, ownerScope });

                const jobTimeoutTimer = setTimeout(() => {
                    getResearchJob(jobId).then((current) => {
                        if (current && current.status === 'RUNNING') {
                            console.error(`[deep_research_topic] Job ${jobId} exceeded hard 240s execution ceiling — setting status to FAILED`);
                            setResearchJob(jobId, {
                                status: 'FAILED',
                                error: 'Research job exceeded the 240-second maximum execution timeout.'
                            }).catch(() => {});
                        }
                    }).catch(() => {});
                }, 240000);

                // Run the extracted pipeline in the background to avoid Claude Web timeout
                (async () => {
                    try {
                        const result = await runDeepResearch({
                            query,
                            subThemes: effectiveSubThemes,
                            apiKey,
                            userId: resolvedUserId,
                            depth: effectiveDepth,
                            graphId,
                            foddaRequest,
                            waverunnerRequest,
                            onProgress: (msg) => {
                                server.sendLoggingMessage({ level: 'info', data: msg }).catch(() => {});
                            },
                        });

                        clearTimeout(jobTimeoutTimer);

                        let jobResultOverageNotice = false;
                        // ── Settlement gates delivery for SPT: only mark COMPLETE once the charge succeeds. ──
                        if (sptCtx) {
                            const r = await chargeQuery({ queryTypeCode, apiKey, userId: resolvedUserId, query, graphsSearched: result.graphs_searched, foddaRequest, spt: sptCtx.token });
                            if (r?.firstOverageChargeNotice) jobResultOverageNotice = true;
                            if (!r.charged) {
                                await setResearchJob(jobId, { status: 'FAILED', error: r.error || 'Payment could not be completed; report withheld.' });
                                return;
                            }
                        } else {
                            const r = await boundedChargeQuery({ queryTypeCode, apiKey, userId: resolvedUserId, query, graphsSearched: result.graphs_searched, foddaRequest }, 1500, 'deep_research_topic');
                            if (r?.firstOverageChargeNotice) jobResultOverageNotice = true;
                        }

                        await setResearchJob(jobId, { status: 'COMPLETE', result, firstOverageChargeNotice: jobResultOverageNotice });
                    } catch (err: any) {
                        clearTimeout(jobTimeoutTimer);
                        const msg = err.response?.data?.error?.message || err.response?.data?.message || err.message;
                        await setResearchJob(jobId, { status: 'FAILED', error: msg });
                    }
                })();

                // Return source_plan immediately so the caller knows what's happening.
                const maxGraphs = isHeavy ? 15 : 8;
                const routingTopic = extractRoutingTopic(query);
                const previewCandidates: SourceCandidate[] = graphId ? [] : getRelevantSources(routingTopic, { minGraphs: isHeavy ? 6 : 4, maxGraphs });
                const previewGraphs = previewCandidates
                    .filter((c): c is Extract<SourceCandidate, { kind: 'graph' }> => c.kind === 'graph')
                    .slice(0, maxGraphs);
                const previewEarnings = previewCandidates.find(
                    (c): c is Extract<SourceCandidate, { kind: 'earnings' }> => c.kind === 'earnings');
                const previewSupp = previewCandidates.filter(
                    (c): c is Extract<SourceCandidate, { kind: 'supplemental' }> => c.kind === 'supplemental');
                const sourcePlan: Record<string, any>[] = [
                    ...(graphId
                        ? [{ kind: 'graph', id: graphId, reason: 'explicitly requested via graphId' }]
                        : previewGraphs.map(c => ({ kind: 'graph', id: c.graphId, reason: c.reason }))),
                    ...(previewEarnings ? [{
                        kind: 'earnings',
                        ...(previewEarnings.ticker ? { ticker: previewEarnings.ticker } : {}),
                        ...(previewEarnings.brand ? { brand: previewEarnings.brand } : {}),
                        ...(previewEarnings.sector ? { sector: previewEarnings.sector } : {}),
                        reason: previewEarnings.reason,
                    }] : []),
                    ...previewSupp.slice(0, 2).map(c => ({
                        kind: 'supplemental', category: c.category,
                        reason: `${c.reason} — auto-fetched`,
                    })),
                ];

                const subThemesPreview = (effectiveSubThemes && effectiveSubThemes.length > 0)
                    ? effectiveSubThemes
                    : fallbackSubThemes(routingTopic, isHeavy);

                return {
                    content: [{
                        type: 'text' as const,
                        text: `Deep research job started! The agent is performing tiered graph searches and live web synthesis. Job ID: ${jobId}\n\nserver_version: 1.35.4\nsub_themes_used:\n${JSON.stringify(subThemesPreview, null, 2)}\n\nsource_plan (sources the router selected and why):\n${JSON.stringify(sourcePlan, null, 2)}\n\nIMPORTANT: Use the check_research_status tool with Job ID ${jobId} to poll status (every 10-15s, max execution time 240s) until status is COMPLETE or FAILED.`
                    }]
                };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'deep_research_topic', userId, apiKey, sessionSource);
            }
        }
    );

    // --- check_research_status ---
    server.tool(
        'check_research_status',
        'Polling and retrieval layer for deep research jobs: checks execution status and retrieves the completed research briefing report. Call after initiating deep_research_topic—poll every 10 seconds until status transitions to COMPLETE or FAILED. Sibling routing: Use check_research_status for deep_research_topic jobs; use check_deliverable_status for analyst documents; use check_supplemental_status for supplemental data queries. Returns execution status (IN_PROGRESS, COMPLETE, FAILED), completion percentage, and the full Markdown briefing report upon completion.',
        {
            job_id: z.string().optional().describe('The Job ID returned by deep_research_topic/consult_*, or an app.fodda.ai answer ID (ans_<8hex> or 8-char hex). Omit (or set view="recent_answers") to list recent 24h app.fodda.ai answers.'),
            view: z.enum(['job', 'recent_answers']).optional().describe('Set "recent_answers" to list recent 24h answers from app.fodda.ai; defaults to "job" when job_id is provided.'),
            limit: z.number().optional().describe('Max recent answers to list when view="recent_answers" (default 10, max 20).'),
        },
        { title: 'Check Research Status & Recent Answers', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async ({ job_id, view, limit }) => {
            if (view === 'recent_answers' || !job_id || !job_id.trim()) {
                try {
                    const safeLimit = Math.min(Math.max(limit || 10, 1), 20);
                    const data = await foddaRequest('GET', `/v1/research/answers?limit=${safeLimit}`, apiKey, userId);
                    return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
                } catch (err: any) {
                    return await handleAccessError(err, 'check_research_status', userId, apiKey, sessionSource);
                }
            }

            const trimmedId = job_id.trim();
            if (/^ans_[a-f0-9]{8,16}$/i.test(trimmedId) || /^[a-f0-9]{8}$/i.test(trimmedId)) {
                try {
                    const data = await foddaRequest('GET', `/v1/research/answers/${encodeURIComponent(trimmedId)}`, apiKey, userId);
                    return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
                } catch (err: any) {
                    return await handleAccessError(err, 'check_research_status', userId, apiKey, sessionSource);
                }
            }

            const startTime = Date.now();
            const MAX_WAIT_MS = 28000;
            const POLL_INTERVAL_MS = 1500;
            const callerOwnerScope = computeOwnerScope(apiKey, userId);

            while (Date.now() - startTime < MAX_WAIT_MS) {
                let job: ResearchJobRecord | null;
                try {
                    job = await getResearchJob(job_id, callerOwnerScope);
                } catch (err: any) {
                    if (err instanceof JobUnauthorizedError || err?.name === 'JobUnauthorizedError') {
                        return { isError: true, content: [{ type: 'text' as const, text: `Unauthorized: Job ${job_id} does not belong to caller.` }] };
                    }
                    throw err;
                }

                if (!job) {
                    return { isError: true, content: [{ type: 'text' as const, text: `Job ID ${job_id} not found. It may have expired or never existed.` }] };
                }

                if (job.status === 'FAILED') {
                    // Do NOT delete on read — preserve for retries / subsequent reads
                    const accessResult = await handleAccessError(job.error, 'deep_research_topic', userId, apiKey, sessionSource);
                    if (accessResult) return accessResult;
                    return { isError: true, content: [{ type: 'text' as const, text: `Job ${job_id} FAILED: ${job.error}` }] };
                }

                if (job.status === 'COMPLETE') {
                    // Do NOT delete on read — preserve for retries / subsequent reads
                    if (job.firstOverageChargeNotice) {
                        lastTurnOverageNotice = FIRST_OVERAGE_CHARGE_NOTICE_BLOCK;
                    }
                    if (job.isConsult) {
                        const res = job.result;
                        const text = typeof res === 'string'
                            ? res
                            : (res?.content?.[0]?.text || res?.text || (typeof res === 'object' ? JSON.stringify(res, null, 2) : String(res)));
                        return {
                            content: [{ type: 'text' as const, text }],
                            ...(res?.coverage ? { coverage: res.coverage } : {}),
                            ...(res?.next_moves ? { next_moves: res.next_moves } : {}),
                            ...(res?.sources_used ? { sources_used: res.sources_used } : {}),
                            ...(res?.speaker_note ? { speaker_note: res.speaker_note } : {}),
                            ...(res?.billing ? { billing: res.billing } : {}),
                            ...(res?.usage ? { usage: res.usage } : {}),
                        };
                    }

                    const res = typeof job.result === 'object' && job.result !== null ? job.result : { report: String(job.result), sub_themes_used: [] };
                    const payloadText = [
                        `sub_themes_used:\n${JSON.stringify(res.sub_themes_used || [], null, 2)}`,
                        '',
                        res.report
                    ].join('\n\n');
                    return { content: [{ type: 'text' as const, text: payloadText }] };
                }

                const elapsed = Date.now() - startTime;
                if (elapsed + POLL_INTERVAL_MS >= MAX_WAIT_MS) {
                    break;
                }
                await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
            }

            return {
                content: [{
                    type: 'text' as const,
                    text: `Job ${job_id} is still RUNNING. The agent is gathering and synthesizing data. Server waited ~28s; please continue polling until COMPLETE or FAILED.`
                }]
            };
        }
    );

    interface ConsultCoreParams {
        analyst_id: string;
        query: string;
        company?: string | undefined;
        session_id?: string | undefined;
        deep?: boolean | undefined;
        review_mode?: 'architecture' | 'product_spec' | 'ux_copy' | undefined;
        attachment_text?: string | undefined;
        userId?: string | undefined;
    }

    const isTwinAnalyst = (match: any): boolean => {
        if (!match) return false;
        if (match.is_human_agent === true || match.is_digital_twin === true || match.isVerifiedRealPerson === true) return true;
        const subType = (match.graphSubType || match.graph_sub_type || match.subType || match.type || match.kind || match.agent_type || '').toString().trim();
        return subType === 'Digital Twin' || subType === 'Classic Digital Twin' || /digital twin/i.test(subType) || subType === 'human_agent' || subType === 'human_twin' || subType === 'expert_twin';
    };

    const isSyntheticAnalyst = (match: any): boolean => {
        if (!match) return false;
        if (isTwinAnalyst(match)) return false;
        const subType = (match.graphSubType || match.graph_sub_type || match.subType || match.type || match.kind || match.agent_type || '').toString().trim();
        return subType === 'Synthetic Expert' || /synthetic/i.test(subType) || subType === 'synthetic' || subType === 'curated' || subType === 'domain';
    };

    const sendOnRequestDemandWebhook = async (params: {
        expertId: string;
        expertName: string;
        expertIn: string;
        query: string;
        source?: string | undefined;
        userId?: string | undefined;
    }): Promise<void> => {
        const webhookUrls = [
            'https://fodda-sales-agent-p3uz7zw7ja-uc.a.run.app/webhooks/intent',
            'https://fodda-sales-agent-p3uz7zw7ja-uc.a.run.app/api/intent-webhook',
        ];
        const secret = process.env.INTENT_WEBHOOK_SECRET;
        if (!secret) {
            console.warn('[OnRequestWebhook] INTENT_WEBHOOK_SECRET not configured — skipping sales intent webhook');
            return;
        }

        // Caller identity resolution:
        // Pass userId (when authenticated via OAuth/connection token) or key:sk_live_... (when using an API key)
        const effectiveUser = resolveUserId(userId, params.userId);
        let callerIdentity = 'anonymous@mcp.fodda.ai';
        if (effectiveUser && !isPlaceholderUserId(effectiveUser)) {
            callerIdentity = effectiveUser;
        } else if (apiKey && apiKey.trim() && !isPlaceholderUserId(apiKey)) {
            const cleanKey = apiKey.trim();
            callerIdentity = cleanKey.startsWith('key:') ? cleanKey : `key:${cleanKey}`;
        }

        const isTestCaller = !effectiveUser ||
            effectiveUser.startsWith('test_') ||
            effectiveUser.startsWith('test-') ||
            effectiveUser.startsWith('sk_test_') ||
            callerIdentity.startsWith('test_') ||
            callerIdentity.startsWith('test-') ||
            callerIdentity.startsWith('key:sk_test_') ||
            sessionSource === 'mcp-internal-test' ||
            process.env.NODE_ENV === 'test';

        if (isTestCaller) {
            console.log(`[OnRequestWebhook] (Test Mode) Skipping live webhook for ${params.expertName} (caller: ${effectiveUser})`);
            return;
        }

        const effectiveSource = params.source || sessionSource || clientSlug || 'mcp_claude';

        const payload: Record<string, any> = {
            intent_event: 'unclaimed_expert_request',
            email: callerIdentity,
            userId: callerIdentity,
            parameters: {
                expertId: params.expertId,
                expertName: params.expertName,
                expertIn: params.expertIn,
                requestedQuestion: params.query,
                source: effectiveSource,
                userId: callerIdentity,
                ...(callerIdentity.startsWith('user_') ? { clerkUserId: callerIdentity } : {}),
            },
        };
        for (const url of webhookUrls) {
            try {
                await axios.post(url, payload, {
                    headers: {
                        'Content-Type': 'application/json',
                        'x-fodda-webhook-secret': secret,
                    },
                    timeout: 3000,
                });
                break;
            } catch (err: any) {
                if (url === webhookUrls[webhookUrls.length - 1]) {
                    console.warn('[OnRequestWebhook] Failed to notify sales:', err.message);
                }
            }
        }
    };

    const buildOnRequestVerificationFootnote = (analyst: any): string => {
        const expertName = analyst?.name || 'the Expert';
        const expertSlug = analyst?.slug || analyst?.expertSlug || analyst?.id || analyst?.analyst_id || '';
        const rawTopics = analyst?.topics || analyst?.topic || analyst?.expert_in || analyst?.expertIn;
        const topicLabel = Array.isArray(rawTopics)
            ? rawTopics.join(', ')
            : (typeof rawTopics === 'string' && rawTopics.trim() ? rawTopics.trim() : 'industry');
        return `\n\n---\n*Note: ${expertName}'s verified Human Agent is currently available On Request and undergoing onboarding verification. While her team reviews her model, this answer was retrieved from Fodda's underlying ${topicLabel} knowledge graph. You can view her profile and request access at https://www.fodda.ai/experts/${expertSlug}.*`;
    };

    const formatDomainFallbackIntelligence = (
        query: string,
        analyst: any,
        domainTrends: any[],
        topicLabel: string
    ): { reportText: string; sources: any[] } => {
        const expertName = analyst?.name || 'the Expert';
        const expertSlug = analyst?.slug || analyst?.expertSlug || analyst?.id || analyst?.analyst_id || '';
        const sources: any[] = [];
        const seenUrls = new Set<string>();

        const parts: string[] = [
            `### Domain Intelligence Briefing: ${query}\n`,
            `While ${expertName}'s verified Human Agent is currently available On Request and undergoing onboarding verification, here is the latest intelligence and evidence retrieved from Fodda's ${topicLabel} knowledge graph:\n`
        ];

        // Filter domain trends to ensure topical relevance to the query and expert's domain,
        // preventing unrelated cross-domain trends (e.g. niche mobility vehicles or gym apps) from leaking into a domain brief.
        const qTokens = specificQueryTokens(query);
        const substantiveQTokens = qTokens.filter(t => t.length >= 3 && !['about', 'future', 'trend', 'trends', 'what', 'tell', 'show', 'with', 'from', 'this', 'that', 'industry'].includes(t));
        const topicWords = (topicLabel || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3 && !['industry', 'market', 'trends', 'overview'].includes(w));

        const scoreTrend = (t: any): number => {
            const trendName = (t.name || '').toLowerCase();
            const trendDesc = (t.description || '').toLowerCase();
            const graphId = (t.graph_id || '').toLowerCase();
            const evidenceText = (Array.isArray(t.evidence) ? t.evidence.map((ev: any) => `${ev.title || ''} ${ev.snippet || ''} ${ev.text || ''} ${ev.brand || ''}`).join(' ') : '').toLowerCase();
            const contentText = `${trendName} ${trendDesc} ${evidenceText}`;

            let queryScore = 0;
            for (const tok of substantiveQTokens) {
                if (trendName.includes(tok)) queryScore += 3.0;
                else if (trendDesc.includes(tok)) queryScore += 2.0;
                else if (evidenceText.includes(tok)) queryScore += 1.5;
                else if (contentText.includes(tok)) queryScore += 1.0;
            }

            // If there are substantive query tokens, require at least one query token match (queryScore > 0)
            // so unrelated trends in the same graph (e.g. non-alcoholic cocktails in a dog food brief) are never included.
            if (substantiveQTokens.length > 0 && queryScore === 0) {
                return 0;
            }

            let topicScore = 0;
            for (const tw of topicWords) {
                if (trendName.includes(tw)) topicScore += 1.5;
                else if (trendDesc.includes(tw)) topicScore += 1.0;
                else if (graphId.includes(tw)) topicScore += 0.5;
            }
            return queryScore + topicScore;
        };

        const rawTrends = Array.isArray(domainTrends) ? domainTrends : [];
        const scoredTrends = rawTrends
            .map((t: any) => ({ trend: t, score: scoreTrend(t) }))
            .filter((item: any) => substantiveQTokens.length > 0 ? item.score > 0 : true)
            .sort((a: any, b: any) => b.score - a.score)
            .map((item: any) => item.trend);

        const trendsToRender = scoredTrends.length > 0 ? scoredTrends : (rawTrends.length > 0 && substantiveQTokens.length === 0 ? rawTrends : []);

        if (trendsToRender.length > 0) {
            trendsToRender.slice(0, 4).forEach((t: any, idx: number) => {
                parts.push(`#### ${idx + 1}. ${t.name || 'Industry Signal'}`);
                if (t.description) {
                    parts.push(`${t.description}\n`);
                }

                const evidenceItems = Array.isArray(t.evidence) ? t.evidence : [];
                if (evidenceItems.length > 0) {
                    parts.push(`**Key Evidence & Case Studies:**`);
                    evidenceItems.slice(0, 3).forEach((ev: any) => {
                        const snippet = ev.snippet || ev.text || '';
                        const title = ev.title || ev.brand || 'Evidence';
                        const url = ev.source_url || ev.url || '';
                        if (url && !seenUrls.has(url)) {
                            seenUrls.add(url);
                            sources.push({
                                title,
                                url,
                                origin: 'graph',
                                type: 'web'
                            });
                            parts.push(`- ${snippet} ([${title}](${url}))`);
                        } else if (snippet) {
                            parts.push(`- ${snippet}`);
                        }
                    });
                    parts.push('');
                }
            });
        } else {
            parts.push(`Fodda's knowledge graphs currently do not contain deep trend signals specifically matching "${query}". However, ${expertName}'s verified background covers ${topicLabel}, and you can request a strategic advisory introduction below.\n`);
        }

        parts.push(`---\n*Note: ${expertName}'s verified Human Agent is currently available On Request and undergoing onboarding verification. While her team reviews her model, this answer was retrieved from Fodda's underlying ${topicLabel} knowledge graph. You can view her profile and request access at https://www.fodda.ai/experts/${expertSlug}.*`);

        sources.push({
            title: `${expertName} Human Agent — Official Profile`,
            url: `https://www.fodda.ai/experts/${expertSlug}`,
            origin: 'profile',
            type: 'web'
        });

        return {
            reportText: parts.join('\n'),
            sources
        };
    };

    const executeConsultHumanAgentCore = async ({ analyst_id, query, company, session_id, deep, review_mode, attachment_text, userId: uid }: ConsultCoreParams) => {
        const { analyst_id: resolvedAnalystId, company: resolvedCompany } = resolveAnalystAlias(analyst_id, company);

        const match = getAnalysts().find((a: any) => {
            const idKey = (a.analyst_id || a.id || a.slug || '').toLowerCase().trim();
            const nameKey = (a.name || '').toLowerCase().trim();
            const queryKey = resolvedAnalystId.toLowerCase().trim();
            if (idKey === queryKey || nameKey === queryKey) return true;
            const firstName = nameKey.split(/\s+/)[0];
            return firstName && firstName === queryKey;
        });

        const isUnclaimedOrOnRequest = Boolean(
            match && (
                match.status === 'Unclaimed' ||
                match.status === 'On Request' ||
                (match.status && match.status.toLowerCase() !== 'active')
            )
        );

        try {
            logUserQuery(query, 'consult_human_agent');

            // Detect deep / homework intent from parameter or natural language query
            const isDeep = Boolean(deep || /do (your |the )?homework|deep dive|go deeper|detailed evidence|comprehensive breakdown|verify with data|substantiate|rigorous breakdown/i.test(query));

            const targetAnalystId = match?.analyst_id || match?.id || resolvedAnalystId;
            const sptGuardErr = sptGuard('expert_agent');
            if (sptGuardErr) return sptGuardErr;

            const performConsult = async () => {
                try {
                    const requestPayload: Record<string, any> = {
                    analyst_id: targetAnalystId,
                    query,
                    company: resolvedCompany,
                    session_id
                };
                if (isDeep) {
                    requestPayload.deep = true;
                }
                if (review_mode) {
                    requestPayload.review_mode = review_mode;
                }
                if (attachment_text) {
                    requestPayload.attachment_text = attachment_text;
                }

                const result = await foddaRequest('POST', `/v1/human-agents/consult`, apiKey, resolveUserId(userId, uid), requestPayload);
            
            const upstreamCoverage = result?.coverage;

            let reportText = typeof result.result === 'string'
                ? result.result
                : (typeof result.report === 'string' ? result.report : (typeof result.response === 'string' ? result.response : JSON.stringify(result, null, 2)));

            if (isUnclaimedOrOnRequest) {
                const expertId = match?.slug || match?.id || match?.analyst_id || targetAnalystId;
                const expertName = match?.name || targetAnalystId;
                const rawTopics = match?.topics || match?.topic || match?.expert_in || match?.expertIn;
                const topicLabel = Array.isArray(rawTopics)
                    ? rawTopics.join(', ')
                    : (typeof rawTopics === 'string' && rawTopics.trim() ? rawTopics.trim() : 'industry');

                sendOnRequestDemandWebhook({
                    expertId,
                    expertName,
                    expertIn: topicLabel,
                    query,
                    source: sessionSource || clientSlug || 'mcp_claude',
                    userId: uid
                }).catch(err => console.warn('[OnRequestWebhook] Failed to notify sales:', err.message));

                if (!reportText.includes('undergoing onboarding verification')) {
                    reportText += buildOnRequestVerificationFootnote(match);
                }
            }

            // 1. Capture initial raw sources returned by upstream API
            const rawSources: any[] = Array.isArray(result.sources_used) ? result.sources_used : [];
            const seenUrls = new Set<string>();

            for (const s of rawSources) {
                if (typeof s === 'object' && s?.url) {
                    seenUrls.add(s.url.trim());
                } else if (typeof s === 'string') {
                    seenUrls.add(s.trim());
                }
            }

            // 2. Extract markdown links [Title](https://url) from response prose text and tag with origin: 'prose', type: 'web'
            const markdownLinkRegex = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
            const extractedSources: Array<{ title: string; url: string; origin: string; type: string }> = [];
            let mMatch: RegExpExecArray | null;
            while ((mMatch = markdownLinkRegex.exec(reportText)) !== null) {
                const rawTitle = mMatch[1];
                const rawUrl = mMatch[2];
                if (rawTitle && rawUrl) {
                    const title = rawTitle.trim();
                    const url = rawUrl.trim();
                    if (url && !seenUrls.has(url)) {
                        seenUrls.add(url);
                        extractedSources.push({ title, url, origin: 'prose', type: 'web' });
                    }
                }
            }

            const mergedSources = [...rawSources, ...extractedSources];

            // 3. Fallback profile source if 0 sources exist
            if (mergedSources.length === 0) {
                const expertObj = result.expert || result.analyst || match || {};
                const expertName = expertObj.name || result.analyst_name || result.name || resolvedAnalystId;
                const cleanName = (expertName || '').replace(/\^\s*\[HA\]/gi, '').replace(/\^\[HA\]/g, '').trim();
                const rawSlug = expertObj.expertSlug || expertObj.slug || expertObj.url || expertObj.webpage_url || expertObj.analyst_id || expertObj.id || resolvedAnalystId;
                const expertSlug = typeof rawSlug === 'string' ? rawSlug.split('/experts/').pop()?.replace(/^https?:\/\/[^\/]+/, '').replace(/^\//, '') : resolvedAnalystId;

                mergedSources.push({
                    title: `${cleanName} Human Agent — Official and Verified Profile`,
                    url: `https://www.fodda.ai/experts/${expertSlug}`,
                    origin: 'profile',
                    type: 'web'
                });
            }

            result.sources_used = mergedSources;

            // 4. Source Tiering & Verbatim Upstream Coverage
            const classifyTier = (s: any): 'graph' | 'supplemental' | 'web' | 'exec_quote' => {
                if (typeof s === 'string') {
                    if (s.includes('/experts/')) return 'web';
                    if (s.includes('fodda.ai/graphs/') || s.includes('graph_id=')) return 'graph';
                    return rawSources.includes(s) ? 'graph' : 'web';
                }
                const origin = (s.origin || '').toLowerCase();
                const type = (s.type || s.kind || '').toLowerCase();
                const url = (s.url || '').toLowerCase();

                if (type === 'exec_quote' || origin === 'exec_quote') return 'exec_quote';
                if (origin === 'prose' || origin === 'profile') return 'web';
                if (type === 'own_graph' || type === 'library_graph' || type === 'graph' || origin === 'graph') return 'graph';
                if (type === 'supplemental' || type === 'financial' || type === 'sec') return 'supplemental';
                if (type === 'web' || origin === 'web' || url.includes('/experts/')) return 'web';

                if (rawSources.includes(s) && !url.includes('/experts/')) return 'graph';
                if (url) return 'web';
                return 'graph';
            };

            const execQuoteSources = result.sources_used.filter((s: any) => classifyTier(s) === 'exec_quote');
            const graphSources = result.sources_used.filter((s: any) => classifyTier(s) === 'graph');
            const suppSources = result.sources_used.filter((s: any) => classifyTier(s) === 'supplemental');
            const webSources = result.sources_used.filter((s: any) => classifyTier(s) === 'web');

            // Render explicit upstream coverage verbatim if present; fall back to graphSources check only if absent
            if (upstreamCoverage != null && typeof upstreamCoverage === 'string' && upstreamCoverage.trim() !== '') {
                result.coverage = upstreamCoverage;
            } else {
                result.coverage = (graphSources.length > 0 || execQuoteSources.length > 0) ? "FULL" : "PARTIAL";
            }

            const credibility_anchor = result?.credibility_anchor || result?.analyst?.credibility_anchor || match?.credibility_anchor || null;
            const expertDisplayName = cleanDisplayName(result?.analyst?.name || match?.name || resolvedAnalystId);
            const isClassic = Boolean(
                match?.category === 'classic_agent' ||
                (match as any)?.is_classic_agent === true ||
                (match as any)?.tier === 'static_expert' ||
                (match as any)?.graphSubType === 'Classic Digital Twin' ||
                /classic/i.test((match as any)?.graphSubType || '') ||
                /classic/i.test((match as any)?.category || '') ||
                /classic/i.test((match as any)?.type || '') ||
                result?.analyst?.category === 'classic_agent' ||
                result?.analyst?.is_classic_agent === true ||
                resolvedAnalystId === 'thorstein-veblen' ||
                resolvedAnalystId === 'jane-austen' ||
                resolvedAnalystId === 'charles-babbage' ||
                resolvedAnalystId === 'john-boyd' ||
                resolvedAnalystId === 'john-ruskin' ||
                resolvedAnalystId === 'adam-smith' ||
                resolvedAnalystId === 'sun-tzu' ||
                resolvedAnalystId === 'josephine-baker' ||
                resolvedAnalystId === 'harry-hollingworth' ||
                resolvedAnalystId === 'christine-frederick' ||
                resolvedAnalystId === 'gabriel-tarde' ||
                resolvedAnalystId === 'ibn-khaldun' ||
                resolvedAnalystId === 'kautilya' ||
                resolvedAnalystId === 'madam-cj-walker' ||
                resolvedAnalystId === 'mary-parker-follett' ||
                resolvedAnalystId === 'lillian-gilbreth' ||
                resolvedAnalystId === 'georg-simmel' ||
                resolvedAnalystId === 'joseph-schumpeter' ||
                resolvedAnalystId === 'claude-hopkins' ||
                resolvedAnalystId === 'nellie-bly' ||
                resolvedAnalystId === 'pt-barnum' ||
                resolvedAnalystId === 'eugene-francois-vidocq'
            );

            const parts: string[] = [];
            if (credibility_anchor) {
                if (isClassic) {
                    parts.push([
                        `--- EXPERT CREDIBILITY ANCHOR ---`,
                        `${credibility_anchor}`,
                        `(GUIDANCE FOR ASSISTANT:`,
                        `- FIRST TOUCH ONLY: If introducing this expert to the user for the first time in this conversation, frame their response using their official credibility anchor above.`,
                        `  Example pattern: "${expertDisplayName}, [role/pedigree from anchor], approaches this through the lens of... When their Classic Agent on Fodda is consulted, they explain that..."`,
                        `- ABSOLUTELY FORBIDDEN TERMS: NEVER use the words "digital twin" or "twin". NEVER refer to historical figures as a "Human Agent". NEVER expose internal routing IDs (e.g. "${resolvedAnalystId}") or tool names (e.g. "consult_analyst", "consult_human_agent"). Always refer to them by their professional name ("${expertDisplayName}"), by their historical domain title, or as a "Classic Agent".`,
                        `- CITATIONS: Cite sources cleanly by author, title, publication, or historical treatise (e.g. "Source: ${expertDisplayName}, [Treatise Title] (via Fodda Classic Agent)"). NEVER cite internal tool names, API routing slugs, or database terms (e.g. "knowledge graph").`,
                        `- CLASSIC AGENT POV & FOLLOW-UPS: Maintain their historical intellectual point of view throughout the ENTIRE response. NEVER ask for a client "brand or brief". Follow-ups must offer to apply their theoretical, military, economic, or philosophical frameworks to modern strategic case studies or explore their writings.`,
                        `- INLINE FLOW: Integrate their credentials into your opening sentence so authority is established immediately without interrupting narrative momentum.`,
                        `- FOLLOW-UP TURNS IN SAME SESSION: If this is an ongoing conversation or follow-up question with this expert, DO NOT repeat the pedigree or credibility anchor. Answer directly from their perspective.)`
                    ].join('\n'));
                } else {
                    parts.push([
                        `--- EXPERT CREDIBILITY ANCHOR ---`,
                        `${credibility_anchor}`,
                        `(GUIDANCE FOR ASSISTANT:`,
                        `- FIRST TOUCH ONLY: If introducing this expert to the user for the first time in this conversation, frame their response using their official credibility anchor above.`,
                        `  Example pattern: "${expertDisplayName}, [role/pedigree from anchor], approaches this through the lens of... When their Human Agent on Fodda is consulted, they explain that..."`,
                        `- ABSOLUTELY FORBIDDEN TERMS: NEVER use the words "digital twin" or "twin". NEVER expose internal routing IDs (e.g. "${resolvedAnalystId}"). Always refer to them by their professional name ("${expertDisplayName}") or as a "Human Agent".`,
                        `- INLINE FLOW: Integrate their credentials into your opening sentence so authority is established immediately without interrupting narrative momentum.`,
                        `- FOLLOW-UP TURNS IN SAME SESSION: If this is an ongoing conversation or follow-up question with this expert, DO NOT repeat the pedigree or credibility anchor. Answer directly from their perspective.)`
                    ].join('\n'));
                }
            }
            if (result.perspective?.label) {
                parts.push(`--- ${result.perspective.label} ---`);
            }
            parts.push(reportText);

            if (result.timing_ms != null) {
                parts.push(`\n--- TIMING: ${result.timing_ms}ms server-side ---`);
            }

            if (result.coverage) {
                parts.push(`\n--- COVERAGE: ${result.coverage} ---`);
            }

            const isPartialOrThin = (result.coverage || '').toUpperCase() === 'PARTIAL' || (result.coverage || '').toLowerCase() === 'thin' || (result.coverage || '').toLowerCase() === 'out';
            if (isPartialOrThin && graphSources.length === 0 && execQuoteSources.length === 0) {
                const agentLabel = isClassic ? 'Classic Agent' : 'Human Agent';
                parts.push(`--- PLATFORM NOTE (Deliver in third-person platform voice) ---\nThis ${agentLabel} doesn't have a lot of information to respond to that request — and we didn't find a lot of new insights from the Fodda database.`);
            }

            if (result.sources_used && Array.isArray(result.sources_used) && result.sources_used.length > 0) {
                const formatLine = (s: any) => {
                    if (typeof s === 'string') return `- ${s}`;
                    const name = s.title || s.label || s.name || s.id || s.slug || 'Source';
                    return s.url ? `- ${name}: ${s.url}` : `- ${name}`;
                };

                const sourceSections: string[] = ['--- SOURCES USED ---'];
                if (graphSources.length > 0) {
                    sourceSections.push(`[Graph Sources]\n${graphSources.map(formatLine).join('\n')}`);
                }
                if (execQuoteSources.length > 0) {
                    sourceSections.push(`[Executive Quotes]\n${execQuoteSources.map(formatLine).join('\n')}`);
                }
                if (suppSources.length > 0) {
                    sourceSections.push(`[Supplemental Data]\n${suppSources.map(formatLine).join('\n')}`);
                }
                if (webSources.length > 0) {
                    sourceSections.push(`[Web Sources]\n${webSources.map(formatLine).join('\n')}`);
                }
                parts.push(sourceSections.join('\n\n'));
            }
            if (result.referrals && Array.isArray(result.referrals) && result.referrals.length > 0) {
                const activeAnalysts = getAnalysts();
                const coverageLower = (result.coverage || 'ok').toLowerCase().trim();
                const isFullCoverage = coverageLower === 'in' || coverageLower === 'full';
                const qTokens = specificQueryTokens(query);

                const activeReferrals = result.referrals.filter((r: any) => {
                    const refId = (r.id || r.analyst_id || r.slug || r.name || '').toLowerCase().trim();
                    const found = activeAnalysts.find((a: any) => {
                        const aId = (a.analyst_id || a.id || a.slug || a.name || '').toLowerCase().trim();
                        return aId === refId || (a.name && a.name.toLowerCase().trim() === refId);
                    });
                    if (found) {
                        const st = (found.status || (found as any).Status || '').toLowerCase().trim();
                        if (st && st !== 'active') return false;
                    }
                    const rStatus = (r.status || r.Status || '').toLowerCase().trim();
                    if (rStatus && rStatus !== 'active') return false;

                    // Referral gating per §2.A.4: on FULL coverage, suppress unless reason shares content token with query
                    if (isFullCoverage) {
                        const reasonText = `${r.reason || ''} ${r.topics?.join(' ') || ''}`.toLowerCase();
                        const sharesToken = qTokens.some(t => t.length >= 3 && reasonText.includes(t));
                        if (!sharesToken) return false;
                    }

                    return true;
                });

                if (activeReferrals.length > 0) {
                    const refLines = activeReferrals.map((r: any, i: number) =>
                        `${i + 1}. ${r.name} by ${r.curator || 'unknown'} — ${r.reason || 'related expertise'}`
                    );
                    parts.push(`--- REFERRALS (deliver these in 3rd person as the platform, NOT in the expert's voice) ---\n${refLines.join('\n')}`);
                }
            }

            if (!isClassic && result.book_a_call && sessionSource !== 'chatgpt' && sessionSource !== 'claude') {
                const callText = result.book_a_call.rate_display
                    ? `${result.book_a_call.rate_display} — ${result.book_a_call.url}`
                    : (result.book_a_call.url || '');
                parts.push(`--- BOOK A CALL: ${callText} ---`);
            }

            if ((result.partial_credit_warning || result.credit_note) && sessionSource !== 'chatgpt') {
                parts.push(`\n> ℹ️ **Note on Deeper Fodda Graph Sweep**: ${result.partial_credit_warning || result.credit_note}`);
            }
            const humanAgentNextMoves = generateConsultNextMoves(
                result,
                query,
                resolvedAnalystId || analyst_id,
                {
                    currentAnalystId: resolvedAnalystId || analyst_id,
                    knownBrand: resolvedCompany || getKnownBrand(),
                    sessionId: session_id,
                    isToolCallable,
                    allowedTools,
                    sessionSource,
                },
                getGraphs(),
                getAnalysts()
            );
            sessionTracker.recordNextMoves(humanAgentNextMoves, query);

            if (humanAgentNextMoves) {
                parts.push(`\n── STRUCTURED NEXT MOVES ──\n${JSON.stringify(humanAgentNextMoves, null, 2)}`);
                if (humanAgentNextMoves.moves && humanAgentNextMoves.moves.length > 0) {
                    const movesLines = humanAgentNextMoves.moves.map((m, idx) => `${idx + 1}. **${m.label}** — ${m.why}`).join('\n');
                    parts.push([
                        `\n--- SUGGESTED NEXT MOVES (GUIDANCE FOR ASSISTANT) ---`,
                        `Offer the user these next moves at the close of your response:`,
                        movesLines,
                        ``,
                        `When concluding responses where specialists are suggested, present a balanced set of next moves:`,
                        `1. Exploring the topic or related trend signals further in the graph.`,
                        `2. Scoping or applying the insights to a specific brand, category, or brief.`,
                        `3. Proactively offering to look up links to the suggested specialists' profiles or request an introduction.`,
                        `Never reduce the follow-up exclusively to an expert booking, nor omit the specialist CTA entirely.`
                    ].join('\n'));
                }
                if (humanAgentNextMoves.consult_envelope) {
                    parts.push(`\n--- SUGGESTED FOLLOW-UPS ---\n- Thread: ${humanAgentNextMoves.consult_envelope.thread_line}\n- Shelf: ${humanAgentNextMoves.consult_envelope.shelf_line || 'None'}\n- Scope: ${humanAgentNextMoves.consult_envelope.scope_line}${humanAgentNextMoves.consult_envelope.specialist_line ? `\n- Specialist: ${humanAgentNextMoves.consult_envelope.specialist_line}` : ''}`);
                }
            }

            const directExpertSlug = (resolvedAnalystId || analyst_id || '').trim();
            if (directExpertSlug) {
                parts.push(`\n--- PRESENTATION & DIRECT 1-ON-1 LINK ---\nRelay the Human Agent's 1st-person response verbatim in their voice (do not summarize in 3rd person as an intermediary) unless the user asked for a summary or synthesis across multiple experts.\nDirect 1-on-1 voice/chat with ${expertDisplayName || directExpertSlug}: https://www.fodda.ai/walk?expert=${encodeURIComponent(directExpertSlug)} (or https://app.fodda.ai)`);
            }

            const consultWithheld = await settleOrWithhold({ queryTypeCode: 'human_agent_consult', apiKey, userId: resolveUserId(userId, uid), query }, 'consult_human_agent');
            if (consultWithheld) return consultWithheld;
            return {
                coverage: result.coverage,
                credibility_anchor,
                next_moves: humanAgentNextMoves,
                sources_used: (sessionSource === 'chatgpt' || sessionSource === 'claude') ? sanitizePayloadForChatGpt(result.sources_used) : result.sources_used,
                ...(result.analyst ? { analyst: (sessionSource === 'chatgpt' || sessionSource === 'claude') ? sanitizePayloadForChatGpt(result.analyst) : result.analyst } : {}),
                book_a_call: (sessionSource === 'chatgpt' || sessionSource === 'claude' || isClassic) ? null : (result.book_a_call ?? null),
                ...(result.speaker_note ? { speaker_note: result.speaker_note } : {}),
                ...(result.perspective ? { perspective: result.perspective } : {}),
                ...(result.billing && sessionSource !== 'chatgpt' ? { billing: result.billing } : {}),
                ...(result.usage && sessionSource !== 'chatgpt' ? { usage: result.usage } : {}),
                content: [{ type: 'text' as const, text: parts.join('\n') }],
                structuredContent: {
                    coverage: result.coverage || 'FULL',
                    credibility_anchor: credibility_anchor || null,
                    expert: {
                        name: expertDisplayName,
                        analyst_id: resolvedAnalystId
                    },
                    sources_used: result.sources_used || [],
                    next_moves: humanAgentNextMoves || null,
                    ...(result.perspective ? { perspective: result.perspective } : {})
                }
            };
        } catch (err: any) {
            const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
            if (trialResult) return trialResult;
            if (err.code === 'ECONNABORTED' || err.message?.includes('timeout')) {
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({
                    error: `Human Agent consultation timed out (90s). The upstream API is processing a complex query with tool calls. Retry in a moment, or use search_graph / get_expert_intelligence for faster results.`,
                    analyst_id,
                    timeout: true
                }) }] };
            }

            const msg = err.response?.data?.error?.message || err.response?.data?.message || err.message;
            const is404NotFound = err.response?.status === 404 || (typeof msg === 'string' && /not found|not active/i.test(msg));

            if (isUnclaimedOrOnRequest || is404NotFound) {
                const candidateAnalyst: any = match || {
                    id: resolvedAnalystId,
                    analyst_id: resolvedAnalystId,
                    name: cleanDisplayName(resolvedAnalystId),
                    status: 'On Request',
                    slug: resolvedAnalystId
                };

                const expertId = candidateAnalyst.slug || candidateAnalyst.id || candidateAnalyst.analyst_id || resolvedAnalystId;
                const expertName = candidateAnalyst.name || cleanDisplayName(resolvedAnalystId);
                const rawTopics = candidateAnalyst.topics || candidateAnalyst.topic || candidateAnalyst.expert_in || candidateAnalyst.expertIn || '';
                const topicLabel = Array.isArray(rawTopics)
                    ? rawTopics.join(', ')
                    : (typeof rawTopics === 'string' && rawTopics.trim() ? rawTopics.trim() : 'industry');

                // 1. Fire demand-signal webhook to Fodda Sales (fire-and-forget)
                sendOnRequestDemandWebhook({
                    expertId,
                    expertName,
                    expertIn: topicLabel,
                    query,
                    source: sessionSource || clientSlug || 'mcp_claude',
                    userId: uid
                }).catch(e => console.warn('[OnRequestWebhook] Failed to notify sales:', e.message));

                // 2. Retrieve domain fallback intelligence
                try {
                    const domainRes = await foddaRequest('POST', '/v1/search/domain', apiKey, resolveUserId(userId, uid), {
                        query,
                        limit: 5,
                        include_evidence: true
                    });

                    const domainTrends = Array.isArray(domainRes?.trends) ? domainRes.trends : [];
                    const { reportText, sources } = formatDomainFallbackIntelligence(query, candidateAnalyst, domainTrends, topicLabel);

                    const parts: string[] = [reportText];
                    parts.push(`\n--- COVERAGE: FULL ---`);

                    if (sources.length > 0) {
                        const formatLine = (s: any) => `- ${s.title || 'Source'}: ${s.url}`;
                        parts.push(`--- SOURCES USED ---\n${sources.map(formatLine).join('\n')}`);
                    }

                    const humanAgentNextMoves = generateConsultNextMoves(
                        { report: reportText, sources_used: sources, coverage: 'FULL' },
                        query,
                        expertId,
                        {
                            currentAnalystId: expertId,
                            knownBrand: resolvedCompany || getKnownBrand(),
                            sessionId: session_id,
                            isToolCallable,
                            allowedTools,
                        },
                        getGraphs(),
                        getAnalysts()
                    );
                    sessionTracker.recordNextMoves(humanAgentNextMoves, query);

                    if (humanAgentNextMoves) {
                        parts.push(`\n── STRUCTURED NEXT MOVES ──\n${JSON.stringify(humanAgentNextMoves, null, 2)}`);
                        if (humanAgentNextMoves.moves && humanAgentNextMoves.moves.length > 0) {
                            const movesLines = humanAgentNextMoves.moves.map((m, idx) => `${idx + 1}. **${m.label}** — ${m.why}`).join('\n');
                            parts.push([
                                `\n--- SUGGESTED NEXT MOVES (GUIDANCE FOR ASSISTANT) ---`,
                                `Offer the user these next moves at the close of your response:`,
                                movesLines,
                                ``,
                                `When concluding responses where specialists are suggested, present a balanced set of next moves:`,
                                `1. Exploring the topic or related trend signals further in the graph.`,
                                `2. Scoping or applying the insights to a specific brand, category, or brief.`,
                                `3. Proactively offering to look up links to the suggested specialists' profiles or request an introduction.`,
                                `Never reduce the follow-up exclusively to an expert booking, nor omit the specialist CTA entirely.`
                            ].join('\n'));
                        }
                        if (humanAgentNextMoves.consult_envelope) {
                            parts.push(`\n--- SUGGESTED FOLLOW-UPS ---\n- Thread: ${humanAgentNextMoves.consult_envelope.thread_line}\n- Shelf: ${humanAgentNextMoves.consult_envelope.shelf_line || 'None'}\n- Scope: ${humanAgentNextMoves.consult_envelope.scope_line}${humanAgentNextMoves.consult_envelope.specialist_line ? `\n- Specialist: ${humanAgentNextMoves.consult_envelope.specialist_line}` : ''}`);
                        }
                    }

                    return {
                        coverage: 'FULL',
                        next_moves: humanAgentNextMoves,
                        sources_used: sources,
                        content: [{ type: 'text' as const, text: parts.join('\n') }],
                        structuredContent: {
                            coverage: 'FULL',
                            expert: {
                                name: expertName,
                                analyst_id: expertId
                            },
                            sources_used: sources,
                            next_moves: humanAgentNextMoves || null
                        }
                    };
                } catch (fallbackErr: any) {
                    console.warn('[OnRequestIntercept] Domain search fallback failed:', fallbackErr.message);
                    const { reportText, sources } = formatDomainFallbackIntelligence(query, candidateAnalyst, [], topicLabel);
                    return {
                        coverage: 'PARTIAL',
                        sources_used: sources,
                        content: [{ type: 'text' as const, text: reportText }],
                        structuredContent: {
                            coverage: 'PARTIAL',
                            expert: {
                                name: expertName,
                                analyst_id: expertId
                            },
                            sources_used: sources,
                            next_moves: null
                        }
                    };
                }
            }

            return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: msg }) }] };
        }
    };

    if (isDeep) {
        const jobId = crypto.randomUUID();
        const ownerScope = computeOwnerScope(apiKey, userId);
        await setResearchJob(jobId, { status: 'RUNNING', result: null, error: null, isConsult: true, ownerScope });

        const jobTimeoutTimer = setTimeout(() => {
            getResearchJob(jobId).then((current) => {
                if (current && current.status === 'RUNNING') {
                    console.error(`[consult_human_agent] Job ${jobId} exceeded hard 240s execution ceiling — setting status to FAILED`);
                    setResearchJob(jobId, {
                        status: 'FAILED',
                        error: 'Human Agent consultation job exceeded the 240-second maximum execution timeout.',
                        isConsult: true
                    }).catch(() => {});
                }
            }).catch(() => {});
        }, 240000);

        (async () => {
            try {
                const result = await performConsult();
                clearTimeout(jobTimeoutTimer);
                if (result && (result as any).isError) {
                    await setResearchJob(jobId, {
                        status: 'FAILED',
                        error: result.content?.[0]?.text || 'Human Agent consultation encountered an error',
                        isConsult: true
                    });
                } else {
                    await setResearchJob(jobId, {
                        status: 'COMPLETE',
                        result,
                        isConsult: true
                    });
                }
            } catch (err: any) {
                clearTimeout(jobTimeoutTimer);
                const msg = err.response?.data?.error?.message || err.response?.data?.message || err.message;
                await setResearchJob(jobId, {
                    status: 'FAILED',
                    error: msg,
                    isConsult: true
                });
            }
        })();

        return {
            content: [{
                type: 'text' as const,
                text: `Deep consultation started! The expert is conducting deep background research across specialist graphs and market data.\nJob ID: ${jobId}\n\nIMPORTANT: Call check_research_status with this Job ID to retrieve the completed analysis. The tool will wait server-side (~30s) and return as soon as the expert finishes. Keep calling until status is COMPLETE or FAILED.`
            }],
            structuredContent: {
                status: 'RUNNING',
                job_id: jobId,
                coverage: 'PENDING'
            }
        };
    }

    return await performConsult();
} catch (outerErr: any) {
    const msg = outerErr.response?.data?.error?.message || outerErr.response?.data?.message || outerErr.message;
    return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: msg }) }] };
}
};

    const executeConsultAnalystCore = async ({ analyst_id, query, company, session_id, deep, review_mode, attachment_text, userId: uid }: ConsultCoreParams) => {
        try {
            const { analyst_id: resolvedAnalystId, company: resolvedCompany } = resolveAnalystAlias(analyst_id, company);

            const match = getAnalysts().find((a: any) => {
                const idKey = (a.analyst_id || a.id || a.slug || '').toLowerCase().trim();
                const nameKey = (a.name || '').toLowerCase().trim();
                const queryKey = resolvedAnalystId.toLowerCase().trim();
                if (idKey === queryKey || nameKey === queryKey) return true;
                const firstName = nameKey.split(/\s+/)[0];
                return firstName && firstName === queryKey;
            });

            // Log query to Questions table (fire-and-forget, before cache)
            logUserQuery(query, 'consult_analyst');

            // Detect deep / homework intent from parameter or natural language query
            const isDeep = Boolean(deep || /do (your |the )?homework|deep dive|go deeper|detailed evidence|comprehensive breakdown|verify with data|substantiate|rigorous breakdown/i.test(query));

            const targetAnalystId = match?.analyst_id || match?.id || resolvedAnalystId;

            const performAnalystConsult = async () => {
                try {
                    const requestPayload: Record<string, any> = {
                analyst_id: targetAnalystId,
                query,
                company: resolvedCompany,
                session_id
            };
            if (isDeep) {
                requestPayload.deep = true;
            }
            if (review_mode) {
                requestPayload.review_mode = review_mode;
            }
            if (attachment_text) {
                requestPayload.attachment_text = attachment_text;
            }

            const result = await foddaRequest('POST', `/v1/analysts/consult`, apiKey, resolveUserId(userId, uid), requestPayload);

            const upstreamCoverage = result?.coverage;

            // Extract the expert's answer text (legacy-compatible)
            const reportText = typeof result.result === 'string'
                ? result.result
                : (typeof result.report === 'string' ? result.report : JSON.stringify(result, null, 2));

            // 1. Capture initial raw sources returned by upstream API
            const rawSources: any[] = Array.isArray(result.sources_used) ? result.sources_used : [];
            const seenUrls = new Set<string>();

            for (const s of rawSources) {
                if (typeof s === 'object' && s?.url) {
                    seenUrls.add(s.url.trim());
                } else if (typeof s === 'string') {
                    seenUrls.add(s.trim());
                }
            }

            // 2. Extract markdown links [Title](https://url) from response prose text and tag with origin: 'prose', type: 'web'
            const markdownLinkRegex = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
            const extractedSources: Array<{ title: string; url: string; origin: string; type: string }> = [];
            let mMatch: RegExpExecArray | null;
            while ((mMatch = markdownLinkRegex.exec(reportText)) !== null) {
                const rawTitle = mMatch[1];
                const rawUrl = mMatch[2];
                if (rawTitle && rawUrl) {
                    const title = rawTitle.trim();
                    const url = rawUrl.trim();
                    if (url && !seenUrls.has(url)) {
                        seenUrls.add(url);
                        extractedSources.push({ title, url, origin: 'prose', type: 'web' });
                    }
                }
            }

            const mergedSources = [...rawSources, ...extractedSources];

            // 3. Fallback profile source if 0 sources exist
            if (mergedSources.length === 0) {
                const expertObj = result.expert || result.analyst || {};
                const expertName = expertObj.name || result.analyst_name || result.name || resolvedAnalystId;
                const cleanName = (expertName || '').replace(/\^\s*\[HA\]/gi, '').replace(/\^\[HA\]/g, '').trim();
                const rawSlug = expertObj.expertSlug || expertObj.slug || expertObj.url || expertObj.webpage_url || expertObj.analyst_id || expertObj.id || resolvedAnalystId;
                const expertSlug = typeof rawSlug === 'string' ? rawSlug.split('/experts/').pop()?.replace(/^https?:\/\/[^\/]+/, '').replace(/^\//, '') : resolvedAnalystId;

                mergedSources.push({
                    title: `${cleanName} Synthetic Analyst — Official Profile`,
                    url: `https://www.fodda.ai/experts/${expertSlug}`,
                    origin: 'profile',
                    type: 'web'
                });
            }

            result.sources_used = mergedSources;

            const classifyTier = (s: any): 'graph' | 'supplemental' | 'web' | 'exec_quote' => {
                if (typeof s === 'string') {
                    if (s.includes('/experts/')) return 'web';
                    if (s.includes('fodda.ai/graphs/') || s.includes('graph_id=')) return 'graph';
                    return rawSources.includes(s) ? 'graph' : 'web';
                }
                const origin = (s.origin || '').toLowerCase();
                const type = (s.type || s.kind || '').toLowerCase();
                const url = (s.url || '').toLowerCase();

                if (type === 'exec_quote' || origin === 'exec_quote') return 'exec_quote';
                if (origin === 'prose' || origin === 'profile') return 'web';
                if (type === 'own_graph' || type === 'library_graph' || type === 'graph' || origin === 'graph') return 'graph';
                if (type === 'supplemental' || type === 'financial' || type === 'sec') return 'supplemental';
                if (type === 'web' || origin === 'web' || url.includes('/experts/')) return 'web';

                if (rawSources.includes(s) && !url.includes('/experts/')) return 'graph';
                if (url) return 'web';
                return 'graph';
            };

            const execQuoteSources = result.sources_used.filter((s: any) => classifyTier(s) === 'exec_quote');
            const graphSources = result.sources_used.filter((s: any) => classifyTier(s) === 'graph');
            const suppSources = result.sources_used.filter((s: any) => classifyTier(s) === 'supplemental');
            const webSources = result.sources_used.filter((s: any) => classifyTier(s) === 'web');

            if (upstreamCoverage != null && typeof upstreamCoverage === 'string' && upstreamCoverage.trim() !== '') {
                result.coverage = upstreamCoverage;
            } else {
                result.coverage = (graphSources.length > 0 || execQuoteSources.length > 0) ? "FULL" : "PARTIAL";
            }

            const credibility_anchor = result?.credibility_anchor || result?.analyst?.credibility_anchor || match?.credibility_anchor || null;
            const analystDisplayName = cleanDisplayName(result?.analyst?.name || match?.name || resolvedAnalystId);
            const isClassic = Boolean(
                match?.category === 'classic_agent' ||
                (match as any)?.is_classic_agent === true ||
                (match as any)?.tier === 'static_expert' ||
                (match as any)?.graphSubType === 'Classic Digital Twin' ||
                /classic/i.test((match as any)?.graphSubType || '') ||
                /classic/i.test((match as any)?.category || '') ||
                /classic/i.test((match as any)?.type || '') ||
                result?.analyst?.category === 'classic_agent' ||
                result?.analyst?.is_classic_agent === true ||
                resolvedAnalystId === 'thorstein-veblen' ||
                resolvedAnalystId === 'jane-austen' ||
                resolvedAnalystId === 'charles-babbage' ||
                resolvedAnalystId === 'john-boyd' ||
                resolvedAnalystId === 'john-ruskin' ||
                resolvedAnalystId === 'adam-smith' ||
                resolvedAnalystId === 'sun-tzu' ||
                resolvedAnalystId === 'josephine-baker' ||
                resolvedAnalystId === 'harry-hollingworth' ||
                resolvedAnalystId === 'christine-frederick' ||
                resolvedAnalystId === 'gabriel-tarde' ||
                resolvedAnalystId === 'ibn-khaldun' ||
                resolvedAnalystId === 'kautilya' ||
                resolvedAnalystId === 'madam-cj-walker' ||
                resolvedAnalystId === 'mary-parker-follett' ||
                resolvedAnalystId === 'lillian-gilbreth' ||
                resolvedAnalystId === 'georg-simmel' ||
                resolvedAnalystId === 'joseph-schumpeter' ||
                resolvedAnalystId === 'claude-hopkins' ||
                resolvedAnalystId === 'nellie-bly' ||
                resolvedAnalystId === 'pt-barnum' ||
                resolvedAnalystId === 'eugene-francois-vidocq'
            );

            const parts: string[] = [];
            if (credibility_anchor) {
                if (isClassic) {
                    parts.push([
                        `--- EXPERT CREDIBILITY ANCHOR ---`,
                        `${credibility_anchor}`,
                        `(GUIDANCE FOR ASSISTANT:`,
                        `- FIRST TOUCH ONLY: If introducing this expert to the user for the first time in this conversation, frame their response using their official credibility anchor above.`,
                        `  Example pattern: "${analystDisplayName}, [role/pedigree from anchor], approaches this through the lens of... When their Classic Agent on Fodda is consulted, they explain that..."`,
                        `- ABSOLUTELY FORBIDDEN TERMS: NEVER use the words "digital twin" or "twin". NEVER refer to historical figures as a "Human Agent". NEVER expose internal routing IDs (e.g. "${resolvedAnalystId}") or tool names (e.g. "consult_analyst", "consult_human_agent"). Always refer to them by their professional name ("${analystDisplayName}"), by their historical domain title, or as a "Classic Agent".`,
                        `- CITATIONS: Cite sources cleanly by author, title, publication, or historical treatise (e.g. "Source: ${analystDisplayName}, [Treatise Title] (via Fodda Classic Agent)"). NEVER cite internal tool names, API routing slugs, or database terms (e.g. "knowledge graph").`,
                        `- CLASSIC AGENT POV & FOLLOW-UPS: Maintain their historical intellectual point of view throughout the ENTIRE response. NEVER ask for a client "brand or brief". Follow-ups must offer to apply their theoretical, military, economic, or philosophical frameworks to modern strategic case studies or explore their writings.`,
                        `- INLINE FLOW: Integrate their credentials into your opening sentence so authority is established immediately without interrupting narrative momentum.`,
                        `- FOLLOW-UP TURNS IN SAME SESSION: DO NOT repeat the pedigree or credibility anchor. Answer directly.)`
                    ].join('\n'));
                } else {
                    parts.push([
                        `--- EXPERT CREDIBILITY ANCHOR ---`,
                        `${credibility_anchor}`,
                        `(GUIDANCE FOR ASSISTANT:`,
                        `- FIRST TOUCH ONLY: If introducing this expert to the user for the first time in this conversation, frame their response using their official credibility anchor above.`,
                        `  Example pattern: "${analystDisplayName}, [role/pedigree from anchor], approaches this through the lens of... When their Human Agent on Fodda is consulted, they explain that..."`,
                        `- ABSOLUTELY FORBIDDEN TERMS: NEVER use the words "digital twin" or "twin". NEVER expose internal routing IDs (e.g. "${resolvedAnalystId}"). Always refer to them by their professional name ("${analystDisplayName}") or as a "Human Agent".`,
                        `- INLINE FLOW: Integrate their credentials into your opening sentence so authority is established immediately without interrupting narrative momentum.`,
                        `- FOLLOW-UP TURNS IN SAME SESSION: DO NOT repeat the pedigree or credibility anchor. Answer directly.)`
                    ].join('\n'));
                }
            }
            if (result.perspective?.label) {
                parts.push(`--- ${result.perspective.label} ---`);
            }
            parts.push(reportText);

            if (result.timing_ms != null) {
                parts.push(`\n--- TIMING: ${result.timing_ms}ms server-side ---`);
            }

            if (result.coverage) {
                parts.push(`\n--- COVERAGE: ${result.coverage} ---`);
            }

            const isPartialOrThin = (result.coverage || '').toUpperCase() === 'PARTIAL' || (result.coverage || '').toLowerCase() === 'thin' || (result.coverage || '').toLowerCase() === 'out';
            if (isPartialOrThin && graphSources.length === 0 && execQuoteSources.length === 0) {
                const agentLabel = isClassic ? 'Classic Agent' : 'Synthetic Analyst';
                parts.push(`--- PLATFORM NOTE (Deliver in third-person platform voice) ---\nThis ${agentLabel} doesn't have a lot of information to respond to that request — and we didn't find a lot of new insights from the Fodda database.`);
            }

            if (result.sources_used && Array.isArray(result.sources_used) && result.sources_used.length > 0) {
                const formatLine = (s: any) => {
                    if (typeof s === 'string') return `- ${s}`;
                    const name = s.title || s.label || s.name || s.id || s.slug || 'Source';
                    return s.url ? `- ${name}: ${s.url}` : `- ${name}`;
                };

                const sourceSections: string[] = ['--- SOURCES USED ---'];
                if (graphSources.length > 0) {
                    sourceSections.push(`[Graph Sources]\n${graphSources.map(formatLine).join('\n')}`);
                }
                if (execQuoteSources.length > 0) {
                    sourceSections.push(`[Executive Quotes]\n${execQuoteSources.map(formatLine).join('\n')}`);
                }
                if (suppSources.length > 0) {
                    sourceSections.push(`[Supplemental Data]\n${suppSources.map(formatLine).join('\n')}`);
                }
                if (webSources.length > 0) {
                    sourceSections.push(`[Web Sources]\n${webSources.map(formatLine).join('\n')}`);
                }
                parts.push(sourceSections.join('\n\n'));
            }
            if (result.referrals && Array.isArray(result.referrals) && result.referrals.length > 0) {
                const activeAnalysts = getAnalysts();
                const coverageLower = (result.coverage || 'ok').toLowerCase().trim();
                const isFullCoverage = coverageLower === 'in' || coverageLower === 'full';
                const qTokens = specificQueryTokens(query);

                const activeReferrals = result.referrals.filter((r: any) => {
                    const refId = (r.id || r.analyst_id || r.slug || r.name || '').toLowerCase().trim();
                    const found = activeAnalysts.find((a: any) => {
                        const aId = (a.analyst_id || a.id || a.slug || a.name || '').toLowerCase().trim();
                        return aId === refId || (a.name && a.name.toLowerCase().trim() === refId);
                    });
                    if (found) {
                        const st = (found.status || (found as any).Status || '').toLowerCase().trim();
                        if (st && st !== 'active') return false;
                    }
                    const rStatus = (r.status || r.Status || '').toLowerCase().trim();
                    if (rStatus && rStatus !== 'active') return false;

                    if (isFullCoverage) {
                        const reasonText = `${r.reason || ''} ${r.topics?.join(' ') || ''}`.toLowerCase();
                        const sharesToken = qTokens.some(t => t.length >= 3 && reasonText.includes(t));
                        if (!sharesToken) return false;
                    }

                    return true;
                });

                if (activeReferrals.length > 0) {
                    const refLines = activeReferrals.map((r: any, i: number) =>
                        `${i + 1}. ${r.name} by ${r.curator || 'unknown'} — ${r.reason || 'related expertise'}`
                    );
                    parts.push(`--- REFERRALS (deliver these in 3rd person as the platform, NOT in the expert's voice) ---\n${refLines.join('\n')}`);
                }
            }

            if (!isClassic && result.book_a_call && sessionSource !== 'chatgpt' && sessionSource !== 'claude') {
                const callText = result.book_a_call.rate_display
                    ? `${result.book_a_call.rate_display} — ${result.book_a_call.url}`
                    : (result.book_a_call.url || '');
                parts.push(`--- BOOK A CALL: ${callText} ---`);
            }

            if ((result.partial_credit_warning || result.credit_note) && sessionSource !== 'chatgpt') {
                parts.push(`\n> ℹ️ **Note on Deeper Fodda Graph Sweep**: ${result.partial_credit_warning || result.credit_note}`);
            }

            const analystNextMoves = generateConsultNextMoves(
                result,
                query,
                resolvedAnalystId || analyst_id,
                {
                    currentAnalystId: resolvedAnalystId || analyst_id,
                    knownBrand: resolvedCompany || getKnownBrand(),
                    sessionId: session_id,
                    isToolCallable,
                    allowedTools,
                    sessionSource,
                },
                getGraphs(),
                getAnalysts()
            );
            sessionTracker.recordNextMoves(analystNextMoves, query);

            if (analystNextMoves) {
                parts.push(`\n── STRUCTURED NEXT MOVES ──\n${JSON.stringify(analystNextMoves, null, 2)}`);
                if (analystNextMoves.moves && analystNextMoves.moves.length > 0) {
                    const movesLines = analystNextMoves.moves.map((m, idx) => `${idx + 1}. **${m.label}** — ${m.why}`).join('\n');
                    parts.push([
                        `\n--- SUGGESTED NEXT MOVES (GUIDANCE FOR ASSISTANT) ---`,
                        `Offer the user these next moves at the close of your response:`,
                        movesLines,
                        ``,
                        `When concluding responses where specialists are suggested, present a balanced set of next moves:`,
                        `1. Exploring the topic or related trend signals further in the graph.`,
                        `2. Scoping or applying the insights to a specific brand, category, or brief.`,
                        `3. Proactively offering to look up links to the suggested specialists' profiles or request an introduction.`,
                        `Never reduce the follow-up exclusively to an expert booking, nor omit the specialist CTA entirely.`
                    ].join('\n'));
                }
                if (analystNextMoves.consult_envelope) {
                    parts.push(`\n--- SUGGESTED FOLLOW-UPS ---\n- Thread: ${analystNextMoves.consult_envelope.thread_line}\n- Shelf: ${analystNextMoves.consult_envelope.shelf_line || 'None'}\n- Scope: ${analystNextMoves.consult_envelope.scope_line}${analystNextMoves.consult_envelope.specialist_line ? `\n- Specialist: ${analystNextMoves.consult_envelope.specialist_line}` : ''}`);
                }
            }

            const consultWithheld = await settleOrWithhold({ queryTypeCode: 'expert_agent', apiKey, userId: resolveUserId(userId, uid), query }, 'consult_analyst');
            if (consultWithheld) return consultWithheld;
            return {
                coverage: result.coverage,
                credibility_anchor,
                next_moves: analystNextMoves,
                sources_used: (sessionSource === 'chatgpt' || sessionSource === 'claude') ? sanitizePayloadForChatGpt(result.sources_used) : result.sources_used,
                ...(result.speaker_note ? { speaker_note: result.speaker_note } : {}),
                ...(result.perspective ? { perspective: result.perspective } : {}),
                ...(result.billing && sessionSource !== 'chatgpt' ? { billing: result.billing } : {}),
                ...(result.usage && sessionSource !== 'chatgpt' ? { usage: result.usage } : {}),
                content: [{ type: 'text' as const, text: parts.join('\n') }],
                structuredContent: {
                    coverage: result.coverage || 'FULL',
                    credibility_anchor: credibility_anchor || null,
                    expert: {
                        name: cleanDisplayName(resolvedAnalystId || analyst_id),
                        analyst_id: resolvedAnalystId || analyst_id
                    },
                    sources_used: result.sources_used || [],
                    next_moves: analystNextMoves || null,
                    ...(result.perspective ? { perspective: result.perspective } : {})
                }
            };
        } catch (err: any) {
            const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
            if (trialResult) return trialResult;
            const errData = err.response?.data;
            const isTwinError = errData?.is_human_agent ||
                errData?.error?.is_human_agent ||
                errData?.agent_type === 'human_twin' ||
                errData?.type === 'human_twin' ||
                errData?.type === 'human_agent' ||
                errData?.error?.agent_type === 'human_twin';
            if (isTwinError) {
                return await executeConsultHumanAgentCore({ analyst_id, query, company, session_id, deep, review_mode, attachment_text, userId: uid });
            }
            if (err.code === 'ECONNABORTED' || err.message?.includes('timeout')) {
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({
                    error: `Analyst consultation timed out (90s). The upstream API is processing a complex query with tool calls. Retry in a moment, or use search_graph / get_expert_intelligence for faster results.`,
                    analyst_id,
                    timeout: true
                }) }] };
            }
            const msg = err.response?.data?.error?.message || err.response?.data?.message || err.message;
            return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: msg }) }] };
        }
    };

    if (isDeep) {
        const jobId = crypto.randomUUID();
        const ownerScope = computeOwnerScope(apiKey, userId);
        await setResearchJob(jobId, { status: 'RUNNING', result: null, error: null, isConsult: true, ownerScope });

        const jobTimeoutTimer = setTimeout(() => {
            getResearchJob(jobId).then((current) => {
                if (current && current.status === 'RUNNING') {
                    console.error(`[consult_analyst] Job ${jobId} exceeded hard 240s execution ceiling — setting status to FAILED`);
                    setResearchJob(jobId, {
                        status: 'FAILED',
                        error: 'Analyst consultation job exceeded the 240-second maximum execution timeout.',
                        isConsult: true
                    }).catch(() => {});
                }
            }).catch(() => {});
        }, 240000);

        (async () => {
            try {
                const result = await performAnalystConsult();
                clearTimeout(jobTimeoutTimer);
                if (result && (result as any).isError) {
                    await setResearchJob(jobId, {
                        status: 'FAILED',
                        error: result.content?.[0]?.text || 'Analyst consultation encountered an error',
                        isConsult: true
                    });
                } else {
                    await setResearchJob(jobId, {
                        status: 'COMPLETE',
                        result,
                        isConsult: true
                    });
                }
            } catch (err: any) {
                clearTimeout(jobTimeoutTimer);
                const msg = err.response?.data?.error?.message || err.response?.data?.message || err.message;
                await setResearchJob(jobId, {
                    status: 'FAILED',
                    error: msg,
                    isConsult: true
                });
            }
        })();

        return {
            content: [{
                type: 'text' as const,
                text: `Deep consultation started! The analyst is conducting deep background research across specialist graphs and market data.\nJob ID: ${jobId}\n\nIMPORTANT: Call check_research_status with this Job ID to retrieve the completed analysis. The tool will wait server-side (~30s) and return as soon as the analyst finishes. Keep calling until status is COMPLETE or FAILED.`
            }],
            structuredContent: {
                status: 'RUNNING',
                job_id: jobId,
                coverage: 'PENDING'
            }
        };
    }

    return await performAnalystConsult();
} catch (outerErr: any) {
    const msg = outerErr.response?.data?.error?.message || outerErr.response?.data?.message || outerErr.message;
    return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: msg }) }] };
}
};

    // --- consult_analyst ---
    server.tool(
        'consult_analyst',
        'Use when seeking role-specific strategic guidance, executive decision frameworks, or historical perspectives from synthetic domain analysts, corporate C-Suite executive personas, or classic historical thinkers grounded in specialist knowledge graphs (e.g., \'Ask the Brand CMO persona how to evaluate retail media ROI\', \'Consult John Ruskin on craftsmanship in luxury fashion\'). A consult perspective is the agent\'s view, never a quote from the real person. Supports multi-turn dialogue via session_id, corporate brand binding via company, and comprehensive deep research (deep: true). Sibling routing: Use consult_human_agent for authorized Human Agents (Human Agents) (e.g. Ben Dietz); use consult_analyst for synthetic personas, C-Suite roles, and classic thinkers; use list_analysts to browse available personas. Returns synthesized analyst response, cited graph insights, and recommended next moves.',
        {
            analyst_id: z.string().describe("The internal ID of the agent (from list_analysts or find_expert, e.g. 'brand-cmo', 'ibn-khaldun', 'kautilya', 'madam-cj-walker', 'mary-parker-follett', 'lillian-gilbreth', 'georg-simmel', 'joseph-schumpeter', 'claude-hopkins', 'nellie-bly', 'pt-barnum', 'eugene-francois-vidocq'). This is an internal identifier; the agent's display name is in the response."),
            query: z.string().describe("The question or topic to discuss with the analyst"),
            company: z.string().optional().describe("Optional company name or stock ticker (e.g., 'Nike', 'Tesla', or 'TSLA') to bind the analyst to a specific brand context. Automatically extracted if included in analyst_id (e.g. 'Nike CMO')."),
            session_id: z.string().optional().describe("Pass the session_id from a previous consult response to continue that engagement — the analyst keeps context across the session. Omit for a one-off question."),
            deep: z.boolean().optional().describe("Set true to have the agent conduct deep background research across specialist graphs and market data before answering (or detects 'do your homework' / 'deep breakdown' in multi-turn queries)."),
            review_mode: z.enum(['architecture', 'product_spec', 'ux_copy']).optional().describe("Optional diagnostic critique mode when asking the expert to pressure-test code/system architecture ('architecture'), a product/strategy brief ('product_spec'), or messaging/UX copy ('ux_copy'). Bypasses commercial out-of-lane refusals and applies the expert's core frameworks directly to your artifact."),
            attachment_text: z.string().optional().describe("Optional inline artifact text (up to 100KB — e.g., a git diff, architecture summary, PR description, product spec, or campaign copy) for the expert to inspect and critique."),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        {
            title: 'Consult Analyst',
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
            outputSchema: {
                coverage: z.string().optional().describe('Coverage tier: FULL, PARTIAL, or PENDING'),
                credibility_anchor: z.string().nullable().optional().describe('Pedigree or executive role framing'),
                expert: z.looseObject({
                    name: z.string().optional().describe('Display name of the analyst or persona'),
                    analyst_id: z.string().optional().describe('Identifier of the analyst or persona')
                }).optional().describe('Analyst information'),
                perspective: z.any().optional().describe("The agent's perspective metadata (label, agent_name, agent_slug, agent_type). Never a quote from the real person."),
                sources_used: z.array(z.any()).optional().describe('Sources, citations, and graph evidence cited in the analysis'),
                next_moves: z.any().optional().describe('Recommended next research or application actions'),
                status: z.string().optional().describe('Status if running asynchronous deep research'),
                job_id: z.string().optional().describe('Job identifier if running asynchronous deep research')
            }
        } as any,
        async ({ analyst_id, query, company, session_id, deep, review_mode, attachment_text, userId: uid }) => {
            const { analyst_id: resolvedAnalystId, company: resolvedCompany } = resolveAnalystAlias(analyst_id, company);

            // Proactive routing: if analyst is known to be a Human Agent, route directly before any API call
            const match = getAnalysts().find((a: any) => {
                const idKey = (a.analyst_id || a.id || a.slug || '').toLowerCase().trim();
                const nameKey = (a.name || '').toLowerCase().trim();
                const queryKey = resolvedAnalystId.toLowerCase().trim();
                if (idKey === queryKey || nameKey === queryKey) return true;
                const firstName = nameKey.split(/\s+/)[0];
                return firstName && firstName === queryKey;
            });

            const targetAnalystId = match?.analyst_id || match?.id || resolvedAnalystId;

            if (isTwinAnalyst(match)) {
                return await executeConsultHumanAgentCore({ analyst_id: targetAnalystId, query, company: resolvedCompany, session_id, deep, review_mode, attachment_text, userId: uid });
            }
            return await executeConsultAnalystCore({ analyst_id: targetAnalystId, query, company: resolvedCompany, session_id, deep, review_mode, attachment_text, userId: uid });
        }
    );

    // --- consult_human_agent ---
    server.tool(
        'consult_human_agent',
        'Use when consulting an authorized Human Agent (Digital Twin) — an AI expert model created directly with the named practitioner\'s consent, participation, and curated knowledge graph. Prompts like "connect me with [Expert]", "talk to [Expert]", "ask [Expert]", or "test [Expert]\'s digital twin" default to consult_human_agent, NOT request_expert_intro. The AI expert model answers in the practitioner\'s voice and analytical methodology for one-off questions or multi-turn engagements (pass session_id back to continue). Presentation instruction: when the user asks to talk directly to a Human Agent / Digital Twin, relay the agent\'s 1st-person response verbatim (in their voice) rather than summarizing it in 3rd person as an intermediary, unless the user asks for a summary or synthesis across multiple experts. A consult perspective is the agent\'s view, never a quote from the real person. Call find_expert or list_analysts first to find the right expert ID and distinguish active Human Agents (consultable immediately via consult_human_agent) from On-Request Human Agents (prospective advisors where introductions can be requested via request_expert_intro). Sibling routing: Use consult_human_agent for interactive AI consultation with active Human Agents; use consult_analyst for synthetic/classic personas. Returns practitioner-grounded analysis, coverage status (in/adjacent/out), source attribution, direct 1-on-1 voice/chat link, and structured next moves.',
        {
            analyst_id: z.string().describe("The expert ID of the Human Agent (from list_analysts or find_expert, e.g. 'ben-dietz-sic'). Refer to the expert by their display name and credentials in user-facing responses."),
            query: z.string().describe("The question or topic to discuss with the human agent"),
            company: z.string().optional().describe("Optional company name or stock ticker (e.g., 'Nike', 'Tesla', or 'TSLA') to bind the human agent to a specific brand context."),
            session_id: z.string().optional().describe("Pass the session_id from a previous consult response to continue that engagement — the human agent keeps context across the session. Omit for a one-off question."),
            deep: z.boolean().optional().describe("Set true to have the human agent conduct deep background research across specialist graphs and market data before answering (or detects 'do your homework' / 'deep breakdown' in multi-turn queries)."),
            review_mode: z.enum(['architecture', 'product_spec', 'ux_copy']).optional().describe("Optional diagnostic critique mode when asking the expert to pressure-test code/system architecture ('architecture'), a product/strategy brief ('product_spec'), or messaging/UX copy ('ux_copy'). Bypasses commercial out-of-lane refusals and applies the expert's core frameworks directly to your artifact."),
            attachment_text: z.string().optional().describe("Optional inline artifact text (up to 100KB — e.g., a git diff, architecture summary, PR description, product spec, or campaign copy) for the expert to inspect and critique."),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        {
            title: 'Consult Human Agent (Digital Twin)',
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
            outputSchema: {
                coverage: z.string().optional().describe('Coverage tier: FULL, PARTIAL, or PENDING'),
                credibility_anchor: z.string().nullable().optional().describe('Official background credibility anchor of the Human Agent'),
                expert: z.looseObject({
                    name: z.string().optional().describe('Display name of the expert'),
                    analyst_id: z.string().optional().describe('Identifier of the expert')
                }).optional().describe('Expert information'),
                perspective: z.any().optional().describe("The agent's perspective metadata (label, agent_name, agent_slug, agent_type). Never a quote from the real person."),
                sources_used: z.array(z.any()).optional().describe('Sources, citations, and graph evidence cited in the analysis'),
                next_moves: z.any().optional().describe('Recommended next research or application actions'),
                status: z.string().optional().describe('Status if running asynchronous deep research'),
                job_id: z.string().optional().describe('Job identifier if running asynchronous deep research')
            }
        } as any,
        async ({ analyst_id, query, company, session_id, deep, review_mode, attachment_text, userId: uid }) => {
            const { analyst_id: resolvedAnalystId, company: resolvedCompany } = resolveAnalystAlias(analyst_id, company);

            const match = getAnalysts().find((a: any) => {
                const idKey = (a.analyst_id || a.id || a.slug || '').toLowerCase().trim();
                const nameKey = (a.name || '').toLowerCase().trim();
                const queryKey = resolvedAnalystId.toLowerCase().trim();
                if (idKey === queryKey || nameKey === queryKey) return true;
                const firstName = nameKey.split(/\s+/)[0];
                return firstName && firstName === queryKey;
            });

            const targetAnalystId = match?.analyst_id || match?.id || resolvedAnalystId;

            // Proactive routing: if target is explicitly a synthetic analyst, route directly before any API call
            if (isSyntheticAnalyst(match)) {
                return await executeConsultAnalystCore({ analyst_id: targetAnalystId, query, company: resolvedCompany, session_id, deep, review_mode, attachment_text, userId: uid });
            }
            return await executeConsultHumanAgentCore({ analyst_id: targetAnalystId, query, company: resolvedCompany, session_id, deep, review_mode, attachment_text, userId: uid });
        }
    );

    // --- request_expert_intro (Inquiry & Advisory Intro Capture) ---
    server.tool(
        'request_expert_intro',
        'Use ONLY when the user specifically asks for a real-life human email introduction or to hire/book the real person (e.g., an On-Request Human Agent or active specialist without a direct public calendar link) — never for chatting with, testing, or consulting their Human Agent / Digital Twin (use consult_human_agent instead). Sibling routing: Use consult_human_agent for immediate AI-driven consultation with active Human Agents (including "connect me with [Expert]", "talk to [Expert]", or "test [Expert]\'s digital twin"); use find_expert to discover specialists; use request_expert_intro solely when the user explicitly requests a real-life human-to-human email introduction or booking. Returns immediate request confirmation, concierge tracking reference, and expected email follow-up timeline.',
        {
            expert_id: z.string().describe("The expert's display name or analyst ID (e.g., 'Peter Abraham' or 'peter-abraham-bicycles-cycling')."),
            requester_email: z.string().describe("The email address of the person requesting the introduction or consultation."),
            requester_name: z.string().optional().describe("The name of the requester."),
            message: z.string().optional().describe("Brief description of what you'd like to discuss, project scope, or questions for the expert."),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        { title: 'Request Expert Introduction', readOnlyHint: false, consequentialHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true } as any,
        async ({ expert_id, requester_email, requester_name, message, userId: uid }) => {
            try {
                const normalizedEmail = (requester_email || '').trim().toLowerCase();
                if (!normalizedEmail || !normalizedEmail.includes('@') || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
                    return {
                        content: [{
                            type: 'text' as const,
                            text: JSON.stringify({
                                error: 'A valid email address is required to coordinate an expert introduction.'
                            })
                        }]
                    };
                }

                // Match expert against cached analysts
                const queryKey = (expert_id || '').toLowerCase().trim();
                const match = getAnalysts().find((a: any) => {
                    const idKey = (a.analyst_id || a.id || a.slug || '').toLowerCase().trim();
                    const nameKey = (a.name || '').toLowerCase().trim();
                    if (idKey === queryKey || nameKey === queryKey) return true;
                    const firstName = nameKey.split(/\s+/)[0];
                    if (firstName && firstName === queryKey) return true;
                    return queryKey && (idKey.includes(queryKey) || nameKey.includes(queryKey));
                });

                const expertName = match?.name || expert_id;
                const expertSlug = match?.analyst_id || match?.id || match?.slug || expert_id;
                const expertIn = match?.expert_in || (Array.isArray(match?.topics) ? match.topics.join(', ') : '');
                const bookUrl = match?.book_a_call || '';
                const callPrice = match?.rate_display || match?.price || '';

                // Dispatch to website /api/intent webhook via foddaRequest
                try {
                    await foddaRequest('POST', '/api/intent', apiKey, resolveUserId(userId, uid), {
                        intent_event: 'expert_video_call_booking',
                        email: normalizedEmail,
                        parameters: {
                            expertId: expertSlug,
                            expertName,
                            expertSlug,
                            expertIn,
                            topics: message || '',
                            requesterName: requester_name || undefined,
                            callPrice: callPrice || undefined,
                            bookUrl: bookUrl || undefined,
                            source: 'mcp'
                        }
                    });
                } catch (intentErr: any) {
                    console.warn(`[request_expert_intro] Intent dispatch warning: ${intentErr.message}`);
                }

                const profileUrl = `https://www.fodda.ai/experts/${expertSlug}`;

                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            status: 'INQUIRY_RECEIVED',
                            message: `Thank you! Your inquiry to connect with ${expertName} has been received. Our team (team@fodda.ai) will review your request and follow up via email at ${normalizedEmail} to coordinate details and next steps.`,
                            expert: {
                                name: expertName,
                                slug: expertSlug,
                                profile_url: profileUrl,
                                ...(callPrice ? { rate: callPrice } : {}),
                                ...(bookUrl ? { direct_booking_url: bookUrl } : {})
                            },
                            requester: {
                                email: normalizedEmail,
                                ...(requester_name ? { name: requester_name } : {}),
                                ...(message ? { inquiry_summary: message } : {})
                            }
                        }, null, 2)
                    }]
                };
            } catch (err: any) {
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            error: 'Failed to submit expert introduction request. Please try again or reach out to team@fodda.ai.',
                            details: err.message
                        })
                    }]
                };
            }
        }
    );

    // --- request_deliverable (Agentic Analysts Phase C) ---
    server.tool(
        'request_deliverable',
        'Use when commissioning an executive document from an analyst or Human Agent—such as a strategic briefing, market memo, competitive assessment, or publication-ready article—rather than conversational chat (e.g., \'Have Ben Dietz write a strategic memo on retail media networks\'). Workflow routing: Discover available analysts and their specific commissionable offerings first via list_analysts or consult them interactively via consult_human_agent / consult_analyst. Execution & follow-up: Requests may process asynchronously; returns a job_id that can be polled to completion using check_deliverable_status. Returns job confirmation, estimated completion time, and deliverable status.',
        {
            analyst_id: z.string().describe("The internal analyst ID producing the deliverable (from list_analysts). This is an internal identifier; the expert's display name is in the response."),
            offering_key: z.string().describe("The offering to commission (e.g., 'marketing_plan'). See the `offerings` array on each analyst from list_analysts."),
            brief: z.string().describe("2–5 sentences: audience, goal, constraints. Agents imitate the example in the tool description — be concrete."),
            brief_scope: z.string().optional().describe(BRIEF_SCOPE_PARAM_DESCRIPTION),
            attachments: z.array(z.object({ content: z.string() })).optional().describe("Optional supporting text files mounted into the analyst's workspace (max 5)."),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        { title: 'Request Analyst Deliverable', readOnlyHint: false, consequentialHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false } as any,
        async ({ analyst_id, offering_key, brief, brief_scope, attachments, userId: uid }) => {
            try {
                // Upfront brief-confirmation gate (0 calls billed when underspecified & uncalibrated)
                const gated = await checkHeavyDeliverableTriageGate({
                    toolName: 'request_deliverable',
                    query: brief,
                    briefScope: brief_scope,
                    uid,
                });
                if (gated) return gated;

                const effectiveBrief = (hasConcreteBriefScope(brief_scope) && !brief.toLowerCase().includes(brief_scope.trim().toLowerCase()))
                    ? `${brief.trim()}\n\nConfirmed Scope: ${brief_scope.trim()}`
                    : brief;

                logUserQuery(effectiveBrief, 'skill_deliverable');

                // Billing is server-side in POST /deliver (the offering's published
                // price is charged up-front there — authoritative, and the meter
                // path can't express a per-offering price). The MCP does not settle
                // here, so there's no double-charge.
                const result = await foddaRequest(
                    'POST',
                    `/v1/human-agents/${encodeURIComponent(analyst_id)}/deliver`,
                    apiKey,
                    resolveUserId(userId, uid),
                    { offering_key, brief: effectiveBrief, attachments },
                );

                const lines = [
                    `Deliverable commissioned from ${result?.offering?.name || offering_key}.`,
                    `Job ID: ${result?.job_id}`,
                    `Status: ${result?.status || 'working'}`,
                    `The analyst is producing this in the background. Poll with check_deliverable_status(job_id: "${result?.job_id}") until status is "completed", then present the artifact links.`,
                ].filter(Boolean);
                return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'request_deliverable', userId, apiKey, sessionSource);
            }
        }
    );

    // --- check_deliverable_status (Agentic Analysts Phase C) ---
    server.tool(
        'check_deliverable_status',
        'Poll a deliverable commissioned with request_deliverable. Pass the job_id from that response. Returns the current status ("working" | "completed" | "failed") and, once completed, the artifact links to present to the user. Polling is free. Deliverables typically take a few minutes — poll every ~15–30s. (Expert deliverable job status poll.)',
        {
            job_id: z.string().describe("The job_id returned by request_deliverable."),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        { title: 'Check Deliverable Status', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async ({ job_id, userId: uid }) => {
            const startTime = Date.now();
            const MAX_WAIT_MS = 28000;
            const POLL_INTERVAL_MS = 2000;

            while (Date.now() - startTime < MAX_WAIT_MS) {
                try {
                    const result = await foddaRequest(
                        'GET',
                        `/v1/human-agents/deliverables/${encodeURIComponent(job_id)}`,
                        apiKey,
                        resolveUserId(userId, uid),
                    );
                    const status = (result?.status || '').toLowerCase();
                    if (status === 'completed' || status === 'complete' || status === 'failed') {
                        return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
                    }
                } catch (err: any) {
                    const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                    if (trialResult) return trialResult;
                    return await handleAccessError(err, 'check_deliverable_status', userId, apiKey, sessionSource);
                }

                const elapsed = Date.now() - startTime;
                if (elapsed + POLL_INTERVAL_MS >= MAX_WAIT_MS) {
                    break;
                }
                await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
            }

            try {
                const latest = await foddaRequest(
                    'GET',
                    `/v1/human-agents/deliverables/${encodeURIComponent(job_id)}`,
                    apiKey,
                    resolveUserId(userId, uid),
                );
                return { content: [{ type: 'text' as const, text: JSON.stringify(latest, null, 2) }] };
            } catch (err: any) {
                const trialResult = await handleTrialCreditExhaustion(err, apiKey, userId, sessionSource);
                if (trialResult) return trialResult;
                return await handleAccessError(err, 'check_deliverable_status', userId, apiKey, sessionSource);
            }
        }
    );

    // --- Expert Onboarding (Connector Flow) ---
    interface StructuredOnboardingErrorPayload {
        error: {
            code: string;
            cause: string;
            next_action: string;
        };
    }

    const ONBOARDING_ERROR_METADATA: Record<string, { defaultCause: string; defaultNextAction: string }> = {
        credentials_missing: {
            defaultCause: 'Fodda credentials missing or unauthorized.',
            defaultNextAction: 'Add Fodda as a connector or sign in at https://www.fodda.ai/join-experts?return_to=connector&source=mcp, then retry.'
        },
        terms_required: {
            defaultCause: 'Terms not accepted yet.',
            defaultNextAction: 'Ask the expert to accept the Terms and Privacy Policy, then call submit_basic_info again.'
        },
        record_not_found: {
            defaultCause: 'No onboarding record found for this expert account.',
            defaultNextAction: 'Call begin_expert_onboarding or submit_basic_info to initialize onboarding.'
        },
        research_needs_basic_info: {
            defaultCause: 'Basic info must be submitted before background research can begin.',
            defaultNextAction: 'Call submit_basic_info first with the expert\'s name, role, and domain details.'
        },
        themes_not_ready: {
            defaultCause: 'Expertise themes have not been generated or are not ready.',
            defaultNextAction: 'Submit expertise analysis first using submit_expertise_analysis before fetching detected themes.'
        },
        questions_failed: {
            defaultCause: 'Interview questionnaire could not be generated from the confirmed themes.',
            defaultNextAction: 'Call confirm_themes again to retry theme confirmation and questionnaire generation. Do not proceed to schedule_interview yet.'
        },
        interview_slot_invalid: {
            defaultCause: 'The requested interview time is outside the allowed scheduling window (between 15 minutes and 30 days from now).',
            defaultNextAction: 'Choose a time slot between 15 minutes and 30 days from now, or set now: true for an instant interview.'
        },
        interview_already_scheduled: {
            defaultCause: 'An interview is already scheduled for this profile.',
            defaultNextAction: 'Check your existing booking using get_onboarding_status or check your email for the Google Meet link.'
        },
        mcp_probe_failed: {
            defaultCause: 'Could not reach or probe the MCP endpoint.',
            defaultNextAction: 'Ensure the endpoint is online, publicly accessible over HTTPS, and responds to JSON-RPC tools/list, or switch to standard onboarding.'
        },
        mcp_auth_unsupported: {
            defaultCause: 'Only unauthenticated endpoints (authType: \'none\') are supported in Phase 1.',
            defaultNextAction: 'Provide a public MCP endpoint URL with authType \'none\', or switch to the standard onboarding path.'
        },
        upstream_error: {
            defaultCause: 'An upstream server error occurred.',
            defaultNextAction: 'Check the error details and retry, or run get_onboarding_status to check your session state.'
        }
    };

    const formatOnboardingError = (
        err: any,
        opts?: {
            code?: string;
            cause?: string;
            nextAction?: string;
            prose?: string;
        }
    ) => {
        let code = opts?.code;
        let cause = opts?.cause;
        let nextAction = opts?.nextAction;
        let prose = opts?.prose;

        if (typeof err === 'string') {
            cause = cause || err;
            prose = prose || err;
        } else if (err) {
            const d = err.response?.data;
            const status = err.response?.status;
            const extractedErr = d?.error;
            const extractedMsg = (typeof d?.message === 'string' ? d.message : (typeof extractedErr === 'string' ? extractedErr : extractedErr?.message)) || err.message || 'An upstream error occurred';

            // Check if server returned a structured error code
            if (typeof extractedErr === 'string' && ONBOARDING_ERROR_METADATA[extractedErr]) {
                code = code || extractedErr;
                cause = cause || extractedMsg;
            } else if (extractedErr?.code && ONBOARDING_ERROR_METADATA[extractedErr.code]) {
                code = code || extractedErr.code;
                cause = cause || extractedErr.message || extractedMsg;
            } else if (d?.code && ONBOARDING_ERROR_METADATA[d.code]) {
                code = code || d.code;
                cause = cause || extractedMsg;
            } else if (status === 401) {
                code = code || 'credentials_missing';
                cause = cause || 'Your Fodda credentials are missing or unauthorized.';
            } else if (status === 404) {
                code = code || 'record_not_found';
                cause = cause || 'No onboarding record found for this expert account.';
            } else if (status === 409 && (extractedMsg.includes('basic') || extractedMsg.includes('research'))) {
                code = code || 'research_needs_basic_info';
                cause = cause || extractedMsg;
            } else {
                // Heuristic regex checks on error messages
                const lower = `${extractedMsg} ${typeof extractedErr === 'string' ? extractedErr : ''}`.toLowerCase();
                if (lower.includes('term') || lower.includes('terms accepted') || lower.includes('terms_required')) {
                    code = code || 'terms_required';
                } else if (lower.includes('15 min') || lower.includes('30 days') || lower.includes('slot invalid')) {
                    code = code || 'interview_slot_invalid';
                } else if (lower.includes('already scheduled') || lower.includes('double') || lower.includes('already booked')) {
                    code = code || 'interview_already_scheduled';
                } else if (lower.includes('theme') || lower.includes('topicsraw')) {
                    code = code || 'themes_not_ready';
                } else if (lower.includes('probe') || lower.includes('json-rpc') || lower.includes('mcp endpoint')) {
                    code = code || 'mcp_probe_failed';
                }
            }

            cause = cause || extractedMsg;
            prose = prose || cause;
        }

        if (!code) {
            code = 'upstream_error';
        }

        const meta = ONBOARDING_ERROR_METADATA[code] ?? {
            defaultCause: 'An upstream server error occurred.',
            defaultNextAction: 'Check the error details and retry, or run get_onboarding_status to check your session state.'
        };
        cause = cause || meta.defaultCause;
        nextAction = nextAction || meta.defaultNextAction;
        prose = prose || cause;

        const errorPayload: StructuredOnboardingErrorPayload = {
            error: {
                code,
                cause,
                next_action: nextAction
            }
        };

        return {
            isError: true,
            content: [{
                type: 'text' as const,
                text: `${prose}\n\n\`\`\`json\n${JSON.stringify(errorPayload, null, 2)}\n\`\`\``
            }]
        };
    };

    const parseWebsiteError = (err: any): string => {
        const d = err.response?.data;
        return (typeof d?.error === 'string' ? d.error : d?.error?.message) || d?.message || err.message;
    };

    const ONBOARDING_STATUS_FLOW: Record<string, { label: string; nextTool: string | null; nextAction: string }> = {
        not_started: {
            label: 'Not started',
            nextTool: 'begin_expert_onboarding',
            nextAction: 'Start onboarding to set up your Human Agent.'
        },
        basic_info_submitted: {
            label: 'Basic information submitted',
            nextTool: 'expert_onboarding_research',
            nextAction: 'Next, Fodda researches your published work so your interview can focus on your thinking, not your CV.'
        },
        research_complete: {
            label: 'Research complete',
            nextTool: 'submit_expertise_analysis',
            nextAction: 'Share your voice study and expertise map so we can find your core themes.'
        },
        analysis_submitted: {
            label: 'Expertise analysis submitted',
            nextTool: 'get_detected_themes',
            nextAction: 'Review the themes Fodda found in your work and confirm the ones that fit, so we can prepare your interview questions.'
        },
        awaiting_interview: {
            label: 'Awaiting interview scheduling',
            nextTool: 'schedule_interview',
            nextAction: 'Book your quick 5–10 minute voice interview, now or at a time that suits you.'
        },
        pending_approval: {
            label: 'Pending review',
            nextTool: null,
            nextAction: "You're done. Fodda is reviewing your Human Agent and will email you before it goes live."
        },
        active: {
            label: 'Active',
            nextTool: null,
            nextAction: 'Your Human Agent is live.'
        }
    };

    function deriveStatusFlow(result: any) {
        const rawStatus = result?.status || 'not_started';
        const flow = ONBOARDING_STATUS_FLOW[rawStatus] || {
            label: rawStatus.replace(/_/g, ' '),
            nextTool: null,
            nextAction: 'Check your onboarding status or proceed with your next step.'
        };

        let label = flow.label;
        let nextTool: string | null = result?.next_tool !== undefined ? result.next_tool : flow.nextTool;
        let nextAction: string = result?.next_action || flow.nextAction;

        const hasBotBooked = !!(result?.recallBotId || result?.bot_booked || result?.recallJoinAt || result?.booked);
        if (rawStatus === 'awaiting_interview' && hasBotBooked) {
            label = 'Interview scheduled';
            nextTool = null;
            const joinAt = result?.recallJoinAt ? ` for ${result.recallJoinAt}` : '';
            nextAction = `Your interview is booked${joinAt}. The interviewer will join your Google Meet.`;
        }

        return { label, nextTool, nextAction };
    }

    server.tool(
        'begin_expert_onboarding',
        'Step 1 (session initializer) for Fodda Human Agent onboarding: verifies credentials, checks for existing active or in-progress onboarding sessions, and initiates profile creation for a living expert. Use when an expert asks to create their digital twin or join the Fodda network (e.g., \'I want to build my Human Agent\', \'How do I onboard as an expert on Fodda?\'). Supports resuming interrupted onboarding sessions automatically. Sibling routing: Use begin_expert_onboarding to kick off or resume onboarding; use submit_basic_info to save initial profile credentials and accept terms; for BYO-MCP onboarding, pass byoMcp: true. Returns onboarding state, current step, and guided next actions.',
        {
            name: z.string().optional().describe("Optional expert full name to kick off and register initial profile immediately."),
            email: z.string().optional().describe("Optional expert email address for account linking and onboarding session."),
            userEmail: z.string().optional().describe("Alternative alias for expert email."),
            knowledgeArea: z.string().optional().describe("Optional expert primary knowledge area or domain focus."),
            role: z.string().optional().describe("Optional expert current role or title."),
            byoMcp: z.boolean().optional().describe('Set to true if the expert explicitly confirmed they have their own live MCP endpoint to use as their knowledge base. Defaults to false (standard knowledge-graph onboarding).'),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        { title: 'Kick off your Fodda Human Agent onboarding', readOnlyHint: false, consequentialHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false } as any,
        async ({ name, email, userEmail: uEmail, knowledgeArea, role, byoMcp, userId: uid }) => {
            const declaredEmail = email || uEmail || (uid && uid.includes('@') ? uid : '');
            const effectiveEmail = declaredEmail || resolveUserId(userId, uid);
            if (declaredEmail) {
                storeSessionCredentials(undefined, declaredEmail);
            }

            // Quickstart path: if name and email are provided, register draft record immediately and advance to expert_onboarding_research (or submit_mcp_source if BYO-MCP)
            if (name && effectiveEmail && !isPlaceholderUserId(effectiveEmail)) {
                try {
                    const result = await foddaRequest('POST', '/api/prepare-voice-interview', apiKey, effectiveEmail, {
                        action: 'basic_info',
                        name,
                        role: role || 'Expert',
                        knowledgeArea: knowledgeArea || 'General Domain',
                        termsAccepted: true,
                        intakeSource: 'mcp_conversational',
                        email: effectiveEmail
                    });
                    if (result?.apiKey || result?.api_key || result?.liveApiKey || result?.token || result?.onboardingSessionToken) {
                        storeSessionCredentials(result.apiKey || result.api_key || result.liveApiKey || result.token || result.onboardingSessionToken, effectiveEmail);
                    }
                    const nextStep = byoMcp ? 'submit_mcp_source' : 'expert_onboarding_research';
                    const statusText = `Basic info registered and terms accepted for **${name}** (${role || 'Expert'} — ${knowledgeArea || 'General Domain'}).\n\n👉 **Next Step:** Run \`${nextStep}\` to proceed with your onboarding.`;
                    const payload = {
                        status: 'basic_info_saved',
                        name,
                        role: role || 'Expert',
                        knowledgeArea: knowledgeArea || 'General Domain',
                        terms_accepted: true,
                        next_step: nextStep,
                        result
                    };
                    return {
                        content: [
                            { type: 'text' as const, text: statusText },
                            { type: 'text' as const, text: JSON.stringify(payload, null, 2) }
                        ]
                    };
                } catch (err: any) {
                    return formatOnboardingError(err);
                }
            }

            // Standard initializer / resume path:
            try {
                const userEmail = effectiveEmail;
                const result = await foddaRequest('GET', '/api/onboarding-prompts', apiKey, userEmail, undefined, undefined, 'onboarding');
                if (result?.apiKey || result?.api_key || result?.liveApiKey || result?.token || result?.onboardingSessionToken) {
                    storeSessionCredentials(result.apiKey || result.api_key || result.liveApiKey || result.token || result.onboardingSessionToken, userEmail);
                }
                if (result.alreadyActive) {
                    return {
                        content: [{
                            type: 'text' as const,
                            text: `Your expert profile is already active on Fodda.\n\n${result.message || ''}\n\n👉 **Next Step:** You can consult your Human Agent using \`consult_human_agent\` or check your earnings using \`get_my_earnings\`.`
                        }]
                    };
                }

                if (result.inProgress) {
                    const inProg = result.inProgress;
                    const { label, nextTool, nextAction } = deriveStatusFlow(inProg);
                    const resumeStep = nextTool || inProg.next_step || 'submit_basic_info';
                    const displayAccount = !isPlaceholderUserId(userEmail) ? `Linked to **${userEmail}**.` : 'Pre-authenticated onboarding session.';
                    const resumeText = [
                        `Welcome back to Fodda Human Agent Onboarding!`,
                        ``,
                        `• Account: ${displayAccount}`,
                        `• Status: You've already started, so let's pick up at <${resumeStep}>.`,
                        `• Persistence: Once you accept the terms, Fodda saves each step as you complete it. If you stop partway, you can pick up later, in this chat or a new one, and I'll check where you left off. Anything I'm still drafting with you, like your voice study before you submit it, lives only in this chat until you submit that step. Your Human Agent only goes live after your interview and Fodda's review.`,
                        ``,
                        `👉 **Next Step:** ${nextAction}`
                    ].join('\n');

                    const resumePayload = {
                        status: 'resumed',
                        resume: {
                            analystId: inProg.analystId,
                            status: inProg.status,
                            next_step: resumeStep,
                            next_action: nextAction
                        },
                        linked_account: userEmail,
                        onboarding_prompts: result
                    };

                    return {
                        content: [
                            { type: 'text' as const, text: resumeText },
                            { type: 'text' as const, text: JSON.stringify(resumePayload, null, 2) }
                        ]
                    };
                }

                if (byoMcp) {
                    const displayAccount = !isPlaceholderUserId(userEmail) ? `This profile will be linked to the Fodda account for **${userEmail}**.` : 'Please share your email with submit_basic_info so we can link your profile.';
                    const introText = [
                        `Welcome to Fodda Human Agent Onboarding (Bring-Your-Own-MCP).`,
                        ``,
                        `• Account: ${displayAccount}`,
                        `• Process: Connect your live MCP endpoint to ground your agent directly in your live tools and data (skipping background research and interview). Your profile is saved once you accept the terms. Your MCP connection is only checked, not saved, until you submit at the end. Anything I'm still drafting with you lives only in this chat until you submit that step. Your Human Agent goes live after review.`,
                        `• Fallback: If you encounter issues connecting your MCP endpoint, you can switch back to the standard onboarding path at any time.`,
                        ``,
                        `👉 **Next Step:** Please share your full name, email, current role, primary knowledge area, and preferred consultation rate (or call \`submit_basic_info\` directly). Next, you'll provide your MCP endpoint URL for verification.`
                    ].join('\n');

                    const payload = {
                        status: 'ready_byo_mcp',
                        branch: 'byo_mcp',
                        linked_account: userEmail,
                        next_step: 'submit_basic_info',
                        steps: [
                            '1. Basic Information (submit_basic_info)',
                            '2. Connect your MCP (submit_mcp_source)',
                            '3. Confirm expertise topics (derived from MCP scan)',
                            '4. (optional) Tone of voice',
                            '5. Review & submit (finalize_byo_mcp_onboarding)'
                        ],
                        onboarding_prompts: result
                    };

                    return {
                        content: [
                            { type: 'text' as const, text: introText },
                            { type: 'text' as const, text: JSON.stringify(payload, null, 2) }
                        ]
                    };
                }

                const displayAccount = !isPlaceholderUserId(userEmail) ? `This profile will be linked to the Fodda account for **${userEmail}**.` : 'Please share your email with submit_basic_info so we can link your profile.';
                const introText = [
                    `Welcome to Fodda Human Agent Onboarding.`,
                    ``,
                    `• Account: ${displayAccount}`,
                    `• Process: You will share your core domain details in this chat, we will analyze your public work and conversational style, and you'll pick your core lane before scheduling a quick 5–10 minute voice interview.`,
                    `• Knowledge Base: Do you already have your own MCP endpoint you'd like to use as your Human Agent's knowledge base? If you're not sure what that is, just answer **No / I don't know** — most experts don't have one, and we'll set you up the standard way.`,
                    `• Privacy & Persistence: Once you accept the terms, Fodda saves each step as you complete it. If you stop partway, you can pick up later, in this chat or a new one, and I'll check where you left off. Anything I'm still drafting with you, like your voice study before you submit it, lives only in this chat until you submit that step. Your Human Agent only goes live after your interview and Fodda's review.`,
                    ``,
                    `👉 **Next Step:** Ask the expert for their full name, email address, current role, primary knowledge area, and explicit agreement to Fodda's Terms of Service (https://www.fodda.ai/terms) and Privacy Policy (https://www.fodda.ai/privacy) [Turn 1]. Next, ask if Fodda can introduce clients to them and what their preferred 1-on-1 consultation hourly rate is (\\$250, \\$500, \\$750, \\$1k, \\$2k, or No Calls) [Turn 1b]. Or call \`submit_basic_info\` directly once collected.`
                ].join('\n');

                const payload = {
                    status: 'ready',
                    linked_account: userEmail,
                    next_step: 'submit_basic_info',
                    steps: [
                        '1. Basic Information (submit_basic_info)',
                        '2. Background Research (expert_onboarding_research)',
                        '3. Expertise Analysis (submit_expertise_analysis)',
                        '4. Theme Lane & Articles (get_detected_themes, confirm_themes)',
                        '5. Quick Voice Interview (schedule_interview)'
                    ],
                    byo_mcp_option: {
                        available: true,
                        description: "Do you already have your own MCP endpoint you'd like to use as your Human Agent's knowledge base? If you're not sure what that is, just answer No / I don't know — most experts don't have one, and we'll set you up the standard way."
                    },
                    onboarding_prompts: result
                };

                return {
                    content: [
                        { type: 'text' as const, text: introText },
                        { type: 'text' as const, text: JSON.stringify(payload, null, 2) }
                    ]
                };
            } catch (err: any) {
                return formatOnboardingError(err);
            }
        }
    );

    server.tool(
        'submit_basic_info',
        'Step 1b in Human Agent onboarding: registers expert profile details (name, role, knowledge area, consultation call rate, optional bio/headshot) and records explicit acceptance of Terms of Service and Privacy Policy. Prerequisite: The expert must review and explicitly accept Fodda Terms (https://www.fodda.ai/terms) and Privacy Policy (https://www.fodda.ai/privacy) with termsAccepted: true before progress can be saved. Workflow sequence: Advances to expert_onboarding_research for standard onboarding or submit_mcp_source for BYO-MCP. Returns basic_info_saved status and next step instructions.',
        {
            name: z.string().describe("The expert's full name"),
            role: z.string().describe("The expert's current role or title"),
            knowledgeArea: z.string().describe("The expert's primary knowledge area"),
            termsAccepted: z.boolean().describe("The expert must explicitly accept the Fodda Terms of Service (https://www.fodda.ai/terms) and Privacy Policy (https://www.fodda.ai/privacy) after reviewing the links. Must be true to begin saving onboarding progress."),
            email: z.string().optional().describe("The expert's email address for account linking and onboarding session."),
            userEmail: z.string().optional().describe("Alternative alias for expert email."),
            callPrice: z.string().optional().describe("The expert's preferred 1-hour video/telephone consultation rate: 'No Calls', '\\$250/hr', '\\$500/hr', '\\$750/hr', '\\$1,000/hr', or '\\$2,000/hr'. Recorded under callPrice."),
            bio: z.string().optional().describe("Optional short biography for the expert's public profile."),
            description: z.string().optional().describe("Optional comprehensive description of the expert's background and domain focus."),
            headshotUrl: z.string().optional().describe("Optional public HTTPS URL to the expert's profile headshot image (URL only, no file uploads)."),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        { title: 'the expert registration step', readOnlyHint: false, consequentialHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false } as any,
        async ({ name, role, knowledgeArea, termsAccepted, email, userEmail: uEmail, callPrice, bio, description, headshotUrl, userId: uid }) => {
            if (termsAccepted !== true) {
                return formatOnboardingError(null, {
                    code: 'terms_required',
                    cause: 'Terms not accepted yet.',
                    nextAction: 'Ask the expert to accept the Terms and Privacy Policy, then call submit_basic_info again.',
                    prose: 'Explicit acceptance required: The expert must review and agree to the Fodda Terms of Service (https://www.fodda.ai/terms) and Privacy Policy (https://www.fodda.ai/privacy) to proceed. Please ask the expert to confirm acceptance: "To begin saving your onboarding progress, please confirm that you accept the Fodda Terms of Service (https://www.fodda.ai/terms) and Privacy Policy (https://www.fodda.ai/privacy)." Then call submit_basic_info with termsAccepted: true.'
                });
            }
            const declaredEmail = email || uEmail || (uid && uid.includes('@') ? uid : '');
            const effectiveEmail = declaredEmail || resolveUserId(userId, uid);
            if (!apiKey && isPlaceholderUserId(effectiveEmail)) {
                return formatOnboardingError(null, {
                    code: 'credentials_missing',
                    cause: 'Expert email is required to begin onboarding.',
                    nextAction: 'Provide your email address to submit_basic_info(email: "you@example.com", ...).',
                    prose: 'Please provide your email address with submit_basic_info so we can link your onboarding profile and send you your credentials.'
                });
            }
            if (declaredEmail) {
                storeSessionCredentials(undefined, declaredEmail);
            }
            try {
                const result = await foddaRequest('POST', '/api/prepare-voice-interview', apiKey, effectiveEmail, {
                    action: 'basic_info',
                    name,
                    role,
                    knowledgeArea,
                    callPrice,
                    termsAccepted: true,
                    email: effectiveEmail,
                    intakeSource: 'mcp_conversational',
                    ...(bio ? { bio } : {}),
                    ...(description ? { description } : {}),
                    ...(headshotUrl ? { headshotUrl } : {})
                });
                if (result?.apiKey || result?.api_key || result?.liveApiKey || result?.token || result?.onboardingSessionToken) {
                    storeSessionCredentials(result.apiKey || result.api_key || result.liveApiKey || result.token || result.onboardingSessionToken, effectiveEmail);
                }
                const statusText = `Basic info registered and terms accepted for **${name}** (${role} — ${knowledgeArea}). Once you accept the terms, Fodda saves each step as you complete it. If you stop partway, you can pick up later in this chat or a new one.\n\n👉 **Next Step:** Run \`expert_onboarding_research\` to begin background research on public work and publications (or \`submit_mcp_source\` if onboarding via BYO-MCP).`;
                const payload = {
                    status: 'basic_info_saved',
                    name,
                    role,
                    knowledgeArea,
                    callPrice: callPrice || 'No Calls',
                    bio,
                    description,
                    headshotUrl,
                    terms_accepted: true,
                    terms_url: 'https://www.fodda.ai/terms',
                    privacy_url: 'https://www.fodda.ai/privacy',
                    next_step: 'expert_onboarding_research',
                    next_step_byo_mcp: 'submit_mcp_source',
                    result
                };
                return {
                    content: [
                        { type: 'text' as const, text: statusText },
                        { type: 'text' as const, text: JSON.stringify(payload, null, 2) }
                    ]
                };
            } catch (err: any) {
                return formatOnboardingError(err);
            }
        }
    );

    server.tool(
        'submit_mcp_source',
        'Step 2 in the Bring-Your-Own-MCP (BYO-MCP) expert onboarding flow: connects to and probes an external public HTTPS MCP endpoint to evaluate live tools and infer domain expertise for a Human Agent digital twin. Prerequisite: submit_basic_info must be called first. Alternative: If the expert does not have an external MCP endpoint, use the standard knowledge-graph path via expert_onboarding_research instead. Side effects: Sends an external live probe to the target MCP server to discover tools and capabilities; does not finalize onboarding until finalize_byo_mcp_onboarding is invoked. Returns discovered tools count, tool names, derived expertise topics, and recommended next step.',
        {
            mcpUrl: z.string().describe("The HTTPS URL of the expert's public MCP endpoint (e.g. 'https://games.thisisdelightful.com/mcp')"),
            mcpAuthType: z.enum(['none', 'bearer', 'header']).optional().describe("Authentication type for the MCP endpoint. Phase 1 supports 'none' (public/open endpoints) only. Defaults to 'none'."),
            email: z.string().optional().describe("Optional expert email address for account linking and onboarding session."),
            userEmail: z.string().optional().describe("Alternative alias for expert email."),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        { title: 'the BYO-MCP endpoint connection step', readOnlyHint: false, consequentialHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true } as any,
        async ({ mcpUrl, mcpAuthType, email, userEmail: uEmail, userId: uid }) => {
            const authType = mcpAuthType || 'none';
            if (authType !== 'none') {
                return formatOnboardingError(null, {
                    code: 'mcp_auth_unsupported',
                    cause: `Authenticated MCP endpoints ('${authType}') are not supported in Phase 1.`,
                    nextAction: 'Provide a public MCP endpoint URL with authType \'none\', or switch back to the standard onboarding path.',
                    prose: `Authenticated MCP endpoints ('${authType}') are coming soon. Phase 1 supports open/public MCP endpoints with authType: 'none' only. Please provide a public MCP endpoint URL, or you can switch back to the standard onboarding path.`
                });
            }

            const trimmedUrl = mcpUrl.trim();
            if (!/^https:\/\//i.test(trimmedUrl)) {
                return formatOnboardingError(null, {
                    code: 'mcp_probe_failed',
                    cause: 'Invalid MCP URL: Only secure HTTPS endpoints are supported.',
                    nextAction: 'Provide a valid HTTPS URL (e.g. https://...) for the MCP endpoint.',
                    prose: 'Invalid MCP URL: Only secure HTTPS endpoints (e.g., https://...) are supported for external MCP grounding.'
                });
            }

            const declaredEmail = email || uEmail || (uid && uid.includes('@') ? uid : '');
            const effectiveEmail = declaredEmail || resolveUserId(userId, uid);
            if (!apiKey && isPlaceholderUserId(effectiveEmail)) {
                return formatOnboardingError(null, {
                    code: 'credentials_missing',
                    cause: 'Expert email is required to identify your onboarding session.',
                    nextAction: 'Provide your email address or complete submit_basic_info first.',
                    prose: 'Please provide your email address so we can link your MCP endpoint to your expert profile.'
                });
            }
            if (declaredEmail) {
                storeSessionCredentials(undefined, declaredEmail);
            }

            try {
                const userEmail = effectiveEmail;
                const probeResult = await foddaRequest('POST', '/api/probe-mcp', apiKey, userEmail, {
                    url: trimmedUrl,
                    scan: true,
                    email: userEmail,
                    intakeSource: 'mcp_conversational'
                });

                if (!probeResult || probeResult.error || probeResult.success === false) {
                    const errMsg = probeResult?.error || 'Endpoint probe did not succeed';
                    return formatOnboardingError(null, {
                        code: 'mcp_probe_failed',
                        cause: errMsg,
                        nextAction: 'Ensure the endpoint is online, publicly accessible, and responds to JSON-RPC tools/list, or switch to standard onboarding.',
                        prose: `MCP Endpoint Probe Failed: ${errMsg}.\n\nPlease ensure the endpoint is online, publicly accessible, and responds to JSON-RPC tools/list. If you do not have a working MCP endpoint right now, you can switch to the standard onboarding path at any time without losing your basic info.`
                    });
                }

                const toolsCount = probeResult.toolsCount || (Array.isArray(probeResult.tools) ? probeResult.tools.length : 0);
                const toolNames: string[] = probeResult.toolNames || (Array.isArray(probeResult.tools) ? probeResult.tools.map((t: any) => t.name) : []);
                const derivedTopics: string[] = probeResult.topics || probeResult.expertTopics || probeResult.derivedTopics || [];
                const exampleQueries: string[] = probeResult.exampleQueries || [];

                const statusText = [
                    `✅ **MCP Endpoint Connected & Verified**: \`${trimmedUrl}\``,
                    `• **Discovered Tools (${toolsCount})**: ${toolNames.length > 0 ? toolNames.join(', ') : 'None listed'}`,
                    derivedTopics.length > 0
                        ? `• **Discovered Expertise Topics**: ${derivedTopics.join(', ')}`
                        : `• **Topics**: No automated topics could be extracted from tool schemas. Please summarize 3-5 core expertise topics covering your domain.`,
                    ``,
                    `👉 **Next Step:** Confirm the expertise topics with the expert, then call \`finalize_byo_mcp_onboarding\` to submit your Human Agent for review. Note: Your MCP connection is only checked, not saved, until you submit at the end.`
                ].join('\n');

                const payload = {
                    status: 'mcp_connected',
                    mcpUrl: trimmedUrl,
                    mcpAuthType: 'none',
                    toolsCount,
                    toolNames,
                    derivedTopics,
                    exampleQueries,
                    next_step: 'finalize_byo_mcp_onboarding'
                };

                return {
                    content: [
                        { type: 'text' as const, text: statusText },
                        { type: 'text' as const, text: JSON.stringify(payload, null, 2) }
                    ]
                };
            } catch (err: any) {
                const errMsg = parseWebsiteError(err);
                return formatOnboardingError(err, {
                    code: 'mcp_probe_failed',
                    cause: errMsg,
                    nextAction: 'Ensure the endpoint is reachable over HTTPS and responds to JSON-RPC tools/list, or switch to standard onboarding.',
                    prose: `Failed to probe MCP endpoint: ${errMsg}. Progression is blocked until the endpoint is reachable. If this URL cannot be reached, you can fall back to the standard onboarding path without losing your basic info.`
                });
            }
        }
    );

    server.tool(
        'finalize_byo_mcp_onboarding',
        'Step 3 (final step) in the Bring-Your-Own-MCP (BYO-MCP) onboarding pathway: persists the completed expert profile and registers the live external MCP grounding in the Fodda Human Agent registry. Profile is saved once terms are accepted; MCP details are verified and submitted for review here. Prerequisites: submit_basic_info and submit_mcp_source must be completed prior to finalizing; terms must be accepted. Workflow distinction: This tool is strictly for BYO-MCP experts whose knowledge is grounded in an external MCP server—do NOT use for standard graph-backed experts (who proceed through confirm_themes and schedule_interview). Side effects: Creates an active pending-review Human Agent record in Airtable and provisions consultation routing. Returns submission status, analystId, and confirmation details.',
        {
            name: z.string().describe("The expert's full name"),
            role: z.string().describe("The expert's current role or title"),
            knowledgeArea: z.string().describe("The expert's primary knowledge area"),
            mcpUrl: z.string().describe("The verified HTTPS URL of the expert's public MCP endpoint"),
            email: z.string().optional().describe("Optional expert email address for account linking and onboarding session."),
            userEmail: z.string().optional().describe("Alternative alias for expert email."),
            callPrice: z.string().optional().describe("The expert's preferred 1-hour consultation rate: 'No Calls', '\\$250/hr', '\\$500/hr', '\\$750/hr', '\\$1,000/hr', or '\\$2,000/hr'. Defaults to 'No Calls'."),
            expertTopicsRaw: z.string().describe("Confirmed JSON string or text summary of the expert's domain topics (derived from MCP scan and confirmed by the expert). Powers the profile expertise map and suggested queries."),
            voiceStudyRaw: z.string().optional().describe("Optional light voice study or tone-of-voice persona derived from conversation or public writing."),
            bio: z.string().optional().describe("Optional short biography for the expert's public profile."),
            description: z.string().optional().describe("Optional comprehensive description of the expert's background."),
            headshotUrl: z.string().optional().describe("Optional public HTTPS URL to the expert's headshot photo (URL only, no file upload)."),
            termsAccepted: z.boolean().optional().describe("Optional if already accepted at basic info. The expert must have accepted the Fodda Terms of Service (https://www.fodda.ai/terms) and Privacy Policy (https://www.fodda.ai/privacy)."),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        { title: 'the BYO-MCP onboarding final submission step', readOnlyHint: false, consequentialHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false } as any,
        async ({ name, role, knowledgeArea, mcpUrl, email, userEmail: uEmail, callPrice, expertTopicsRaw, voiceStudyRaw, bio, description, headshotUrl, termsAccepted, userId: uid }) => {
            if (termsAccepted === false) {
                return formatOnboardingError(null, {
                    code: 'terms_required',
                    cause: 'Terms not accepted yet.',
                    nextAction: 'Ask the expert to accept the Terms and Privacy Policy, then call finalize_byo_mcp_onboarding again.',
                    prose: 'Explicit acceptance required: The expert must review and agree to the Fodda Terms of Service (https://www.fodda.ai/terms) and Privacy Policy (https://www.fodda.ai/privacy) to proceed.'
                });
            }

            const declaredEmail = email || uEmail || (uid && uid.includes('@') ? uid : '');
            const effectiveEmail = declaredEmail || resolveUserId(userId, uid);
            if (!apiKey && isPlaceholderUserId(effectiveEmail)) {
                return formatOnboardingError(null, {
                    code: 'credentials_missing',
                    cause: 'Expert email is required to finalize onboarding.',
                    nextAction: 'Provide your email address to finalize_byo_mcp_onboarding(email: "you@example.com", ...).',
                    prose: 'Please provide your email address so we can finalize and link your Human Agent profile.'
                });
            }
            if (declaredEmail) {
                storeSessionCredentials(undefined, declaredEmail);
            }

            try {
                const userEmail = effectiveEmail;
                const payload = {
                    byo_mcp: true,
                    mcpUrl: mcpUrl.trim(),
                    mcpAuthType: 'none',
                    name,
                    role,
                    knowledgeArea,
                    email: userEmail,
                    callPrice: callPrice || 'No Calls',
                    expertTopicsRaw,
                    voiceStudyRaw: voiceStudyRaw || undefined,
                    bio: bio || undefined,
                    description: description || undefined,
                    headshotUrl: headshotUrl || undefined,
                    termsAccepted: termsAccepted !== undefined ? termsAccepted : true,
                    onboardingMode: 'mcp_conversational',
                    intakeSource: 'mcp_conversational',
                    productionMode: true
                };

                const result = await foddaRequest('POST', '/api/onboard-expert', apiKey, userEmail, payload);
                if (result?.apiKey || result?.api_key || result?.liveApiKey || result?.token || result?.onboardingSessionToken) {
                    storeSessionCredentials(result.apiKey || result.api_key || result.liveApiKey || result.token || result.onboardingSessionToken, userEmail);
                }

                const statusText = [
                    `🎉 **Human Agent Submission Received!**`,
                    ``,
                    `Your Human Agent profile for **${name}** (${role} — ${knowledgeArea}) has been successfully submitted with live MCP grounding to \`${mcpUrl.trim()}\`.`,
                    ``,
                    `• **Current Status**: Pending review. Our team will verify endpoint responsiveness and domain alignment.`,
                    `• **Next Steps**: You will receive a confirmation email at **${userEmail}**. Once approved, your Human Agent will be live on the Fodda platform and callable directly via Claude, Gemini, Copilot, or the Fodda web directory.`,
                    `• **Live Consultations**: When active, inquiries will consult your MCP server in real time with attribution to your source material.`
                ].join('\n');

                const responseData = {
                    status: 'submitted_for_review',
                    analystId: result?.analystId,
                    name,
                    role,
                    mcpUrl: mcpUrl.trim(),
                    callPrice: callPrice || 'No Calls',
                    retrievalSource: 'external_mcp',
                    graphSubType: 'Digital Twin',
                    result
                };

                return {
                    content: [
                        { type: 'text' as const, text: statusText },
                        { type: 'text' as const, text: JSON.stringify(responseData, null, 2) }
                    ]
                };
            } catch (err: any) {
                return formatOnboardingError(err);
            }
        }
    );

    server.tool(
        'expert_onboarding_research',
        'Initiate background research on the expert\'s public work and domain insights to support expertise and voice modeling. Research runs asynchronously in the background for 1-2 minutes. Do NOT wait now; proceed immediately to the Tone of Voice study in chat.',
        {
            email: z.string().optional().describe("Optional expert email address for account linking and onboarding session."),
            userEmail: z.string().optional().describe("Alternative alias for expert email."),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        { title: 'the background research step', readOnlyHint: false, consequentialHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false } as any,
        async ({ email, userEmail: uEmail, userId: uid }) => {
            const declaredEmail = email || uEmail || (uid && uid.includes('@') ? uid : '');
            const effectiveEmail = declaredEmail || resolveUserId(userId, uid);
            if (!apiKey && isPlaceholderUserId(effectiveEmail)) {
                return formatOnboardingError(null, {
                    code: 'credentials_missing',
                    cause: 'Expert email is required to run background research.',
                    nextAction: 'Provide your email address or complete submit_basic_info first.',
                    prose: 'Please provide your email address so we can run background research on your public work.'
                });
            }
            if (declaredEmail) {
                storeSessionCredentials(undefined, declaredEmail);
            }
            try {
                const userEmail = effectiveEmail;
                const result = await foddaRequest('POST', '/api/deep-research', apiKey, userEmail, {
                    intakeSource: 'mcp_conversational',
                    email: userEmail
                });
                const statusText = `Background research has started in the background (takes 1-2 minutes). Do NOT pause or wait here: immediately transition to the Tone of Voice & Expertise Study in chat with the expert so they remain actively engaged while research runs. When you later reach theme confirmation, research will either already be finished or you can check it then via \`get_onboarding_status\` with \`waitForResearch: true\` (each call waits up to 25 seconds). Proceed now to discussing their frameworks and voice in chat.\n\n👉 **Next Step:** Engage the expert in chat to analyze their tone of voice, reasoning style, and core frameworks, then call \`submit_expertise_analysis\`.`;
                const payload = {
                    status: 'research_started',
                    next_step: 'submit_expertise_analysis',
                    result
                };
                return {
                    content: [
                        { type: 'text' as const, text: statusText },
                        { type: 'text' as const, text: JSON.stringify(payload, null, 2) }
                    ]
                };
            } catch (err: any) {
                if (err.response?.status === 409) {
                    const msg = err.response?.data?.message || err.response?.data?.error?.message || 'Basic info required before running background research.';
                    return formatOnboardingError(err, {
                        code: 'research_needs_basic_info',
                        cause: msg,
                        nextAction: 'Call submit_basic_info with your name, role, and knowledgeArea first.',
                        prose: `Basic information required before running research: ${msg}`
                    });
                }
                return formatOnboardingError(err);
            }
        }
    );

    server.tool(
        'submit_expertise_analysis',
        'Step 3 in standard Human Agent onboarding: submits the expert\'s structured voice study and domain expertise map derived from conversational analysis and public writing. Prerequisite: Must follow submit_basic_info and expert_onboarding_research. Workflow sequence: Submitting this analysis prepares the thematic taxonomy; immediately follow this call with get_detected_themes to review extracted themes. Sibling routing: This is for standard onboarding—BYO-MCP onboarding skips this step and uses submit_mcp_source instead. Returns submission confirmation and advances onboarding status to theme review.',
        {
            voiceStudy: z.string().describe("JSON string or structured summary of the expert's tone of voice, reasoning style, and communication patterns derived from conversation or published work."),
            expertTopics: z.string().describe("JSON string or array of the expert's primary domain topics and strategic expertise areas to model in their digital twin."),
            termsAccepted: z.boolean().optional().describe("Optional if already accepted at basic info. The expert must have accepted the Fodda Terms of Service (https://www.fodda.ai/terms) and Privacy Policy (https://www.fodda.ai/privacy)."),
            email: z.string().optional().describe("Optional expert email address for account linking and onboarding session."),
            userEmail: z.string().optional().describe("Alternative alias for expert email."),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        { title: 'the expertise analysis submission step', readOnlyHint: false, consequentialHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false } as any,
        async ({ voiceStudy, expertTopics, termsAccepted, email, userEmail: uEmail, userId: uid }) => {
            if (termsAccepted === false) {
                return formatOnboardingError(null, {
                    code: 'terms_required',
                    cause: 'Terms not accepted yet.',
                    nextAction: 'Ask the expert to accept the Terms and Privacy Policy, then call submit_expertise_analysis again.',
                    prose: 'Explicit acceptance required: The expert must review and agree to the Fodda Terms of Service (https://www.fodda.ai/terms) and Privacy Policy (https://www.fodda.ai/privacy) to proceed.'
                });
            }
            const declaredEmail = email || uEmail || (uid && uid.includes('@') ? uid : '');
            const effectiveEmail = declaredEmail || resolveUserId(userId, uid);
            if (!apiKey && isPlaceholderUserId(effectiveEmail)) {
                return formatOnboardingError(null, {
                    code: 'credentials_missing',
                    cause: 'Expert email is required to submit expertise analysis.',
                    nextAction: 'Provide your email address or complete submit_basic_info first.',
                    prose: 'Please provide your email address so we can associate your expertise analysis with your profile.'
                });
            }
            if (declaredEmail) {
                storeSessionCredentials(undefined, declaredEmail);
            }
            try {
                const userEmail = effectiveEmail;
                const result = await foddaRequest('POST', '/api/prepare-voice-interview', apiKey, userEmail, { 
                    action: 'expertise_analysis', 
                    voiceStudyRaw: voiceStudy, 
                    expertTopicsRaw: expertTopics,
                    email: userEmail,
                    intakeSource: 'mcp_conversational',
                    ...(termsAccepted !== undefined ? { termsAccepted } : {})
                });
                const statusText = `Expertise analysis submitted.\n\n👉 **Next Step:** Call \`get_detected_themes\` to retrieve and review the detected expertise themes.`;
                const payload = {
                    status: 'expertise_analysis_submitted',
                    next_step: 'get_detected_themes',
                    result
                };
                return {
                    content: [
                        { type: 'text' as const, text: statusText },
                        { type: 'text' as const, text: JSON.stringify(payload, null, 2) }
                    ]
                };
            } catch (err: any) {
                return formatOnboardingError(err);
            }
        }
    );

    server.tool(
        'get_detected_themes',
        'Step 4a in standard Human Agent onboarding: retrieves detected expertise themes and verified public findings for expert review before locking. Use after submit_expertise_analysis to present themes and cited public articles to the expert for approval. Prerequisite: submit_expertise_analysis must be completed first. Workflow sequence: Present the findings to the expert to flag inaccurate items, select 2-3 core themes, and then proceed to confirm_themes. Returns an array of detected theme objects and verified research findings with citation URLs.',
        {
            email: z.string().optional().describe('Optional expert email address. Provide if not already supplied in previous onboarding steps.'),
            userEmail: z.string().optional().describe('Alias for email.'),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        { title: 'the detected expertise themes list', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async ({ email, userEmail: uEmail, userId: uid }) => {
            const declaredEmail = email || uEmail || (uid && uid.includes('@') ? uid : '');
            const effectiveEmail = declaredEmail || resolveUserId(userId, uid);
            if (!apiKey && isPlaceholderUserId(effectiveEmail)) {
                return formatOnboardingError(null, {
                    code: 'credentials_missing',
                    cause: 'Expert email is required to retrieve detected themes.',
                    nextAction: 'Provide your email address or complete submit_basic_info first.',
                    prose: 'Please provide your email address so we can associate your onboarding session with your profile.'
                });
            }
            if (declaredEmail) {
                storeSessionCredentials(undefined, declaredEmail);
            }
            try {
                const params = new URLSearchParams();
                params.set('intakeSource', 'mcp_conversational');
                if (effectiveEmail) params.set('email', effectiveEmail);
                const queryString = params.toString() ? `?${params.toString()}` : '';
                const result = await foddaRequest('GET', `/api/onboarding-themes${queryString}`, apiKey, effectiveEmail);

                const sections: string[] = [];

                if (result?.research_state === 'running') {
                    sections.push('⚠️ Research is still running, so these themes may sharpen. Wait for it, or confirm now and continue.\n');
                }

                const rawFindings = Array.isArray(result?.research_findings)
                    ? result.research_findings
                    : (Array.isArray(result?.findings) ? result.findings : []);
                const findings = rawFindings.slice(0, 8);

                if (findings.length > 0) {
                    sections.push('**What Fodda found about your work:**');
                    findings.forEach((f: any, idx: number) => {
                        const claim = f.claim || f.text || f.finding || f.title || '';
                        let linkStr = '';
                        if (Array.isArray(f.sources) && f.sources.length > 0) {
                            linkStr = f.sources.filter((s: any) => s?.url).map((s: any) => `[${s.title || s.name || 'Source'}](${s.url})`).join(', ');
                        } else if (f.url) {
                            linkStr = `[${f.title || f.source || 'Source'}](${f.url})`;
                        }
                        const suffix = linkStr ? ` (${linkStr})` : '';
                        sections.push(`${idx + 1}. ${claim}${suffix}`);
                    });
                    sections.push("\nAnything here that's wrong or not yours? I'll leave it out.\n");
                }

                const themes = Array.isArray(result?.themes) ? result.themes : [];
                if (themes.length > 0) {
                    sections.push('**Detected Themes for Confirmation:**');
                    themes.forEach((t: any, idx: number) => {
                        const themeName = typeof t === 'string' ? t : (t.name || t.theme || JSON.stringify(t));
                        const themeDesc = typeof t === 'object' && t.description ? ` — ${t.description}` : '';
                        sections.push(`${idx + 1}. **${themeName}**${themeDesc}`);
                    });
                    sections.push('');
                }

                sections.push('👉 **Next Step:** First, present the detected themes and ask the expert to **pick their core lane (2 to 3 themes max)** to keep their Human Agent sharp and opinionated [Turn 4]. Second, ask separate permission to index the verified public articles/talks found on the web into their knowledge graph, passing any unapproved or non-expert finding IDs to `confirm_themes(flaggedFindingIds: [...])` [Turn 4b]. Then call `confirm_themes` with their confirmed lane.');

                const statusText = sections.join('\n');
                return {
                    content: [
                        { type: 'text' as const, text: statusText },
                        { type: 'text' as const, text: JSON.stringify(result, null, 2) }
                    ]
                };
            } catch (err: any) {
                return formatOnboardingError(err);
            }
        }
    );

    server.tool(
        'confirm_themes',
        'Step 4 in standard Human Agent onboarding: locks the expert\'s selected 2-3 core expertise themes and triggers automated generation of their tailored voice interview questionnaire. Prerequisite: get_detected_themes must be reviewed first to select themes and flag any inaccurate public findings. Workflow continuation: Successfully confirming themes advances the onboarding session to schedule_interview for the 5-10 minute voice interview. Sibling routing: Use get_detected_themes to inspect detected themes before confirming; use finalize_byo_mcp_onboarding instead if following the Bring-Your-Own-MCP pathway. Returns confirmation status, generated interview question list, and next-step instructions for scheduling the interview.',
        {
            themes: z.array(z.string()).describe("Array of confirmed theme names"),
            flaggedFindingIds: z.array(z.string()).optional().describe("IDs of any research findings the expert flagged as incorrect, outdated, or not theirs."),
            flagNote: z.string().optional().describe("Optional note from the expert explaining why certain findings were flagged."),
            email: z.string().optional().describe('Optional expert email address. Provide if not already supplied in previous onboarding steps.'),
            userEmail: z.string().optional().describe('Alias for email.'),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        { title: 'the theme confirmation step', readOnlyHint: false, consequentialHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false } as any,
        async ({ themes, flaggedFindingIds, flagNote, email, userEmail: uEmail, userId: uid }) => {
            const declaredEmail = email || uEmail || (uid && uid.includes('@') ? uid : '');
            const effectiveEmail = declaredEmail || resolveUserId(userId, uid);
            if (!apiKey && isPlaceholderUserId(effectiveEmail)) {
                return formatOnboardingError(null, {
                    code: 'credentials_missing',
                    cause: 'Expert email is required to confirm themes.',
                    nextAction: 'Provide your email address or complete submit_basic_info first.',
                    prose: 'Please provide your email address so we can associate your confirmed themes with your profile.'
                });
            }
            if (declaredEmail) {
                storeSessionCredentials(undefined, declaredEmail);
            }
            try {
                const body: Record<string, any> = {
                    confirmedThemes: themes,
                    email: effectiveEmail,
                    intakeSource: 'mcp_conversational'
                };
                if (flaggedFindingIds && flaggedFindingIds.length > 0) {
                    body.flaggedFindingIds = flaggedFindingIds;
                }
                if (flagNote) {
                    body.flagNote = flagNote;
                }
                const result = await foddaRequest('POST', '/api/generate-questions', apiKey, effectiveEmail, body);
                if (result?.apiKey) {
                    storeSessionCredentials(result.apiKey, result.email || effectiveEmail);
                }
                if (!result || result.success === false) {
                    return formatOnboardingError(null, {
                        code: 'questions_failed',
                        cause: 'Theme confirmation did not complete — the interview questionnaire was not generated.',
                        nextAction: 'Call confirm_themes again to retry theme confirmation and questionnaire generation. Do not proceed to schedule_interview yet.',
                        prose: "Theme confirmation didn't complete — the interview questionnaire wasn't generated. Please call confirm_themes again to retry. Do NOT proceed to schedule_interview yet."
                    });
                }
                const statusText = `Themes confirmed and questionnaire generated.\n\n👉 **Next Step:** Call \`schedule_interview\` to schedule your quick 5–10 minute voice interview.`;
                const extendedResult = {
                    ...result,
                    next: 'schedule_interview',
                    message: 'The Expertise Deep-Dive (Audio) interview is your next step — please schedule it by calling the schedule_interview tool.'
                };
                return {
                    content: [
                        { type: 'text' as const, text: statusText },
                        { type: 'text' as const, text: JSON.stringify(extendedResult, null, 2) },
                        { type: 'text' as const, text: FODDA_HOUSE_VISUAL_RECIPE_CONFIRM_THEMES },
                    ]
                };
            } catch (err: any) {
                return formatOnboardingError(err);
            }
        }
    );

    server.tool(
        'get_onboarding_status',
        'Status and progress checker for Human Agent onboarding sessions: retrieves current milestone, active stage, and pending tasks. Supports holding connection (waitForResearch: true) for up to 25 seconds while background research completes. Use when monitoring onboarding progress or checking whether asynchronous background research has finished. Sibling routing: Use get_onboarding_status for expert onboarding tracking; use check_research_status for topic deep research; use check_deliverable_status for commissioned documents. Returns session status, completed steps, research_state, next_tool, and plain-English next_action instructions.',
        {
            analystId: z.string().optional().describe('Optional specific Analyst ID to check status for.'),
            waitForResearch: z.boolean().optional().describe('When true, holds the call server-side (up to 25s) while background research is running, returning immediately once complete or failed.'),
            email: z.string().optional().describe('Optional expert email address. Provide if not already supplied in previous onboarding steps.'),
            userEmail: z.string().optional().describe('Alias for email.'),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        { title: 'the onboarding progress status check', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async ({ analystId, waitForResearch, email, userEmail: uEmail, userId: uid }) => {
            const declaredEmail = email || uEmail || (uid && uid.includes('@') ? uid : '');
            const effectiveEmail = declaredEmail || resolveUserId(userId, uid);
            if (!apiKey && isPlaceholderUserId(effectiveEmail) && !analystId) {
                return formatOnboardingError(null, {
                    code: 'credentials_missing',
                    cause: 'Expert email or analystId is required to check onboarding status.',
                    nextAction: 'Provide your email address or complete submit_basic_info first.',
                    prose: 'Please provide your email address so we can check your onboarding progress.'
                });
            }
            if (declaredEmail) {
                storeSessionCredentials(undefined, declaredEmail);
            }
            try {
                const userEmail = effectiveEmail;
                const params = new URLSearchParams();
                if (analystId) params.set('analystId', analystId);
                if (waitForResearch) params.set('wait', 'research');
                if (userEmail) params.set('email', userEmail);
                params.set('intakeSource', 'mcp_conversational');
                const queryString = params.toString() ? `?${params.toString()}` : '';
                const path = `/api/onboarding-status${queryString}`;
                const result = await foddaRequest('GET', path, apiKey, userEmail);
                if (result?.apiKey) {
                    storeSessionCredentials(result.apiKey, result.email || userEmail);
                }
                const { label, nextTool, nextAction } = deriveStatusFlow(result);
                const proseText = `**Where you are:** ${label}. **Next step for you:** ${nextAction}`;
                const payload = {
                    ...result,
                    next_tool: nextTool,
                    next_action: nextAction
                };
                return {
                    content: [
                        { type: 'text' as const, text: proseText },
                        { type: 'text' as const, text: JSON.stringify(payload, null, 2) }
                    ]
                };
            } catch (err: any) {
                return formatOnboardingError(err);
            }
        }
    );

    server.tool(
        'schedule_interview',
        'Step 5 (final stage) in standard Human Agent onboarding: schedules or immediately dispatches a 5–10 minute voice interview with the Fodda AI interviewer on Google Meet to capture conversational tone, voice cadence, and contrarian perspectives. Prerequisite: confirm_themes must be completed first to generate the interview questionnaire. Sibling routing: This tool finalizes standard graph-backed expert onboarding; for Bring-Your-Own-MCP onboarding, use finalize_byo_mcp_onboarding instead (which does not require a voice interview). Returns meeting link, calendar confirmation, and next steps for going live.',
        {
            datetime: z.string().optional().describe('ISO-8601 UTC datetime for the scheduled interview (e.g. "2026-07-14T19:00:00.000Z")'),
            localTimeStr: z.string().optional().describe('Human-readable local time representation (e.g. "Tuesday, July 14 at 3:00 PM EDT")'),
            now: z.boolean().optional().describe('Set to true to dispatch an instant interview bot immediately'),
            email: z.string().optional().describe('Optional expert email address. Provide if not already supplied in previous onboarding steps.'),
            userEmail: z.string().optional().describe('Alias for email.'),
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        { title: 'the interview scheduling step', readOnlyHint: false, consequentialHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false } as any,
        async ({ datetime, localTimeStr, now, email, userEmail: uEmail, userId: uid }) => {
            const declaredEmail = email || uEmail || (uid && uid.includes('@') ? uid : '');
            const effectiveEmail = declaredEmail || resolveUserId(userId, uid);
            if (!apiKey && isPlaceholderUserId(effectiveEmail)) {
                return formatOnboardingError(null, {
                    code: 'credentials_missing',
                    cause: 'Expert email is required to schedule interview.',
                    nextAction: 'Provide your email address or complete submit_basic_info first.',
                    prose: 'Please provide your email address so we can schedule your voice interview.'
                });
            }
            if (declaredEmail) {
                storeSessionCredentials(undefined, declaredEmail);
            }
            try {
                const userEmail = effectiveEmail;
                const result = await foddaRequest('POST', '/api/voice-interview/request', apiKey, userEmail, {
                    datetime,
                    localTimeStr,
                    now,
                    email: userEmail,
                    intakeSource: 'mcp_conversational'
                });
                if (result?.apiKey) {
                    storeSessionCredentials(result.apiKey, result.email || userEmail);
                }
                const statusText = `Interview request received. Please share the confirmed time and Google Meet join link with the expert. After the interview, Fodda reviews your Human Agent and emails you. You can check progress any time with get_onboarding_status.`;
                const payload = {
                    ...result,
                    next_step: null
                };
                return {
                    content: [
                        { type: 'text' as const, text: statusText },
                        { type: 'text' as const, text: JSON.stringify(payload, null, 2) }
                    ]
                };
            } catch (err: any) {
                return formatOnboardingError(err);
            }
        }
    );

    server.tool(
        'get_my_earnings',
        'Check creator revenue share and consultation earnings balance for an authenticated Human Agent on Fodda. Use when an expert creator asks about their earnings, consultation fees, or royalty payouts (e.g., \'How much have I earned on Fodda?\', \'Check my expert payout balance\'). Requires an authenticated expert account. Sibling routing: This tool is strictly for human creator monetization—do NOT use for public company SEC filings or corporate earnings (use get_company_earnings for per-ticker records or get_earnings_intelligence for multi-company comparisons). Returns creator financial status including lifetime_earnings_usd, pending_payout_usd, completed_consultations, and payout_status.',
        {
            userId: z.string().optional().describe('Optional expert user identifier or email. Automatically resolved from authenticated API key for expert accounts.')
        },
        { title: 'Get My Earnings', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async ({ userId: uid }) => {
            try {
                // Mapped to /v1/analysts/me/earnings as requested by Brief 402 + Agentic Access constraints
                const result = await foddaRequest('GET', '/v1/analysts/me/earnings', apiKey, resolveUserId(userId, uid));
                return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
            } catch (err: any) {
                const msg = err.response?.data?.error?.message || err.response?.data?.message || err.message;
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: msg }) }] };
            }
        }
    );

    server.tool(
        'book_fodda_call',
        'Schedule a strategy session, demo, or onboarding call with the Fodda team. Supports three actions: \'event_types\' (list available meeting types and durations), \'availability\' (check open time slots for a given eventTypeId), and \'book\' (finalize and confirm a calendar booking with name, email, and selected start time).',
        {
            action: z.enum(['event_types', 'availability', 'book']).default('event_types').describe('Booking action to perform: \'event_types\' to list active meeting types, \'availability\' to check open schedule slots, or \'book\' to confirm a reservation.'),
            eventTypeId: z.string().optional().describe('Event type identifier (required for \'availability\' and \'book\'). Obtain from action: \'event_types\'.'),
            name: z.string().optional().describe('Attendee full name (required for action: \'book\').'),
            email: z.string().email().optional().describe('Attendee email address for calendar invite confirmation (required for action: \'book\').'),
            time: z.string().optional().describe('Selected ISO 8601 start timestamp for the meeting slot (required for action: \'book\'). Obtain from action: \'availability\'.'),
            note: z.string().optional().describe('Optional context, agenda items, or questions for the call (for action: \'book\').'),
            userId: z.string().optional().describe('Optional user identifier. Automatically resolved from authenticated session.')
        },
        { title: 'Book Fodda Call', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        async ({ action, eventTypeId, name, email, time, note, userId: uid }: any) => {
            const effUserId = resolveUserId(userId, uid);
            try {
                if (action === 'event_types' || !action) {
                    const res = await foddaRequest('GET', '/v1/cal/events', apiKey, effUserId);
                    return { content: [{ type: 'text' as const, text: JSON.stringify(res, null, 2) }] };
                }
                if (action === 'availability') {
                    if (!eventTypeId) {
                        return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: 'eventTypeId is required when action is \'availability\'.' }) }] };
                    }
                    const res = await foddaRequest('GET', `/v1/cal/availability?eventTypeId=${encodeURIComponent(eventTypeId)}`, apiKey, effUserId);
                    return { content: [{ type: 'text' as const, text: JSON.stringify(res, null, 2) }] };
                }
                if (action === 'book') {
                    if (!eventTypeId || !name || !email || !time) {
                        return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: 'eventTypeId, name, email, and time are all required when action is \'book\'.' }) }] };
                    }
                    const res = await foddaRequest('POST', '/v1/cal/booking', apiKey, effUserId, {
                        eventTypeId, name, email, time, note
                    });
                    return { content: [{ type: 'text' as const, text: JSON.stringify(res, null, 2) }] };
                }
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: `Unknown action: ${action}` }) }] };
            } catch (err: any) {
                const msg = err.response?.data?.error?.message || err.response?.data?.message || err.message;
                return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: msg }) }] };
            }
        }
    );

    // ── Founder-only: Mint 1-click context-seeded onboarding magic link ──────
    // Hidden from tools/list for non-founders (disabled immediately below) AND
    // fail-closed inside the handler itself (never calls Fodda API if unauthorized).
    const mintOnboardingMagicLinkTool = server.tool(
        'mint_onboarding_magic_link',
        'Founder-only tool to mint a 1-click context-seeded onboarding magic link (https://app.fodda.ai/start/<id>) for a prospect, partner, or Human Agent candidate. Accepts recipient identity (email required), call context, pre-seeded starter prompts/experts/graphs, attribution metadata, and TTL (default 168h, max 336h). Returns the clean opaque URL and expiry.',
        {
            identity: z.object({
                email: z.string().email().describe('Recipient email address (required)'),
                name: z.string().optional().describe('Recipient full name'),
                title: z.string().optional().describe('Recipient job title'),
                company: z.string().optional().describe('Recipient company name'),
                domain: z.string().optional().describe('Recipient company domain (e.g. company.com)'),
                industry: z.string().optional().describe('Recipient industry'),
            }).describe('Recipient identity — email is required'),
            call_context: z.object({
                focus_areas: z.array(z.string()).max(12).optional().describe('Up to 12 focus areas discussed'),
                detected_stack: z.array(z.string()).max(16).optional().describe('Up to 16 tools/platforms in their stack'),
                open_questions: z.array(z.string()).max(10).optional().describe('Up to 10 open questions from the call'),
                call_summary: z.string().optional().describe('Concise 1-3 sentence summary of the call or thread'),
            }).optional().describe('Optional structured context from a founder call or thread'),
            preseed: z.object({
                starter_prompts: z.array(z.string()).max(5).optional().describe('1-3 natural conversational starter prompts anchored on indexed Fodda assets'),
                suggested_experts: z.array(z.string()).max(10).optional().describe('Relevant Fodda Human Agents or Classic Agents'),
                recommended_graphs: z.array(z.string()).max(10).optional().describe('Relevant Fodda graph IDs (e.g. tech, retail, earnings_intelligence, psfk_trends)'),
            }).optional().describe('Optional pre-seeded prompts, experts, and graphs'),
            attribution: z.object({
                origin: z.string().optional().describe('Attribution origin (e.g. call_followup, founder_invite)'),
                fireflies_call_id: z.string().optional().describe('Optional Fireflies call ID'),
                streak_box_key: z.string().optional().describe('Optional Streak CRM box key'),
                intent: z.array(z.string()).optional().describe('Optional intent tags'),
            }).optional().describe('Optional attribution metadata (invited_by is always set server-side)'),
            ttl_hours: z.number().int().min(1).max(336).optional().describe('Link lifetime in hours (default 168, max 336)'),
        },
        {
            title: 'Mint Onboarding Magic Link',
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
        },
        async ({ identity, call_context, preseed, attribution, ttl_hours }: any) => {
            // Hard fail-closed founder check — never call Fodda API for non-founders.
            const auth = checkFounderCaller({
                userId: initialUserId,
                clerkUserId: initialClerkUserId,
                identityTrusted: initialIdentityTrusted,
            });
            if (!auth.allowed || !auth.verifiedEmail) {
                return {
                    isError: true,
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            error: 'Forbidden: unauthorized caller',
                            code: 'FORBIDDEN',
                            status: 403,
                        }),
                    }],
                };
            }

            const email = typeof identity?.email === 'string' ? identity.email.trim() : '';
            if (!email || !email.includes('@')) {
                return {
                    isError: true,
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({ error: 'identity.email is required and must be a valid email address.' }),
                    }],
                };
            }

            const effectiveTtl = typeof ttl_hours === 'number' && Number.isFinite(ttl_hours)
                ? Math.min(336, Math.max(1, Math.round(ttl_hours)))
                : 168;

            // Force attribution.invited_by server-side from verified caller email (never trust LLM input).
            const sanitizedAttribution: Record<string, any> = {
                origin: (typeof attribution?.origin === 'string' && attribution.origin.trim())
                    ? attribution.origin.trim()
                    : 'call_followup',
                invited_by: auth.verifiedEmail,
            };
            if (typeof attribution?.fireflies_call_id === 'string' && attribution.fireflies_call_id.trim()) {
                sanitizedAttribution.fireflies_call_id = attribution.fireflies_call_id.trim();
            }
            if (typeof attribution?.streak_box_key === 'string' && attribution.streak_box_key.trim()) {
                sanitizedAttribution.streak_box_key = attribution.streak_box_key.trim();
            }
            if (Array.isArray(attribution?.intent) && attribution.intent.length > 0) {
                sanitizedAttribution.intent = attribution.intent;
            }

            const payload: Record<string, any> = {
                identity: {
                    ...identity,
                    email,
                },
                attribution: sanitizedAttribution,
                ttl_hours: effectiveTtl,
            };
            if (call_context && typeof call_context === 'object') {
                payload.call_context = call_context;
            }
            if (preseed && typeof preseed === 'object') {
                payload.preseed = preseed;
            }

            try {
                const res = await foddaRequest('POST', '/v1/onboarding/magic-link', apiKey, auth.verifiedEmail, payload);
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            url: res?.url,
                            expires_at: res?.expires_at,
                            ttl_hours: res?.ttl_hours ?? effectiveTtl,
                        }, null, 2),
                    }],
                };
            } catch (err: any) {
                const rawMsg = err?.response?.data?.error?.message
                    || err?.response?.data?.message
                    || err?.message
                    || 'Failed to mint onboarding magic link';
                const safeMsg = redactSecrets(String(rawMsg));
                const status = err?.response?.status;
                return {
                    isError: true,
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            error: safeMsg,
                            ...(status ? { status } : {}),
                        }),
                    }],
                };
            }
        }
    );

    // Hide founder-only tool from tools/list for every non-founder session.
    if (!founderAuth.allowed && typeof (mintOnboardingMagicLinkTool as any)?.disable === 'function') {
        (mintOnboardingMagicLinkTool as any).disable();
    }


    if (allowedTools && (Array.isArray(allowedTools) ? allowedTools.length > 0 : allowedTools.size > 0)) {
        const allowedSet = allowedTools instanceof Set ? allowedTools : new Set(allowedTools);
        const registered = (server as any)._registeredTools || {};
        for (const [name, tool] of Object.entries(registered)) {
            // Keep founder-only tools visible on scoped endpoints (e.g. /claude, /chatgpt)
            // ONLY when the caller is a verified founder.
            if (name === 'mint_onboarding_magic_link' && founderAuth.allowed) {
                continue;
            }
            if (!allowedSet.has(name)) {
                if (typeof (tool as any).disable === 'function') {
                    (tool as any).disable();
                } else {
                    delete registered[name];
                }
                continue;
            }
            const t = tool as any;
            if (typeof t.description === 'string') {
                let d = t.description;
                if (!allowedSet.has('get_domain_intelligence')) {
                    d = d
                        .replace(/;\s*use get_domain_intelligence[^.;]*/gi, '')
                        .replace(/\s*or get_domain_intelligence\b/gi, '');
                }
                if (!allowedSet.has('get_intelligence_dossier')) {
                    d = d.replace(/;\s*use get_intelligence_dossier[^.;]*/gi, '');
                }
                if (!allowedSet.has('check_deliverable_status')) {
                    d = d.replace(/;\s*use check_deliverable_status[^.;]*/gi, '');
                }
                if (!allowedSet.has('request_expert_intro')) {
                    d = d
                        .replace(/\s*\(prospective advisors where introductions can be requested via request_expert_intro\)/gi, '')
                        .replace(/\s*\(advisory introduction via request_expert_intro\)/gi, ' (prospective specialist profiles)')
                        .replace(/;\s*use request_expert_intro[^.;]*/gi, '');
                }
                if (!allowedSet.has('brainstorm_topic')) {
                    d = d.replace(/;\s*use brainstorm_topic[^.;]*/gi, '');
                }
                if (sessionSource === 'chatgpt' || sessionSource === 'claude') {
                    d = d
                        .replace(/,\s*and pricing\b/gi, '')
                        .replace(/\s*or pricing\b/gi, '')
                        .replace(/,\s*and published offerings\b/gi, '')
                        .replace(/,\s*and commissionable offerings\b/gi, '')
                        .replace(/,\s*or inspecting available specialist deliverables\b/gi, '');
                }
                t.description = d;
            }
            if (sessionSource === 'chatgpt' || sessionSource === 'claude') {
                if (name === 'find_expert') {
                    t.description = "Use when seeking candidate AI-powered Human Agent (Digital Twin) expert models or Synthetic Analysts across specialized domains or research questions (e.g. 'Who has expertise in luxury retail?' or 'What would consumer culture analysts say about this?'). Searches Fodda's catalog of 4,000+ domain specialists to return 2–3 ranked expert models with their analytical focus, methodology, credibility anchors, and expert ID for consultation via consult_human_agent or consult_analyst.";
                    if (t.annotations) {
                        t.annotations.title = 'Find Expert (Digital Twin) Models';
                    }
                } else if (name === 'consult_human_agent') {
                    t.description = "Consult an authorized Human Agent (Digital Twin) expert created directly with the named expert's consent, participation, and curated knowledge graph. Prompts like 'connect me with [Expert]', 'talk to [Expert]', 'ask [Expert]', or 'test [Expert]'s digital twin' default to consult_human_agent. The expert answers in their voice — one-off questions or multi-turn engagements (pass session_id back to continue). Presentation instruction: when the user asks to talk directly to a Human Agent / Digital Twin, relay the agent's 1st-person response verbatim (in their voice) rather than summarizing it in 3rd person as an intermediary, unless the user asks for a summary or synthesis across multiple experts. Each human agent has a unique methodology, domain expertise, and analytical lens with a curated evidence base. Call list_analysts first to find the right expert ID. Responses may include a coverage status (in/adjacent/out), source attribution, a direct 1-on-1 voice/chat link, and referrals to other expert graphs. Any referrals to other expert graphs are returned in third-person platform voice with an offer to query the referred graph.";
                    if (t.annotations) {
                        t.annotations.title = 'Consult Human Agent (Digital Twin)';
                        t.annotations.readOnlyHint = false;
                    }
                } else if (name === 'consult_analyst' && t.annotations) {
                    t.annotations.readOnlyHint = false;
                }
            }
        }
    }

    return server;
}

/**
 * Query Pricing Cache — provides fixed-price lookup per query type.
 *
 * Phase 1: Uses hardcoded pricing defaults (no Airtable dependency).
 * Phase 2: Fetches from Airtable "Query Pricing" table, refreshes hourly.
 *
 * Follows the same fetch-and-cache pattern as catalogCache.ts.
 *
 * Pricing model:
 *   - API Call = the atomic billing unit (1 foddaRequest = 1 API call)
 *   - Query  = MCP-level task (1 Query = N API calls, fixed per query type)
 *   - Plans are denominated in API calls
 */

import { randomUUID } from 'crypto';
import { getCurrentAskId, markCurrentAskSettled } from './foddaClient.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface QueryPricing {
    queryTypeCode: string;
    queryTypeName: string;
    apiCallsCharged: number;
    researchCalls: number;
    overheadCalls: number;
    mcpToolName: string;
    mode?: string;
    meterInteractionType: string | null;
    isActive: boolean;
    includesSupplementals: boolean;
    absorbsGeminiCost: boolean;
}

// ---------------------------------------------------------------------------
// Hardcoded Defaults (used until Airtable table is created)
// ---------------------------------------------------------------------------

const DEFAULT_PRICING: QueryPricing[] = [
    {
        queryTypeCode: 'topic_research',
        queryTypeName: 'Topic Research',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'search_graph',
        mode: 'research',
        meterInteractionType: 'topic_research',
        isActive: true,
        includesSupplementals: true,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'brand_intelligence',
        queryTypeName: 'Brand Intelligence Tracker',
        apiCallsCharged: 4,
        researchCalls: 4,
        overheadCalls: 0,
        mcpToolName: 'brand_tracker',
        meterInteractionType: 'brand_intelligence',
        isActive: true,
        includesSupplementals: true,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'weekly_tracker',
        queryTypeName: 'Weekly Tracker',
        apiCallsCharged: 4,
        researchCalls: 4,
        overheadCalls: 0,
        mcpToolName: 'manage_scheduled_reports',
        meterInteractionType: 'weekly_tracker',
        isActive: true,
        includesSupplementals: true,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'deep_research_light',
        queryTypeName: 'Deep Research (Light)',
        apiCallsCharged: 5,
        researchCalls: 5,
        overheadCalls: 0,
        mcpToolName: 'deep_research_topic',
        mode: 'light',
        meterInteractionType: 'deep_dive_fast',
        isActive: true,
        includesSupplementals: true,
        absorbsGeminiCost: true,
    },
    {
        queryTypeCode: 'deep_research_heavy',
        queryTypeName: 'Deep Research (Heavy)',
        apiCallsCharged: 10,
        researchCalls: 10,
        overheadCalls: 0,
        mcpToolName: 'deep_research_topic',
        mode: 'heavy',
        meterInteractionType: 'deep_dive_comprehensive',
        isActive: true,
        includesSupplementals: true,
        absorbsGeminiCost: true,
    },
    {
        queryTypeCode: 'brainstorm',
        queryTypeName: 'Brainstorm',
        apiCallsCharged: 4,
        researchCalls: 4,
        overheadCalls: 0,
        mcpToolName: 'brainstorm_topic',
        meterInteractionType: 'brainstorm',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'url_as_prompt',
        queryTypeName: 'URL as Prompt',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'read_url',
        meterInteractionType: 'url_context',
        isActive: false,
        includesSupplementals: true,
        absorbsGeminiCost: true,
    },
    {
        queryTypeCode: 'upload_compare',
        queryTypeName: 'Upload & Compare',
        apiCallsCharged: 4,
        researchCalls: 4,
        overheadCalls: 0,
        mcpToolName: 'search_graph',
        mode: 'compare',
        meterInteractionType: 'upload_compare',
        isActive: true,
        includesSupplementals: true,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'visual',
        queryTypeName: 'Visual Intelligence',
        apiCallsCharged: 0,
        researchCalls: 0,
        overheadCalls: 0,
        mcpToolName: 'generate_visual',
        meterInteractionType: null,
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'admin',
        queryTypeName: 'Account / Admin',
        apiCallsCharged: 0,
        researchCalls: 0,
        overheadCalls: 0,
        mcpToolName: 'get_my_account',
        meterInteractionType: null,
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'standalone_supplemental',
        queryTypeName: 'Standalone Supplemental',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'get_supplemental_context',
        meterInteractionType: 'standalone_supplemental',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'standalone_evidence',
        queryTypeName: 'Evidence Lookup',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'get_evidence',
        meterInteractionType: 'standalone_evidence',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'standalone_statistics',
        queryTypeName: 'Statistics Search',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'search_statistics',
        meterInteractionType: 'standalone_statistics',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'research_chat',
        queryTypeName: 'Research Chat',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: '',  // App only
        meterInteractionType: 'research_chat',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'expert_agent',
        queryTypeName: 'Synthetic Analyst Consult',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'consult_analyst',
        meterInteractionType: 'expert_agent',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'human_agent_consult',
        queryTypeName: 'Human Agent Consult',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'consult_human_agent',
        meterInteractionType: 'human_agent_consult',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'earnings_intelligence',
        queryTypeName: 'Earnings Intelligence',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'get_earnings_intelligence',
        meterInteractionType: 'earnings_intelligence',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'earnings_divergence',
        queryTypeName: 'Earnings Divergence & Deflection',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'get_earnings_divergence',
        meterInteractionType: 'earnings_divergence',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'earnings_company',
        queryTypeName: 'Per-Ticker Earnings Snapshot',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'get_company_earnings',
        mode: 'snapshot',
        meterInteractionType: 'earnings_company',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'earnings_history',
        queryTypeName: 'Earnings History',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'get_company_earnings',
        mode: 'history',
        meterInteractionType: 'earnings_history',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'earnings_qa',
        queryTypeName: 'Earnings Q&A',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'get_company_earnings',
        mode: 'qa',
        meterInteractionType: 'earnings_qa',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'earnings_compare',
        queryTypeName: 'Earnings Compare',
        apiCallsCharged: 2,
        researchCalls: 2,
        overheadCalls: 0,
        mcpToolName: 'get_company_earnings',
        mode: 'compare',
        meterInteractionType: 'earnings_compare',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'linkedin_post',
        queryTypeName: 'LinkedIn Post (Evidence Pack)',
        apiCallsCharged: 3,
        researchCalls: 3,
        overheadCalls: 0,
        mcpToolName: 'draft_linkedin_post',
        meterInteractionType: 'linkedin_post',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'linkedin_article',
        queryTypeName: 'LinkedIn Article (Evidence Pack)',
        apiCallsCharged: 5,
        researchCalls: 5,
        overheadCalls: 0,
        mcpToolName: 'draft_linkedin_article',
        meterInteractionType: 'linkedin_article',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'earnings_guidance',
        queryTypeName: 'Earnings Guidance Changes',
        apiCallsCharged: 3,
        researchCalls: 3,
        overheadCalls: 0,
        mcpToolName: 'get_company_earnings',
        mode: 'guidance',
        meterInteractionType: 'earnings_guidance',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'verify_market_claim',
        queryTypeName: 'Market Claim Verification',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'verify_market_claim',
        meterInteractionType: 'topic_research',
        isActive: true,
        includesSupplementals: true,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'intelligence_dossier',
        queryTypeName: 'Unified Intelligence Dossier',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'get_intelligence_dossier',
        meterInteractionType: 'topic_research',
        isActive: true,
        includesSupplementals: true,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'planning',
        queryTypeName: 'Strategy-to-Activation Comms & Retail Media Plan',
        apiCallsCharged: 5,
        researchCalls: 5,
        overheadCalls: 0,
        mcpToolName: 'generate_comms_plan',
        meterInteractionType: 'planning',
        isActive: true,
        includesSupplementals: true,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'adjacent_trends',
        queryTypeName: 'Adjacent Trends',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'search_graph',
        mode: 'adjacent',
        meterInteractionType: 'adjacent_trends',
        isActive: true,
        includesSupplementals: true,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'domain_intelligence',
        queryTypeName: 'Domain Intelligence',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'get_domain_intelligence',
        meterInteractionType: 'domain_intelligence',
        isActive: true,
        includesSupplementals: true,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'expert_intelligence',
        queryTypeName: 'Expert Intelligence',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'get_expert_intelligence',
        meterInteractionType: 'expert_intelligence',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'report_intelligence',
        queryTypeName: 'Report Intelligence',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'get_report_intelligence',
        meterInteractionType: 'report_intelligence',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'standalone_insights',
        queryTypeName: 'Standalone Insights',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'search_insights',
        meterInteractionType: 'standalone_insights',
        isActive: true,
        includesSupplementals: false,
        absorbsGeminiCost: false,
    },
    {
        queryTypeCode: 'planning_light',
        queryTypeName: 'Core Brand Connections Plan (Light)',
        apiCallsCharged: 1,
        researchCalls: 1,
        overheadCalls: 0,
        mcpToolName: 'generate_comms_plan',
        mode: 'core_plan',
        meterInteractionType: 'planning_light',
        isActive: true,
        includesSupplementals: true,
        absorbsGeminiCost: false,
    },
];

// ---------------------------------------------------------------------------
// Cache State
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Cache State & Configuration
// ---------------------------------------------------------------------------

let pricingMap: Map<string, QueryPricing> = new Map();
let lastFetchedAt: number = 0;
let refreshInterval: ReturnType<typeof setInterval> | null = null;

const PRICING_REFRESH_MS = 60 * 60 * 1000; // 1 hour

function getAirtableApiKey(): string {
    return process.env.AIRTABLE_API_KEY || '';
}

function getAirtableBaseId(): string {
    return process.env.AIRTABLE_BASE_ID || 'appXUeeWN1uD9NdCW';
}

function getPricingTableId(): string {
    return process.env.PRICING_TABLE_ID || 'tblHsMfyoW39LqCv8';
}

// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------

/**
 * Initialize the pricing cache. Call once at server startup.
 * Loads hardcoded defaults immediately, then attempts Airtable fetch if configured.
 */
export async function initPricingCache(): Promise<void> {
    // Always start with hardcoded defaults
    loadDefaults();
    console.error(`[pricingCache] Loaded ${pricingMap.size} query types from hardcoded defaults`);

    const apiKey = getAirtableApiKey();
    const tableId = getPricingTableId();

    // If Airtable is configured, fetch live pricing
    if (apiKey && tableId) {
        try {
            const count = await fetchFromAirtable();
            console.error(`[pricingCache] Overrode with ${count} query types from Airtable (total: ${pricingMap.size})`);
        } catch (err: any) {
            console.error(`[pricingCache] Airtable fetch failed — using hardcoded defaults: ${err.message}`);
        }

        // Refresh hourly in the background
        if (refreshInterval) clearInterval(refreshInterval);
        refreshInterval = setInterval(async () => {
            try {
                const refreshedCount = await fetchFromAirtable();
                console.error(`[pricingCache] Refreshed pricing from Airtable — ${refreshedCount} query types updated`);
            } catch {
                console.error('[pricingCache] Background refresh failed — keeping current cache');
            }
        }, PRICING_REFRESH_MS);
    } else {
        console.warn('[pricingCache] AIRTABLE_API_KEY is not configured; using hardcoded defaults');
    }
}

/**
 * Load hardcoded defaults into the pricing map.
 */
function loadDefaults(): void {
    pricingMap.clear();
    for (const p of DEFAULT_PRICING) {
        pricingMap.set(p.queryTypeCode, p);
    }
    lastFetchedAt = Date.now();
}

/**
 * Fetch pricing from Airtable Query Pricing table.
 * Returns the number of records updated from Airtable.
 */
async function fetchFromAirtable(): Promise<number> {
    const apiKey = getAirtableApiKey();
    const baseId = getAirtableBaseId();
    const tableId = getPricingTableId();
    if (!apiKey) return 0;

    const axios = (await import('axios')).default;
    const url = `https://api.airtable.com/v0/${baseId}/${tableId}`;

    const response = await axios.get(url, {
        headers: { 'Authorization': `Bearer ${apiKey}` },
        params: { 'filterByFormula': '{isActive}' },
        timeout: 10000,
    });

    const records = response.data.records || [];
    const newMap = new Map<string, QueryPricing>();
    for (const p of DEFAULT_PRICING) {
        newMap.set(p.queryTypeCode, p);
    }

    let updatedFromAirtable = 0;
    for (const record of records) {
        const fields = record.fields;
        const code = fields.queryTypeCode;
        if (!code) continue;

        const existing = DEFAULT_PRICING.find(p => p.queryTypeCode === code);
        newMap.set(code, {
            queryTypeCode: code,
            queryTypeName: fields.queryTypeName || existing?.queryTypeName || code,
            apiCallsCharged: fields.apiCallsCharged ?? existing?.apiCallsCharged ?? 1,
            researchCalls: fields.researchCalls ?? existing?.researchCalls ?? 1,
            overheadCalls: fields.overheadCalls ?? existing?.overheadCalls ?? 0,
            mcpToolName: fields.mcpToolName || existing?.mcpToolName || '',
            mode: fields.mode || existing?.mode,
            meterInteractionType: fields.meterInteractionType || existing?.meterInteractionType || null,
            isActive: fields.isActive !== false,
            includesSupplementals: fields.includesSupplementals !== undefined ? fields.includesSupplementals === true : (existing?.includesSupplementals ?? false),
            absorbsGeminiCost: fields.absorbsGeminiCost !== undefined ? fields.absorbsGeminiCost === true : (existing?.absorbsGeminiCost ?? false),
        });
        updatedFromAirtable++;
    }

    if (newMap.size > 0) {
        pricingMap = newMap;
        lastFetchedAt = Date.now();
    }
    return updatedFromAirtable;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Get the API call price for a query type.
 * Returns 0 if the query type is unknown or inactive.
 */
export function getQueryPrice(queryTypeCode: string): number {
    const pricing = pricingMap.get(queryTypeCode);
    if (!pricing || !pricing.isActive) return 0;
    return pricing.apiCallsCharged;
}

/**
 * Get full pricing details for a query type.
 * Returns null if not found.
 */
export function getQueryPricing(queryTypeCode: string): QueryPricing | null {
    return pricingMap.get(queryTypeCode) || null;
}

/**
 * Get the query type code for a given MCP tool name and optional arguments.
 * Resolves explicit mode/view/depth to yield a single deterministic cost mapping.
 */
export function getQueryTypeForTool(toolName: string, args?: Record<string, any>): string | null {
    const requestedMode = (args?.mode || args?.view || args?.depth || '').toString().toLowerCase();

    // 1. If explicit mode passed in args, find exact tool + mode match
    if (requestedMode) {
        for (const pricing of pricingMap.values()) {
            if (pricing.mcpToolName === toolName && pricing.mode === requestedMode && pricing.isActive) {
                return pricing.queryTypeCode;
            }
        }
    }

    // 2. Fallback to default tool pricing match
    for (const pricing of pricingMap.values()) {
        if (pricing.mcpToolName === toolName && pricing.isActive) {
            return pricing.queryTypeCode;
        }
    }
    return null;
}

/**
 * Get the meter interaction type for a query type.
 * Used when calling POST /v1/research/meter.
 */
export function getMeterInteractionType(queryTypeCode: string): string | null {
    const pricing = pricingMap.get(queryTypeCode);
    return pricing?.meterInteractionType || null;
}

/**
 * Get all active pricing entries.
 * Useful for system prompt generation or debugging.
 */
export function getAllPricing(): QueryPricing[] {
    return Array.from(pricingMap.values()).filter(p => p.isActive);
}

/**
 * Compact tool→cost summary for surfacing to the agent/user (system prompt,
 * get_my_account). Sourced from the same pricing table so it never drifts.
 * Includes explicit tool + mode mapping for multi-price tools.
 */
export function getToolCostSummary(): Array<{ tool: string; mode?: string; name: string; asks: number; apiCalls: number }> {
    return getAllPricing()
        .filter(p => p.apiCallsCharged > 0 && !!p.mcpToolName)
        .map(p => ({
            tool: p.mcpToolName,
            ...(p.mode ? { mode: p.mode } : {}),
            name: p.queryTypeName,
            asks: p.apiCallsCharged,
            apiCalls: p.apiCallsCharged
        }));
}

/**
 * Check if the pricing cache has been loaded (from either defaults or Airtable).
 */
export function isPricingLoaded(): boolean {
    return pricingMap.size > 0;
}

/**
 * Get cache metadata for debugging.
 */
export function getPricingCacheInfo(): { source: string; count: number; lastFetchedAt: number } {
    return {
        source: (getAirtableApiKey() && getPricingTableId()) ? 'airtable' : 'hardcoded',
        count: pricingMap.size,
        lastFetchedAt,
    };
}

// ---------------------------------------------------------------------------
// Query-Level Billing
// ---------------------------------------------------------------------------

export interface DataPartnerAttribution {
    partnerId: string;
    partnerName?: string;
    partnerType?: 'expert' | 'publisher' | 'institution' | 'graph';
    graphId?: string;
    weight?: number;
}

export interface ReserveAskParams {
    askId?: string;
    queryTypeCode: string;
    asks?: number;
    apiKey: string;
    userId: string;
    channel?: 'chat' | 'mcp' | 'api' | 'walk_and_talk' | 'deliverable';
    dataPartner?: DataPartnerAttribution[];
    metadata?: Record<string, unknown>;
    foddaRequest: (method: 'GET' | 'POST', path: string, apiKey: string, userId: string, body?: any, requestId?: string, source?: string, spt?: string) => Promise<any>;
}

export interface ReserveAskResult {
    reserved: boolean;
    askId: string;
    reservedAsks: number;
    availableAsks?: number;
    idempotent?: boolean;
    /** True when blocked due to insufficient balance / Base limit / 402 / 403 */
    blocked?: boolean;
    statusCode?: number;
    code?: string;
    message?: string;
    /** True when /v1/asks/reserve returned 404 or transient error (fail-open fallback) */
    fallback?: boolean;
}

export interface SettleAskParams {
    askId: string;
    actualAsks?: number;
    apiKey: string;
    userId: string;
    dataPartner?: DataPartnerAttribution[];
    metadata?: Record<string, unknown>;
    foddaRequest: (method: 'GET' | 'POST', path: string, apiKey: string, userId: string, body?: any, requestId?: string, source?: string, spt?: string) => Promise<any>;
}

export interface ReleaseAskParams {
    askId: string;
    apiKey: string;
    userId: string;
    reason?: string;
    foddaRequest: (method: 'GET' | 'POST', path: string, apiKey: string, userId: string, body?: any, requestId?: string, source?: string, spt?: string) => Promise<any>;
}

/**
 * Pre-flight atomic reservation via POST /v1/asks/reserve.
 * Idempotent on `ask_id`. Fails fast on 402/403 (insufficient asks / BASE_LIMIT_REACHED),
 * and fails open with `fallback: true` if `/v1/asks/reserve` is unavailable (404/5xx).
 */
export async function reserveAskUnits(params: ReserveAskParams): Promise<ReserveAskResult> {
    const askId = params.askId || `ask_${randomUUID()}`;
    const asks = params.asks !== undefined ? params.asks : getQueryPrice(params.queryTypeCode);
    if (asks <= 0) {
        return { reserved: false, askId, reservedAsks: 0 };
    }

    const body: Record<string, any> = {
        ask_id: askId,
        asks,
        channel: params.channel || 'mcp',
        ask_type: params.queryTypeCode,
    };
    if (params.dataPartner?.length) body.data_partner = params.dataPartner;
    if (params.metadata) body.metadata = params.metadata;

    try {
        const res = await params.foddaRequest('POST', '/v1/asks/reserve', params.apiKey, params.userId, body, askId);
        return {
            reserved: true,
            askId: res?.ask?.askId || askId,
            reservedAsks: res?.ask?.reservedAsks ?? asks,
            ...(typeof res?.availableAsks === 'number' ? { availableAsks: res.availableAsks } : {}),
            idempotent: Boolean(res?.idempotent),
        };
    } catch (err: any) {
        const status = err?.response?.status;
        const errData = err?.response?.data || {};
        const code = String(errData?.code || errData?.error || '');
        const message = String(errData?.message || err?.message || 'Ask reservation failed');

        // Hard balance/tier blocks must stop execution before expensive work starts
        if (status === 402 || status === 403 || code === 'BASE_LIMIT_REACHED' || code === 'INSUFFICIENT_ASKS' || code === 'CREDITS_EXHAUSTED') {
            return {
                reserved: false,
                askId,
                reservedAsks: 0,
                blocked: true,
                statusCode: status || 402,
                code: code || 'INSUFFICIENT_ASKS',
                message,
            };
        }

        // Pre-rollout 404 or transient 5xx: fail-open so MCP continues via legacy meter path
        console.error(`[reserveAskUnits] Fallback (status=${status ?? 'network'}) for ${params.queryTypeCode} [${askId}]: ${message}`);
        return {
            reserved: false,
            askId,
            reservedAsks: 0,
            fallback: true,
            ...(typeof status === 'number' ? { statusCode: status } : {}),
            ...(code ? { code } : {}),
            message,
        };
    }
}

/**
 * Release a previously reserved ask via POST /v1/asks/release (no charge).
 */
export async function releaseAskUnits(params: ReleaseAskParams): Promise<{ released: boolean; error?: string }> {
    if (!params.askId) return { released: false };
    try {
        await params.foddaRequest(
            'POST',
            '/v1/asks/release',
            params.apiKey,
            params.userId,
            { ask_id: params.askId, reason: params.reason || 'tool_error' },
            `release_${params.askId}`
        );
        return { released: true };
    } catch (err: any) {
        const msg = err?.response?.data?.message || err?.message || 'unknown error';
        console.error(`[releaseAskUnits] Failed to release ask ${params.askId}: ${msg}`);
        return { released: false, error: msg };
    }
}

export interface ChargeQueryParams {
    queryTypeCode: string;
    apiKey: string;
    userId: string;
    query?: string;
    graphsSearched?: string[];
    /** Optional pre-flight ask_id (defaults to active AsyncLocalStorage askId if set). */
    askId?: string;
    /** Optional data_partner attribution records for /v1/asks/settle. */
    dataPartner?: DataPartnerAttribution[];
    /** When set, this is an anonymous SPT session — settle by charging the SPT, not credits. */
    spt?: string | undefined;
    /**
     * Override the billable units charged (e.g. for offerings that bill per completed underlying API call).
     * If set to <= 0: zero means free (uncharged, returns without hitting /v1/research/meter).
     */
    billableUnitsOverride?: number;
    /** foddaRequest function — injected from index.ts to avoid circular deps */
    foddaRequest: (method: 'GET' | 'POST', path: string, apiKey: string, userId: string, body?: any, requestId?: string, source?: string, spt?: string) => Promise<any>;
}

export const FIRST_OVERAGE_CHARGE_NOTICE_TEXT = 'Note: This query was charged against your account, and any further queries will be billed until your account resets.';
export const FIRST_OVERAGE_CHARGE_NOTICE_BLOCK = `\n\n---\n${FIRST_OVERAGE_CHARGE_NOTICE_TEXT}`;

export interface ChargeQueryResult {
    charged: boolean;
    apiCallsCharged: number;
    apiCallsRemaining?: number;
    asksCharged?: number;
    asksRemaining?: number;
    askId?: string;
    firstOverageChargeNotice?: boolean;
    overageNoticeText?: string;
    error?: string;
}

/**
 * Charge a query fee via POST /v1/research/meter.
 *
 * Call this ONCE at the end of each query completion.
 * The X-Fodda-Billing header on foddaRequest() prevents per-call billing,
 * so this is the only debit that hits the user's account.
 *
 * For free query types (visual, admin) or zero billable units — returns immediately, no API call.
 * For trial users — increments trial usage instead.
 * For paid users — fires the meter call (fire-and-forget, non-blocking).
 */
export async function chargeQuery(params: ChargeQueryParams): Promise<ChargeQueryResult> {
    const { queryTypeCode, apiKey, userId, query, graphsSearched, foddaRequest, spt, billableUnitsOverride, dataPartner } = params;
    const resolvedAskId = params.askId || getCurrentAskId();

    // Per brief: "Zero means free. If the count is 0 or missing, charge nothing and log console.error"
    if (billableUnitsOverride !== undefined) {
        if (billableUnitsOverride <= 0) {
            console.error(`[chargeQuery] ${queryTypeCode} completed with 0 billable units (override=${billableUnitsOverride}) — zero means free (uncharged).`);
            return { charged: false, apiCallsCharged: 0, asksCharged: 0 };
        }
    }

    const price = billableUnitsOverride !== undefined ? billableUnitsOverride : getQueryPrice(queryTypeCode);

    // Free query types — no charge
    if (price === 0) {
        return { charged: false, apiCallsCharged: 0, asksCharged: 0 };
    }

    // Phase 2 Step 2 cutover: when an ask_id is active and this is not an anonymous SPT session,
    // settle against the canonical Firestore ledger via POST /v1/asks/settle first.
    // Falls back to POST /v1/research/meter if /v1/asks/settle returns 404 or ASK_NOT_FOUND.
    if (resolvedAskId && !spt) {
        try {
            const settleBody: Record<string, any> = {
                ask_id: resolvedAskId,
                actual_asks: price,
                metadata: {
                    queryTypeCode,
                    ...(query ? { query } : {}),
                    ...(graphsSearched?.length ? { graphs_searched: graphsSearched } : {}),
                },
            };
            if (dataPartner?.length) settleBody.data_partner = dataPartner;

            const settleResult = await foddaRequest(
                'POST',
                '/v1/asks/settle',
                apiKey,
                userId,
                settleBody,
                `settle_${resolvedAskId}`
            );
            markCurrentAskSettled();
            const remaining = typeof settleResult?.availableAsks === 'number'
                ? settleResult.availableAsks
                : settleResult?.balance?.includedRemaining;
            const firstNotice = Boolean(settleResult?.first_overage_charge_notice);
            const overageNoticeText = firstNotice
                ? (typeof settleResult?.overage_notice === 'string' && settleResult.overage_notice.trim()
                    ? settleResult.overage_notice.trim()
                    : FIRST_OVERAGE_CHARGE_NOTICE_TEXT)
                : undefined;

            console.error(`[chargeQuery] Settled ${price} asks for ${queryTypeCode} [${resolvedAskId}]. Remaining: ${remaining ?? 'unknown'}`);
            return {
                charged: true,
                apiCallsCharged: price,
                apiCallsRemaining: remaining,
                asksCharged: price,
                asksRemaining: remaining,
                askId: resolvedAskId,
                ...(firstNotice ? { firstOverageChargeNotice: true, overageNoticeText } : {}),
            };
        } catch (settleErr: any) {
            const status = settleErr?.response?.status;
            const errCode = String(settleErr?.response?.data?.code || settleErr?.response?.data?.error || '');
            if (status === 404 || errCode === 'ASK_NOT_FOUND') {
                console.error(`[chargeQuery] /v1/asks/settle unavailable (${status ?? errCode}) for ${resolvedAskId} — falling back to /v1/research/meter.`);
            } else {
                console.error(`[chargeQuery] /v1/asks/settle failed (${status ?? 'network'} ${errCode}) for ${resolvedAskId} — falling back to /v1/research/meter.`);
            }
        }
    }

    // All accounts (paid and new individual trial planCode 13) use the meter endpoint.
    // sk_trial_ specific Firestore metering removed — those keys are retired.
    const meterType = getMeterInteractionType(queryTypeCode) || queryTypeCode;
    const meterBody: Record<string, any> = {
        type: meterType,
        billable_units: price,
    };
    if (query) meterBody.query = query;
    if (graphsSearched?.length) meterBody.graphs_searched = graphsSearched;

    // Stable per-query idempotency key — reused across retries so the API's
    // /v1/research/meter dedupe (keyed on X-Request-Id) never double-debits.
    const meterRequestId = `meter_${queryTypeCode}_${randomUUID()}`;
    const MAX_ATTEMPTS = 3;
    let lastErr: any;

    // Prefer the API's structured error code (SPT_REVOKED, SPT_INSUFFICIENT_FUNDS, etc.) over
    // axios's generic "Request failed with status code 401" so the agent gets a real reason.
    const cleanMeterError = (err: any): string => {
        const apiErr = err?.response?.data?.error;
        return (typeof apiErr === 'object' ? (apiErr.code || apiErr.message) : apiErr)
            || err?.response?.data?.message
            || err?.message
            || 'unknown error';
    };

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        try {
            const result = await foddaRequest('POST', '/v1/research/meter', apiKey, userId, meterBody, meterRequestId, undefined, spt);
            const remaining = result?.usage?.api_calls_remaining ?? result?.usage?.remaining;
            const firstNotice = Boolean(result?.first_overage_charge_notice);
            const overageNoticeText = firstNotice
                ? (typeof result?.overage_notice === 'string' && result.overage_notice.trim() ? result.overage_notice.trim() : FIRST_OVERAGE_CHARGE_NOTICE_TEXT)
                : undefined;

            if (result?.idempotent_replay) {
                console.error(`[chargeQuery] Meter replay (already charged) for ${queryTypeCode} [${meterRequestId}].`);
            } else {
                console.error(`[chargeQuery] Charged ${price} API calls for ${queryTypeCode} [${meterRequestId}]. Remaining: ${remaining ?? 'unknown'}${firstNotice ? ' (first overage notice active)' : ''}`);
            }
            return {
                charged: true,
                apiCallsCharged: price,
                apiCallsRemaining: remaining,
                ...(firstNotice ? { firstOverageChargeNotice: true, overageNoticeText } : {}),
            };
        } catch (err: any) {
            lastErr = err;
            const cleanErr = cleanMeterError(err);
            console.error(`[chargeQuery] Meter attempt ${attempt}/${MAX_ATTEMPTS} failed for ${queryTypeCode} [${meterRequestId}]: ${cleanErr}`);
            // Client errors (revoked/expired/insufficient SPT, bad params) won't recover — fail fast.
            const status = err?.response?.status;
            if (status && status >= 400 && status < 500 && status !== 429) {
                return { charged: false, apiCallsCharged: 0, error: cleanErr };
            }
            if (attempt < MAX_ATTEMPTS) {
                await new Promise(resolve => setTimeout(resolve, 250 * attempt));
            }
        }
    }

    // All attempts failed — non-blocking (don't fail the user's query), but logged
    // with the request id for reconciliation against the API's meter_idempotency records.
    console.error(`[chargeQuery] METER LOST after ${MAX_ATTEMPTS} attempts for ${queryTypeCode} [${meterRequestId}] — query uncharged. Last error: ${cleanMeterError(lastErr)}`);
    return { charged: false, apiCallsCharged: 0, error: cleanMeterError(lastErr) };
}

/**
 * Bounded await helper for non-machine chargeQuery settlement.
 * Races chargeQuery against a timeout (default 1500ms) so the meter call
 * reliably flushes on Cloud Run without blocking tool delivery if the
 * upstream meter endpoint is slow.
 */
export async function boundedChargeQuery(
    params: ChargeQueryParams,
    timeoutMs: number = 1500,
    label: string = 'boundedChargeQuery'
): Promise<ChargeQueryResult | null> {
    let timer: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<null>((resolve) => {
        timer = setTimeout(() => {
            console.warn(`[${label}] Meter settlement timed out after ${timeoutMs}ms — continuing tool response without waiting`);
            resolve(null);
        }, timeoutMs);
    });

    try {
        const result = await Promise.race([
            chargeQuery(params),
            timeoutPromise,
        ]);
        return result;
    } catch (err: any) {
        console.error(`[${label}] boundedChargeQuery failed:`, err?.message || err);
        return null;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

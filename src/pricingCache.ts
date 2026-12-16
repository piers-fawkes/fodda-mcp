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
export function getToolCostSummary(): Array<{ tool: string; mode?: string; name: string; apiCalls: number }> {
    return getAllPricing()
        .filter(p => p.apiCallsCharged > 0 && !!p.mcpToolName)
        .map(p => ({
            tool: p.mcpToolName,
            ...(p.mode ? { mode: p.mode } : {}),
            name: p.queryTypeName,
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

export interface ChargeQueryParams {
    queryTypeCode: string;
    apiKey: string;
    userId: string;
    query?: string;
    graphsSearched?: string[];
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
    const { queryTypeCode, apiKey, userId, query, graphsSearched, foddaRequest, spt, billableUnitsOverride } = params;

    // Per brief: "Zero means free. If the count is 0 or missing, charge nothing and log console.error"
    if (billableUnitsOverride !== undefined) {
        if (billableUnitsOverride <= 0) {
            console.error(`[chargeQuery] ${queryTypeCode} completed with 0 billable units (override=${billableUnitsOverride}) — zero means free (uncharged).`);
            return { charged: false, apiCallsCharged: 0 };
        }
    }

    const price = billableUnitsOverride !== undefined ? billableUnitsOverride : getQueryPrice(queryTypeCode);

    // Free query types — no charge
    if (price === 0) {
        return { charged: false, apiCallsCharged: 0 };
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

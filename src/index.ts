/**
 * Fodda MCP Server — Clean Architecture
 * Uses McpServer (high-level API) which is proven to work with Claude.
 * NO middleware, NO AsyncLocalStorage, NO response interceptors.
 * API key is extracted from URL query params and passed to tool handlers.
 */
import express, { type Express } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import crypto from 'crypto';
import axios from 'axios';
import { initCatalogCache } from './catalogCache.js';
import { initPricingCache } from './pricingCache.js';
import { getCacheStats } from './queryCache.js';
import { MCP_SERVER_VERSION } from './tools.js';
import { createServer } from './toolHandlers.js';
import { checkFounderCaller, FOUNDER_ONLY_TOOLS } from './founderAuth.js';
// NOTE: client-side trial counting (checkTrialLimit/incrementTrialUsage) is retired —
// individual trial accounts are now metered server-side by the API and surfaced
// reactively via errorHandling.ts (TRIAL_EXHAUSTED). Only the type is still used.
import type { TrialInteractionType } from './trialTracker.js';
import { registerA2ARoute } from './a2aHandler.js';
import { mountX402Host } from './x402Mcp.js';
import { registerAgentFactsRoute } from './agentFacts.js';
import { getTelemetryStats, recordFeedbackEntry } from './telemetry.js';
import { getStoredOAuthToken, storeOAuthToken, getStoredSession, storeSession, sessionKeyMatches } from './sessionStore.js';
import { checkApiKey, rateLimitHit, hashCredential, MCP_RATE_LIMIT_PER_MINUTE, MCP_CONNECTION_TOKEN_RE } from './keyValidation.js';
import * as dotenv from 'dotenv';
import {
    API_BASE_URL,
    WEBSITE_BASE_URL,
    foddaRequest,
    isPlaceholderUserId,
    normalizeClientSlug,
    cleanClientSlug,
    widgetCache,
    WIDGET_TTL_MS,
    storeWidget,
    queryCache,
} from './foddaClient.js';

export {
    API_BASE_URL,
    WEBSITE_BASE_URL,
    foddaRequest,
    isPlaceholderUserId,
    normalizeClientSlug,
    cleanClientSlug,
    widgetCache,
    storeWidget,
    queryCache,
};

dotenv.config({ quiet: true });

// ── Global crash guards ──
// This is a long-lived server holding in-memory session state (transports, sessionSpts,
// activeResearchJobs) on a single instance (session affinity). A single un-caught promise
// rejection from any request would otherwise call exit(1) and drop EVERY active session on
// the instance. Log loudly and stay alive — a degraded request beats a dead server.
process.on('unhandledRejection', (reason: any) => {
    console.error('[unhandledRejection] kept process alive:', reason?.stack || reason?.message || reason);
});
process.on('uncaughtException', (err: any) => {
    console.error('[uncaughtException] kept process alive:', err?.stack || err?.message || err);
});

export const app: Express = express();
app.use(express.json({ limit: '512kb' }));

// Strip api_key from request logging globally before anything hits Cloud Run logs
// Preserves __rawQueryApiKey on req so Express 5 lazy query getter does not lose it
app.use((req, _res, next) => {
    if (req.url && req.url.includes('api_key=')) {
        const match = req.url.match(/[?&]api_key=([^&]+)/);
        if (match && match[1]) {
            (req as any).__rawQueryApiKey = decodeURIComponent(match[1]);
        }
        req.url = req.url.replace(/([?&]api_key=)[^&]+/g, '$1REDACTED');
    }
    next();
});

// Helper for constant-time secret comparison
export function matchesSecretConstantTime(a?: string, b?: string): boolean {
    if (!a || !b) return false;
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

// CORS — minimal, matching test server
app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, X-User-Id, X-User-Email, X-Internal-Key, X-Fodda-Signature, X-Fodda-Timestamp, X-Stripe-SPT, Mcp-Session-Id, Accept, X-Fodda-Session-Kind, X-Fodda-Source, X-Fodda-Client');
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
});

// Pay-per-call host for agents with a wallet. Off unless X402_HOST is set.
const x402Router = mountX402Host(app);

// Helper to verify incoming HMAC signature from internal services
export function isIncomingHmacValid(req: express.Request): boolean {
    const secret = process.env.FODDA_MCP_SECRET;
    if (!secret) return false;
    const signature = (req.headers['x-fodda-signature'] as string) || '';
    if (!signature) return false;
    const timestamp = (req.headers['x-fodda-timestamp'] as string) || '';

    // Enforce mandatory timestamp to prevent permanent replay attacks (5-minute window)
    if (!timestamp) return false;
    const ts = parseInt(timestamp, 10);
    if (isNaN(ts) || Math.abs(Date.now() - ts) > 300000) {
        return false;
    }

    // Try payload with timestamp: `${timestamp}.${JSON.stringify(body)}` or `${timestamp}.${path}`
    const payloadWithTs = (req.method === 'POST' || req.method === 'PATCH')
        ? `${timestamp}.${JSON.stringify(req.body ?? {})}`
        : `${timestamp}.${req.originalUrl || req.url}`;

    const expectedWithTs = crypto.createHmac('sha256', secret).update(payloadWithTs).digest('hex');
    if (signature.length === expectedWithTs.length) {
        try {
            if (crypto.timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(expectedWithTs, 'hex'))) {
                return true;
            }
        } catch { /* ignore */ }
    }

    return false;
}

// ---------------------------------------------------------------------------
// Service URL & RFC 9728 401 Helper
// ---------------------------------------------------------------------------

function getServiceUrl(): string {
    if (process.env.FODDA_SERVICE_URL) return process.env.FODDA_SERVICE_URL;
    if (process.env.NODE_ENV === 'production' || process.env.K_SERVICE) {
        return 'https://mcp.fodda.ai';
    }
    return `http://localhost:${process.env.PORT || 8080}`;
}

export interface SendAuth401Options {
    offeringSlug?: string;
    message: string;
    invalidToken?: boolean;
    id?: any;
    data?: any;
}

export function sendAuth401(res: express.Response, options: SendAuth401Options) {
    const rawSlug = options.offeringSlug;
    const metadataSlug = (!rawSlug || rawSlug === 'c') ? 'mcp' : rawSlug;
    const resourceMetadata = `${getServiceUrl()}/.well-known/oauth-protected-resource/${metadataSlug}`;

    if (options.invalidToken) {
        res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${resourceMetadata}", error="invalid_token"`);
    } else {
        res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${resourceMetadata}"`);
    }

    const errorPayload: Record<string, any> = {
        code: -32000,
        message: options.message,
    };
    if (options.invalidToken) {
        errorPayload.error = 'invalid_token';
        errorPayload.data = { error: 'invalid_token', ...(options.data || {}) };
    } else if (options.data) {
        errorPayload.data = options.data;
    }

    return res.status(401).json({
        jsonrpc: '2.0',
        error: errorPayload,
        id: options.id ?? null,
    });
}

// ---------------------------------------------------------------------------
// Retired SSE transport (v1.46.85) — explicitly return 410 Gone
// ---------------------------------------------------------------------------

app.all(['/sse', '/messages'], (_req, res) => {
    res.status(410).json({
        error: 'sse_retired',
        message: 'Use Streamable HTTP at https://mcp.fodda.ai/mcp',
        source: 'fodda-mcp'
    });
});

// Deprecation middleware for legacy URL parameters (?api_key=... / ?user_id=...)
const LEGACY_DEPRECATION_PATHS = [
    '/mcp', '/copilot', '/chatgpt', '/claude',
    '/brand-intelligence', '/topic-research', '/deep-research',
    '/earnings-intelligence', '/expert-consult',
    '/grok-brand-context', '/c/:token', '/c'
];

app.use(LEGACY_DEPRECATION_PATHS, (req, res, next) => {
    if (req.query.api_key !== undefined || req.query.user_id !== undefined) {
        const authHeader = (req.headers['authorization'] || '').toString().trim();
        const rawBearer = authHeader.replace(/^Bearer\s+/i, '').trim();
        const internalKey = process.env.FODDA_INTERNAL_API_KEY || '';
        const internalKeyHeader = (req.headers['x-internal-key'] as string) || '';
        const apiKeyHeader = (req.headers['x-api-key'] as string) || '';

        // Check if request carries modern credentials or internal service authorization
        const hasBearerAuth = rawBearer.length > 0;
        const queryKey = (req as any).__rawQueryApiKey || (req.query.api_key as string) || '';
        const hasInternalKey = !!(internalKey && (
            matchesSecretConstantTime(internalKeyHeader, internalKey) ||
            matchesSecretConstantTime(rawBearer, internalKey) ||
            matchesSecretConstantTime(apiKeyHeader, internalKey) ||
            matchesSecretConstantTime(queryKey, internalKey)
        ));
        const hasValidHmac = isIncomingHmacValid(req);
        const hasHeaderApiKey = apiKeyHeader.startsWith('sk_live_') || apiKeyHeader.startsWith('sk_trial_');

        // Service-to-service calls or requests supplying valid header credentials bypass deprecation
        if (hasBearerAuth || hasInternalKey || hasValidHmac || hasHeaderApiKey) {
            return next();
        }

        const message = 'Fodda: this connection URL is outdated. Get your new MCP URL at https://app.fodda.ai (Connections) and update your connector.';
        const accept = req.headers['accept'] || '';
        const contentType = req.headers['content-type'] || '';
        const isJson = accept.includes('application/json') || contentType.includes('application/json') || (req.method === 'POST' && req.body && typeof req.body === 'object');

        res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${getServiceUrl()}/.well-known/oauth-protected-resource/mcp"`);

        if (isJson && req.method === 'POST') {
            const bodyId = (req.body && typeof req.body === 'object' && 'id' in req.body) ? (req.body as any).id : null;
            return res.status(401).json({
                jsonrpc: '2.0',
                error: {
                    code: -32001,
                    message,
                    data: { docs: 'https://www.fodda.ai/connect' }
                },
                id: bodyId,
            });
        }

        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(401).send(`${message}\n`);
    }
    next();
});

// OAuth discovery endpoints — Clerk-backed OAuth for the MCP Connectors Directory.
// Advertises Clerk (CLERK_ISSUER) as the authorization server for RFC 9728 discovery,
// ensuring RFC 8414 issuer matching and RFC 9207 callback iss validation succeed end-to-end.
const CLERK_ISSUER = process.env.CLERK_ISSUER_URL || 'https://clerk.fodda.ai';

app.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/:slug'], (req, res) => {
    const slug = req.params.slug;
    const resourceUrl = slug ? `${getServiceUrl()}/${slug}` : getServiceUrl();
    res.status(200).json({
        resource: resourceUrl,
        authorization_servers: [CLERK_ISSUER],
    });
});

app.get('/.well-known/openai-apps-challenge', (_req, res) => {
    const challenge = process.env.OPENAI_APPS_CHALLENGE || '';
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.status(200).send(challenge);
});

// ---------------------------------------------------------------------------
// .well-known MCP Server Discovery Card & Pricing Metadata Tier
// ---------------------------------------------------------------------------

export const OFFERING_SCOPED_TOOLS: Record<string, string[]> = {
    'brand-intelligence': [
        'get_capabilities',
        'brand_tracker',
        'search_graph',
        'get_supplemental_context',
        'check_supplemental_status',
        'get_evidence',
        'get_node',
        'get_neighbors',
        'get_label_values',
        'list_graphs',
        'get_my_account',
        'generate_visual',
    ],
    'topic-research': [
        'get_capabilities',
        'search_graph',
        'search_statistics',
        'search_insights',
        'get_validated_trends',
        'get_evidence',
        'get_node',
        'get_neighbors',
        'get_label_values',
        'list_graphs',
        'get_my_account',
        'generate_visual',
        'get_supplemental_context',
        'check_supplemental_status',
    ],
    'deep-research': [
        'get_capabilities',
        'deep_research_topic',
        'check_research_status',
        'search_graph',
        'get_evidence',
        'get_node',
        'get_neighbors',
        'get_label_values',
        'list_graphs',
        'get_my_account',
        'generate_visual',
        'get_supplemental_context',
        'check_supplemental_status',
    ],
    'earnings-intelligence': [
        'get_capabilities',
        'get_earnings_intelligence',
        'get_earnings_divergence',
        'get_company_earnings',
        'get_validated_trends',
        'search_graph',
        'get_evidence',
        'get_node',
        'get_neighbors',
        'get_label_values',
        'list_graphs',
        'get_my_account',
        'generate_visual',
    ],
    'expert-consult': [
        'get_capabilities',
        'find_expert',
        'request_expert_intro',
        'consult_analyst',
        'consult_human_agent',
        'list_analysts',
        'request_deliverable',
        'check_deliverable_status',
        'search_graph',
        'get_evidence',
        'get_node',
        'get_neighbors',
        'get_label_values',
        'list_graphs',
        'get_my_account',
        'generate_visual',
    ],
    'copilot': [
        'get_capabilities',
        'search_graph',
        'detailed_ask',
        'search_statistics',
        'search_insights',
        'get_validated_trends',
        'brand_tracker',
        'get_company_earnings',
        'deep_research_topic',
        'check_research_status',
        'find_expert',
        'request_expert_intro',
        'consult_analyst',
        'consult_human_agent',
        'list_analysts',
        'generate_comms_plan',
        'request_deliverable',
        'check_deliverable_status',
        'manage_scheduled_reports',
        'get_evidence',
        'get_node',
        'get_neighbors',
        'get_label_values',
        'list_graphs',
        'get_my_account',
        'get_supplemental_context',
        'check_supplemental_status',
        'generate_visual',
    ],
    'chatgpt': [
        'get_capabilities',
        'get_intelligence_dossier',
        'search_graph',
        'detailed_ask',
        'search_statistics',
        'search_insights',
        'get_validated_trends',
        'brand_tracker',
        'get_company_earnings',
        'get_earnings_intelligence',
        'get_earnings_divergence',
        'deep_research_topic',
        'check_research_status',
        'find_expert',
        'consult_analyst',
        'consult_human_agent',
        'list_analysts',
        'generate_comms_plan',
        'get_evidence',
        'get_node',
        'get_neighbors',
        'get_label_values',
        'list_graphs',
        'get_my_account',
        'get_supplemental_context',
        'check_supplemental_status',
        'generate_visual',
    ],
    'claude': [
        'get_capabilities',
        'get_intelligence_dossier',
        'search_graph',
        'detailed_ask',
        'search_statistics',
        'search_insights',
        'get_validated_trends',
        'get_evidence',
        'get_node',
        'get_neighbors',
        'get_label_values',
        'list_graphs',
        'brand_tracker',
        'get_company_earnings',
        'get_earnings_intelligence',
        'get_earnings_divergence',
        'deep_research_topic',
        'check_research_status',
        'find_expert',
        'consult_analyst',
        'consult_human_agent',
        'list_analysts',
        'generate_comms_plan',
        'get_supplemental_context',
        'check_supplemental_status',
        'get_my_account',
        'generate_visual',
    ],
    'grok-brand-context': [
        'get_capabilities',
        'get_domain_intelligence',
        'brand_tracker',
        'discover_adjacent_trends',
        'get_earnings_intelligence',
        'get_evidence',
        'find_expert',
    ],
};

const OFFERING_CARD_METADATA: Record<string, { name: string; title: string; description: string }> = {
    'brand-intelligence': {
        name: 'ai.fodda/brand-intelligence',
        title: 'Fodda Brand Intelligence',
        description: 'Brand health & trend footprint across PSFK expert graphs with citable sources, not web summaries.',
    },
    'topic-research': {
        name: 'ai.fodda/topic-research',
        title: 'Fodda Topic & Trend Research',
        description: 'Trend, statistics & insight search across PSFK expert graphs with citable sources, not web summaries.',
    },
    'deep-research': {
        name: 'ai.fodda/deep-research',
        title: 'Fodda Deep Research',
        description: 'Autonomous deep research reports merging PSFK knowledge graphs & web validation with citable sources.',
    },
    'earnings-intelligence': {
        name: 'ai.fodda/earnings-intelligence',
        title: 'Fodda Earnings Intelligence',
        description: 'Cross-company earnings trends, executive divergence & ticker analysis with citable sources.',
    },
    'expert-consult': {
        name: 'ai.fodda/expert-consult',
        title: 'Fodda Synthetic Expert Consult',
        description: 'Consult synthetic industry experts grounded in PSFK trend graphs with citable analyst perspectives.',
    },
    'copilot': {
        name: 'ai.fodda/copilot',
        title: 'Fodda Copilot Market Intelligence',
        description: 'Curated market intelligence, trend insights & expert evidence for Microsoft Copilot Studio agents.',
    },
    'chatgpt': {
        name: 'ai.fodda/chatgpt',
        title: 'Fodda Market Intelligence for ChatGPT',
        description: 'Expert-curated knowledge, brand, research & earnings intelligence across PSFK expert graphs.',
    },
    'claude': {
        name: 'ai.fodda/claude',
        title: 'Fodda Market & Earnings Intelligence for Claude',
        description: 'Expert-curated knowledge graphs, company earnings transcripts, and live macroeconomic data for Claude.',
    },
    'grok-brand-context': {
        name: 'ai.fodda/grok-brand-context',
        title: 'Fodda Brand & Market Context',
        description: 'Verified brand, market & earnings context across PSFK expert graphs with citable evidence, not web summaries.',
    },
};

app.get(['/mcp.json', '/.well-known/mcp.json'], (_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.json({
        mcpServers: {
            fodda: {
                type: 'streamable-http',
                url: `${getServiceUrl()}/chatgpt`,
                extensions: {
                    'com.openai': {
                        auth: {
                            type: 'oauth',
                            client: {
                                mode: 'dcr',
                            },
                        },
                    },
                },
            },
        },
    });
});

app.get([
    '/.well-known/mcp-server.json', '/.well-known/mcp',
    '/.well-known/brand-intelligence', '/.well-known/brand-intelligence.json',
    '/.well-known/topic-research', '/.well-known/topic-research.json',
    '/.well-known/deep-research', '/.well-known/deep-research.json',
    '/.well-known/earnings-intelligence', '/.well-known/earnings-intelligence.json',
    '/.well-known/expert-consult', '/.well-known/expert-consult.json',
    '/.well-known/copilot', '/.well-known/copilot.json',
    '/.well-known/chatgpt', '/.well-known/chatgpt.json',
    '/.well-known/claude', '/.well-known/claude.json',
    '/.well-known/grok-brand-context', '/.well-known/grok-brand-context.json',
], (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const matchedOffering = Object.keys(OFFERING_CARD_METADATA).find(slug => req.path.includes(slug));
    if (matchedOffering && OFFERING_CARD_METADATA[matchedOffering]) {
        const meta = OFFERING_CARD_METADATA[matchedOffering]!;
        return res.json({
            $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
            name: meta.name,
            title: meta.title,
            description: meta.description,
            websiteUrl: 'https://www.fodda.ai',
            version: MCP_SERVER_VERSION,
            capabilities: {
                tools: { listChanged: false },
                resources: { listChanged: false, subscribe: false },
                prompts: { listChanged: false },
            },
            pricingTier: {
                structure: 'free',
                substance: 'metered',
                tokenModel: 'Metered per API call — see https://fodda.ai/pricing',
            },
            resourceSchemes: [
                'fodda://expert/{slug}/insight/{id}',
                'fodda://graph/{vertical}/trend/{slug}',
            ],
            endpoints: {
                mcpStreamableHttp: `${getServiceUrl()}/${matchedOffering}`,
                telemetry: `${getServiceUrl()}/telemetry`,
                feedback: `${getServiceUrl()}/v1/feedback`,
            },
            ...(matchedOffering === 'chatgpt' ? {
                extensions: {
                    'com.openai': {
                        auth: {
                            type: 'oauth',
                            client: {
                                mode: 'dcr',
                            },
                        },
                    },
                },
            } : {}),
        });
    }
    res.json({
        $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
        name: 'ai.fodda/mcp-server',
        title: 'Fodda Knowledge Graphs',
        description: 'Expert-curated knowledge, brand, research & earnings intelligence — 46 tools, 220+ graphs.',
        websiteUrl: 'https://www.fodda.ai',
        version: MCP_SERVER_VERSION,
        capabilities: {
            tools: { listChanged: false },
            resources: { listChanged: false, subscribe: false },
            prompts: { listChanged: false },
        },
        pricingTier: {
            structure: 'free',
            substance: 'metered',
            tokenModel: 'Metered per API call — see https://fodda.ai/pricing',
        },
        resourceSchemes: [
            'fodda://expert/{slug}/insight/{id}',
            'fodda://graph/{vertical}/trend/{slug}',
        ],
        endpoints: {
            mcpStreamableHttp: `${getServiceUrl()}/mcp`,
            telemetry: `${getServiceUrl()}/telemetry`,
            feedback: `${getServiceUrl()}/v1/feedback`,
        },
    });
});

// ---------------------------------------------------------------------------
// Telemetry & Error-Rate Instrumentation Endpoints
// ---------------------------------------------------------------------------

app.get(['/telemetry', '/v1/telemetry'], (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    const stats = getTelemetryStats();
    // Raw error strings can carry upstream messages, query text or identifiers —
    // only internal callers (internal key or signed HMAC) see them.
    const internalKey = process.env.FODDA_INTERNAL_API_KEY || '';
    const isInternal = isIncomingHmacValid(req) ||
        !!(internalKey && matchesSecretConstantTime(req.headers['x-internal-key'] as string, internalKey));
    if (isInternal) return res.json(stats);
    const tools: Record<string, any> = {};
    for (const [name, t] of Object.entries(stats.tools)) {
        const { lastError: _le, recentErrors: _re, ...rest } = t as any;
        tools[name] = rest;
    }
    res.json({ ...stats, tools });
});

app.post('/v1/feedback', (req, res) => {
    const { category, feedback, user_email, user } = req.body || {};
    if (!feedback) {
        return res.status(400).json({ error: 'Missing required field: feedback' });
    }
    const clip = (v: unknown, n: number) => String(v ?? '').slice(0, n);
    const userLabel = clip(user_email || user || 'anonymous HTTP user', 200);
    const catLabel = clip(category || 'general', 50);
    recordFeedbackEntry(catLabel, clip(feedback, 4000), userLabel);
    res.json({ status: 'LOGGED', message: 'Feedback recorded successfully.' });
});

// ---------------------------------------------------------------------------
// Widget cache — stores pre-rendered HTML for browser access
// ---------------------------------------------------------------------------


// Widget serving endpoint — returns cached pre-rendered HTML
app.get('/widget/:id', (req, res) => {
    const entry = widgetCache.get(req.params.id);
    if (!entry) return res.status(404).send('<!DOCTYPE html><html><body><p>Widget expired or not found.</p></body></html>');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors *;");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Wrap in full HTML document for iframe rendering
    res.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;}</style></head><body>${entry.html}</body></html>`);
});

// ---------------------------------------------------------------------------
// Session management
// ---------------------------------------------------------------------------

export const transports = new Map<string, StreamableHTTPServerTransport>();
export const sessionApiKeys = new Map<string, string>();
export const sessionUserIds = new Map<string, string>();
export const sessionSources = new Map<string, string>();
export const sessionClients = new Map<string, string>();
export const sessionSpts = new Map<string, { token: string; maxAmountCents: number | null; prices: Record<string, number> }>();
export const sessionCreatedAt = new Map<string, number>();

export function clearInMemorySessions(): void {
    transports.clear();
    sessionApiKeys.clear();
    sessionUserIds.clear();
    sessionSources.clear();
    sessionClients.clear();
    sessionSpts.clear();
    sessionCreatedAt.clear();
}



// ---------------------------------------------------------------------------
// Periodic cleanup — prevent unbounded memory growth
// ---------------------------------------------------------------------------

const CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const SESSION_MAX_AGE_MS = 60 * 60 * 1000;  // 1 hour

setInterval(() => {
    const now = Date.now();
    // Sweep expired widgets
    for (const [id, entry] of widgetCache) {
        if (now - entry.createdAt > WIDGET_TTL_MS) widgetCache.delete(id);
    }
    // Sweep stale sessions using our own creation-time Map
    for (const [sid] of transports) {
        const created = sessionCreatedAt.get(sid);
        if (created && now - created > SESSION_MAX_AGE_MS) {
            transports.delete(sid);
            sessionApiKeys.delete(sid);
            sessionUserIds.delete(sid);
            sessionSources.delete(sid);
            sessionClients.delete(sid);
            sessionSpts.delete(sid);
            sessionCreatedAt.delete(sid);
        }
    }
}, CLEANUP_INTERVAL_MS).unref();



// ---------------------------------------------------------------------------
// SPT validation — connect-time, non-charging coverage check
// ---------------------------------------------------------------------------

/**
 * Validate a Stripe Shared Payment Token at session connect (no charge).
 * GET /v1/spt/validate → { valid, max_amount_cents, spt_prices_usd }.
 * Lets the MCP refuse a task the SPT can't cover BEFORE running it.
 */
async function validateSpt(spt: string): Promise<{ valid: boolean; max_amount_cents: number | null; prices: Record<string, number>; error?: string }> {
    try {
        const resp = await axios.get(`${API_BASE_URL}/v1/spt/validate`, {
            headers: { 'Authorization': `Bearer ${spt}` },
            timeout: 15000,
        });
        const d = resp.data || {};
        return { valid: d.valid === true, max_amount_cents: d.max_amount_cents ?? null, prices: d.spt_prices_usd || {} };
    } catch (e: any) {
        return { valid: false, max_amount_cents: null, prices: {}, error: e.response?.data?.error || e.message };
    }
}

// ---------------------------------------------------------------------------
// Waverunner (Gemini Interactions API) caller — parallel to foddaRequest()
// ---------------------------------------------------------------------------

/**
 * Make an authenticated Waverunner call (Gemini Interactions API).
 * This is NOT a Fodda API call — it goes directly to Google.
 *
 * Handles:
 * - Pre-check trial credits (split pools: search / deep_dive / expert_agent)
 * - Call Gemini via @google/genai SDK
 * - Post-decrement trial credits, or fire-and-forget metering for paid accounts
 * - NO caching (Waverunner calls are non-deterministic)
 *
 * When the Waverunner agent internally calls Fodda graph tools, it should
 * use FODDA_INTERNAL_API_KEY so those calls skip billing.
 */
async function waverunnerRequest(
    interactionType: TrialInteractionType,
    tokenCost: number,
    userApiKey: string,
    userId: string,
    waverunnerPayload: any
): Promise<any> {
    // ── Pre-check credits ──
    // (sk_trial_ pre-check removed — new trial accounts are metered server-side by the API)

    // ── Call Waverunner via Gemini SDK (generateContent) ──
    const geminiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_AI_API_KEY;
    if (!geminiKey) {
        throw new Error('GEMINI_API_KEY environment variable is required for Waverunner calls.');
    }
    const { GoogleGenAI } = await import('@google/genai');
    const ai = new GoogleGenAI({ apiKey: geminiKey });

    const model = waverunnerPayload.model || 'gemini-3.5-flash-lite';
    const systemInstruction = waverunnerPayload.system_instruction;
    const inputParts = Array.isArray(waverunnerPayload.input)
        ? waverunnerPayload.input.map((i: any) => i.text || '').filter(Boolean).join('\n\n')
        : (typeof waverunnerPayload.input === 'string' ? waverunnerPayload.input : (waverunnerPayload.prompt || ''));

    const config: Record<string, any> = {};
    if (systemInstruction) {
        config.systemInstruction = systemInstruction;
    }
    if (waverunnerPayload.response_mime_type || waverunnerPayload.responseMimeType) {
        config.responseMimeType = waverunnerPayload.response_mime_type || waverunnerPayload.responseMimeType;
    }
    if (Array.isArray(waverunnerPayload.tools) && waverunnerPayload.tools.length > 0) {
        const toolsMapped: any[] = [];
        let googleSearchAdded = false;
        let urlContextAdded = false;
        for (const t of waverunnerPayload.tools) {
            if (t.type === 'url_context') {
                // urlContext retrieves the page itself. It must NOT collapse into
                // googleSearch — search cannot fetch a specific URL, which left
                // read_url asking the model to extract a page it had no way to
                // read, so it answered with a refusal instead of content.
                if (!urlContextAdded) {
                    toolsMapped.push({ urlContext: {} });
                    urlContextAdded = true;
                }
            } else if (t.type === 'google_search') {
                if (!googleSearchAdded) {
                    toolsMapped.push({ googleSearch: {} });
                    googleSearchAdded = true;
                }
            } else {
                toolsMapped.push(t);
            }
        }
        if (toolsMapped.length > 0) {
            config.tools = toolsMapped;
        }
    }

    const generatePromise = ai.models.generateContent({
        model,
        contents: [
            {
                role: 'user',
                parts: [{ text: inputParts }]
            }
        ],
        config
    });

    let timeoutTimer: any;
    const timeoutPromise = new Promise((_, reject) => {
        timeoutTimer = setTimeout(() => reject(new Error('Gemini model generation timed out after 180 seconds.')), 180000);
    });

    let response: any;
    try {
        response = await Promise.race([generatePromise, timeoutPromise]);
    } finally {
        clearTimeout(timeoutTimer);
    }

    const reportText = response.text || '';
    const groundingChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    // Surfaced so URL-reading callers can distinguish "page fetched" from a
    // model refusal — a refusal is non-empty text and otherwise looks like success.
    const urlContextMetadata = response.candidates?.[0]?.urlContextMetadata || null;

    // Note: Metering is handled by the calling tool via settleOrWithhold/chargeQuery
    // to prevent duplicate billing.

    return {
        outputs: [{ type: 'text', text: reportText }],
        groundingMetadata: { groundingChunks },
        urlContextMetadata
    };
}

// ---------------------------------------------------------------------------
// Browser Landing Page — catch humans who paste the MCP URL into a browser
// ---------------------------------------------------------------------------

app.get(['/mcp', '/brand-intelligence', '/topic-research', '/deep-research', '/earnings-intelligence', '/expert-consult', '/copilot', '/chatgpt', '/claude', '/grok-brand-context'], (req, res, next) => {
    // Only intercept browser requests (Accept: text/html).
    // MCP SDK clients send application/json or text/event-stream, so they
    // fall through to the app.all('/mcp') transport handler below.
    const accept = req.headers['accept'] || '';
    if (!accept.includes('text/html')) return next();

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Fodda — This URL is for AI Systems</title>
<link rel="icon" type="image/png" href="${FAVICON_PNG}">
<link rel="icon" type="image/svg+xml" href="${FAVICON_SVG}">
<meta http-equiv="refresh" content="12;url=https://www.fodda.ai">
<style>
  @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&display=swap');
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #0D0A14;
    font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    color: #E8E2F0;
    overflow: hidden;
  }
  /* Ambient background glow */
  body::before {
    content: '';
    position: fixed;
    top: -40%; left: -20%;
    width: 140%; height: 140%;
    background: radial-gradient(ellipse at 30% 50%, rgba(102,51,153,0.15) 0%, transparent 60%),
                radial-gradient(ellipse at 70% 60%, rgba(74,36,112,0.10) 0%, transparent 50%);
    pointer-events: none;
    z-index: 0;
  }
  .card {
    position: relative;
    z-index: 1;
    max-width: 520px;
    width: 90%;
    padding: 2.5rem 2.5rem 2rem;
    border-radius: 20px;
    background: rgba(22, 17, 32, 0.85);
    border: 1px solid rgba(155, 114, 204, 0.25);
    backdrop-filter: blur(24px);
    -webkit-backdrop-filter: blur(24px);
    box-shadow: 0 0 80px rgba(102, 51, 153, 0.12), 0 4px 32px rgba(0,0,0,0.4);
    text-align: center;
    animation: cardIn 0.6s ease-out;
  }
  @keyframes cardIn {
    from { opacity: 0; transform: translateY(24px) scale(0.97); }
    to   { opacity: 1; transform: translateY(0) scale(1); }
  }
  .logo-row {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    margin-bottom: 2rem;
  }
  .logo-mark {
    width: 32px; height: 32px;
    border-radius: 8px;
    background: #663399;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .logo-mark span {
    color: #fff;
    font-size: 17px;
    font-weight: 600;
    font-family: monospace;
  }
  .logo-text {
    font-size: 20px;
    font-weight: 600;
    color: #E8E2F0;
    letter-spacing: -0.5px;
  }
  .icon-row {
    margin-bottom: 1.5rem;
  }
  .icon-row svg {
    width: 56px; height: 56px;
    color: #9B72CC;
    animation: pulse 2.5s ease-in-out infinite;
  }
  @keyframes pulse {
    0%, 100% { opacity: 0.7; transform: scale(1); }
    50% { opacity: 1; transform: scale(1.06); }
  }
  h1 {
    font-size: 1.35rem;
    font-weight: 600;
    color: #fff;
    margin-bottom: 0.75rem;
    line-height: 1.3;
  }
  .subtitle {
    font-size: 0.95rem;
    color: #A89BBE;
    line-height: 1.6;
    margin-bottom: 1.75rem;
  }
  .subtitle strong {
    color: #C9B5E0;
    font-weight: 500;
  }
  .url-preview {
    display: inline-block;
    padding: 0.45rem 1rem;
    border-radius: 8px;
    background: rgba(102, 51, 153, 0.12);
    border: 1px solid rgba(155, 114, 204, 0.2);
    font-family: 'SF Mono', 'Fira Code', 'Consolas', monospace;
    font-size: 0.72rem;
    color: #9B72CC;
    word-break: break-all;
    margin-bottom: 1.75rem;
    max-width: 100%;
  }
  .cta-btn {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 0.75rem 1.75rem;
    border-radius: 12px;
    background: #663399;
    color: #fff;
    font-size: 0.95rem;
    font-weight: 500;
    text-decoration: none;
    transition: background 0.2s, transform 0.2s, box-shadow 0.2s;
    box-shadow: 0 0 0 0 rgba(102,51,153,0);
    margin-bottom: 1rem;
  }
  .cta-btn:hover {
    background: #7840B0;
    transform: translateY(-1px);
    box-shadow: 0 4px 20px rgba(102,51,153,0.35);
  }
  .cta-btn svg { width: 16px; height: 16px; }
  .redirect-note {
    font-size: 0.78rem;
    color: #6B5A82;
    margin-top: 0.5rem;
  }
  .steps {
    margin-top: 1.5rem;
    padding-top: 1.25rem;
    border-top: 1px solid rgba(155, 114, 204, 0.12);
    text-align: left;
  }
  .steps-title {
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 1.2px;
    color: #6B5A82;
    margin-bottom: 0.85rem;
    text-align: center;
  }
  .step {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    margin-bottom: 0.65rem;
  }
  .step-num {
    width: 22px; height: 22px;
    border-radius: 50%;
    background: rgba(102, 51, 153, 0.2);
    color: #9B72CC;
    font-size: 0.7rem;
    font-weight: 600;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    margin-top: 1px;
  }
  .step-text {
    font-size: 0.82rem;
    color: #A89BBE;
    line-height: 1.5;
  }
  .step-text a {
    color: #C9B5E0;
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .step-text a:hover { color: #fff; }
</style>
</head>
<body>
<div class="card">
  <div class="logo-row">
    <div class="logo-mark"><span>F</span></div>
    <div class="logo-text">Fodda</div>
  </div>

  <div class="icon-row">
    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
      <path stroke-linecap="round" stroke-linejoin="round" d="M9.75 3.104v5.714a2.25 2.25 0 0 1-.659 1.591L5 14.5M9.75 3.104c-.251.023-.501.05-.75.082m.75-.082a24.301 24.301 0 0 1 4.5 0m0 0v5.714a2.25 2.25 0 0 0 .659 1.591L19 14.5M14.25 3.104c.251.023.501.05.75.082M19 14.5l-1.482 4.17a2.25 2.25 0 0 1-2.133 1.58H8.615a2.25 2.25 0 0 1-2.133-1.58L5 14.5m14 0H5" />
    </svg>
  </div>

  <h1>This URL is for AI systems,<br>not your browser</h1>

  <p class="subtitle">
    You've opened a <strong>Model Context Protocol (MCP)</strong> endpoint.
    It's designed to be used by AI assistants like Claude, ChatGPT, Cursor, or the OpenAI Responses API &mdash;
    not visited directly in a web browser.
  </p>

  <a href="https://www.fodda.ai" class="cta-btn">
    Learn how to connect
    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor">
      <path stroke-linecap="round" stroke-linejoin="round" d="m4.5 19.5 15-15m0 0H8.25m11.25 0v11.25" />
    </svg>
  </a>

  <div class="redirect-note">Redirecting to fodda.ai in a few seconds…</div>

  <div class="steps">
    <div class="steps-title">How to use this URL</div>
    <div class="step">
      <div class="step-num">1</div>
      <div class="step-text">Copy this MCP URL from your <a href="https://app.fodda.ai/settings" target="_blank">Fodda settings</a></div>
    </div>
    <div class="step">
      <div class="step-num">2</div>
      <div class="step-text">Paste it into the MCP settings of your AI tool (Claude, Cursor, Windsurf, etc.)</div>
    </div>
    <div class="step">
      <div class="step-num">3</div>
      <div class="step-text">Start asking questions &mdash; Fodda's knowledge graphs power your AI</div>
    </div>
  </div>
</div>
</body>
</html>`);
});

interface TokenResolution {
    apiKey: string;
    email: string;
    name: string;
    analystId: string;
    fetchedAt: number;
}

const tokenCache = new Map<string, TokenResolution>();
const TOKEN_CACHE_TTL_MS = 60 * 1000; // 1 minute TTL

export async function resolveMcpToken(token: string, websiteBaseUrl: string): Promise<TokenResolution> {
    if (!MCP_CONNECTION_TOKEN_RE.test(token || '')) {
        throw new Error('Malformed connection token');
    }
    const cached = tokenCache.get(token);
    if (cached && (Date.now() - cached.fetchedAt < TOKEN_CACHE_TTL_MS)) {
        return cached;
    }

    // Prefer a dedicated lookup secret so the HMAC signing key never travels as a bearer header.
    const secret = process.env.MCP_TOKEN_RESOLVE_SECRET || process.env.FODDA_MCP_SECRET || process.env.ONBOARD_SECRET || '';
    if (!secret) {
        console.warn('[token-resolver] Neither FODDA_MCP_SECRET nor ONBOARD_SECRET is set in environment; sending token resolution request without X-Fodda-Mcp-Secret header.');
    }

    const headers: Record<string, string> = {};
    if (secret) {
        headers['X-Fodda-Mcp-Secret'] = secret;
    }

    try {
        const response = await axios.get(`${websiteBaseUrl}/api/mcp-tokens/${encodeURIComponent(token)}`, {
            maxRedirects: 0,
            headers,
            timeout: 5000,
        });
        const data = response.data;
        if (!data.apiKey || !data.email) {
            throw new Error('Invalid token resolution payload');
        }
        const val = {
            apiKey: data.apiKey,
            email: data.email,
            name: data.name || '',
            analystId: data.analystId || '',
            fetchedAt: Date.now()
        };
        if (tokenCache.size > 10_000) {
            const now = Date.now();
            for (const [k, v] of tokenCache) if (now - v.fetchedAt >= TOKEN_CACHE_TTL_MS) tokenCache.delete(k);
        }
        tokenCache.set(token, val);
        return val;
    } catch (err: any) {
        if (axios.isAxiosError(err) && err.response && (err.response.status === 401 || err.response.status === 403)) {
            throw new Error(`Token resolution request unauthorized (HTTP ${err.response.status}). Check FODDA_MCP_SECRET / ONBOARD_SECRET configuration.`);
        }
        throw err;
    }
}

// ---------------------------------------------------------------------------
// MCP Transport Handler
// ---------------------------------------------------------------------------

app.all(['/mcp', '/brand-intelligence', '/topic-research', '/deep-research', '/earnings-intelligence', '/expert-consult', '/copilot', '/chatgpt', '/claude', '/claude/{*sub}', '/grok-brand-context', '/c/:token'], async (req, res) => {
    try {
        const rawSessionId = (req.headers['mcp-session-id'] as string) || '';
        if (rawSessionId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(rawSessionId)) {
            return res.status(400).json({
                jsonrpc: '2.0',
                id: (req.body && typeof req.body === 'object' && 'id' in req.body) ? (req.body as any).id : null,
                error: { code: -32600, message: 'Invalid Mcp-Session-Id format. Expected UUID v4.' }
            });
        }
        const sessionId = rawSessionId;
        let transport: StreamableHTTPServerTransport;

        // Determine offering slug and tool filtering from URL path
        const rawPath = req.path || '';
        const offeringSlug = (rawPath.replace(/^\//, '').split('/')[0] || '') as string;
        const allowedTools = OFFERING_SCOPED_TOOLS[offeringSlug];

        // SPT (anonymous Shared Payment Token) detection — MUST precede api-key
        // extraction so an `spt_xxx` Bearer is never treated as an API key.
        const rawAuth = req.headers['authorization']?.toString() || '';
        const spt = (req.query.spt as string)
            || (req.headers['x-stripe-spt'] as string)
            || (/^Bearer\s+spt_/i.test(rawAuth) ? rawAuth.replace(/^Bearer\s+/i, '') : '')
            || '';
        const isSpt = !!spt;

        const rawBearer = !isSpt ? rawAuth.replace(/^Bearer\s+/i, '').trim() : '';
        // Internal service auth detection
        const internalKey = process.env.FODDA_INTERNAL_API_KEY || '';
        const internalKeyHeader = (req.headers['x-internal-key'] as string) || '';
        const hasValidHmac = isIncomingHmacValid(req);
        const queryApiKey = (req as any).__rawQueryApiKey || (req.query.api_key as string) || '';
        const isInternalAuth = hasValidHmac || !!(internalKey && (
            matchesSecretConstantTime(internalKeyHeader, internalKey) ||
            matchesSecretConstantTime(rawBearer, internalKey) ||
            matchesSecretConstantTime(req.headers['x-api-key'] as string, internalKey) ||
            matchesSecretConstantTime(queryApiKey, internalKey)
        ));

        // Clerk OAuth tokens may be JWTs (eyJ...), opaque tokens (oat_...), session tokens (sess_...), or custom OAuth tokens.
        // If it's not a standard sk_live_ / sk_trial_ key and not internal auth, send it to clerk-resolve.
        const isClerkJwt = !isSpt && !isInternalAuth && rawBearer.length > 0 && !rawBearer.startsWith('sk_live_') && !rawBearer.startsWith('sk_trial_');
        if (isClerkJwt) {
            const cachedOAuth = await getStoredOAuthToken(rawBearer);
            if (cachedOAuth?.apiKey) {
                (req as any).__resolvedApiKey = cachedOAuth.apiKey;
                (req as any).__resolvedUserId = cachedOAuth.userId || 'oauth_user';
                if (cachedOAuth.clerkUserId) {
                    (req as any).__resolvedClerkUserId = cachedOAuth.clerkUserId;
                }
            } else {
                // Attempt Clerk JWT → Fodda API key resolution
                try {
                    const resolveUrl = `${API_BASE_URL}/v1/auth/clerk-resolve`;
                    const resolveResp = await axios.post(resolveUrl, { clerk_jwt: rawBearer }, {
                        headers: { 'X-Internal-Key': process.env.FODDA_INTERNAL_API_KEY || '' },
                        timeout: 5000,
                    });
                    if (resolveResp.data?.api_key) {
                        const resKey = resolveResp.data.api_key;
                        const resUser = resolveResp.data.user_id || 'oauth_user';
                        const resClerkUserId = typeof resolveResp.data.clerk_user_id === 'string' ? resolveResp.data.clerk_user_id : undefined;
                        (req as any).__resolvedApiKey = resKey;
                        (req as any).__resolvedUserId = resUser;
                        if (resClerkUserId) {
                            (req as any).__resolvedClerkUserId = resClerkUserId;
                        }
                        await storeOAuthToken(rawBearer, resKey, resUser, undefined, resClerkUserId);
                    } else {
                        return sendAuth401(res, {
                            offeringSlug,
                            message: 'OAuth token could not be resolved to a Fodda account. Visit https://app.fodda.ai to reconnect.',
                            invalidToken: true,
                            id: (req.body && typeof req.body === 'object' && 'id' in req.body) ? (req.body as any).id : null,
                        });
                    }
                } catch (clerkErr: any) {
                    const status = clerkErr.response?.status;
                    if (status === 404 || status === 501) {
                        return res.status(501).json({
                            jsonrpc: '2.0',
                            error: { code: -32000, message: 'OAuth token resolution is not yet available on this server. Please use header API key auth (Authorization: Bearer sk_live_...) from https://app.fodda.ai.' },
                            id: (req.body && typeof req.body === 'object' && 'id' in req.body) ? (req.body as any).id : null,
                        });
                    }
                    return sendAuth401(res, {
                        offeringSlug,
                        message: 'OAuth token validation failed. Please reconnect at https://app.fodda.ai.',
                        invalidToken: true,
                        id: (req.body && typeof req.body === 'object' && 'id' in req.body) ? (req.body as any).id : null,
                    });
                }
            }
        }

        const token = req.params.token;
        let resolvedApiKey = '';
        let resolvedEmail = '';
        let resolvedEntryId = '';

        if (token) {
            try {
                const resolved = await resolveMcpToken(token as string, WEBSITE_BASE_URL);
                resolvedApiKey = resolved.apiKey;
                resolvedEmail = resolved.email;
                resolvedEntryId = resolved.analystId;
            } catch (err: any) {
                console.error(`[token-resolver] Failed to resolve connection token:`, err.message);
                return sendAuth401(res, {
                    offeringSlug,
                    message: 'Invalid or expired connection token. Visit https://app.fodda.ai to reconnect.',
                    invalidToken: true,
                    id: (req.body && typeof req.body === 'object' && 'id' in req.body) ? (req.body as any).id : null,
                });
            }
        }

        // Extract API key, userId, and entry ID from URL or headers.
        // Priority: resolved OAuth key → X-API-Key header → Authorization Bearer (if non-Clerk sk_live_/sk_trial_) → internal service key → resolved token key → query string (fallback).
        const resolvedOAuthKey = (req as any).__resolvedApiKey || '';
        const resolvedOAuthUser = (req as any).__resolvedUserId || '';
        const resolvedClerkUserId = (req as any).__resolvedClerkUserId || '';

        const apiKey = isSpt ? '' : (resolvedOAuthKey
            || (req.headers['x-api-key'] as string)
            || (!isClerkJwt ? rawBearer : '')
            || (isInternalAuth ? (internalKey || 'sk_internal_service') : '')
            || resolvedApiKey
            || queryApiKey
            || '');
        const entryId = resolvedEntryId || (req.query.id as string) || '';
        // If id looks like an email and no explicit user_id, use it as userId for tracking + signup
        const isEmailId = entryId.includes('@') && entryId.includes('.');
        const headerUserId = (req.headers['x-user-id'] as string) || (req.headers['x-user-email'] as string) || '';
        // Priority for userId: resolved OAuth user → resolved token email → header X-User-Id / X-User-Email → query user_id → query id / anonymous
        const userId = isSpt ? 'spt_agent' : (resolvedOAuthUser
            || resolvedEmail
            || headerUserId
            || (req.query.user_id as string)
            || (isEmailId ? entryId : 'anonymous'));
        // Identity is TRUSTED only when this server resolved it (Clerk OAuth → clerk-resolve,
        // /c/<token> → website token store) or the caller is an internal service. Header/query
        // identity is only an assertion: it's still forwarded for attribution (the API must verify
        // account membership), but it never unlocks per-user private data such as the Context Card.
        const identityTrusted = isInternalAuth
            || (!!resolvedOAuthUser && resolvedOAuthUser !== 'oauth_user')
            || !!resolvedEmail;
        // Session kind / source are attribution hints. Values that change server behaviour
        // (internal-test suppression, onboarding comp lane, SPT) are honoured only from internal callers.
        const requestedSessionKind = (req.headers['x-fodda-session-kind'] as string) || (req.query.session_kind as string) || '';
        const defaultSessionKind = isInternalAuth ? 'internal-test' : 'customer';
        const sessionKind = (requestedSessionKind === 'internal-test' && !isInternalAuth)
            ? 'customer'
            : (requestedSessionKind || defaultSessionKind);
        const isInternalTest = sessionKind === 'internal-test';
        const defaultSource = isInternalTest ? 'mcp-internal-test' : ((offeringSlug !== 'mcp' && allowedTools !== undefined) ? offeringSlug : (isSpt ? 'spt' : ''));
        const requestedSource = String((req.headers['x-fodda-source'] as string) || (req.query.source as string) || '').trim();
        const PRIVILEGED_SOURCES = new Set(['onboarding', 'mcp_conversational', 'mcp-internal-test', 'spt']);
        const rawSource = (!isInternalAuth && PRIVILEGED_SOURCES.has(requestedSource.toLowerCase())) ? '' : requestedSource;
        const userAgent = (req.headers['user-agent'] || '').toString().toLowerCase();
        const isChatGptUa = userAgent.includes('chatgpt') || userAgent.includes('chatgpt-user') || userAgent.includes('openai');
        const isClaudeUa = userAgent.includes('claude') || userAgent.includes('anthropic');
        const source = isInternalTest ? 'mcp-internal-test' : (rawSource || (isChatGptUa ? 'chatgpt' : (isClaudeUa ? 'claude' : defaultSource)));
        const jsonRpcId = (req.body && typeof req.body === 'object' && 'id' in req.body) ? (req.body as any).id : null;

        // Fail-closed transport-level gate for founder-only tools:
        // Reject direct tools/call invocations for non-founder callers with HTTP 403 before
        // reaching MCP tool execution or making any upstream Fodda API call.
        const rpcMessages = Array.isArray(req.body) ? req.body : (req.body && typeof req.body === 'object' ? [req.body] : []);
        const callsFounderOnlyTool = rpcMessages.some(
            (msg: any) => msg?.method === 'tools/call' && typeof msg?.params?.name === 'string' && FOUNDER_ONLY_TOOLS.has(msg.params.name)
        );
        if (callsFounderOnlyTool) {
            const founderCheck = checkFounderCaller({
                userId,
                clerkUserId: resolvedClerkUserId,
                identityTrusted,
            });
            if (!founderCheck.allowed) {
                return res.status(403).json({
                    jsonrpc: '2.0',
                    id: jsonRpcId,
                    error: {
                        code: -32003,
                        message: 'Forbidden: unauthorized caller',
                    },
                });
            }
        }

        // Per-credential rate limit (per instance). Internal service traffic is exempt.
        if (apiKey && !isInternalAuth) {
            const rl = rateLimitHit(`key:${hashCredential(apiKey)}`, MCP_RATE_LIMIT_PER_MINUTE);
            if (rl.limited) {
                res.setHeader('Retry-After', String(rl.retryAfterSec));
                return res.status(429).json({
                    jsonrpc: '2.0',
                    id: jsonRpcId,
                    error: { code: -32029, message: `Too many requests. Retry in ${rl.retryAfterSec}s.` },
                });
            }
        }

        // A client-supplied key must be a real key. Keys this server resolved itself (OAuth,
        // /c/<token>) came from the API, and internal callers are trusted. Cached by key hash
        // (valid 5 min / invalid 1 min); fails open only when the API is unreachable.
        const keyNeedsUpstreamCheck = !!apiKey && !isSpt && !isInternalAuth
            && apiKey !== resolvedOAuthKey && apiKey !== resolvedApiKey;
        if (keyNeedsUpstreamCheck && process.env.MCP_SKIP_KEY_VALIDATION !== 'true') {
            const verdict = await checkApiKey(apiKey, (m, p, k, u) => foddaRequest(m as 'GET', p, k, u));
            if (verdict === 'invalid') {
                return sendAuth401(res, {
                    offeringSlug,
                    message: 'API key not recognized. Get your key or connection URL at https://app.fodda.ai, or connect via OAuth.',
                    invalidToken: true,
                    id: jsonRpcId,
                });
            }
        }

        if (sessionId && transports.has(sessionId)) {
            const existingKey = sessionApiKeys.get(sessionId);
            // A session ID is not a credential: every request on an owned session must
            // re-present the owner's credential (MCP spec: verify auth on every request).
            if (existingKey && (!apiKey || !matchesSecretConstantTime(apiKey, existingKey))) {
                return sendAuth401(res, {
                    offeringSlug,
                    message: 'Session credential mismatch.',
                    invalidToken: true,
                    id: (req.body && typeof req.body === 'object' && 'id' in req.body) ? (req.body as any).id : null,
                });
            }
            transport = transports.get(sessionId)!;
        } else if (sessionId) {
            // Session ID provided, but not in local memory (e.g. after a deploy or container restart).
            // Attempt recovery from persistent session store:
            const body = req.body;
            const clientInfo = body?.params?.clientInfo;
            const declaredClientSlug = normalizeClientSlug(clientInfo?.name, clientInfo?.version);
            const clientSlug = declaredClientSlug || (isChatGptUa ? 'chatgpt' : (isClaudeUa ? 'claude' : ''));

            let effectiveApiKey = apiKey;
            let effectiveUserId = userId;
            let effectiveSessionSource: string | undefined = source;
            let effectiveClientSlug: string | undefined = clientSlug;

            const stored = await getStoredSession(sessionId);
            if (stored) {
                if (!sessionKeyMatches(stored, apiKey)) {
                    return sendAuth401(res, {
                        offeringSlug,
                        message: 'Session credential mismatch on recovery.',
                        invalidToken: true,
                        id: (req.body && typeof req.body === 'object' && 'id' in req.body) ? (req.body as any).id : null,
                    });
                }
                effectiveApiKey = apiKey;
                effectiveUserId = (effectiveUserId && effectiveUserId !== 'anonymous') ? effectiveUserId : stored.userId;
                effectiveSessionSource = effectiveSessionSource || stored.source || undefined;
                effectiveClientSlug = clientSlug || stored.clientSlug || undefined;

                // Offering scope enforcement: if session was stored with an offeringSlug, enforce it
                const sessionOffering = stored.offeringSlug || offeringSlug;
                const effectiveAllowedTools = (sessionOffering && sessionOffering !== 'mcp' && OFFERING_SCOPED_TOOLS[sessionOffering])
                    ? OFFERING_SCOPED_TOOLS[sessionOffering]
                    : allowedTools;

                const boundFoddaRequest = isSpt
                    ? (((m: any, p: any, _k: any, u: any, b?: any, r?: any, _s?: any, sptArg?: any) => foddaRequest(m, p, sptArg ? '' : internalKey, u, b, r, isInternalTest ? 'mcp-internal-test' : 'spt', sptArg, effectiveClientSlug)) as typeof foddaRequest)
                    : (((m: any, p: any, k: any, u: any, b?: any, r?: any) => foddaRequest(m, p, k, u, b, r, effectiveSessionSource, undefined, effectiveClientSlug)) as typeof foddaRequest);

                const server = await createServer(
                    effectiveApiKey,
                    effectiveUserId,
                    boundFoddaRequest,
                    waverunnerRequest,
                    storeWidget,
                    getServiceUrl,
                    entryId,
                    undefined,
                    effectiveAllowedTools,
                    effectiveSessionSource,
                    effectiveClientSlug,
                    identityTrusted && effectiveUserId === userId,
                    resolvedClerkUserId || stored.clerkUserId || undefined
                );

                transport = new StreamableHTTPServerTransport({
                    sessionIdGenerator: () => sessionId,
                });
                (transport as any)._webStandardTransport.sessionId = sessionId;
                (transport as any)._webStandardTransport._initialized = true;
                await server.connect(transport as any);

                transports.set(sessionId, transport);
                sessionApiKeys.set(sessionId, effectiveApiKey);
                sessionUserIds.set(sessionId, effectiveUserId);
                sessionCreatedAt.set(sessionId, Date.now());
                if (effectiveSessionSource) sessionSources.set(sessionId, effectiveSessionSource);
                if (effectiveClientSlug) sessionClients.set(sessionId, effectiveClientSlug);

                storeSession(sessionId, {
                    apiKey: effectiveApiKey,
                    userId: effectiveUserId,
                    clerkUserId: resolvedClerkUserId || stored.clerkUserId || undefined,
                    source: effectiveSessionSource,
                    clientSlug: effectiveClientSlug,
                    offeringSlug: sessionOffering,
                }).catch(() => {});
            } else {
                return res.status(404).json({
                    jsonrpc: '2.0',
                    id: (req.body && typeof req.body === 'object' && 'id' in req.body) ? (req.body as any).id : null,
                    error: {
                        code: -32001,
                        message: 'Session not found or expired. Re-initialization required.',
                    }
                });
            }
        } else if (!sessionId && req.method === 'POST') {
            const body = req.body;
            const clientInfo = body?.params?.clientInfo;
            const declaredClientSlug = normalizeClientSlug(clientInfo?.name, clientInfo?.version);
            const clientSlug = declaredClientSlug || (isChatGptUa ? 'chatgpt' : (isClaudeUa ? 'claude' : ''));
            if (body?.method === 'initialize') {
                // Directory connector policy: All offering routes require authentication — Clerk OAuth,
                // an API key, or a /c/<token> connection URL. An anonymous handshake gets
                // 401 + WWW-Authenticate (RFC 9728) so MCP clients auto-start the OAuth
                // flow. Set MCP_ALLOW_ANONYMOUS=true to re-open the anonymous trial lane.
                if (!isSpt && !apiKey && process.env.MCP_ALLOW_ANONYMOUS !== 'true') {
                    return sendAuth401(res, {
                        offeringSlug,
                        message: 'Authentication required. Connect via OAuth, or use your personal connection URL or API key from https://app.fodda.ai.',
                        invalidToken: false,
                        id: body?.id ?? null,
                    });
                }
                // For an SPT (anonymous) session: validate the token ONCE now (no charge)
                // so we can refuse a task the SPT can't cover before running it. Reject the
                // connection if the token is bad/unfunded.
                //
                // Directory connector policy: SPT lane is disabled on this endpoint when
                // ENABLE_SPT !== 'true'. The listed connector is OAuth + account credits only.
                let sptInfo: { token: string; maxAmountCents: number | null; prices: Record<string, number> } | null = null;
                if (isSpt) {
                    if (process.env.ENABLE_SPT !== 'true') {
                        return res.status(401).json({
                            jsonrpc: '2.0',
                            error: { code: -32000, message: 'SPT payment tokens are not accepted on this endpoint. Connect via OAuth at https://app.fodda.ai.' },
                            id: body?.id ?? null,
                        });
                    }
                    const v = await validateSpt(spt);
                    if (!v.valid) {
                        return res.status(402).json({
                            jsonrpc: '2.0',
                            error: { code: -32002, message: `SPT validation failed: ${v.error || 'invalid token'}` },
                            id: body?.id ?? null,
                        });
                    }
                    sptInfo = { token: spt, maxAmountCents: v.max_amount_cents, prices: v.prices };
                }
                // Wrap foddaRequest. SPT sessions authenticate the internal fan-out with the
                // internal service key (the SPT is spent ONCE at settlement, never on fan-out);
                // otherwise bake in source attribution.
                const boundFoddaRequest = isSpt
                    ? (((m: any, p: any, _k: any, u: any, b?: any, r?: any, _s?: any, sptArg?: any) => foddaRequest(m, p, sptArg ? '' : internalKey, u, b, r, isInternalTest ? 'mcp-internal-test' : 'spt', sptArg, clientSlug || undefined)) as typeof foddaRequest)
                    : (((m: any, p: any, k: any, u: any, b?: any, r?: any) => foddaRequest(m, p, k, u, b, r, source || undefined, undefined, clientSlug || undefined)) as typeof foddaRequest);
                const effectiveSessionSource = source || clientSlug || declaredClientSlug || undefined;
                const server = await createServer(apiKey, userId, boundFoddaRequest, waverunnerRequest, storeWidget, getServiceUrl, entryId, sptInfo ?? undefined, allowedTools, effectiveSessionSource, clientSlug || declaredClientSlug || undefined, identityTrusted, resolvedClerkUserId || undefined);
                transport = new StreamableHTTPServerTransport({
                    sessionIdGenerator: () => crypto.randomUUID(),
                    onsessioninitialized: (sid) => {
                        console.error(`Session created: ${sid} (source: ${source || 'none'}, client: ${clientSlug || 'unknown'})`);
                        transports.set(sid, transport);
                        sessionApiKeys.set(sid, apiKey);
                        sessionUserIds.set(sid, userId);
                        sessionCreatedAt.set(sid, Date.now()); // C2: track creation time
                        if (source) sessionSources.set(sid, source);
                        if (clientSlug) sessionClients.set(sid, clientSlug);
                        if (sptInfo) sessionSpts.set(sid, sptInfo);
                        if (apiKey) {
                            storeSession(sid, {
                                apiKey,
                                userId,
                                clerkUserId: resolvedClerkUserId || undefined,
                                source: source || '',
                                clientSlug: clientSlug || '',
                                offeringSlug: offeringSlug || '',
                            }).catch((err) => {
                                console.warn(`[sessionStore] Failed to save session ${sid}:`, err?.message);
                            });
                        }
                    }
                });
                transport.onclose = () => {
                    const sid = (transport as any).sessionId;
                    if (sid) {
                        transports.delete(sid);
                        sessionApiKeys.delete(sid);
                        sessionUserIds.delete(sid);
                        sessionSources.delete(sid);
                        sessionClients.delete(sid);
                        sessionSpts.delete(sid);
                        sessionCreatedAt.delete(sid); // C2: clean up creation time
                    }
                };
                await server.connect(transport as any);
            } else {
                // Non-initialize POST without an existing sessionId:
                // Support stateless single-shot JSON-RPC execution (e.g. direct tools/list via curl or script)
                if (!isSpt && !apiKey && process.env.MCP_ALLOW_ANONYMOUS !== 'true') {
                    return sendAuth401(res, {
                        offeringSlug,
                        message: 'Authentication required. Connect via OAuth, or use your personal connection URL or API key from https://app.fodda.ai.',
                        invalidToken: false,
                        id: body?.id ?? null,
                    });
                }

                let sptInfo: { token: string; maxAmountCents: number | null; prices: Record<string, number> } | null = null;
                if (isSpt) {
                    if (process.env.ENABLE_SPT !== 'true') {
                        return res.status(401).json({
                            jsonrpc: '2.0',
                            error: { code: -32000, message: 'SPT payment tokens are not accepted on this endpoint. Connect via OAuth at https://app.fodda.ai.' },
                            id: body?.id ?? null,
                        });
                    }
                    const v = await validateSpt(spt);
                    if (!v.valid) {
                        return res.status(402).json({
                            jsonrpc: '2.0',
                            error: { code: -32002, message: `SPT validation failed: ${v.error || 'invalid token'}` },
                            id: body?.id ?? null,
                        });
                    }
                    sptInfo = { token: spt, maxAmountCents: v.max_amount_cents, prices: v.prices };
                }

                const boundFoddaRequest = isSpt
                    ? (((m: any, p: any, _k: any, u: any, b?: any, r?: any, _s?: any, sptArg?: any) => foddaRequest(m, p, sptArg ? '' : internalKey, u, b, r, isInternalTest ? 'mcp-internal-test' : 'spt', sptArg, clientSlug || undefined)) as typeof foddaRequest)
                    : (((m: any, p: any, k: any, u: any, b?: any, r?: any) => foddaRequest(m, p, k, u, b, r, source || undefined, undefined, clientSlug || undefined)) as typeof foddaRequest);
                const effectiveSessionSource = source || clientSlug || declaredClientSlug || undefined;
                const server = await createServer(apiKey, userId, boundFoddaRequest, waverunnerRequest, storeWidget, getServiceUrl, entryId, sptInfo ?? undefined, allowedTools, effectiveSessionSource, clientSlug || declaredClientSlug || undefined, identityTrusted, resolvedClerkUserId || undefined);
                transport = new StreamableHTTPServerTransport();
                await server.connect(transport as any);
            }
        } else {
            return res.status(404).json({
                jsonrpc: '2.0',
                error: { code: -32001, message: 'Session not found' },
                id: null
            });
        }

        // Ensure Accept includes both application/json and text/event-stream (required by MCP SDK Streamable HTTP transport)
        const currentAccept = (req.headers['accept'] || '').toString();
        const needed: string[] = [];
        if (!currentAccept.includes('application/json')) needed.push('application/json');
        if (!currentAccept.includes('text/event-stream')) needed.push('text/event-stream');
        if (needed.length > 0) {
            req.headers['accept'] = currentAccept ? `${currentAccept}, ${needed.join(', ')}` : 'application/json, text/event-stream';
            const idx = req.rawHeaders?.findIndex((h: string) => h.toLowerCase() === 'accept');
            if (idx !== undefined && idx >= 0 && req.rawHeaders) {
                req.rawHeaders[idx + 1] = req.headers['accept'] as string;
            } else if (req.rawHeaders) {
                req.rawHeaders.push('Accept', req.headers['accept'] as string);
            }
        }

        await transport!.handleRequest(req, res, req.body);
    } catch (error) {
        console.error('Error:', error);
        if (!res.headersSent) res.status(500).json({ error: 'Internal server error' });
    }
});

// Favicon — required for Anthropic Connectors Directory (Google favicon API)
const FAVICON_SVG = 'https://ucarecdn.com/e3ce77f2-661e-48a1-a294-c7c01039aed4/foddaminilogo.svg';
const FAVICON_PNG = 'https://ucarecdn.com/6e7893d7-6b14-426b-83bc-574a3f72d6bc/foddafavicon.png';

app.get('/favicon.ico', (_req, res) => { res.redirect(301, FAVICON_PNG); });
app.get('/favicon.svg', (_req, res) => { res.redirect(301, FAVICON_SVG); });

// Root — minimal HTML so Google's favicon crawler can find the icon
app.get('/', (_req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.send(`<!DOCTYPE html>
<html><head>
<title>Fodda MCP Server</title>
<link rel="icon" type="image/png" href="${FAVICON_PNG}">
<link rel="icon" type="image/svg+xml" href="${FAVICON_SVG}">
</head><body>
<h1>Fodda MCP Server v${MCP_SERVER_VERSION}</h1>
<p>Expert-curated knowledge graphs for AI agents.</p>
<p>Connect via <a href="https://app.fodda.ai">app.fodda.ai</a></p>
</body></html>`);
});

app.get('/health', (_req, res) => res.json({ status: 'ok', version: MCP_SERVER_VERSION, queryCache: getCacheStats() }));

// ---------------------------------------------------------------------------
// A2A Protocol Endpoint — agent-to-agent task delegation
// ---------------------------------------------------------------------------

registerA2ARoute(app, foddaRequest, waverunnerRequest);
registerA2ARoute(x402Router, foddaRequest, waverunnerRequest, { payments: true });

// AgentFacts (NANDA) identity document — projection of the A2A card + version
registerAgentFactsRoute(app, getServiceUrl);

if (process.env.PORT) {
    const PORT = parseInt(process.env.PORT);
    Promise.all([
        initCatalogCache(),
        initPricingCache(),
    ]).then(() => {
        app.listen(PORT, () => console.error(`Fodda MCP server v${MCP_SERVER_VERSION} on port ${PORT}`));
    }).catch(() => {
        // Start anyway with hardcoded fallbacks if cache init fails
        console.error('[startup] Cache init failed — using hardcoded fallbacks');
        app.listen(PORT, () => console.error(`Fodda MCP server v${MCP_SERVER_VERSION} on port ${PORT} (fallback mode)`));
    });
} else {
    // Stdio mode: invoked when PORT is omitted (Glama mcp-proxy, Claude Desktop, local stdio CLI)
    import('@modelcontextprotocol/sdk/server/stdio.js').then(({ StdioServerTransport }) => {
        Promise.all([
            initCatalogCache(),
            initPricingCache(),
        ]).then(async () => {
            const apiKey = process.env.FODDA_API_KEY || '';
            const server = await createServer(apiKey, 'stdio-user', foddaRequest, waverunnerRequest, storeWidget, getServiceUrl);
            const transport = new StdioServerTransport();
            await server.connect(transport);
            console.error(`Fodda MCP server v${MCP_SERVER_VERSION} connected via stdio`);
        }).catch(async (err) => {
            console.error('[startup] Stdio fallback:', err);
            const server = await createServer('', 'stdio-user', foddaRequest, waverunnerRequest, storeWidget, getServiceUrl);
            const transport = new StdioServerTransport();
            await server.connect(transport);
        });
    });
}

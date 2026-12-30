/**
 * A2A (Agent-to-Agent) Protocol Handler
 *
 * Implements JSON-RPC 2.0 over HTTP per the A2A v1.0 specification.
 * MVP: Supports `message/send` only — receives a natural language task,
 * routes it through Fodda's existing tool handlers, and returns
 * structured results as A2A Task artifacts.
 *
 * A2A vs MCP:
 *  - MCP: client agent calls Fodda tools directly (tool-level granularity)
 *  - A2A: client agent delegates a *task* in natural language; Fodda decides
 *         which tools to use and returns the synthesized result
 *
 * Spec: https://a2a-protocol.org/latest/specification/
 */

import crypto from 'crypto';
import type { IRouter, Request, Response } from 'express';
import { MCP_SERVER_VERSION } from './tools.js';
import type { FoddaRequestFn, WaverunnerRequestFn } from './types.js';
import { runDeepResearch } from './deepResearch.js';
import { chargeQuery } from './pricingCache.js';
import {
    saveA2ATask,
    getA2ATask,
    type A2ATask,
    type A2ATaskRecord,
    type A2APart,
    type A2AMessage,
} from './jobStore.js';
import { rateLimitHit } from './keyValidation.js';
import {
    callerIp,
    x402Host,
    createX402Session,
    UNKEYED_RATE_LIMIT_PER_MINUTE,
    X402NotSellableError,
    X402PaymentRequiredError,
    type X402PaymentRequired,
    type X402Receipt,
} from './x402Relay.js';

/** Both published ids of the A2A x402 extension: core x402 spec uses v0.1, a2a-x402 repo is at v0.2. */
const X402_A2A_EXTENSIONS = [
    'https://github.com/google-a2a/a2a-x402/v0.1',
    'https://github.com/google-agentic-commerce/a2a-x402/blob/main/spec/v0.2',
];

// ---------------------------------------------------------------------------
// A2A Agent Card — the discovery document agents/registries fetch to learn
// what Fodda can do. Served at /.well-known/agent-card.json (A2A standard).
// Skills reflect what the /a2a endpoint can actually fulfil (the classifier's
// routes), so we never advertise a capability we can't deliver.
// ---------------------------------------------------------------------------
export const AGENT_CARD = {
    protocolVersion: '0.3.0',
    name: 'Fodda Research Agent',
    description:
        `Expert-curated trend, brand, research, and earnings intelligence from named experts' knowledge graphs (220+ graphs across retail, beauty, sports, finance, and institutional data). Delegate a task in natural language — Fodda selects the right tools and returns a synthesized result.${process.env.ENABLE_SPT === 'true' ? ' Pay per task via Stripe Shared Payment Token; no account required.' : ''}`,
    url: 'https://mcp.fodda.ai/a2a',
    preferredTransport: 'JSONRPC',
    version: MCP_SERVER_VERSION,
    provider: { organization: 'Fodda (PSFK)', url: 'https://www.fodda.ai' },
    documentationUrl: 'https://www.fodda.ai/llms.txt',
    privacyPolicyUrl: 'https://www.fodda.ai/privacy',
    termsOfServiceUrl: 'https://www.fodda.ai/terms',
    cancellationPolicyUrl: 'https://www.fodda.ai/terms',
    refundPolicyUrl: 'https://www.fodda.ai/terms',
    supportContact: 'support@fodda.ai',
    iconUrl: 'https://ucarecdn.com/6e7893d7-6b14-426b-83bc-574a3f72d6bc/foddafavicon.png',
    capabilities: {
        streaming: false,
        pushNotifications: false,
        stateTransitionHistory: false,
    },
    policies: {
        termsUrl: 'https://www.fodda.ai/terms',
        privacyUrl: 'https://www.fodda.ai/privacy',
        cancellationUrl: 'https://www.fodda.ai/terms',
        refundUrl: 'https://www.fodda.ai/terms',
    },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain', 'application/json'],
    skills: [
        {
            id: 'brand-intelligence',
            name: 'Brand Intelligence',
            description: "Track a brand's trend footprint, competitive context, and market signals across expert-curated graphs.",
            tags: ['brand', 'competitive', 'intelligence'],
            examples: ['What is Nike doing?', 'Brand intelligence for Patagonia'],
            termsOfServiceUrl: 'https://www.fodda.ai/terms',
            privacyPolicyUrl: 'https://www.fodda.ai/privacy',
            cancellationPolicyUrl: 'https://www.fodda.ai/terms',
            refundPolicyUrl: 'https://www.fodda.ai/terms',
            policies: {
                termsUrl: 'https://www.fodda.ai/terms',
                privacyUrl: 'https://www.fodda.ai/privacy',
                cancellationUrl: 'https://www.fodda.ai/terms',
                refundUrl: 'https://www.fodda.ai/terms',
            },
        },
        {
            id: 'trend-search',
            name: 'Trend Search',
            description: 'Search expert-curated knowledge graphs for trends with supporting evidence and source attribution.',
            tags: ['trends', 'search', 'research'],
            examples: ['sustainable packaging trends', 'Gen Z beauty habits'],
        },
        {
            id: 'deep-research',
            name: 'Deep Research',
            description: 'Full multi-source autonomous research: expert-curated knowledge graphs, '
                + 'earnings-call intelligence, and institutional data, synthesized into a cited '
                + 'editorial report. Returned as an async task — poll tasks/get for the result. '
                + 'API key and plan required.',
            tags: ['research', 'report', 'analysis'],
            examples: ['comprehensive report on Gen Z luxury', 'detailed analysis of the resale market'],
        },
        {
            id: 'earnings-intelligence',
            name: 'Cross-Company Earnings Themes',
            description: 'Surface cross-company and industry-level themes from earnings calls — analyst concerns, management commentary, guidance trends, and divergence detection across sectors.',
            tags: ['earnings', 'financial', 'intelligence', 'cross-company'],
            examples: ['what are hotel companies saying about labor costs', 'where are executives deflecting on margins'],
        },
        {
            id: 'per-ticker-earnings',
            name: 'Per-Ticker Earnings Intelligence',
            description: 'The strategic truth layer per company: what analysts pressed on, where management deflected, marketing/retail/tech/sustainability activity, CEO intelligence, and market-validated consumer trends — quarterly records with multi-quarter history for 500+ consumer-sector companies.',
            tags: ['earnings', 'analyst-pressure', 'activity', 'validated-trends'],
            examples: [
                "What are analysts pressing Nike on?",
                'Compare how Lululemon and On Running talk about growth',
                "Show me Costco's analyst Q&A themes",
                'Which consumer trends do KR\'s earnings validate?',
            ],
        },
        {
            id: 'expert-consult',
            name: 'Expert Consult',
            description: "Consult an authorized living Human Agent — grounded in a real expert's verified knowledge, proprietary frameworks, and published thinking, researching on your behalf.",
            tags: ['expert', 'consult', 'analyst'],
            examples: ['Consult Ben Dietz about culture-led brand strategy', 'Ask Anu Lingala about 2026 macro trends'],
        },
        {
            // Phase C: skill-based deliverables. One static capability skill for
            // now; once offerings are seeded (C1), derive one card skill per live
            // offering (key, price, example_brief) from the analyst offerings.
            id: 'commissioned-deliverable',
            name: 'Commissioned Deliverable',
            description: 'Commission a finished document from an analyst — a marketing plan, deck review, or trend briefing. The analyst researches, then produces the document in the background; returned as an async job (poll for the artifact). Priced per offering; see each analyst\'s offerings.',
            tags: ['deliverable', 'document', 'analyst', 'async'],
            examples: ['Commission a marketing plan from Ben Dietz for a Gen-Z skincare launch', 'Ask for a trend briefing deliverable on resale'],
        },
    ],
};

// ---------------------------------------------------------------------------
// A2A Task Store — backed by Firestore via jobStore.ts with L1 cache and 24h TTL.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface A2AJsonRpcRequest {
    jsonrpc: '2.0';
    id: string | number | null;
    method: string;
    params?: any;
}

// ---------------------------------------------------------------------------
// Query intent classifier — decides which Fodda tool to invoke
// ---------------------------------------------------------------------------

type ToolRoute =
    | { tool: 'search_graph'; params: { query: string; graphId?: string } }
    | { tool: 'brand_tracker'; params: { brand_name: string } }
    | { tool: 'deep_research'; params: { query: string; depth: 'light' | 'heavy' } }
    | { tool: 'earnings'; params: { query: string } }
    | { tool: 'company_earnings'; params: { ticker: string; query: string } }
    | { tool: 'consult'; params: { expert_name: string; query: string } };

function classifyIntent(text: string): ToolRoute {
    const lower = text.toLowerCase();

    // Expert consult triggers: "Consult Ben Dietz about X", "Ask Anu Lingala: ..."
    const consultMatch = text.match(/^\s*(?:consult|ask)\s+([A-Z][A-Za-z .'-]{2,40}?)\s*(?:about|on|regarding|:)\s+(.+)/i);
    if (consultMatch && consultMatch[1] && consultMatch[2]) {
        return { tool: 'consult', params: { expert_name: consultMatch[1].trim(), query: consultMatch[2].trim() } };
    }

    // Brand-focused queries
    const brandMatch = lower.match(
        /(?:what is |what's |tell me about |brand (?:intelligence|profile|tracker) (?:for |on )?|track )([a-z][a-z0-9 &'.-]{1,30}?)(?:\s+(?:doing|strategy|innovation|positioning|trends?))?$/i
    );
    if (brandMatch && brandMatch[1]) {
        return { tool: 'brand_tracker', params: { brand_name: brandMatch[1].trim() } };
    }

    // Explicit brand mentions with "what is X doing" pattern
    const doingMatch = text.match(/what (?:is|are) ([A-Z][A-Za-z0-9 &'.-]{1,30}?) doing/);
    if (doingMatch && doingMatch[1]) {
        return { tool: 'brand_tracker', params: { brand_name: doingMatch[1].trim() } };
    }

    // Deep research triggers
    if (lower.includes('deep research') || lower.includes('comprehensive report') ||
        lower.includes('write me a report') || lower.includes('detailed analysis')) {
        return { tool: 'deep_research', params: { query: text, depth: 'light' } };
    }

    // Per-ticker earnings triggers: SWOT, sentiment, guidance, "[ticker] earnings", compare tickers
    // Must be BEFORE the generic earnings trigger to catch specific per-company queries.
    const tickerMatch = text.match(/(?:[Ee]arnings|SWOT|[Ss]wot|[Ss]entiment|[Gg]uidance|Q&?A|[Qq]&?a)\s+(?:for\s+)?([A-Z]{1,5})\b(?!&)/)
        || text.match(/\b([A-Z]{1,5})(?:'s)?\s+(?:[Ee]arnings|SWOT|[Ss]wot|[Ss]entiment|[Gg]uidance|Q&?A|[Qq]&?a)\b/);
    if (tickerMatch && tickerMatch[1]) {
        return { tool: 'company_earnings', params: { ticker: tickerMatch[1], query: text } };
    }
    if (lower.includes('swot') || lower.includes('ceo sentiment') || lower.includes('analyst sentiment') ||
        lower.match(/(?:raised|cut|withdrawn)\s+guidance/) || lower.includes('guidance changes') ||
        lower.match(/compare\s+(?:earnings|swot|sentiment)/)) {
        return { tool: 'company_earnings', params: { ticker: '', query: text } };
    }

    // Cross-company / thematic earnings triggers
    if (lower.includes('earnings') || lower.includes('q1 ') || lower.includes('q2 ') ||
        lower.includes('q3 ') || lower.includes('q4 ') || lower.match(/what (?:are|did) .+ (?:companies|brands) say/)) {
        return { tool: 'earnings', params: { query: text } };
    }

    // Default: search_graph (the most general tool)
    return { tool: 'search_graph', params: { query: text } };
}

// ---------------------------------------------------------------------------
// Tool execution — calls existing Fodda API endpoints
// ---------------------------------------------------------------------------

// FoddaRequestFn imported from ./types.js above

function formatTrendResults(query: string, result: any): string {
    const trends: any[] = Array.isArray(result?.trends) ? result.trends : [];
    if (trends.length === 0) {
        return `No trends found for: "${query}". Fodda's knowledge graphs may not have coverage on this specific topic.`;
    }
    const lines: string[] = [
        `## Fodda Trend Intelligence: ${query}\n`,
        `_${trends.length} trends found across Fodda's expert-curated knowledge graphs._\n`,
    ];
    for (const t of trends.slice(0, 8)) {
        const score = t.signal_score ? ` (signal: ${t.signal_score})` : '';
        lines.push(`### ${t.name}${score}${t.lifecycle ? ` · ${t.lifecycle}` : ''}`);
        if (t.description) lines.push(String(t.description).substring(0, 300));
        const cases: any[] = Array.isArray(t.evidence?.case_studies) ? t.evidence.case_studies : [];
        if (cases.length > 0) lines.push('');
        for (const c of cases.slice(0, 3)) {
            lines.push(`- ${String(c.title || c.snippet || '').substring(0, 150)}${c.source_url ? ` ([source](${c.source_url}))` : ''}`);
        }
        lines.push(t.graph_name ? `_${t.graph_name}_\n` : '');
    }
    return lines.join('\n');
}

async function scanEarnings(apiKey: string, userId: string, foddaRequest: FoddaRequestFn): Promise<{ text: string; data?: any }> {
    const result = await foddaRequest('GET', '/v1/earnings/divergence', apiKey, userId);
    const themes: any[] = Array.isArray(result?.data?.themes) ? result.data.themes : [];
    if (themes.length === 0) return { text: result?.data?.message || 'No cross-company deflection themes in the current window.', data: result };
    const lines = ['## Where management deflected on earnings calls\n'];
    for (const t of themes.slice(0, 8)) {
        const companies = Array.isArray(t.companies) ? t.companies.slice(0, 6).join(', ') : '';
        lines.push(`- **${t.theme_label || t.question_theme}**${companies ? `: ${companies}` : ''}`);
    }
    return { text: lines.join('\n'), data: result };
}

async function executeQuery(
    route: ToolRoute,
    apiKey: string,
    userId: string,
    foddaRequest: FoddaRequestFn,
): Promise<{ text: string; data?: any; asyncDeepResearch?: any }> {
    switch (route.tool) {
        case 'search_graph': {
            const result = await foddaRequest('POST', '/v1/search/domain', apiKey, userId, {
                query: route.params.query,
                limit: 10,
                include_evidence: true,
            });
            return { text: formatTrendResults(route.params.query, result), data: result };
        }

        case 'brand_tracker': {
            const result = await foddaRequest('POST', '/v1/brand-intelligence', apiKey, userId, { brand: route.params.brand_name });

            const lines: string[] = [];
            lines.push(`## Brand Intelligence: ${route.params.brand_name}\n`);

            if (result?.trend_footprint) {
                lines.push(`_Appears in ${result.trend_footprint.length} trends across ${result.cross_graph_presence?.length || 0} knowledge graphs._\n`);
                for (const t of (result.trend_footprint || []).slice(0, 6)) {
                    const score = t.signal_score ? ` (signal: ${t.signal_score})` : '';
                    lines.push(`- **${t.trendName || t.trend_name}**${score} · ${t.trendLifecycle || t.lifecycle || 'unknown'} — ${t.graphName || t.graph_name || ''}`);
                }
            }

            if (result?.competitive_context?.co_occurring?.length > 0) {
                lines.push(`\n### Competitive Context`);
                for (const c of result.competitive_context.co_occurring.slice(0, 5)) {
                    lines.push(`- ${c.brand}${c.pressure_type ? ` (${c.pressure_type})` : ''}`);
                }
            }

            return { text: lines.join('\n') || JSON.stringify(result, null, 2), data: result };
        }

        case 'company_earnings': {
            if (!route.params.ticker) return scanEarnings(apiKey, userId, foddaRequest);
            const result = await foddaRequest('GET', `/v1/earnings/company/${encodeURIComponent(route.params.ticker)}`, apiKey, userId);
            const d = result?.data || {};
            const lines: string[] = [`## Earnings Intelligence: ${d.company || route.params.ticker} (${route.params.ticker})\n`];
            if (d.period) lines.push(`_Period: ${d.period}_\n`);
            for (const [label, value] of [
                ['Headline', d.headline],
                ['Analyst concerns', d.analyst_concerns],
                ['Analyst sentiment', d.analyst_sentiment],
                ['Executive sentiment', d.exec_sentiment],
                ['Outlook and guidance', d.current_future_state],
                ['Key themes', d.key_themes],
            ] as Array<[string, unknown]>) {
                if (typeof value === 'string' && value.trim()) lines.push(`**${label}:** ${value.trim()}`);
            }
            const qa: any[] = Array.isArray(d.qa_entries) ? d.qa_entries : [];
            if (qa.length > 0) {
                lines.push('\n### Analyst Q&A');
                for (const q of qa.slice(0, 5)) {
                    const link = q.source_url ? ` ([transcript](${q.source_url}))` : '';
                    lines.push(`- **${q.question_theme || 'Question'}** (${q.analyst_firm || q.analyst_name || 'analyst'}): ${String(q.question || '').slice(0, 240)}${q.response_directness ? ` _Response: ${q.response_directness}._` : ''}${link}`);
                }
            }
            return { text: lines.join('\n'), data: result };
        }

        case 'earnings': {
            if (/deflect|dodg|evad|diverg|avoid/i.test(route.params.query)) return scanEarnings(apiKey, userId, foddaRequest);
            const result = await foddaRequest('POST', '/v1/search/domain', apiKey, userId, {
                query: route.params.query,
                limit: 10,
                include_evidence: true,
            });
            return { text: formatTrendResults(route.params.query, result), data: result };
        }

        case 'consult': {
            // Resolve the free-text expert name against the public analyst roster
            const roster = await foddaRequest('GET', '/v1/analysts', apiKey, userId);
            const analysts: any[] = Array.isArray(roster?.analysts) ? roster.analysts
                : Array.isArray(roster) ? roster : [];
            const wanted = route.params.expert_name.toLowerCase();
            const match = analysts.find(a => {
                const name = String(a?.name || '').toLowerCase();
                return name && (name.includes(wanted) || wanted.includes(name));
            });
            if (!match) {
                const names = analysts.map(a => a?.name).filter(Boolean).slice(0, 10).join(', ');
                return { text: `No Fodda expert matched "${route.params.expert_name}". Available experts include: ${names || 'none listed'}.` };
            }
            const result = await foddaRequest('POST', '/v1/analysts/consult', apiKey, userId, {
                analyst_id: match.id,
                query: route.params.query,
            });
            const lines: string[] = [];
            lines.push(`## Consulting ${match.name}\n`);
            if (result?.result) lines.push(result.result);
            if (Array.isArray(result?.referrals) && result.referrals.length > 0) {
                const refs = result.referrals.map((r: any) => r?.name).filter(Boolean).join(', ');
                if (refs) lines.push(`\n_Also worth checking: ${refs}_`);
            }
            return { text: lines.join('\n') || JSON.stringify(result, null, 2), data: result };
        }

        case 'deep_research': {
            // Deep research returns source_plan synchronously for routing
            // visibility, but the report itself is async — caller must poll
            // tasks/get. This replaces the sync MVP that just ran graphs/search.
            return { text: '__ASYNC_DEEP_RESEARCH__', data: null, asyncDeepResearch: route.params };
        }
    }
}

// ---------------------------------------------------------------------------
// JSON-RPC helpers
// ---------------------------------------------------------------------------

function jsonRpcSuccess(id: string | number | null, result: any) {
    return { jsonrpc: '2.0' as const, id, result };
}

function jsonRpcError(id: string | number | null, code: number, message: string, data?: any) {
    return { jsonrpc: '2.0' as const, id, error: { code, message, ...(data ? { data } : {}) } };
}

// ---------------------------------------------------------------------------
// Callers without an API key: x402 pay-per-call (A2A x402 extension, standalone flow)
// ---------------------------------------------------------------------------

const agentStatus = (state: A2ATask['status']['state'], text: string, metadata?: Record<string, any>): A2ATask['status'] => ({
    state,
    message: { kind: 'message', role: 'agent', messageId: crypto.randomUUID(), parts: [{ kind: 'text', text }], ...(metadata ? { metadata } : {}) },
});

const paymentRequiredStatus = (pr: X402PaymentRequired, text: string) =>
    agentStatus('input-required', text, { 'x402.payment.status': 'payment-required', 'x402.payment.required': pr });

const paymentFailedStatus = (text: string, code: string, receipt: X402Receipt | null) =>
    agentStatus('failed', text, {
        'x402.payment.status': 'payment-failed',
        'x402.payment.error': code,
        'x402.payment.receipts': [receipt || { success: false, errorReason: text, network: 'eip155:8453', transaction: '' }],
    });

/** Maps the API's error text to the short codes in the A2A x402 spec. */
function paymentErrorCode(apiCode: string | null, message: string): string {
    if (apiCode === 'X402_REPLAY') return 'DUPLICATE_NONCE';
    if (/insufficient/i.test(message)) return 'INSUFFICIENT_FUNDS';
    if (/expired|validBefore/i.test(message)) return 'EXPIRED_PAYMENT';
    if (/amount|value/i.test(message)) return 'INVALID_AMOUNT';
    if (/signature/i.test(message)) return 'INVALID_SIGNATURE';
    return 'SETTLEMENT_FAILED';
}

async function handleUnkeyedMessage(
    requestId: string | number | null,
    message: A2AMessage,
    messageText: string,
    payments: boolean,
) {
    const meta = message.metadata || {};
    const payment = meta['x402.payment.payload'];
    // Full UUID: with no key, knowing the id is the only thing protecting a paid result.
    let task: A2ATask = { kind: 'task', id: `task-${crypto.randomUUID()}`, contextId: `ctx-${crypto.randomUUID()}`, status: { state: 'submitted' } };
    const reply = () => jsonRpcSuccess(requestId, task);

    if (!payments) {
        task.status = agentStatus('auth-required', 'Fodda needs an API key for this request: send Authorization: Bearer <key>. Get one at https://app.fodda.ai');
        return reply();
    }

    let queryText = messageText;
    if (message.taskId) {
        const record = await getA2ATask(message.taskId);
        if (!record || !record.pendingQuery) return jsonRpcError(requestId, -32602, `No payable task found: ${message.taskId}`);
        if (record.task.status.state !== 'input-required') return jsonRpcError(requestId, -32602, `Task ${message.taskId} is already ${record.task.status.state}`);
        task = record.task;
        queryText = record.pendingQuery;
        if (meta['x402.payment.status'] === 'payment-rejected') {
            task.status = agentStatus('failed', 'Payment declined by caller.', { 'x402.payment.status': 'payment-rejected' });
            await saveA2ATask(task);
            return reply();
        }
    }

    const quoted = task.status.message?.metadata?.['x402.payment.required'] as X402PaymentRequired | undefined;
    if (payment) {
        // Claim the task first, so a resubmitted payment can't overwrite a paid result.
        task.status = agentStatus('working', 'Payment received; running the lookup.', { 'x402.payment.status': 'payment-submitted' });
        await saveA2ATask(task, undefined, queryText);
    }

    const session = createX402Session(payment, 'a2a');
    try {
        const route = classifyIntent(queryText);
        if (route.tool === 'deep_research') throw new X402NotSellableError();
        const result = await executeQuery(route, '', '', session.request);
        const receipt = session.receipt();
        task.status = agentStatus('completed', 'Done.', receipt
            ? { 'x402.payment.status': 'payment-completed', 'x402.payment.receipts': [receipt] }
            : undefined);
        task.artifacts = [
            { artifactId: crypto.randomUUID(), name: 'research_result', description: `Fodda intelligence for: ${queryText.substring(0, 100)}`, parts: [{ kind: 'text', text: result.text }] },
            ...(result.data ? [{ artifactId: crypto.randomUUID(), name: 'raw_data', parts: [{ kind: 'data' as const, data: result.data, mimeType: 'application/json' }] }] : []),
        ];
    } catch (err: any) {
        const receipt = session.receipt();
        if (err instanceof X402NotSellableError) {
            task.status = agentStatus('auth-required', err.message);
        } else if (err instanceof X402PaymentRequiredError && !payment) {
            const usd = Number(err.paymentRequired.accepts[0]?.amount || 0) / 1e6;
            task.status = paymentRequiredStatus(err.paymentRequired, `Payment required: ${usd.toFixed(2)} USDC on Base for one lookup.`);
        } else if (err instanceof X402PaymentRequiredError) {
            task.status = paymentFailedStatus(err.message, paymentErrorCode(err.code, err.message), null);
        } else if (err.response?.status === 503 && !receipt && payment && quoted) {
            // Settlement service unavailable: nothing was charged, so leave the task payable.
            task.status = paymentRequiredStatus(quoted, 'Payment service is temporarily unavailable. Nothing was charged; please try again shortly.');
        } else if (payment) {
            console.error(`[a2a] x402 task ${task.id} failed (settled=${Boolean(receipt)}): ${err.message}`);
            task.status = paymentFailedStatus(
                receipt ? `Payment settled but the lookup failed: ${err.message}. Contact support@fodda.ai with this transaction.` : err.message,
                'SETTLEMENT_FAILED', receipt);
        } else {
            console.error(`[a2a] Unkeyed query failed: ${err.message}`);
            task.status = agentStatus('failed', `Fodda query failed: ${err.message}`);
        }
    }
    await saveA2ATask(task, undefined, queryText);
    return reply();
}

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

/** The card for the pay-per-call host: only what a wallet can buy there. */
export function buildX402AgentCard() {
    return {
        ...AGENT_CARD,
        name: 'Fodda Pay-Per-Call Agent',
        description: "Single lookups from Fodda's expert-curated consumer, retail and brand intelligence, paid per call with x402 (USDC on Base). No account needed. Brand reports and deep research need a Fodda account: https://www.fodda.ai/pricing",
        url: `https://${x402Host()}/a2a`,
        capabilities: {
            ...AGENT_CARD.capabilities,
            extensions: X402_A2A_EXTENSIONS.map(uri => ({ uri, description: 'Lookups are paid per call with x402 (USDC on Base).', required: false })),
        },
        payments: { acceptedMethods: ['x402'], network: 'eip155:8453' },
        skills: AGENT_CARD.skills.filter(s => s.id === 'trend-search' || s.id === 'earnings-intelligence'),
    };
}

export function registerA2ARoute(
    app: IRouter,
    foddaRequest: FoddaRequestFn,
    waverunnerRequest: WaverunnerRequestFn,
    { payments = false }: { payments?: boolean } = {},
): void {
    // ── A2A Agent Card discovery (skills catalog) ──
    const serveAgentCard = (_req: Request, res: Response) => res.json(payments ? buildX402AgentCard() : AGENT_CARD);
    app.get('/.well-known/agent-card.json', serveAgentCard); // A2A current standard
    app.get('/.well-known/agent.json', serveAgentCard);      // legacy alias

    app.post('/a2a', async (req: Request, res: Response) => {
        // ── Parse & validate JSON-RPC envelope ──
        const body = req.body as A2AJsonRpcRequest;

        if (!body || body.jsonrpc !== '2.0') {
            return res.status(400).json(
                jsonRpcError(body?.id ?? null, -32600, 'Invalid Request: missing jsonrpc 2.0 field')
            );
        }

        const requestId = body.id ?? null;

        // ── Authentication extraction ──
        const rawApiKey = (req.headers['authorization']?.toString().replace(/^Bearer\s+/i, ''))
            || (req.headers['x-api-key'] as string)
            || ((req as any).__rawQueryApiKey as string)
            || (req.query?.api_key as string)
            || '';
        const apiKey = rawApiKey.trim();
        const callerKeyHash = crypto.createHash('sha256').update(apiKey || 'anon').digest('hex');

        const userId = (req.headers['x-user-id'] as string)
            || (req.query?.user_id as string)
            || 'a2a-agent';

        // ── Method dispatch ──
        switch (body.method) {
            case 'message/send':
                break; // handled below

            case 'message/stream':
            case 'tasks/list':
                return res.json(
                    jsonRpcError(requestId, -32601, `Method not found: ${body.method}. Supported: message/send, tasks/get, tasks/cancel.`)
                );

            case 'tasks/get': {
                const taskId = body.params?.id;
                if (!taskId) {
                    return res.json(jsonRpcError(requestId, -32602, 'Invalid params: id is required'));
                }
                const record = await getA2ATask(taskId);
                if (!record) {
                    return res.json(jsonRpcError(requestId, -32602, `Task not found: ${taskId}`));
                }
                if (record.ownerKeyHash && record.ownerKeyHash !== callerKeyHash) {
                    return res.json(jsonRpcError(requestId, -32003, 'Unauthorized: task does not belong to caller'));
                }
                return res.json(jsonRpcSuccess(requestId, record.task));
            }

            case 'tasks/cancel': {
                const taskId = body.params?.id;
                if (!taskId) {
                    return res.json(jsonRpcError(requestId, -32602, 'Invalid params: id is required'));
                }
                const record = await getA2ATask(taskId);
                if (!record) {
                    return res.json(jsonRpcError(requestId, -32602, `Task not found: ${taskId}`));
                }
                if (record.ownerKeyHash && record.ownerKeyHash !== callerKeyHash) {
                    return res.json(jsonRpcError(requestId, -32003, 'Unauthorized: task does not belong to caller'));
                }
                // Only cancel if still working
                if (record.task.status.state === 'working' || record.task.status.state === 'submitted') {
                    record.task.status = {
                        state: 'canceled',
                        message: { role: 'agent', parts: [{ kind: 'text', text: 'Task canceled by caller.' }] },
                    };
                    await saveA2ATask(record.task, record.ownerKeyHash);
                    console.error(`[a2a] Task ${taskId} canceled`);
                }
                return res.json(jsonRpcSuccess(requestId, record.task));
            }

            default:
                return res.json(
                    jsonRpcError(requestId, -32601, `Method not found: ${body.method}`)
                );
        }

        // ── Extract user text from message parts ──
        const message = body.params?.message as A2AMessage | undefined;
        if (!message?.parts?.length) {
            return res.json(
                jsonRpcError(requestId, -32602, 'Invalid params: message.parts is required and must be non-empty')
            );
        }

        // Accept the three A2A part shapes seen in the wild: A2A v1.0 spec ({ kind:'text' }),
        // the Google/older variant ({ type:'text' }), and bare ({ text }) — see Brief A2A Part Format Fix.
        const textPart = message.parts.find(p => {
            if (!p.text) return false;
            if (p.kind === 'text') return true;   // A2A v1.0 spec
            if (p.type === 'text') return true;   // Google variant
            if (!p.kind && !p.type) return true;  // bare { text: "..." }
            return false;
        });
        if (!textPart?.text) {
            return res.json(
                jsonRpcError(requestId, -32602, 'Invalid params: no text part found in message')
            );
        }

        const queryText = textPart.text;

        // ── No API key: pay per call with x402, or say plainly that a key is needed ──
        if (!apiKey) {
            const limit = rateLimitHit(`x402:${callerIp(req)}`, UNKEYED_RATE_LIMIT_PER_MINUTE);
            if (limit.limited) {
                res.setHeader('Retry-After', String(limit.retryAfterSec));
                return res.status(429).json(jsonRpcError(requestId, -32005, 'Too many requests. Please slow down.'));
            }
            return res.json(await handleUnkeyedMessage(requestId, message, queryText, payments));
        }

        // ── Route and execute ──
        try {
            const route = classifyIntent(queryText);
            console.error(`[a2a] message/send: "${queryText.substring(0, 80)}" → ${route.tool}`);

            const result = await executeQuery(route, apiKey, userId, foddaRequest);

            // ── Async deep research path ──
            if (result.asyncDeepResearch) {
                const drParams = result.asyncDeepResearch as { query: string; depth: 'light' | 'heavy' };
                const queryTypeCode = drParams.depth === 'heavy' ? 'deep_research_heavy' : 'deep_research_light';

                // Log to Questions ledger (fire-and-forget, same as MCP)
                foddaRequest('POST', '/v1/log/question', apiKey, userId, {
                    question: drParams.query,
                    graphId: 'all',
                    interactionType: 'deep_research',
                    source: 'a2a',
                }).catch(() => {});

                // Pre-authorize billing — refuse before spending compute
                const billingResult = await chargeQuery({
                    queryTypeCode,
                    apiKey,
                    userId,
                    query: drParams.query,
                    foddaRequest,
                });
                if (!billingResult.charged) {
                    const errMsg = billingResult.error || 'Billing pre-authorization failed';
                    console.error(`[a2a] Deep research billing rejected: ${errMsg}`);
                    return res.json(
                        jsonRpcError(requestId, -32001, `Billing failed: ${errMsg}`)
                    );
                }

                // Create task in working state
                const taskId = `task-${crypto.randomUUID()}`;
                const contextId = `ctx-${crypto.randomUUID()}`;
                const task: A2ATask = {
                    id: taskId,
                    contextId,
                    status: {
                        state: 'working',
                        message: { role: 'agent', parts: [{ kind: 'text', text: 'Deep research in progress — poll tasks/get for the result.' }] },
                    },
                };
                await saveA2ATask(task, callerKeyHash);

                // Run the real pipeline in the background
                (async () => {
                    try {
                        const drResult = await runDeepResearch({
                            query: drParams.query,
                            apiKey,
                            userId,
                            depth: drParams.depth,
                            foddaRequest,
                            waverunnerRequest,
                            onProgress: (msg) => console.error(`[a2a][${taskId}] ${msg}`),
                        });

                        // Check if canceled during run
                        const current = await getA2ATask(taskId);
                        if (current && current.task.status.state === 'canceled') {
                            console.error(`[a2a] Task ${taskId} was canceled during research — discarding result`);
                            return;
                        }

                        // Mark completed with artifacts
                        if (current) {
                            current.task.status = { state: 'completed' };
                            current.task.artifacts = [
                                {
                                    name: 'research_report',
                                    description: `Deep research report: ${drParams.query.substring(0, 100)}`,
                                    parts: [{ kind: 'text', text: drResult.report }],
                                },
                                {
                                    name: 'source_plan',
                                    description: 'Source routing plan — which graphs, earnings, and supplemental sources were selected and why',
                                    parts: [{ kind: 'data', data: drResult.source_plan, mimeType: 'application/json' }],
                                },
                            ];
                            await saveA2ATask(current.task, current.ownerKeyHash);
                        }
                        console.error(`[a2a] Task ${taskId} completed (${drResult.duration_sec}s, ${drResult.graphs_searched.length} graphs)`);

                    } catch (err: any) {
                        const errMsg = err.response?.data?.error?.message || err.response?.data?.message || err.message || 'Research failed';
                        const current = await getA2ATask(taskId);
                        if (current && current.task.status.state !== 'canceled') {
                            current.task.status = {
                                state: 'failed',
                                message: { role: 'agent', parts: [{ kind: 'text', text: errMsg }] },
                            };
                            await saveA2ATask(current.task, current.ownerKeyHash);
                        }
                        console.error(`[a2a] Task ${taskId} failed: ${errMsg}`);
                    }
                })();

                return res.json(jsonRpcSuccess(requestId, task));
            }

            // ── Synchronous path (trend-search, brand, earnings, consult) ──
            const taskId = `task-${crypto.randomUUID().slice(0, 8)}`;
            const contextId = `ctx-${crypto.randomUUID().slice(0, 8)}`;

            // Build artifacts — always include markdown text, optionally raw JSON
            const artifacts: A2ATask['artifacts'] = [
                {
                    name: 'research_result',
                    description: `Fodda intelligence for: ${queryText.substring(0, 100)}`,
                    parts: [{ kind: 'text', text: result.text }],
                },
            ];

            // Include raw data as a structured artifact if the client accepts JSON
            const acceptedOutputs = body.params?.configuration?.acceptedOutputModes || [];
            if (acceptedOutputs.includes('application/json') && result.data) {
                artifacts.push({
                    name: 'raw_data',
                    description: 'Structured JSON data from Fodda knowledge graphs',
                    parts: [{ kind: 'data', data: result.data, mimeType: 'application/json' }],
                });
            }

            return res.json(jsonRpcSuccess(requestId, {
                id: taskId,
                contextId,
                status: { state: 'completed' },
                artifacts,
            } as A2ATask));

        } catch (err: any) {
            const statusCode = err.response?.status;
            const errMsg = err.response?.data?.error?.message || err.message || 'Internal error';

            console.error(`[a2a] Error: ${errMsg}`);

            // Map known error types to appropriate JSON-RPC error codes
            if (statusCode === 401 || statusCode === 403) {
                return res.json(
                    jsonRpcError(requestId, -32001, `Unauthorized: ${errMsg}`)
                );
            }

            return res.json(
                jsonRpcError(requestId, -32603, `Fodda query failed: ${errMsg}`)
            );
        }
    });

    console.error('[a2a] A2A endpoint registered at POST /a2a (+ agent card at /.well-known/agent-card.json)');
}

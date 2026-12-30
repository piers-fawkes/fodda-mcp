/**
 * Pay-per-call host (X402_HOST, e.g. pay.fodda.ai): POST /mcp and POST /a2a
 *
 * Kept apart from mcp.fodda.ai on purpose. That is the listed connector: OAuth or key only,
 * no payments. This host needs no account; tools/list is open, and each tool call
 * returns the x402 challenge until the caller attaches a payment in _meta["x402/payment"].
 * Transport: https://github.com/x402-foundation/x402/blob/main/specs/transports-v2/mcp.md
 *
 * Stateless, and each tool makes exactly one API call. Prices are not in tool descriptions;
 * they travel only in the PaymentRequired object.
 */
import { Router, type Express, type Request, type Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { MCP_SERVER_VERSION } from './tools.js';
import { rateLimitHit } from './keyValidation.js';
import { callerIp, createX402Session, isX402Request, UNKEYED_RATE_LIMIT_PER_MINUTE, X402PaymentRequiredError } from './x402Relay.js';

type Call = { method: 'GET' | 'POST'; path: string; body?: any };

async function payAndCall(call: Call, meta: Record<string, unknown> | undefined): Promise<any> {
    const session = createX402Session(meta?.['x402/payment'], 'mcp');
    try {
        const data = await session.request(call.method, call.path, '', '', call.body);
        const receipt = session.receipt();
        return {
            content: [{ type: 'text', text: JSON.stringify(data) }],
            ...(receipt ? { _meta: { 'x402/payment-response': receipt } } : {}),
        };
    } catch (err: any) {
        if (err instanceof X402PaymentRequiredError) {
            return {
                isError: true,
                structuredContent: err.paymentRequired,
                content: [{ type: 'text', text: JSON.stringify(err.paymentRequired) }],
            };
        }
        const receipt = session.receipt();
        console.error(`[x402-mcp] ${call.path} failed (settled=${Boolean(receipt)}): ${err.message}`);
        const suffix = receipt ? ' The payment settled; contact support@fodda.ai with the transaction id.' : '';
        return {
            isError: true,
            content: [{ type: 'text', text: `${err.message}${suffix}` }],
            ...(receipt ? { _meta: { 'x402/payment-response': receipt } } : {}),
        };
    }
}

function createX402McpServer(): McpServer {
    const server = new McpServer({ name: 'fodda-pay-per-call', version: MCP_SERVER_VERSION });
    const annotations = { readOnlyHint: true, openWorldHint: true };

    server.registerTool('get_company_earnings', {
        title: 'Company earnings intelligence',
        description: "What analysts pressed a public consumer company on and how directly management answered, with transcript links. view='record' for the latest quarter, 'qa' for analyst questions and answers, 'history' for prior quarters. Coverage is consumer-sector US-listed companies.",
        inputSchema: {
            ticker: z.string().regex(/^[A-Za-z0-9.-]{1,10}$/).describe('Stock ticker, e.g. NKE'),
            view: z.enum(['record', 'qa', 'history']).default('record'),
        },
        annotations,
    }, ({ ticker, view }, extra) => payAndCall({
        method: 'GET',
        path: `/v1/earnings/company/${encodeURIComponent(ticker.toUpperCase())}${view === 'record' ? '' : `/${view}`}`,
    }, extra._meta));

    server.registerTool('search_trends', {
        title: 'Search consumer and retail trends',
        description: "Find documented consumer, retail and brand trends with case studies and source links. source='domain' for curated trend libraries, 'report' for industry reports.",
        inputSchema: {
            query: z.string().min(2).max(300).describe('Topic in a few words, e.g. refillable beauty packaging'),
            source: z.enum(['domain', 'report']).default('domain'),
            limit: z.number().int().min(1).max(25).default(5),
        },
        annotations,
    }, ({ query, source, limit }, extra) => payAndCall({ method: 'POST', path: `/v1/search/${source}`, body: { query, limit } }, extra._meta));

    server.registerTool('verify_market_claim', {
        title: 'Check a market claim',
        description: 'Check one consumer-market or brand claim against sourced evidence. Returns a verdict with citations.',
        inputSchema: { claim: z.string().min(8).max(600) },
        annotations,
    }, ({ claim }, extra) => payAndCall({ method: 'POST', path: '/v1/verify/claim', body: { claim } }, extra._meta));

    return server;
}

/**
 * Sends every request for X402_HOST to its own router, which never falls through: that host has
 * no OAuth or connector routes, and the connector host has no payment routes. Call before other routes.
 */
export function mountX402Host(app: Express): Router {
    const router = Router();
    registerX402McpRoute(router);
    router.get('/health', (_req, res) => { res.json({ status: 'ok', version: MCP_SERVER_VERSION }); });
    app.use((req, res, next) => {
        if (!isX402Request(req)) return next();
        router(req, res, (err?: any) => {
            if (res.headersSent) return;
            res.status(err ? 500 : 404).json({ error: err ? 'internal_error' : 'not_found', source: 'fodda-mcp' });
        });
    });
    return router;
}

function registerX402McpRoute(router: Router): void {
    router.all('/mcp', async (req: Request, res: Response) => {
        const rpcError = (status: number, code: number, message: string) =>
            res.status(status).json({ jsonrpc: '2.0', id: null, error: { code, message } });
        if (req.method !== 'POST') return rpcError(405, -32000, 'Method not allowed. Use POST.');
        const limit = rateLimitHit(`x402:${callerIp(req)}`, UNKEYED_RATE_LIMIT_PER_MINUTE);
        if (limit.limited) {
            res.setHeader('Retry-After', String(limit.retryAfterSec));
            return rpcError(429, -32005, 'Too many requests. Please slow down.');
        }
        try {
            const server = createX402McpServer();
            const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
            res.on('close', () => { void transport.close(); void server.close(); });
            await server.connect(transport as any);
            await transport.handleRequest(req, res, req.body);
        } catch (err: any) {
            console.error('[x402-mcp] Error:', err?.message);
            if (!res.headersSent) rpcError(500, -32603, 'Internal server error');
        }
    });
}

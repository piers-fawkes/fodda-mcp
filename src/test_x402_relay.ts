/**
 * x402 over A2A and MCP, end to end over HTTP. No network, no real money.
 * A stub API plays the Fodda API's x402 contract (402 + PAYMENT-REQUIRED, PAYMENT-RESPONSE, replay).
 * Run: npx tsx src/test_x402_relay.ts
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');
const accepts = [{ scheme: 'exact', network: 'eip155:8453', amount: '50000', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', payTo: '0xF61c2D34e84C77e0e97eba47dB4A1db32fF225A1', maxTimeoutSeconds: 60, extra: { name: 'USD Coin', version: '2' } }];
const seen: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: string }> = [];
const used = new Set<string>();
let mode: 'ok' | 'down' | 'fail-after-settle' = 'ok';

const api = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => (body += d));
    req.on('end', () => {
        seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
        res.setHeader('content-type', 'application/json');
        const send = (status: number, o: unknown) => { res.statusCode = status; res.end(JSON.stringify(o)); };
        if (req.url === '/v1/analysts') return send(200, { analysts: [{ id: 'ben-dietz', name: 'Ben Dietz' }] });
        const challenge = () => res.setHeader('PAYMENT-REQUIRED', b64({ x402Version: 2, error: 'PAYMENT-SIGNATURE header is required', resource: { url: `https://api.fodda.ai${req.url}` }, accepts }));
        const sig = req.headers['payment-signature'] as string | undefined;
        if (!sig) { challenge(); return send(402, { error: 'X-PAYMENT header is required' }); }
        if (mode === 'down') return send(503, { error: { code: 'X402_FACILITATOR_UNAVAILABLE', message: 'unavailable' } });
        if (used.has(sig)) { challenge(); return send(402, { error: { code: 'X402_REPLAY', message: 'This payment authorization nonce has already been redeemed.' } }); }
        used.add(sig);
        res.setHeader('PAYMENT-RESPONSE', b64({ success: true, transaction: '0x' + 'cd'.repeat(32), network: 'eip155:8453', payer: '0xabc' }));
        if (mode === 'fail-after-settle') return send(500, { error: { code: 'SEARCH_ERROR', message: 'search failed' } });
        if (req.url!.startsWith('/v1/earnings')) return send(200, { data: { company: 'Nike', period: 'Q2 2027', headline: 'H', qa_entries: [] } });
        return send(200, { result: 'consult text', trends: [{ name: 'Refill Rituals', description: 'd', signal_score: 80, graph_name: 'G', evidence: { case_studies: [{ title: 'Case', source_url: 'https://e.com' }] } }] });
    });
});
await new Promise<void>(r => api.listen(0, r));
process.env.FODDA_API_URL = `http://127.0.0.1:${(api.address() as any).port}`;
process.env.X402_HOST = 'pay.test';
process.env.FODDA_MCP_SECRET = 'must-never-leave-this-process';

// Keep tasks in the in-memory cache: this test must not touch Firestore.
const { setDbForTesting } = await import('./sessionStore.js');
const doc = { set: async () => {}, get: async () => ({ exists: false }) };
setDbForTesting({ collection: () => ({ doc: () => doc }) } as any);
const { registerA2ARoute, AGENT_CARD } = await import('./a2aHandler.js');
const { mountX402Host } = await import('./x402Mcp.js');
const { foddaRequest } = await import('./foddaClient.js');
const app = express();
app.use(express.json());
const payRouter = mountX402Host(app);
const noResearch = (async () => { throw new Error('unused'); }) as any;
registerA2ARoute(payRouter, foddaRequest as any, noResearch, { payments: true });
registerA2ARoute(app, foddaRequest as any, (async () => { throw new Error('unused'); }) as any);
const srv = app.listen(0);
const base = `http://127.0.0.1:${(srv.address() as any).port}`;
// node:http, because fetch won't let a caller set Host.
const http1 = (host: string, method: string, path: string, o?: unknown) => new Promise<{ status: number; json: any }>((ok, no) => {
    const r = http.request(base + path, { method, headers: { host, 'content-type': 'application/json', accept: 'application/json, text/event-stream' } }, res => {
        let b = ''; res.on('data', d => (b += d)); res.on('end', () => { let json: any = b; try { json = JSON.parse(b); } catch { /* text */ } ok({ status: res.statusCode!, json }); });
    });
    r.on('error', no); r.end(o === undefined ? undefined : JSON.stringify(o));
});
const post = async (path: string, o: unknown, host = 'pay.test') => (await http1(host, 'POST', path, o)).json;
const send = (text: string, extra: any = {}) => post('/a2a', { jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: { role: 'user', parts: [{ kind: 'text', text }], ...extra } } });
const pay = (taskId: string, n: string) => send('payment', { taskId, metadata: { 'x402.payment.status': 'payment-submitted', 'x402.payment.payload': { x402Version: 2, n } } });

let passed = 0;
const test = async (name: string, fn: () => Promise<void>) => { mode = 'ok'; seen.length = 0; await fn(); passed++; console.log(`ok - ${name}`); };

await test('A2A: unpaid lookup returns input-required with the API challenge', async () => {
    const { result } = await send('refillable beauty packaging');
    assert.equal(result.status.state, 'input-required');
    assert.equal(result.status.message.metadata['x402.payment.status'], 'payment-required');
    assert.deepEqual(result.status.message.metadata['x402.payment.required'].accepts, accepts);
});
await test('A2A: paying the task returns the result and a receipt, for the original question', async () => {
    const { result: t } = await send('refillable beauty packaging');
    const { result } = await pay(t.id, 'a1');
    assert.equal(result.id, t.id);
    assert.equal(result.status.state, 'completed');
    assert.equal(result.status.message.metadata['x402.payment.receipts'][0].success, true);
    assert.match(result.artifacts[0].parts[0].text, /Refill Rituals/);
    assert.equal(JSON.parse(seen.at(-1)!.body).query, 'refillable beauty packaging');
});
await test('A2A: a paid task cannot be overwritten, and a reused payment is refused', async () => {
    const { result: t } = await send('sneaker resale');
    await pay(t.id, 'b1');
    assert.ok((await pay(t.id, 'b1')).error);
    const { result: t2 } = await send('sneaker resale');
    const { result } = await pay(t2.id, 'b1');
    assert.equal(result.status.state, 'failed');
    assert.equal(result.status.message.metadata['x402.payment.error'], 'DUPLICATE_NONCE');
});
await test('A2A: settlement outage leaves the task payable', async () => {
    const { result: t } = await send('sneaker resale');
    mode = 'down';
    assert.equal((await pay(t.id, 'c1')).result.status.state, 'input-required');
    mode = 'ok';
    assert.equal((await pay(t.id, 'c1')).result.status.state, 'completed');
});
await test('A2A: failure after settlement reports the receipt', async () => {
    const { result: t } = await send('sneaker resale');
    mode = 'fail-after-settle';
    const { result } = await pay(t.id, 'd1');
    assert.equal(result.status.state, 'failed');
    assert.equal(result.status.message.metadata['x402.payment.receipts'][0].success, true);
});
await test('A2A: declining payment closes the task', async () => {
    const { result: t } = await send('sneaker resale');
    const { result } = await send('no', { taskId: t.id, metadata: { 'x402.payment.status': 'payment-rejected' } });
    assert.equal(result.status.message.metadata['x402.payment.status'], 'payment-rejected');
});
await test('A2A: multi-step products are not sold per call and never reach the API', async () => {
    for (const q of ['What is Nike doing', 'deep research on Gen Z luxury']) {
        const { result } = await send(q, { metadata: { 'x402.payment.payload': { n: 'e' + q } } });
        assert.equal(result.status.state, 'auth-required', q);
    }
    assert.equal(seen.length, 0);
});
await test('A2A: consult pays only for the consult, not the roster lookup', async () => {
    const { result: t } = await send('Consult Ben Dietz about streetwear');
    assert.equal(t.status.state, 'input-required');
    seen.length = 0;
    assert.equal((await pay(t.id, 'f1')).result.status.state, 'completed');
    assert.deepEqual(seen.map(s => [s.url, Boolean(s.headers['payment-signature'])]), [['/v1/analysts', false], ['/v1/analysts/consult', true]]);
});
await test('Relay never sends this server\'s own credentials', async () => {
    await send('sneaker resale');
    await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_trends', arguments: { query: 'resale' } } });
    assert.equal(seen.length, 2);
    for (const s of seen) for (const h of ['x-fodda-signature', 'x-fodda-billing', 'x-onboarding-session', 'x-api-key', 'x-internal-key', 'authorization']) assert.equal(s.headers[h], undefined, h);
});
await test('MCP: tools/list is open; unpaid call returns PaymentRequired in both places', async () => {
    const list = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.deepEqual(list.result.tools.map((t: any) => t.name), ['get_company_earnings', 'search_trends', 'verify_market_claim']);
    for (const t of list.result.tools) assert.doesNotMatch(t.description, /\$|USDC|\btokens?\b|\bSPT\b/i);
    const { result } = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_company_earnings', arguments: { ticker: 'nke' } } });
    assert.equal(result.isError, true);
    assert.deepEqual(result.structuredContent.accepts, accepts);
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
});
await test('MCP: paid call returns data and a receipt', async () => {
    const { result } = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_company_earnings', arguments: { ticker: 'nke', view: 'qa' }, _meta: { 'x402/payment': { x402Version: 2, n: 'g1' } } } });
    assert.ok(!result.isError);
    assert.equal(result._meta['x402/payment-response'].success, true);
    assert.equal(seen.at(-1)!.url, '/v1/earnings/company/NKE/qa');
});
await test('Each host has its own card; only the pay host mentions x402', async () => {
    const pay = (await http1('pay.test', 'GET', '/.well-known/agent-card.json')).json;
    assert.equal(pay.url, 'https://pay.test/a2a');
    assert.equal(pay.capabilities.extensions.length, 2);
    assert.deepEqual(pay.skills.map((s: any) => s.id), ['trend-search', 'earnings-intelligence']);
    const main = (await http1('mcp.fodda.ai', 'GET', '/.well-known/agent-card.json')).json;
    assert.deepEqual(main, JSON.parse(JSON.stringify(AGENT_CARD)));
    assert.doesNotMatch(JSON.stringify(main), /x402|USDC/i);
});
await test('Connector host never takes a payment, even with a payment attached or a forged forwarded host', async () => {
    const message = { role: 'user', parts: [{ kind: 'text', text: 'sneaker resale' }], metadata: { 'x402.payment.payload': { n: 'z' } } };
    const { result } = await post('/a2a', { jsonrpc: '2.0', id: 1, method: 'message/send', params: { message } }, 'mcp.fodda.ai');
    assert.equal(result.status.state, 'auth-required');
    const forged = await fetch(base + '/mcp', { method: 'POST', headers: { 'x-forwarded-host': 'pay.test' } });
    assert.equal(forged.status, 404);
    assert.equal(seen.length, 0);
});
await test('Pay host serves nothing else, and is off when X402_HOST is unset', async () => {
    for (const p of ['/claude', '/chatgpt', '/.well-known/oauth-protected-resource', '/']) assert.equal((await http1('pay.test', 'GET', p)).status, 404, p);
    process.env.X402_HOST = '';
    assert.equal((await http1('pay.test', 'POST', '/mcp', {})).status, 404);
    assert.equal((await http1('', 'POST', '/mcp', {})).status, 404);
});
console.log(`\n${passed} passed`);
srv.close(); api.close(); process.exit(0);

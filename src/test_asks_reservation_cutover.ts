import assert from 'assert';
import {
    runWithAskId,
    getCurrentAskId,
    markCurrentAskSettled,
    isCurrentAskSettled,
} from './foddaClient.js';
import {
    initPricingCache,
    reserveAskUnits,
    releaseAskUnits,
    chargeQuery,
    getToolCostSummary,
} from './pricingCache.js';

async function main() {
    await initPricingCache();

    // 1. AsyncLocalStorage askId propagation
    assert.strictEqual(getCurrentAskId(), undefined, 'askId should be undefined outside context');
    await runWithAskId('ask_test_123', async () => {
        assert.strictEqual(getCurrentAskId(), 'ask_test_123', 'askId should be active inside runWithAskId');
        assert.strictEqual(isCurrentAskSettled(), false, 'settled should start false');
        markCurrentAskSettled();
        assert.strictEqual(isCurrentAskSettled(), true, 'settled should flip true after markCurrentAskSettled');
    });
    assert.strictEqual(getCurrentAskId(), undefined, 'askId should be cleared after context exits');

    // 2. reserveAskUnits — happy path
    const calls: Array<{ method: string; path: string; body: any }> = [];
    const mockOk = async (method: 'GET' | 'POST', path: string, _k: string, _u: string, body?: any) => {
        calls.push({ method, path, body });
        if (path === '/v1/asks/reserve') {
            return { ok: true, ask: { askId: body.ask_id, reservedAsks: body.asks }, availableAsks: 49 };
        }
        if (path === '/v1/asks/settle') {
            return { ok: true, ask: { askId: body.ask_id, settledAsks: body.actual_asks }, availableAsks: 49 };
        }
        if (path === '/v1/asks/release') {
            return { ok: true, ask: { askId: body.ask_id, status: 'released' }, availableAsks: 50 };
        }
        return { ok: true };
    };

    const resOk = await reserveAskUnits({
        askId: 'ask_happy_1',
        queryTypeCode: 'topic_research',
        apiKey: 'sk_test',
        userId: 'user_1',
        foddaRequest: mockOk,
    });
    assert.strictEqual(resOk.reserved, true);
    assert.strictEqual(resOk.askId, 'ask_happy_1');
    assert.strictEqual(resOk.reservedAsks, 1);
    assert.strictEqual(resOk.availableAsks, 49);
    assert.strictEqual(calls[0]?.path, '/v1/asks/reserve');
    assert.strictEqual(calls[0]?.body.channel, 'mcp');

    // 3. reserveAskUnits — hard block on 402 BASE_LIMIT_REACHED
    const mockBlocked = async () => {
        const err: any = new Error('Base limit reached');
        err.response = { status: 402, data: { code: 'BASE_LIMIT_REACHED', message: 'Base 50/50 reached' } };
        throw err;
    };
    const resBlocked = await reserveAskUnits({
        askId: 'ask_blocked_1',
        queryTypeCode: 'topic_research',
        apiKey: 'sk_test',
        userId: 'user_1',
        foddaRequest: mockBlocked,
    });
    assert.strictEqual(resBlocked.reserved, false);
    assert.strictEqual(resBlocked.blocked, true);
    assert.strictEqual(resBlocked.code, 'BASE_LIMIT_REACHED');

    // 4. reserveAskUnits — fail-open fallback on 404
    const mock404 = async () => {
        const err: any = new Error('Not found');
        err.response = { status: 404, data: { code: 'NOT_FOUND' } };
        throw err;
    };
    const resFallback = await reserveAskUnits({
        askId: 'ask_404_1',
        queryTypeCode: 'topic_research',
        apiKey: 'sk_test',
        userId: 'user_1',
        foddaRequest: mock404,
    });
    assert.strictEqual(resFallback.reserved, false);
    assert.strictEqual(resFallback.fallback, true);
    assert.strictEqual(resFallback.blocked, undefined);

    // 5. chargeQuery settles via /v1/asks/settle when askId is active in ALS
    calls.length = 0;
    await runWithAskId('ask_settle_1', async () => {
        const settled = await chargeQuery({
            queryTypeCode: 'topic_research',
            apiKey: 'sk_test',
            userId: 'user_1',
            query: 'coffee trends',
            foddaRequest: mockOk,
        });
        assert.strictEqual(settled.charged, true);
        assert.strictEqual(settled.asksCharged, 1);
        assert.strictEqual(settled.asksRemaining, 49);
        assert.strictEqual(settled.askId, 'ask_settle_1');
        assert.strictEqual(isCurrentAskSettled(), true, 'chargeQuery should mark ALS ask settled');
        assert.strictEqual(calls[0]?.path, '/v1/asks/settle');
    });

    // 6. chargeQuery falls back to /v1/research/meter if /v1/asks/settle returns 404
    const fallbackCalls: string[] = [];
    const mockSettleFallback = async (_m: 'GET' | 'POST', path: string) => {
        fallbackCalls.push(path);
        if (path === '/v1/asks/settle') {
            const err: any = new Error('Not found');
            err.response = { status: 404, data: { code: 'NOT_FOUND' } };
            throw err;
        }
        return { ok: true, usage: { api_calls_remaining: 48 } };
    };
    await runWithAskId('ask_settle_fallback', async () => {
        const res = await chargeQuery({
            queryTypeCode: 'topic_research',
            apiKey: 'sk_test',
            userId: 'user_1',
            foddaRequest: mockSettleFallback,
        });
        assert.strictEqual(res.charged, true);
        assert.strictEqual(res.apiCallsRemaining, 48);
        assert.deepStrictEqual(fallbackCalls, ['/v1/asks/settle', '/v1/research/meter']);
    });

    // 7. releaseAskUnits calls /v1/asks/release
    calls.length = 0;
    const rel = await releaseAskUnits({
        askId: 'ask_release_1',
        apiKey: 'sk_test',
        userId: 'user_1',
        reason: 'tool_error',
        foddaRequest: mockOk,
    });
    assert.strictEqual(rel.released, true);
    assert.strictEqual(calls[0]?.path, '/v1/asks/release');

    // 8. getToolCostSummary exposes both asks and apiCalls
    const summary = getToolCostSummary();
    assert.ok(summary.length > 0);
    assert.strictEqual(summary[0]?.asks, summary[0]?.apiCalls);

    console.log('✅ test_asks_reservation_cutover: all 8 assertions passed');
}

main().catch((err) => {
    console.error('❌ test_asks_reservation_cutover failed:', err);
    process.exit(1);
});

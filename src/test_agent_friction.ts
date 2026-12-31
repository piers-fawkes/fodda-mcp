/**
 * Unit tests for agent friction telemetry (`emitAgentFriction`, `sanitizeFrictionSample`,
 * and sessionTracker validation error / frustration / gap hooks).
 */
import assert from 'node:assert/strict';
import {
    emitAgentFriction,
    sanitizeFrictionSample,
    createSessionTracker,
} from './sessionTracker.js';

async function main() {
    // 1. Sanitization strips emails, bearer tokens, API keys, and truncates to 300 chars
    const dirty =
        'User alice@example.com passed Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc.def ' +
        'and key sk_live_1234567890abcdef ' +
        'x'.repeat(350);
    const cleaned = sanitizeFrictionSample(dirty);
    assert.ok(!cleaned.includes('alice@example.com'), 'email must be redacted');
    assert.ok(!cleaned.includes('eyJhbGciOiJIUzI1NiJ9'), 'bearer token must be redacted');
    assert.ok(!cleaned.includes('sk_live_1234567890abcdef'), 'API key must be redacted');
    assert.ok(cleaned.length <= 300, 'sample must be truncated to <= 300 chars');

    // 2. emitAgentFriction posts sanitized payload with X-Internal-Key
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    const okFetch = (async (url: any, init?: RequestInit) => {
        capturedUrl = String(url);
        capturedInit = init;
        return new Response(JSON.stringify({ ok: true, signatureHash: 'abc123' }), { status: 200 });
    }) as typeof fetch;

    const ok = await emitAgentFriction(
        {
            signature: 'mcp:search_graph:schema_error:unknown_param_date_range',
            tool_or_route: 'search_graph',
            friction_type: 'schema_error',
            sample: 'email bob@acme.com sent unknown param date_range',
        },
        {
            fetchImpl: okFetch,
            apiUrl: 'https://api.fodda.ai',
            internalKey: 'int_test_key',
            bypassTestGuard: true,
        }
    );
    assert.equal(ok, true);
    assert.equal(capturedUrl, 'https://api.fodda.ai/v1/internal/agent-friction');
    assert.equal((capturedInit?.headers as Record<string, string>)['X-Internal-Key'], 'int_test_key');
    const sentBody = JSON.parse(String(capturedInit?.body));
    assert.equal(sentBody.source, 'mcp');
    assert.equal(sentBody.suspected_repo, 'piers-fawkes/fodda-mcp');
    assert.equal(sentBody.friction_type, 'schema_error');
    assert.ok(!sentBody.sample.includes('bob@acme.com'));

    // 3. emitAgentFriction swallows network errors and timeouts cleanly (never throws)
    const failingFetch = (async () => {
        throw new Error('AbortError: The operation was aborted due to timeout');
    }) as typeof fetch;
    const failed = await emitAgentFriction(
        {
            signature: 'mcp:test:timeout',
            tool_or_route: 'search_graph',
            friction_type: 'upstream_5xx',
        },
        {
            fetchImpl: failingFetch,
            apiUrl: 'https://api.fodda.ai',
            internalKey: 'int_test_key',
            bypassTestGuard: true,
        }
    );
    assert.equal(failed, false);

    // 4. Missing internal key returns false immediately without throwing
    const noKey = await emitAgentFriction(
        {
            signature: 'mcp:test:no_key',
            tool_or_route: 'search_graph',
            friction_type: 'schema_error',
        },
        {
            fetchImpl: okFetch,
            internalKey: '',
            bypassTestGuard: true,
        }
    );
    assert.equal(noKey, false);

    // 5. SessionTracker validation error counter increments per tool
    const tracker = createSessionTracker();
    assert.equal(tracker.recordValidationError('search_graph', 'unknown_param_date_range'), 1);
    assert.equal(tracker.recordValidationError('search_graph', 'unknown_param_date_range'), 2);
    assert.equal(tracker.recordValidationError('consult_analyst', 'missing_analyst_id'), 1);

    console.log('✅ test_agent_friction passed (5/5 assertions)');
}

main().catch((err) => {
    console.error('❌ test_agent_friction failed:', err);
    process.exit(1);
});

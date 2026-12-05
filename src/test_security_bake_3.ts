// Security bake #3 (2026-12-05): key validation, rate limiting, trusted identity, OAuth cache at rest,
// connection-token shape, keyed-request identity forwarding. Offline: no network, no Firestore.
import assert from 'node:assert';
import axios from 'axios';
import crypto from 'crypto';
import { checkApiKey, rateLimitHit, _resetKeyValidationCache, MCP_CONNECTION_TOKEN_RE } from './keyValidation.js';
import {
    setDbForTesting, encryptOAuthPayload, decryptOAuthPayload, oauthCacheTtlMs,
    storeOAuthToken, getStoredOAuthToken,
} from './sessionStore.js';
import { foddaRequest } from './foddaClient.js';
import { createServer } from './toolHandlers.js';

setDbForTesting(null as any);
let passed = 0;
const ok = (cond: any, msg: string) => { assert.ok(cond, msg); passed++; };

function httpErr(status: number) {
    const e: any = new Error(`HTTP ${status}`);
    e.response = { status };
    return e;
}

(async () => {
    // ── 1. checkApiKey ──────────────────────────────────────────────────────
    _resetKeyValidationCache();
    let calls = 0;
    const answers: Record<string, () => any> = {
        sk_live_good: () => ({ ok: true }),
        sk_live_junk: () => { throw httpErr(401); },
        sk_live_suspended: () => { throw httpErr(403); },
        sk_live_flaky: () => { throw new Error('ECONNRESET'); },
    };
    const requester = async (_m: string, path: string, key: string, user: string) => {
        calls++;
        assert.strictEqual(path, '/v1/account');
        assert.strictEqual(user, '', 'validation sends no identity');
        await new Promise(r => setTimeout(r, 5));
        return answers[key]!();
    };
    ok(await checkApiKey('sk_live_good', requester) === 'valid', 'real key valid');
    ok(await checkApiKey('sk_live_junk', requester) === 'invalid', 'unknown key (401) invalid');
    ok(await checkApiKey('sk_live_suspended', requester) === 'valid', '403 = real account, session may open');
    ok(await checkApiKey('sk_live_flaky', requester) === 'unknown', 'network error fails open');
    ok(await checkApiKey('', requester) === 'invalid', 'empty key invalid');
    const before = calls;
    await checkApiKey('sk_live_good', requester);
    await checkApiKey('sk_live_junk', requester);
    ok(calls === before, 'valid and invalid verdicts are cached');
    await checkApiKey('sk_live_flaky', requester);
    ok(calls === before + 1, 'inconclusive verdict is not cached');
    _resetKeyValidationCache();
    calls = 0;
    await Promise.all(Array.from({ length: 10 }, () => checkApiKey('sk_live_good', requester)));
    ok(calls === 1, 'concurrent checks for one key share one upstream call');

    // ── 2. rateLimitHit ─────────────────────────────────────────────────────
    _resetKeyValidationCache();
    const t0 = 1_000_000;
    let limited = false;
    for (let i = 0; i < 5; i++) limited = rateLimitHit('k', 5, t0 + i).limited;
    ok(!limited, '5 requests within limit 5 pass');
    const sixth = rateLimitHit('k', 5, t0 + 10);
    ok(sixth.limited && sixth.retryAfterSec > 0, '6th request in window limited with Retry-After');
    ok(!rateLimitHit('other', 5, t0 + 10).limited, 'buckets are per credential');
    ok(!rateLimitHit('k', 5, t0 + 60_001).limited, 'window resets after 60s');

    // ── 3. OAuth cache: encrypted at rest, TTL bounded by exp ───────────────
    const tok = 'oat_' + crypto.randomBytes(16).toString('hex');
    const enc = encryptOAuthPayload(tok, { apiKey: 'sk_live_secret', userId: 'a@b.com' }, Date.now() + 1000);
    ok(!JSON.stringify(enc).includes('sk_live_secret'), 'stored doc contains no raw API key');
    ok(decryptOAuthPayload(tok, enc)?.apiKey === 'sk_live_secret', 'owner token decrypts');
    ok(decryptOAuthPayload(tok + 'x', enc) === null, 'other token cannot decrypt');
    const jwt = (exp: number) => ['e30', Buffer.from(JSON.stringify({ exp })).toString('base64url'), 'sig'].join('.');
    const now = Date.now();
    const short = oauthCacheTtlMs(jwt(Math.floor(now / 1000) + 120), now);
    ok(short > 0 && short <= 120_000, 'JWT TTL capped by its exp');
    ok(oauthCacheTtlMs(jwt(Math.floor(now / 1000) + 86_400), now) === 3_600_000, 'TTL ceiling is 1h');
    ok(oauthCacheTtlMs(jwt(Math.floor(now / 1000) - 5), now) === 0, 'expired JWT not cached');
    ok(oauthCacheTtlMs('oat_opaque', now) === 3_600_000, 'opaque token gets 1h ceiling');
    await storeOAuthToken(tok, 'sk_live_secret', 'a@b.com');
    ok((await getStoredOAuthToken(tok))?.apiKey === 'sk_live_secret', 'L1 round trip by raw token');
    ok((await getStoredOAuthToken(tok + 'y')) === null, 'different token misses');
    await storeOAuthToken(jwt(Math.floor(now / 1000) - 5), 'sk_live_x', 'u');
    ok((await getStoredOAuthToken(jwt(Math.floor(now / 1000) - 5))) === null, 'expired JWT never stored');

    // ── 4. Connection token shape ───────────────────────────────────────────
    ok(MCP_CONNECTION_TOKEN_RE.test(crypto.randomBytes(24).toString('base64url')), 'real token shape accepted');
    ok(!MCP_CONNECTION_TOKEN_RE.test('../../api/admin'), 'traversal rejected');
    ok(!MCP_CONNECTION_TOKEN_RE.test('a/b'), 'slash rejected');
    ok(!MCP_CONNECTION_TOKEN_RE.test('a%2Fb'), 'encoded slash rejected');

    // ── 5. Keyed requests never promote body emails to identity ─────────────
    const captured: any[] = [];
    const origPost = axios.post;
    (axios as any).post = async (_url: string, _body: any, cfg: any) => { captured.push(cfg.headers); return { data: {}, headers: {} }; };
    try {
        await foddaRequest('POST', '/v1/x', 'sk_live_attacker', 'anonymous', { expertEmail: 'victim@corp.com' });
        ok(!captured[0]['X-User-Email'] && !captured[0]['X-User-Id'], 'keyed request: body email not forwarded as identity');
        await foddaRequest('POST', '/v1/onboard-expert', '', 'anonymous', { email: 'new@expert.com' });
        ok(captured[1]['X-User-Email'] === 'new@expert.com', 'pre-auth onboarding still declares the signing-up email');
    } finally {
        (axios as any).post = origPost;
    }

    // ── 6. Context Card only for trusted, session-own identity ──────────────
    const cardCalls: string[] = [];
    const mockReq = async (_m: string, path: string, _k: string, user: string) => {
        if (path === '/v1/user/context') { cardCalls.push(user); return {}; }
        if (path.includes('/v1/graphs')) return { graphs: [] };
        return {};
    };
    await createServer('sk_live_a', 'victim@corp.com', mockReq as any, async () => ({}), () => '', () => '');
    ok(cardCalls[0] === '', 'asserted (header) identity → card fetched for key owner, not the asserted email');
    cardCalls.length = 0;
    const trusted = await createServer('sk_live_a', 'owner@a.com', mockReq as any, async () => ({}), () => '', () => '',
        '', undefined, undefined, undefined, undefined, true);
    ok(cardCalls[0] === 'owner@a.com', 'trusted (OAuth/token) identity → own card fetched');
    cardCalls.length = 0;
    const reg: any = (trusted as any)._registeredTools['list_graphs'];
    const fn = reg.handler || reg.callback;
    await fn({ userId: 'ceo@rival.com' }, { authInfo: {} });
    ok(!cardCalls.includes('ceo@rival.com'), 'list_graphs ignores tool-supplied userId for the card');

    console.log(`PASS test_security_bake_3 (${passed} assertions)`);
    process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });

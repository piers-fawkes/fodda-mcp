// Verification suite for founder-only `mint_onboarding_magic_link` tool.
// Offline security & behavior checks run by default; pass `--live` to also mint
// a real link against https://api.fodda.ai/v1/onboarding/magic-link as Piers.
import assert from 'node:assert';
import axios from 'axios';
import 'dotenv/config';
import { checkFounderCaller, getFounderAdminEmails, redactSecrets } from './founderAuth.js';
import { foddaRequest } from './foddaClient.js';
import { createServer } from './toolHandlers.js';

let passed = 0;
const ok = (cond: any, msg: string) => {
    assert.ok(cond, msg);
    passed++;
};

(async () => {
    // ── 1. Fail-closed allowlist & env var semantics ────────────────────────
    const origEmails = process.env.FOUNDER_ADMIN_EMAILS;
    const origClerkIds = process.env.FOUNDER_ADMIN_CLERK_IDS;
    try {
        delete process.env.FOUNDER_ADMIN_EMAILS;
        delete process.env.FOUNDER_ADMIN_CLERK_IDS;

        ok(getFounderAdminEmails().has('piers.fawkes@psfk.com'), 'default allowlist includes piers.fawkes@psfk.com');
        ok(
            checkFounderCaller({ userId: 'piers.fawkes@psfk.com', identityTrusted: true }).allowed === true,
            'verified piers.fawkes@psfk.com is allowed'
        );
        ok(
            checkFounderCaller({ userId: 'PIERS.FAWKES@PSFK.COM', identityTrusted: true }).verifiedEmail === 'piers.fawkes@psfk.com',
            'email matching is case-insensitive and normalized'
        );
        ok(
            checkFounderCaller({ userId: 'piers.fawkes@psfk.com', identityTrusted: false }).allowed === false,
            'header-spoofed piers.fawkes@psfk.com with identityTrusted=false is rejected'
        );
        ok(
            checkFounderCaller({ userId: 'other@company.com', identityTrusted: true }).allowed === false,
            'trusted non-founder email is rejected'
        );
        ok(
            checkFounderCaller({ userId: 'anonymous', identityTrusted: false }).allowed === false,
            'anonymous caller is rejected'
        );

        // Explicit empty FOUNDER_ADMIN_EMAILS must fail closed (never fall back to open)
        process.env.FOUNDER_ADMIN_EMAILS = '   ';
        ok(getFounderAdminEmails().size === 0, 'empty FOUNDER_ADMIN_EMAILS yields empty set');
        ok(
            checkFounderCaller({ userId: 'piers.fawkes@psfk.com', identityTrusted: true }).allowed === false,
            'empty FOUNDER_ADMIN_EMAILS fails closed even for Piers'
        );

        // Explicit custom FOUNDER_ADMIN_EMAILS
        process.env.FOUNDER_ADMIN_EMAILS = 'piers.fawkes@psfk.com, founder2@fodda.ai';
        ok(
            checkFounderCaller({ userId: 'founder2@fodda.ai', identityTrusted: true }).allowed === true,
            'custom FOUNDER_ADMIN_EMAILS allows listed founder'
        );

        // Optional Clerk user ID match
        process.env.FOUNDER_ADMIN_CLERK_IDS = 'user_2founder123';
        const clerkRes = checkFounderCaller({ userId: 'oauth_user', clerkUserId: 'user_2founder123', identityTrusted: true });
        ok(clerkRes.allowed === true && clerkRes.verifiedEmail === 'piers.fawkes@psfk.com', 'verified Clerk ID on allowlist succeeds');
        ok(
            checkFounderCaller({ userId: 'oauth_user', clerkUserId: 'user_2founder123', identityTrusted: false }).allowed === false,
            'untrusted Clerk ID fails closed'
        );
    } finally {
        if (origEmails === undefined) delete process.env.FOUNDER_ADMIN_EMAILS;
        else process.env.FOUNDER_ADMIN_EMAILS = origEmails;
        if (origClerkIds === undefined) delete process.env.FOUNDER_ADMIN_CLERK_IDS;
        else process.env.FOUNDER_ADMIN_CLERK_IDS = origClerkIds;
    }

    // ── 2. Tool visibility & direct-call rejection for non-founders ─────────
    let upstreamMintCalls = 0;
    const mockReqNonFounder = async (_m: string, path: string) => {
        if (path.includes('/v1/onboarding/magic-link')) upstreamMintCalls++;
        if (path.includes('/v1/graphs')) return { graphs: [] };
        return {};
    };

    // 2a. Trusted non-founder user
    const nonFounderServer = await createServer(
        'sk_live_test_user',
        'prospect@example.com',
        mockReqNonFounder as any,
        async () => ({}),
        () => '',
        () => '',
        '',
        undefined,
        undefined,
        'claude',
        'claude',
        true
    );
    const nonFounderTool: any = (nonFounderServer as any)._registeredTools['mint_onboarding_magic_link'];
    ok(nonFounderTool && nonFounderTool.enabled === false, 'non-founder session hides mint_onboarding_magic_link from tools/list');

    // Direct handler invocation must still fail closed with 403 and ZERO API calls
    const nonFounderCallResult = await nonFounderTool.handler({
        identity: { email: 'victim@corp.com' },
    });
    ok(nonFounderCallResult.isError === true, 'non-founder direct call returns isError=true');
    const nonFounderPayload = JSON.parse(nonFounderCallResult.content[0].text);
    ok(nonFounderPayload.status === 403 && /forbidden|unauthorized/i.test(nonFounderPayload.error), 'non-founder direct call returns 403/unauthorized');
    ok(upstreamMintCalls === 0, 'non-founder direct call makes ZERO calls to Fodda API');

    // 2b. Spoofed founder email with untrusted identity
    const spoofedServer = await createServer(
        'sk_live_attacker',
        'piers.fawkes@psfk.com',
        mockReqNonFounder as any,
        async () => ({}),
        () => '',
        () => '',
        '',
        undefined,
        undefined,
        'chatgpt',
        'chatgpt',
        false
    );
    const spoofedTool: any = (spoofedServer as any)._registeredTools['mint_onboarding_magic_link'];
    ok(spoofedTool && spoofedTool.enabled === false, 'spoofed untrusted piers.fawkes@psfk.com hides tool from tools/list');
    const spoofedRes = await spoofedTool.handler({ identity: { email: 'victim@corp.com' } });
    ok(spoofedRes.isError === true && upstreamMintCalls === 0, 'spoofed untrusted caller rejected with zero API calls');

    // ── 3. Verified founder visibility on scoped /claude & /chatgpt ─────────
    const capturedCalls: Array<{ method: string; path: string; userId: string; body: any }> = [];
    const mockReqFounder = async (method: string, path: string, _apiKey: string, userId: string, body?: any) => {
        if (path === '/v1/onboarding/magic-link') {
            capturedCalls.push({ method, path, userId, body });
            return {
                ok: true,
                url: 'https://app.fodda.ai/start/opaque_test_token_123',
                token: 'opaque_test_token_123',
                expires_at: '2026-12-22T21:00:00.000Z',
                ttl_hours: body.ttl_hours,
            };
        }
        if (path.includes('/v1/graphs')) return { graphs: [] };
        return {};
    };

    const claudeScopedTools = ['get_capabilities', 'search_graph', 'get_my_account'];
    const founderClaudeServer = await createServer(
        'sk_live_piers',
        'piers.fawkes@psfk.com',
        mockReqFounder as any,
        async () => ({}),
        () => '',
        () => '',
        '',
        undefined,
        claudeScopedTools,
        'claude',
        'claude',
        true
    );
    const founderTool: any = (founderClaudeServer as any)._registeredTools['mint_onboarding_magic_link'];
    ok(founderTool && founderTool.enabled === true, 'verified founder sees mint_onboarding_magic_link even on scoped /claude');

    // Cost Silence check on tool description
    ok(!/\$|\btokens?\b|\bvia\s+spt\b|\bspt\b/i.test(founderTool.description || ''), 'tool description enforces Cost Silence');

    // Call as verified founder with spoofed attribution.invited_by and over-cap ttl_hours
    const founderRes = await founderTool.handler({
        identity: { email: 'jane@acme.com', name: 'Jane Doe', company: 'Acme Corp' },
        call_context: { focus_areas: ['retail AI'], call_summary: 'Great intro call.' },
        preseed: { starter_prompts: ['What retail AI trends are accelerating?'], recommended_graphs: ['retail'] },
        attribution: { origin: 'call_followup', invited_by: 'attacker@evil.com', fireflies_call_id: 'ff_123' },
        ttl_hours: 999,
    });
    ok(!founderRes.isError, 'verified founder call succeeds');
    const parsedFounderRes = JSON.parse(founderRes.content[0].text);
    ok(parsedFounderRes.url === 'https://app.fodda.ai/start/opaque_test_token_123', 'returns clean opaque URL');
    ok(!parsedFounderRes.url.includes('?'), 'URL has no query-string PII');
    ok(parsedFounderRes.ttl_hours === 336, 'ttl_hours clamped to max 336');
    ok(capturedCalls.length === 1, 'made exactly 1 call to POST /v1/onboarding/magic-link');
    ok(capturedCalls[0]!.body.attribution.invited_by === 'piers.fawkes@psfk.com', 'attribution.invited_by forced server-side to verified founder email');

    // ── 4. foddaRequest attaches X-Internal-Key + HMAC & never caches ───────
    const origPost = axios.post;
    const origInternal = process.env.FODDA_INTERNAL_API_KEY;
    const origSecret = process.env.FODDA_MCP_SECRET;
    process.env.FODDA_INTERNAL_API_KEY = 'test_internal_key_super_secret_12345';
    process.env.FODDA_MCP_SECRET = 'test_mcp_secret_super_secret_67890';
    const capturedHeaders: any[] = [];
    (axios as any).post = async (_url: string, _body: any, cfg: any) => {
        capturedHeaders.push(cfg.headers);
        return {
            status: 201,
            data: { ok: true, url: `https://app.fodda.ai/start/tok_${capturedHeaders.length}`, expires_at: '2026-12-22T00:00:00Z', ttl_hours: 168 },
            headers: {},
        };
    };
    try {
        const r1 = await foddaRequest('POST', '/v1/onboarding/magic-link', 'sk_live_piers', 'piers.fawkes@psfk.com', { identity: { email: 'a@b.com' } });
        const r2 = await foddaRequest('POST', '/v1/onboarding/magic-link', 'sk_live_piers', 'piers.fawkes@psfk.com', { identity: { email: 'a@b.com' } });
        ok(capturedHeaders.length === 2, 'POST /v1/onboarding/magic-link is never cached');
        ok(capturedHeaders[0]['X-Internal-Key'] === 'test_internal_key_super_secret_12345', 'foddaRequest attaches server-side X-Internal-Key');
        ok(typeof capturedHeaders[0]['X-Fodda-Signature'] === 'string' && capturedHeaders[0]['X-Fodda-Signature'].length === 64, 'foddaRequest attaches HMAC signature');
        ok(r1.url !== r2.url, 'distinct tokens minted per call');
        ok(
            !redactSecrets('Upstream error with test_internal_key_super_secret_12345').includes('test_internal_key_super_secret_12345'),
            'redactSecrets strips internal keys from error strings'
        );
    } finally {
        (axios as any).post = origPost;
        if (origInternal === undefined) delete process.env.FODDA_INTERNAL_API_KEY;
        else process.env.FODDA_INTERNAL_API_KEY = origInternal;
        if (origSecret === undefined) delete process.env.FODDA_MCP_SECRET;
        else process.env.FODDA_MCP_SECRET = origSecret;
    }

    // ── 5. Optional live verification against https://api.fodda.ai ──────────
    if (process.argv.includes('--live')) {
        const liveServer = await createServer(
            '',
            'piers.fawkes@psfk.com',
            foddaRequest,
            async () => ({}),
            () => '',
            () => '',
            '',
            undefined,
            claudeScopedTools,
            'claude',
            'claude',
            true
        );
        const liveTool: any = (liveServer as any)._registeredTools['mint_onboarding_magic_link'];
        const liveRes = await liveTool.handler({
            identity: {
                email: 'piers.fawkes@psfk.com',
                name: 'Piers Fawkes',
                company: 'Fodda',
                domain: 'fodda.ai',
            },
            call_context: {
                focus_areas: ['MCP founder magic-link verification'],
                call_summary: 'Automated verification of founder-only mint_onboarding_magic_link MCP tool.',
            },
            preseed: {
                starter_prompts: ['What are the latest retail innovation trends in PSFK graphs?'],
                recommended_graphs: ['psfk_trends'],
            },
            attribution: {
                origin: 'mcp_founder_verification',
                invited_by: 'spoofed@evil.com',
            },
            ttl_hours: 1,
        });
        assert.ok(!liveRes.isError, `Live mint failed: ${liveRes.content?.[0]?.text}`);
        const liveData = JSON.parse(liveRes.content[0].text);
        ok(/^https:\/\/app\.fodda\.ai\/start\/[A-Za-z0-9_-]{16,}$/.test(liveData.url), `Live URL valid opaque shape: ${liveData.url}`);
        ok(typeof liveData.expires_at === 'string' && liveData.ttl_hours === 1, 'Live response includes expires_at and ttl_hours');
        console.log(`[LIVE] Minted valid link: ${liveData.url} (expires_at=${liveData.expires_at}, ttl_hours=${liveData.ttl_hours})`);
    }

    console.log(`PASS (${passed} assertions)`);
})().catch((err) => {
    console.error('FAIL:', err);
    process.exit(1);
});

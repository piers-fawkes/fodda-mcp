/**
 * Test: Daily Burst Limit & Monthly Plan Limit Handling with Credit Card Capture
 * and ChatGPT Commerce-Silence Invariant
 *
 * Verifies:
 * 1. DAILY_LIMIT_EXCEEDED:
 *    - classifyAccessError classifies as 'credits'
 *    - handleAccessError and handleTrialCreditExhaustion return code DAILY_LIMIT_EXCEEDED, action SETUP_CARD, setup_url, and verbatim next_action
 * 2. PLAN_LIMIT_EXCEEDED:
 *    - handleAccessError and handleTrialCreditExhaustion return code PLAN_LIMIT_EXCEEDED, action ADD_PAYMENT_METHOD, setup_url, overage_rate_usd, and verbatim next_action
 * 3. CREDITS_EXHAUSTED:
 *    - returns isError: true (an actionable stop, not data)
 *    - top-up call count and price dynamically sourced from payload (no hardcoded figures)
 * 4. TRIAL_EXHAUSTED:
 *    - returns isError: true, upgrade_url on app.fodda.ai, free Base account framing (not "top up" / not fodda.ai/account/billing)
 * 5. ChatGPT Commerce-Silence Parity:
 *    - All 4 credit codes on ChatGPT session source return clean QUOTA_EXHAUSTED payload
 *    - Zero Stripe URLs, zero dollar amounts, zero "API calls" text, manage_url: https://app.fodda.ai/account
 */

import assert from 'assert';
import axios from 'axios';
import fs from 'fs';
import {
    handleAccessError,
    handleTrialCreditExhaustion,
    classifyAccessError,
    fetchAgentCheckoutLink,
    fetchSetupUrl,
    isPostOnlyFactoryUrl,
} from './errorHandling.js';
import { appendUsageWarning, sanitizeForScopedClient } from './toolHandlers.js';
import { buildSystemPrompt } from './systemPrompt.js';

async function runTests() {
    console.log('--- Running Unified Limit Error & ChatGPT Commerce-Silence Suite ---\n');

    // ── 1. Daily 25-call burst limit (plus legacy 50-call and structured code preference) ──
    const dailyLimitErr = {
        response: {
            status: 403,
            data: {
                ok: false,
                error: 'Daily burst limit of 25 credits reached. Save a payment card on Base to lift the daily cap.',
                code: 'DAILY_LIMIT_EXCEEDED',
                message: 'Daily 25-call limit reached on free Base tier.',
                setupUrl: 'https://app.fodda.ai/api/account/setup-url?email=newuser%40example.com',
                upgradeUrl: 'https://app.fodda.ai/?view=billing',
                overage_rate_usd: 0.50,
                daily_calls_used: 25,
                daily_calls_limit: 25,
                requestId: 'test-burst-1'
            }
        }
    };

    const legacy50DailyErr = {
        response: {
            status: 403,
            data: {
                ok: false,
                error: 'Daily 50-call limit reached on free Base tier.',
            }
        }
    };

    const prose25DailyErr = {
        response: {
            status: 403,
            data: {
                ok: false,
                message: 'Daily 25-call limit reached on free Base tier.',
            }
        }
    };

    console.log('Test 1: classifyAccessError recognizes DAILY_LIMIT_EXCEEDED (structured, 25-call, and 50-call) as credits');
    assert.strictEqual(classifyAccessError(dailyLimitErr), 'credits');
    assert.strictEqual(classifyAccessError(legacy50DailyErr), 'credits');
    assert.strictEqual(classifyAccessError(prose25DailyErr), 'credits');
    console.log('✅ Test 1 Passed\n');

    console.log('Test 2: handleAccessError surfaces SETUP_CARD, setup_url, and $0 Base daily-cap copy (no overage)');
    const accessDailyRes = await handleAccessError(dailyLimitErr, 'search_graph', 'newuser@example.com', 'sk_live_newuser');
    assert.strictEqual(accessDailyRes.isError, true);
    const parsedAccessDaily = JSON.parse(accessDailyRes.content![0]!.text);
    assert.strictEqual(parsedAccessDaily.code, 'DAILY_LIMIT_EXCEEDED');
    assert.strictEqual(parsedAccessDaily.status, 'DAILY_LIMIT_EXCEEDED');
    assert.strictEqual(parsedAccessDaily.action, 'SETUP_CARD');
    assert.strictEqual(parsedAccessDaily.setup_url, 'https://app.fodda.ai/api/account/setup-url?email=newuser%40example.com');
    assert.strictEqual(parsedAccessDaily.upgrade_url, 'https://app.fodda.ai/?view=billing');
    assert.strictEqual(parsedAccessDaily.overage_rate_usd, undefined, 'Base daily error must suppress overage_rate_usd');
    assert.ok(parsedAccessDaily.next_action.includes('Save a card on Base to lift the 25/day limit and keep 50 free credits renewing every month — Base never charges your card automatically.'), 'next_action must match Phase 1C daily-cap copy');
    assert.ok(parsedAccessDaily.next_action.includes('https://app.fodda.ai/api/account/setup-url'), 'next_action must contain setup_url');
    assert.ok(!parsedAccessDaily.next_action.toLowerCase().includes('overage'), 'next_action must not promise Base overage');
    assert.ok(!parsedAccessDaily.next_action.includes('$'), 'Base daily-cap notice must have zero $ figures');
    console.log('✅ Test 2 Passed\n');

    console.log('Test 3: handleTrialCreditExhaustion surfaces SETUP_CARD and setup_url on DAILY_LIMIT_EXCEEDED (unified parity)');
    const trialDailyRes = await handleTrialCreditExhaustion(dailyLimitErr, 'sk_live_newuser', 'newuser@example.com');
    assert.ok(trialDailyRes, 'handleTrialCreditExhaustion must return a response');
    assert.strictEqual(trialDailyRes!.isError, true);
    const parsedTrialDaily = JSON.parse(trialDailyRes!.content![0]!.text);
    assert.strictEqual(parsedTrialDaily.code, 'DAILY_LIMIT_EXCEEDED');
    assert.strictEqual(parsedTrialDaily.status, 'DAILY_LIMIT_EXCEEDED');
    assert.strictEqual(parsedTrialDaily.action, 'SETUP_CARD');
    assert.strictEqual(parsedTrialDaily.setup_url, 'https://app.fodda.ai/api/account/setup-url?email=newuser%40example.com');
    assert.ok(parsedTrialDaily.next_action.includes('Save a card on Base to lift the 25/day limit'));
    console.log('✅ Test 3 Passed\n');

    // ── 2. Monthly plan limit (cardless Base at 50/50) ──
    const monthlyLimitErr = {
        response: {
            status: 403,
            data: {
                ok: false,
                error: 'PLAN_LIMIT_EXCEEDED',
                error_code: 'credit_limit',
                message: 'Monthly credit limit reached.',
                requestId: 'test-plan-1',
                top_up_url: 'https://app.fodda.ai',
                overage_rate_usd: 0.50,
                renews_at: '2026-10-29T20:00:00.000Z',
                setupUrl: 'https://app.fodda.ai/api/account/setup-url?email=baseuser%40example.com',
                upgradeUrl: 'https://app.fodda.ai/?view=billing',
                usage: { remaining: 0, total: 50, accountStatus: 'active', planCode: '2' },
                agent_checkout: {
                    url: 'https://app.fodda.ai/api/account/checkout/agent-session',
                    api_calls: 200
                }
            }
        }
    };

    console.log('Test 4: handleAccessError returns unified PLAN_LIMIT_EXCEEDED shape with 100% exhaustion Base copy');
    const accessPlanRes = await handleAccessError(monthlyLimitErr, 'search_graph', 'baseuser@example.com', 'sk_live_baseuser');
    assert.strictEqual(accessPlanRes.isError, true);
    const parsedAccessPlan = JSON.parse(accessPlanRes.content![0]!.text);
    assert.strictEqual(parsedAccessPlan.code, 'PLAN_LIMIT_EXCEEDED');
    assert.strictEqual(parsedAccessPlan.status, 'PLAN_LIMIT_EXCEEDED');
    assert.strictEqual(parsedAccessPlan.action, 'ADD_PAYMENT_METHOD');
    assert.strictEqual(parsedAccessPlan.setup_url, 'https://app.fodda.ai/api/account/setup-url?email=baseuser%40example.com');
    assert.strictEqual(parsedAccessPlan.overage_rate_usd, undefined);
    assert.strictEqual(parsedAccessPlan.agent_checkout, undefined);
    assert.ok(parsedAccessPlan.next_action.includes('Save a card on Base to keep 50 free credits renewing every month (plus a one-time 10-credit activation bonus; Base never charges your card), or upgrade to Strategist to continue right now.'));
    assert.ok(parsedAccessPlan.next_action.includes('https://app.fodda.ai/api/account/setup-url'), 'next_action must contain setup_url');
    assert.ok(!parsedAccessPlan.next_action.toLowerCase().includes('overage'), 'next_action must not mention Base overage');
    assert.ok(!parsedAccessPlan.next_action.includes('$'), 'Base exhaustion notice must have zero $ figures');
    console.log('✅ Test 4 Passed\n');

    console.log('Test 5: handleTrialCreditExhaustion returns unified PLAN_LIMIT_EXCEEDED with ADD_PAYMENT_METHOD');
    const trialPlanRes = await handleTrialCreditExhaustion(monthlyLimitErr, 'sk_live_baseuser', 'baseuser@example.com');
    assert.ok(trialPlanRes, 'handleTrialCreditExhaustion must return a response');
    assert.strictEqual(trialPlanRes!.isError, true);
    const parsedTrialPlan = JSON.parse(trialPlanRes!.content![0]!.text);
    assert.strictEqual(parsedTrialPlan.code, 'PLAN_LIMIT_EXCEEDED');
    assert.strictEqual(parsedTrialPlan.status, 'PLAN_LIMIT_EXCEEDED');
    assert.strictEqual(parsedTrialPlan.action, 'ADD_PAYMENT_METHOD');
    assert.strictEqual(parsedTrialPlan.setup_url, 'https://app.fodda.ai/api/account/setup-url?email=baseuser%40example.com');
    assert.ok(parsedTrialPlan.next_action.includes('one-time 10-credit activation bonus'));
    console.log('✅ Test 5 Passed\n');

    // ── 3. Top-Up 200 API calls checkout copy (dynamic from payload + POST-only sanitization) ──
    const originalAxiosPost = axios.post;

    console.log('Test 6A: isPostOnlyFactoryUrl & fetchAgentCheckoutLink snake_case checkout_url resolution');
    assert.strictEqual(isPostOnlyFactoryUrl('https://app.fodda.ai/api/account/checkout/agent-session'), true);
    assert.strictEqual(isPostOnlyFactoryUrl('https://checkout.stripe.com/c/pay/cs_live_123'), false);

    let capturedSetupHeaders: Record<string, any> | undefined;
    (axios as any).post = async (url: string, _body: any, config: any) => {
        if (url.includes('/api/account/checkout/agent-session')) {
            return { data: { checkout_url: 'https://checkout.stripe.com/c/pay/cs_live_snake_123' } };
        }
        if (url.includes('/api/account/setup-url')) {
            capturedSetupHeaders = config?.headers;
            return { data: { setupUrl: 'https://checkout.stripe.com/c/pay/seti_live_123' } };
        }
        throw new Error(`Unexpected axios.post URL: ${url}`);
    };

    const mintedCheckoutUrl = await fetchAgentCheckoutLink('baseuser@example.com', 'mcp');
    assert.strictEqual(mintedCheckoutUrl, 'https://checkout.stripe.com/c/pay/cs_live_snake_123');

    const prevInternalKey = process.env.FODDA_INTERNAL_API_KEY;
    process.env.FODDA_INTERNAL_API_KEY = 'test-internal-secret-key';
    const fetchedSetupUrl = await fetchSetupUrl('baseuser@example.com');
    assert.strictEqual(fetchedSetupUrl, 'https://checkout.stripe.com/c/pay/seti_live_123');
    assert.strictEqual(capturedSetupHeaders?.['x-fodda-internal-key'], 'test-internal-secret-key', 'fetchSetupUrl must attach x-fodda-internal-key');
    if (prevInternalKey === undefined) delete process.env.FODDA_INTERNAL_API_KEY;
    else process.env.FODDA_INTERNAL_API_KEY = prevInternalKey;
    console.log('✅ Test 6A Passed\n');

    const legacyExhaustionWithPriceErr = {
        response: {
            status: 403,
            data: {
                ok: false,
                error: 'CREDITS_EXHAUSTED',
                agent_checkout: {
                    url: 'https://app.fodda.ai/api/account/checkout/agent-session',
                    api_calls: 200,
                    price_usd: 100
                }
            }
        }
    };

    console.log('Test 6B: CREDITS_EXHAUSTED sanitizes POST-only /checkout/agent-session and mints real Stripe checkout_url');
    const trialTopupWithPriceRes = await handleTrialCreditExhaustion(legacyExhaustionWithPriceErr, 'sk_live_baseuser', 'baseuser@example.com');
    assert.ok(trialTopupWithPriceRes);
    assert.strictEqual(trialTopupWithPriceRes!.isError, true, 'CREDITS_EXHAUSTED must be isError: true action');
    const parsedTopupWithPrice = JSON.parse(trialTopupWithPriceRes!.content![0]!.text);
    assert.strictEqual(parsedTopupWithPrice.code, 'CREDITS_EXHAUSTED');
    assert.strictEqual(parsedTopupWithPrice.action, 'CHECKOUT_AVAILABLE');
    assert.strictEqual(parsedTopupWithPrice.next_action, 'Top up 200 calls for $100: https://checkout.stripe.com/c/pay/cs_live_snake_123');
    assert.ok(!parsedTopupWithPrice.next_action.includes('/api/account/checkout/agent-session'), 'Must never surface POST-only agent-session URL to humans');
    console.log('✅ Test 6B Passed\n');

    const legacyExhaustionNoPriceErr = {
        response: {
            status: 403,
            data: {
                ok: false,
                error: 'CREDITS_EXHAUSTED',
                agent_checkout: {
                    url: 'https://app.fodda.ai/api/account/checkout/agent-session',
                    api_calls: 200
                }
            }
        }
    };

    console.log('Test 6C: CREDITS_EXHAUSTED falls back cleanly to /account/billing when agent-session POST fails (never exposes POST-only URL)');
    (axios as any).post = async () => {
        throw new Error('simulated network error');
    };
    const trialTopupFallbackRes = await handleTrialCreditExhaustion(legacyExhaustionNoPriceErr, 'sk_live_baseuser', 'baseuser@example.com');
    assert.ok(trialTopupFallbackRes);
    assert.strictEqual(trialTopupFallbackRes!.isError, true);
    const parsedTopupFallback = JSON.parse(trialTopupFallbackRes!.content![0]!.text);
    assert.ok(!parsedTopupFallback.next_action.includes('/api/account/checkout/agent-session'), 'Must never surface POST-only agent-session URL on fallback');
    assert.ok(parsedTopupFallback.next_action.includes('https://app.fodda.ai/account/billing'), 'Must fall back to https://app.fodda.ai/account/billing');

    console.log('Test 6D: CREDITS_EXHAUSTED for Base account suppresses fetchAgentCheckoutLink and uses Base card-save copy');
    let agentSessionCalledForBase = false;
    (axios as any).post = async (url: string) => {
        if (url.includes('/api/account/checkout/agent-session')) {
            agentSessionCalledForBase = true;
            return { data: { checkout_url: 'https://checkout.stripe.com/c/pay/should_not_mint' } };
        }
        if (url.includes('/api/account/setup-url')) {
            return { data: { setupUrl: 'https://checkout.stripe.com/c/pay/seti_base_123' } };
        }
        throw new Error(`Unexpected URL: ${url}`);
    };
    const baseCreditsExhaustedErr = {
        response: {
            status: 403,
            data: {
                ok: false,
                error: 'CREDITS_EXHAUSTED',
                planCode: '2',
                isBaseFree: true,
                agent_checkout: {
                    url: 'https://app.fodda.ai/api/account/checkout/agent-session',
                    api_calls: 200,
                    price_usd: 100
                }
            }
        }
    };
    const baseExhaustRes = await handleAccessError(baseCreditsExhaustedErr, 'search_graph', 'baseuser@example.com', 'sk_live_baseuser');
    assert.strictEqual(agentSessionCalledForBase, false, 'fetchAgentCheckoutLink must be suppressed for Base CREDITS_EXHAUSTED');
    const parsedBaseExhaust = JSON.parse(baseExhaustRes.content![0]!.text);
    assert.strictEqual(parsedBaseExhaust.code, 'CREDITS_EXHAUSTED');
    assert.strictEqual(parsedBaseExhaust.action, 'ADD_PAYMENT_METHOD');
    assert.strictEqual(parsedBaseExhaust.setup_url, 'https://checkout.stripe.com/c/pay/seti_base_123');
    assert.ok(parsedBaseExhaust.next_action.includes('Save a card on Base to keep 50 free credits renewing every month (plus a one-time 10-credit activation bonus; Base never charges your card), or upgrade to Strategist to continue right now.'));
    assert.ok(!parsedBaseExhaust.next_action.includes('$'));
    (axios as any).post = originalAxiosPost;
    console.log('✅ Test 6C & 6D Passed\n');

    // ── 3B. BASE_LIMIT_REACHED (carded Base account at 50/50) ──
    const baseLimitReachedErr = {
        response: {
            status: 403,
            data: {
                ok: false,
                error: "You've used all 50 monthly credits on Base. Upgrade to Strategist ($99/mo, 200 credits) to continue now, or wait for your next monthly renewal.",
                code: 'BASE_LIMIT_REACHED',
                upgradeUrl: 'https://app.fodda.ai/?view=billing',
            }
        }
    };
    console.log('Test 6E: BASE_LIMIT_REACHED classified as credits (not forbidden) with exact Strategist upgrade message');
    assert.strictEqual(classifyAccessError(baseLimitReachedErr), 'credits');
    const baseLimitRes = await handleAccessError(baseLimitReachedErr, 'search_graph', 'cardedbase@example.com', 'sk_live_cardedbase');
    assert.strictEqual(baseLimitRes.isError, true);
    const parsedBaseLimit = JSON.parse(baseLimitRes.content![0]!.text);
    assert.strictEqual(parsedBaseLimit.code, 'BASE_LIMIT_REACHED');
    assert.strictEqual(parsedBaseLimit.status, 'BASE_LIMIT_REACHED');
    assert.strictEqual(parsedBaseLimit.action, 'UPGRADE_TO_STRATEGIST');
    assert.strictEqual(
        parsedBaseLimit.next_action,
        "You've used all 50 monthly credits on Base. Upgrade to Strategist at https://app.fodda.ai/?view=billing to continue now, or wait for your next monthly renewal."
    );
    assert.strictEqual(parsedBaseLimit.setup_url, undefined);
    assert.ok(!parsedBaseLimit.next_action.includes('$'));
    console.log('✅ Test 6E Passed\n');

    // ── 4. TRIAL_EXHAUSTED framing ──
    const trialExhaustedErr = {
        response: {
            status: 403,
            data: {
                ok: false,
                isTrial: true,
                error: 'TRIAL_EXHAUSTED'
            }
        }
    };

    console.log('Test 7: TRIAL_EXHAUSTED uses app.fodda.ai and free Base framing');
    const trialExhaustedRes = await handleTrialCreditExhaustion(trialExhaustedErr, 'sk_live_trialuser', 'trial@example.com');
    assert.ok(trialExhaustedRes);
    assert.strictEqual(trialExhaustedRes!.isError, true);
    const parsedTrial = JSON.parse(trialExhaustedRes!.content![0]!.text);
    assert.strictEqual(parsedTrial.code, 'TRIAL_EXHAUSTED');
    assert.strictEqual(parsedTrial.action, 'UPGRADE_REQUIRED');
    assert.ok(parsedTrial.upgrade_url.includes('app.fodda.ai'), 'Must point to app.fodda.ai');
    assert.ok(!parsedTrial.upgrade_url.includes('fodda.ai/account/billing'), 'Must not point to fodda.ai/account/billing');
    assert.ok(!parsedTrial.next_action.includes('top up'), 'Must drop top up framing');
    assert.ok(parsedTrial.next_action.includes('free Base account'), 'Must frame as free Base account');
    console.log('✅ Test 7 Passed\n');

    // ── 4B. PLAN_REQUIRED_FOR_DELIVERABLE & MAX_SPEND_REACHED ──
    const planRequiredErr = {
        response: {
            status: 403,
            data: {
                ok: false,
                code: 'PLAN_REQUIRED_FOR_DELIVERABLE',
                error: 'PLAN_REQUIRED_FOR_DELIVERABLE',
                message: 'Packaged deliverables require the Strategist plan or higher.',
                upgrade_url: 'https://app.fodda.ai/?plan=3',
                pricing_url: 'https://www.fodda.ai/pricing'
            }
        }
    };

    const maxSpendErr = {
        response: {
            status: 403,
            data: {
                ok: false,
                code: 'MAX_SPEND_REACHED',
                error: 'MAX_SPEND_REACHED',
                message: 'You have reached your configured monthly overage spend cap.',
                manage_url: 'https://app.fodda.ai/account/billing',
                upgrade_url: 'https://app.fodda.ai/?plan=3'
            }
        }
    };

    console.log('Test 7B: PLAN_REQUIRED_FOR_DELIVERABLE & MAX_SPEND_REACHED classification and payloads');
    assert.strictEqual(classifyAccessError(planRequiredErr), 'credits');
    assert.strictEqual(classifyAccessError(maxSpendErr), 'credits');

    const planReqRes = await handleAccessError(planRequiredErr, 'generate_comms_plan', 'baseuser@example.com', 'sk_live_baseuser');
    assert.strictEqual(planReqRes.isError, true);
    const parsedPlanReq = JSON.parse(planReqRes.content![0]!.text);
    assert.strictEqual(parsedPlanReq.code, 'PLAN_REQUIRED_FOR_DELIVERABLE');
    assert.strictEqual(parsedPlanReq.action, 'UPGRADE_TO_STRATEGIST');
    assert.strictEqual(parsedPlanReq.upgrade_url, 'https://app.fodda.ai/?plan=3');
    assert.strictEqual(parsedPlanReq.pricing_url, 'https://www.fodda.ai/pricing');

    const maxSpendRes = await handleAccessError(maxSpendErr, 'search_graph', 'baseuser@example.com', 'sk_live_baseuser');
    assert.strictEqual(maxSpendRes.isError, true);
    const parsedMaxSpend = JSON.parse(maxSpendRes.content![0]!.text);
    assert.strictEqual(parsedMaxSpend.code, 'MAX_SPEND_REACHED');
    assert.strictEqual(parsedMaxSpend.action, 'MANAGE_SPEND_CAP');
    assert.ok(parsedMaxSpend.next_action.includes('https://app.fodda.ai/account/billing'));
    console.log('✅ Test 7B Passed\n');

    // ── 5. ChatGPT Commerce-Silence Parity across all 7 limit/gate codes ──
    console.log('Test 8: ChatGPT sessions receive clean Commerce-Silent payloads for all 7 limit/gate codes (handleTrialCreditExhaustion + handleAccessError)');
    const testCases = [
        { name: 'DAILY_LIMIT_EXCEEDED', err: dailyLimitErr, expectedError: 'QUOTA_EXHAUSTED' },
        { name: 'PLAN_LIMIT_EXCEEDED', err: monthlyLimitErr, expectedError: 'QUOTA_EXHAUSTED' },
        { name: 'BASE_LIMIT_REACHED', err: baseLimitReachedErr, expectedError: 'QUOTA_EXHAUSTED' },
        { name: 'CREDITS_EXHAUSTED', err: legacyExhaustionWithPriceErr, expectedError: 'QUOTA_EXHAUSTED' },
        { name: 'TRIAL_EXHAUSTED', err: trialExhaustedErr, expectedError: 'QUOTA_EXHAUSTED' },
        { name: 'PLAN_REQUIRED_FOR_DELIVERABLE', err: planRequiredErr, expectedError: 'PLAN_REQUIRED_FOR_DELIVERABLE' },
        { name: 'MAX_SPEND_REACHED', err: maxSpendErr, expectedError: 'MAX_SPEND_REACHED' },
    ];

    for (const tc of testCases) {
        // Test handleTrialCreditExhaustion with chatgpt source
        const trialGptRes = await handleTrialCreditExhaustion(tc.err, 'sk_live_123', 'gptuser@example.com', 'chatgpt');
        assert.ok(trialGptRes, `${tc.name}: handleTrialCreditExhaustion must return response for chatgpt`);
        assert.strictEqual(trialGptRes!.isError, true);
        const parsedTrialGpt = JSON.parse(trialGptRes!.content![0]!.text);
        assert.strictEqual(parsedTrialGpt.error, tc.expectedError, `${tc.name}: error must be ${tc.expectedError}`);
        assert.strictEqual(parsedTrialGpt.manage_url, 'https://app.fodda.ai/account');
        assert.strictEqual(parsedTrialGpt.setup_url, undefined);
        assert.strictEqual(parsedTrialGpt.top_up_url, undefined);
        assert.strictEqual(parsedTrialGpt.overage_rate_usd, undefined);
        assert.ok(!trialGptRes!.content![0]!.text.includes('stripe'), `${tc.name}: must not leak stripe`);
        assert.ok(!trialGptRes!.content![0]!.text.includes('$'), `${tc.name}: must not leak dollar prices`);
        assert.ok(!trialGptRes!.content![0]!.text.includes('API calls'), `${tc.name}: must not leak "API calls" text`);

        // Test handleAccessError with chatgpt source
        const accessGptRes = await handleAccessError(tc.err, 'search_graph', 'gptuser@example.com', 'sk_live_123', 'chatgpt');
        assert.strictEqual(accessGptRes.isError, true);
        const parsedAccessGpt = JSON.parse(accessGptRes.content![0]!.text);
        assert.strictEqual(parsedAccessGpt.error, tc.expectedError, `${tc.name}: access error must be ${tc.expectedError}`);
        assert.strictEqual(parsedAccessGpt.manage_url, 'https://app.fodda.ai/account');
        assert.ok(!accessGptRes.content![0]!.text.includes('stripe'));
        assert.ok(!accessGptRes.content![0]!.text.includes('$'));
        assert.ok(!accessGptRes.content![0]!.text.includes('API calls'));
    }
    console.log('✅ Test 8 Passed: All 7 limit/gate codes on ChatGPT session return clean Commerce-Silent payloads\n');

    // ── 6. appendUsageWarning: Claude un-gated (non-pricing), ChatGPT strictly suppressed, 25-call & billing URL fixes ──
    console.log('Test 9: appendUsageWarning un-gates claude with zero $ figures while suppressing chatgpt');
    const claude80Data: any = {
        rows: [{ node_id: '1', title: 'Test Trend' }],
        _upstream_usage: { warning: 'approaching-daily-limit', daily_remaining: 4 },
        usage: { remaining: 10, total: 50, planCode: '2', upsell: { api_calls: 200, price_usd: 100, link: 'https://checkout.stripe.com/pay/test' } },
    };
    appendUsageWarning(claude80Data, 'claudeuser@example.com', 'claude');
    assert.ok(claude80Data._usage_status?.includes('25 calls'), 'Must use 25 calls daily burst limit');
    assert.ok(claude80Data._usage_status?.includes('https://app.fodda.ai/account/billing'), 'Must use https://app.fodda.ai/account/billing');
    assert.ok(!claude80Data._usage_status?.includes('$'), 'Claude daily warning must contain zero $');
    assert.ok(claude80Data._credit_warning?.includes('Save a card on Base at https://app.fodda.ai/account/billing'), 'Claude 80% warning must surface card-save renewal notice');
    assert.ok(!claude80Data._credit_warning?.includes('$'), 'Claude 80% warning must contain zero $');
    assert.ok(!claude80Data._credit_warning?.toLowerCase().includes('overage'), 'Must remove overage promise');
    assert.ok(!claude80Data._credit_warning?.includes('stripe.com'), 'Claude warning must not include Stripe checkout upsell');
    const claudeSanitized = sanitizeForScopedClient(claude80Data, 'claude');
    assert.strictEqual(claudeSanitized._usage_status, claude80Data._usage_status, 'Claude search_graph sanitization must preserve _usage_status');
    assert.strictEqual(claudeSanitized._credit_warning, claude80Data._credit_warning, 'Claude search_graph sanitization must preserve _credit_warning');

    const chatgpt80Data: any = {
        rows: [{ node_id: '1', title: 'Test Trend' }],
        _upstream_usage: { warning: 'approaching-daily-limit', daily_remaining: 4 },
        usage: { remaining: 10, total: 50, planCode: '2' },
    };
    appendUsageWarning(chatgpt80Data, 'gptuser@example.com', 'chatgpt');
    assert.strictEqual(chatgpt80Data._usage_status, undefined, 'ChatGPT must never receive _usage_status');
    assert.strictEqual(chatgpt80Data._credit_warning, undefined, 'ChatGPT must never receive _credit_warning');
    const chatgptSanitized = sanitizeForScopedClient(chatgpt80Data, 'chatgpt');
    assert.strictEqual(chatgptSanitized._usage_status, undefined);
    assert.strictEqual(chatgptSanitized._credit_warning, undefined);

    const mcpDefaultData: any = {
        _upstream_usage: { warning: 'approaching-limit', percent: 82 },
        usage: { remaining: 9, total: 50 },
    };
    appendUsageWarning(mcpDefaultData, 'mcpuser@example.com', 'mcp');
    assert.ok(mcpDefaultData._usage_status?.includes('https://app.fodda.ai/account/billing'));
    assert.ok(mcpDefaultData._credit_warning?.includes('https://app.fodda.ai/account/billing'));
    assert.ok(!mcpDefaultData._credit_warning?.toLowerCase().includes('pay-as-you-go overage'));

    // ── 7. System prompt Phase 0 cleanup verification ──
    const promptText = buildSystemPrompt(undefined, undefined, '', 'mcp');
    assert.ok(!promptText.includes('URL as Fodda Prompt'), 'CapabilitiesCatalog must not contain URL as Fodda Prompt');
    assert.ok(!promptText.includes('https://fodda.ai/account/billing'), 'Broken billing link must be replaced with app.fodda.ai/account/billing');
    assert.ok(promptText.includes('https://app.fodda.ai/account/billing'), 'CREDIT EXHAUSTION FRAMING must link to https://app.fodda.ai/account/billing');
    const spSrc = fs.readFileSync('src/systemPrompt.ts', 'utf8');
    assert.ok(!spSrc.includes('URL as Fodda Prompt'));
    assert.ok(!spSrc.includes('https://fodda.ai/account/billing'));
    console.log('✅ Test 9 Passed: Usage warnings (Claude/ChatGPT/MCP) & systemPrompt cleanup verified\n');

    console.log('All Unified Limit Error & ChatGPT Commerce-Silence tests passed successfully!');
}

runTests().catch((err) => {
    console.error('Test failed:', err);
    process.exit(1);
});

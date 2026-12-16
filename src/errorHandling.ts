/**
 * Error Handling — access gating, trial credit exhaustion, and upgrade flows.
 *
 * Extracted from index.ts to reduce monolith size.
 * Contains all 403/402-error classification and trial-to-Base account conversion logic.
 *
 * Supports both legacy shared trial keys (sk_trial_*) and individual trial
 * accounts (planCode 13) which use unique sk_live_ keys but are identified
 * as trials by the backend via response metadata.
 */

import axios from 'axios';

const API_BASE_URL = process.env.FODDA_API_URL || 'https://api.fodda.ai';
const APP_BASE_URL = process.env.FODDA_APP_URL || 'https://app.fodda.ai';

// ---------------------------------------------------------------------------
// Agent Checkout — Stripe session creation for inline credit purchase
// ---------------------------------------------------------------------------

/**
 * Returns true if the URL points to the POST-only agent-session checkout factory endpoint,
 * which must NEVER be surfaced directly to human users (clicking it opens HTTP 404).
 */
export function isPostOnlyFactoryUrl(u?: string | null): boolean {
    if (!u || typeof u !== 'string') return false;
    return u.includes('/api/account/checkout/agent-session');
}

/**
 * Attempt to create a Stripe Checkout session via the App's agent-session endpoint.
 * Returns the checkout URL on success, or null on failure.
 * Non-blocking: failures fall back to the billing page URL.
 */
export async function fetchAgentCheckoutLink(email: string | null, source: string = 'mcp'): Promise<string | null> {
    try {
        const response = await axios.post(
            `${APP_BASE_URL}/api/account/checkout/agent-session`,
            { email, source },
            { headers: { 'Content-Type': 'application/json' }, timeout: 8000 }
        );
        const candidate = response.data?.checkout_url || response.data?.checkoutUrl || response.data?.url || null;
        return isPostOnlyFactoryUrl(candidate) ? null : candidate;
    } catch (err: any) {
        console.warn(`[agent-checkout] Failed to create checkout session: ${err?.message}`);
        return null;
    }
}

/**
 * Attempt to generate a one-click Stripe setup URL for adding a payment method.
 * Calls the App's setup-url endpoint. Returns the URL on success, or null on failure.
 * Non-blocking: failures fall back to the billing page URL.
 */
export async function fetchSetupUrl(emailOrAccountId: string): Promise<string | null> {
    try {
        const body = emailOrAccountId.includes('@')
            ? { email: emailOrAccountId }
            : { accountId: emailOrAccountId };
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (process.env.FODDA_INTERNAL_API_KEY) {
            headers['x-fodda-internal-key'] = process.env.FODDA_INTERNAL_API_KEY;
        }
        const response = await axios.post(
            `${APP_BASE_URL}/api/account/setup-url`,
            body,
            { headers, timeout: 8000 }
        );
        return response.data?.setupUrl || null;
    } catch (err: any) {
        console.warn(`[setup-url] Failed to generate setup URL: ${err?.message}`);
        return null;
    }
}

// ---------------------------------------------------------------------------
// Error classification
// ---------------------------------------------------------------------------

function extractErrorCodeAndMessage(err: any): {
    code: string;
    msg: string;
    data: any;
    errorData: Record<string, any>;
} {
    const data = err?.response?.data || {};
    const errorData = (data.error && typeof data.error === 'object') ? data.error : {};
    const rawErrorStr = typeof data.error === 'string' ? data.error.trim() : '';
    // Prefer structured error codes (error.code, data.code) over prose error strings
    // (e.g. app proxy returns { error: "Daily burst limit...", code: "DAILY_LIMIT_EXCEEDED" }).
    const structuredCode =
        errorData.code ||
        data.code ||
        (rawErrorStr && !rawErrorStr.includes(' ') ? rawErrorStr : '') ||
        errorData.error_code ||
        data.error_code ||
        rawErrorStr;
    const code = (structuredCode || '').toString().toUpperCase();
    const msg = (
        data.message ||
        errorData.message ||
        rawErrorStr ||
        err?.message ||
        ''
    ).toString().toLowerCase();
    return { code, msg, data, errorData };
}

function isBaseAccountError(err: any): boolean {
    if (isIndividualTrial(err)) return false;
    const { msg, data, errorData } = extractErrorCodeAndMessage(err);
    if (
        data.isBaseFree === true ||
        data.is_base_free === true ||
        errorData.isBaseFree === true ||
        data.isFreeTier === true ||
        data.usage?.isFreeTier === true
    ) {
        return true;
    }
    const planCode = String(
        data.planCode ?? data.plan_code ?? errorData.planCode ?? errorData.plan_code ?? data.usage?.planCode ?? data.usage?.plan_code ?? ''
    ).trim().toLowerCase();
    if (planCode === '2' || planCode === 'base' || planCode === 'free') return true;

    const planName = String(
        data.plan ?? data.planName ?? data.plan_name ?? errorData.plan ?? data.usage?.plan ?? data.usage?.planName ?? ''
    ).trim().toLowerCase();
    if (planName.includes('base') || planName === 'free') return true;

    if (
        msg.includes('on base') ||
        msg.includes('base tier') ||
        msg.includes('base account') ||
        msg.includes('base api calls') ||
        msg.includes('50 starter credits') ||
        msg.includes('50 monthly credits')
    ) {
        return true;
    }
    return false;
}

/**
 * Classify API errors for access gating.
 * Now handles both 403 Forbidden (existing) and 402 Payment Required
 * (new individual trial system, planCode 13).
 */
export function classifyAccessError(err: any): 'forbidden' | 'disabled' | 'credits' | 'legacy_retired' | null {
    const status = err.response?.status;
    if (status !== 403 && status !== 402) return null;

    const { code, msg } = extractErrorCodeAndMessage(err);

    // 402 Payment Required is always a credits/limit issue
    if (status === 402) return 'credits';

    // 403 sub-classification
    if (code === 'LEGACY_TRIAL_RETIRED') return 'legacy_retired';
    if (code === 'GRAPH_DISABLED' || msg.includes('disabled')) return 'disabled';
    if (
        code === 'BASE_LIMIT_REACHED' ||
        code === 'PLAN_REQUIRED_FOR_DELIVERABLE' ||
        code === 'MAX_SPEND_REACHED' ||
        code === 'CARD_REQUIRED_FOR_DELIVERABLE' ||
        code === 'CREDITS_EXHAUSTED' ||
        code === 'INSUFFICIENT_CREDITS' ||
        code === 'LIMIT_EXCEEDED' ||
        code === 'DAILY_LIMIT_EXCEEDED' ||
        code === 'PLAN_LIMIT_EXCEEDED' ||
        code === 'TRIAL_EXHAUSTED' ||
        msg.includes('base_limit_reached') ||
        msg.includes('all 50 monthly credits on base') ||
        msg.includes('plan_required_for_deliverable') ||
        msg.includes('strategist plan') ||
        msg.includes('monthly overage spend cap') ||
        msg.includes('card_required_for_deliverable') ||
        msg.includes('card required for deliverable') ||
        msg.includes('card required') ||
        msg.includes('credit') ||
        msg.includes('limit reached') ||
        msg.includes('limit exceeded') ||
        msg.includes('limit_exceeded') ||
        msg.includes('daily limit') ||
        msg.includes('daily burst limit') ||
        msg.includes('25-call') ||
        msg.includes('25/day') ||
        msg.includes('50-call') ||
        msg.includes('50 starter credits') ||
        msg.includes('trial limit')
    ) return 'credits';
    return 'forbidden'; // FORBIDDEN — plan doesn't cover this source
}

// ---------------------------------------------------------------------------
// Unified Limit Error Builder
// ---------------------------------------------------------------------------

export interface UnifiedLimitErrorOptions {
    code: 'DAILY_LIMIT_EXCEEDED' | 'PLAN_LIMIT_EXCEEDED' | 'BASE_LIMIT_REACHED' | 'CREDITS_EXHAUSTED' | 'TRIAL_EXHAUSTED' | 'CARD_REQUIRED_FOR_DELIVERABLE' | 'PLAN_REQUIRED_FOR_DELIVERABLE' | 'MAX_SPEND_REACHED';
    setupUrl?: string | null;
    topUpUrl?: string | null;
    overageRateUsd?: number | null;
    upgradeUrl?: string | null;
    renewsAt?: string | null;
    usage?: any;
    payg?: any;
    agentCheckout?: { url?: string; checkout_url?: string; checkoutUrl?: string; api_calls?: number; price_usd?: number; price?: number } | null;
    isBase?: boolean;
}

export function buildChatGptQuotaExhausted(): { isError: boolean; content: { type: 'text'; text: string }[] } {
    return {
        isError: true,
        content: [{
            type: 'text' as const,
            text: JSON.stringify({
                error: 'QUOTA_EXHAUSTED',
                message: 'Monthly limit reached. Manage your Fodda account at https://app.fodda.ai/account.',
                manage_url: 'https://app.fodda.ai/account'
            }, null, 2)
        }]
    };
}

function buildChatGptLimitResponse(err: any): { isError: boolean; content: { type: 'text'; text: string }[] } {
    const { code, msg } = extractErrorCodeAndMessage(err);

    if (code === 'PLAN_REQUIRED_FOR_DELIVERABLE' || msg.includes('plan_required_for_deliverable') || msg.includes('strategist plan')) {
        return {
            isError: true,
            content: [{
                type: 'text' as const,
                text: JSON.stringify({
                    code: 'PLAN_REQUIRED_FOR_DELIVERABLE',
                    status: 'PLAN_REQUIRED_FOR_DELIVERABLE',
                    error: 'PLAN_REQUIRED_FOR_DELIVERABLE',
                    action: 'UPGRADE_TO_STRATEGIST',
                    message: 'This deliverable requires a higher Fodda plan. Manage your Fodda account at https://app.fodda.ai/account.',
                    manage_url: 'https://app.fodda.ai/account'
                }, null, 2)
            }]
        };
    }

    if (code === 'MAX_SPEND_REACHED' || msg.includes('monthly overage spend cap')) {
        return {
            isError: true,
            content: [{
                type: 'text' as const,
                text: JSON.stringify({
                    code: 'MAX_SPEND_REACHED',
                    status: 'MAX_SPEND_REACHED',
                    error: 'MAX_SPEND_REACHED',
                    action: 'MANAGE_SPEND_CAP',
                    message: 'Monthly spend cap reached. Manage your Fodda account at https://app.fodda.ai/account.',
                    manage_url: 'https://app.fodda.ai/account'
                }, null, 2)
            }]
        };
    }

    if (code === 'CARD_REQUIRED_FOR_DELIVERABLE' || msg.includes('card_required_for_deliverable') || msg.includes('card required for deliverable') || msg.includes('card required')) {
        return {
            isError: true,
            content: [{
                type: 'text' as const,
                text: JSON.stringify({
                    code: 'CARD_REQUIRED_FOR_DELIVERABLE',
                    status: 'CARD_REQUIRED_FOR_DELIVERABLE',
                    error: 'CARD_REQUIRED_FOR_DELIVERABLE',
                    action: 'SETUP_CARD',
                    message: 'A saved payment method or paid plan is required for this deliverable. Manage your Fodda account at https://app.fodda.ai/account.',
                    manage_url: 'https://app.fodda.ai/account'
                }, null, 2)
            }]
        };
    }

    return buildChatGptQuotaExhausted();
}

export function buildUnifiedLimitError(options: UnifiedLimitErrorOptions): {
    isError: boolean;
    content: { type: 'text'; text: string }[];
} {
    let cause = '';
    let next_action = '';
    let action = '';

    const suppressBaseOverageFields = Boolean(
        options.isBase ||
        options.code === 'BASE_LIMIT_REACHED' ||
        options.code === 'DAILY_LIMIT_EXCEEDED' ||
        options.code === 'PLAN_LIMIT_EXCEEDED'
    );

    if (options.code === 'PLAN_REQUIRED_FOR_DELIVERABLE') {
        cause = 'Packaged deliverables and scheduled trackers require the Strategist plan or higher.';
        action = 'UPGRADE_TO_STRATEGIST';
        const upUrl = options.upgradeUrl || `${APP_BASE_URL}/?plan=3`;
        next_action = `Packaged deliverables and scheduled trackers require the Strategist plan ($99/month for 200 API calls) or higher. Upgrade to Strategist at ${upUrl} or compare plans at https://www.fodda.ai/pricing`;
    } else if (options.code === 'MAX_SPEND_REACHED') {
        cause = 'Configured monthly overage spend cap reached.';
        action = 'MANAGE_SPEND_CAP';
        const upUrl = options.upgradeUrl || `${APP_BASE_URL}/?plan=3`;
        next_action = `You have reached your configured monthly overage spend cap. Raise or remove your monthly spend cap at ${APP_BASE_URL}/account/billing or upgrade to Strategist at ${upUrl}.`;
    } else if (options.code === 'BASE_LIMIT_REACHED') {
        cause = 'Monthly 50-credit limit reached on Base.';
        action = 'UPGRADE_TO_STRATEGIST';
        next_action = `You've used all 50 monthly credits on Base. Upgrade to Strategist at ${APP_BASE_URL}/?view=billing to continue now, or wait for your next monthly renewal.`;
    } else if (options.code === 'DAILY_LIMIT_EXCEEDED') {
        cause = 'Daily 25-call limit reached on free Base tier.';
        action = options.setupUrl ? 'SETUP_CARD' : 'UPGRADE_REQUIRED';
        if (options.setupUrl) {
            next_action = `Save a card on Base to lift the 25/day limit and keep 50 free credits renewing every month — Base never charges your card automatically. ${options.setupUrl}`;
        } else {
            const upUrl = options.upgradeUrl || `${APP_BASE_URL}/account/billing`;
            next_action = `Save a card on Base to lift the 25/day limit and keep 50 free credits renewing every month — Base never charges your card automatically. ${upUrl}`;
        }
    } else if (options.code === 'CARD_REQUIRED_FOR_DELIVERABLE') {
        cause = 'A saved payment method or paid plan is required to generate this deliverable.';
        action = 'SETUP_CARD';
        const pricingUrl = options.upgradeUrl || 'https://www.fodda.ai/pricing';
        if (options.setupUrl) {
            next_action = `A card on file or paid plan is required for this deliverable. Add a card to continue: ${options.setupUrl} or view plans at ${pricingUrl}`;
        } else {
            next_action = `A card on file or paid plan is required for this deliverable. Add a card or view plans at ${pricingUrl}`;
        }
    } else if (options.code === 'PLAN_LIMIT_EXCEEDED') {
        cause = 'Monthly plan limit reached.';
        action = options.setupUrl ? 'ADD_PAYMENT_METHOD' : 'VISIT_BILLING';
        if (options.setupUrl) {
            next_action = `Save a card on Base to keep 50 free credits renewing every month (plus a one-time 10-credit activation bonus; Base never charges your card), or upgrade to Strategist to continue right now. ${options.setupUrl}`;
        } else {
            const upUrl = options.upgradeUrl || `${APP_BASE_URL}/account/billing`;
            next_action = `Save a card on Base to keep 50 free credits renewing every month (plus a one-time 10-credit activation bonus; Base never charges your card), or upgrade to Strategist to continue right now. ${upUrl}`;
        }
    } else if (options.code === 'TRIAL_EXHAUSTED') {
        cause = 'Trial query allowance exhausted.';
        action = 'UPGRADE_REQUIRED';
        const upUrl = options.upgradeUrl || APP_BASE_URL;
        next_action = `Your trial queries have ended. Sign up or verify your email for a free Base account at ${upUrl}.`;
    } else {
        // CREDITS_EXHAUSTED
        cause = 'Monthly credit limit exhausted.';
        const rawCheckoutUrl = options.isBase
            ? null
            : (options.topUpUrl || options.agentCheckout?.checkout_url || options.agentCheckout?.checkoutUrl || options.agentCheckout?.url || null);
        const checkoutUrl = isPostOnlyFactoryUrl(rawCheckoutUrl) ? null : rawCheckoutUrl;
        const calls = options.agentCheckout?.api_calls || options.usage?.top_up_calls || null;
        const price = options.agentCheckout?.price_usd ?? options.agentCheckout?.price ?? options.usage?.top_up_price_usd ?? null;

        if (checkoutUrl) {
            action = 'CHECKOUT_AVAILABLE';
            if (calls && price != null) {
                next_action = `Top up ${calls} calls for $${price}: ${checkoutUrl}`;
            } else if (calls) {
                next_action = `Top up ${calls} calls: ${checkoutUrl}`;
            } else if (price != null) {
                next_action = `Top up calls for $${price}: ${checkoutUrl}`;
            } else {
                next_action = `Top up calls: ${checkoutUrl}`;
            }
        } else if (options.setupUrl) {
            action = 'ADD_PAYMENT_METHOD';
            next_action = `Save a card on Base to keep 50 free credits renewing every month (plus a one-time 10-credit activation bonus; Base never charges your card), or upgrade to Strategist to continue right now. ${options.setupUrl}`;
        } else if (options.isBase) {
            action = 'UPGRADE_REQUIRED';
            const upUrl = options.upgradeUrl || `${APP_BASE_URL}/account/billing`;
            next_action = `Save a card on Base to keep 50 free credits renewing every month (plus a one-time 10-credit activation bonus; Base never charges your card), or upgrade to Strategist to continue right now. ${upUrl}`;
        } else {
            action = 'UPGRADE_REQUIRED';
            const upUrl = options.upgradeUrl || `${APP_BASE_URL}/account/billing`;
            next_action = `You've used all your credits this cycle. Manage your account or upgrade your plan at ${upUrl}.`;
        }
    }

    const payload: Record<string, any> = {
        code: options.code,
        status: options.code,
        cause,
        next_action,
        action,
        message: next_action,
    };
    if (options.setupUrl && options.code !== 'BASE_LIMIT_REACHED') {
        payload.setup_url = options.setupUrl;
        payload.setupUrl = options.setupUrl;
    }
    if (options.topUpUrl && !isPostOnlyFactoryUrl(options.topUpUrl) && !suppressBaseOverageFields) {
        payload.top_up_url = options.topUpUrl;
    }
    if (options.overageRateUsd != null && !suppressBaseOverageFields) {
        payload.overage_rate_usd = options.overageRateUsd;
    }
    const resolvedUpgradeUrl = options.code === 'PLAN_REQUIRED_FOR_DELIVERABLE'
        ? (options.upgradeUrl || `${APP_BASE_URL}/?plan=3`)
        : options.code === 'BASE_LIMIT_REACHED'
        ? (options.upgradeUrl || `${APP_BASE_URL}/?view=billing`)
        : options.upgradeUrl;
    if (resolvedUpgradeUrl) {
        payload.upgrade_url = resolvedUpgradeUrl;
        payload.upgradeUrl = resolvedUpgradeUrl;
    }
    if (options.code === 'PLAN_REQUIRED_FOR_DELIVERABLE') {
        payload.pricing_url = 'https://www.fodda.ai/pricing';
    } else if (options.code === 'CARD_REQUIRED_FOR_DELIVERABLE') {
        payload.pricing_url = options.upgradeUrl || 'https://www.fodda.ai/pricing';
    }
    if (options.code === 'MAX_SPEND_REACHED') {
        payload.manage_url = `${APP_BASE_URL}/account/billing`;
    }
    if (options.renewsAt) {
        payload.renews_at = options.renewsAt;
    }
    if (options.usage) {
        payload.usage = options.usage;
    }
    if (options.payg && !suppressBaseOverageFields) {
        payload.payg = options.payg;
    }
    if (options.agentCheckout && !suppressBaseOverageFields) {
        payload.agent_checkout = options.agentCheckout;
    }

    return {
        isError: true,
        content: [{
            type: 'text' as const,
            text: JSON.stringify(payload, null, 2)
        }]
    };
}

function extractLimitDetails(err: any, sessionUserId?: string) {
    const { code, msg, data, errorData } = extractErrorCodeAndMessage(err);
    const isBase = isBaseAccountError(err);
    const hasCard = Boolean(
        data.hasPaymentMethod ||
        data.has_payment_method ||
        errorData.hasPaymentMethod ||
        errorData.has_payment_method ||
        data.usage?.hasPaymentMethod ||
        data.usage?.has_payment_method
    );

    const isPlanRequired = code === 'PLAN_REQUIRED_FOR_DELIVERABLE' || msg.includes('plan_required_for_deliverable') || msg.includes('strategist plan');
    const isMaxSpend = !isPlanRequired && (code === 'MAX_SPEND_REACHED' || msg.includes('monthly overage spend cap'));
    const isCardRequired = !isPlanRequired && !isMaxSpend && (code === 'CARD_REQUIRED_FOR_DELIVERABLE' || msg.includes('card_required_for_deliverable') || msg.includes('card required for deliverable') || msg.includes('card required'));
    const isDaily = !isPlanRequired && !isMaxSpend && !isCardRequired && (code === 'DAILY_LIMIT_EXCEEDED' || msg.includes('daily limit') || msg.includes('daily burst limit') || msg.includes('25-call') || msg.includes('50-call'));
    const isBaseLimit = !isPlanRequired && !isMaxSpend && !isCardRequired && !isDaily && (
        code === 'BASE_LIMIT_REACHED' ||
        msg.includes('base_limit_reached') ||
        msg.includes('all 50 monthly credits on base') ||
        (isBase && hasCard && (code === 'PLAN_LIMIT_EXCEEDED' || code === 'CREDITS_EXHAUSTED' || code === 'LIMIT_EXCEEDED'))
    );
    const isTrial = !isPlanRequired && !isMaxSpend && !isCardRequired && !isDaily && !isBaseLimit && isIndividualTrial(err);
    const isPlan = !isPlanRequired && !isMaxSpend && !isCardRequired && !isDaily && !isBaseLimit && (code === 'PLAN_LIMIT_EXCEEDED' || code === 'LIMIT_EXCEEDED' || msg.includes('monthly api call limit') || msg.includes('monthly credit limit reached') || msg.includes('plan limit') || msg.includes('50 starter credits'));

    let limitCode: UnifiedLimitErrorOptions['code'];
    if (isPlanRequired) limitCode = 'PLAN_REQUIRED_FOR_DELIVERABLE';
    else if (isMaxSpend) limitCode = 'MAX_SPEND_REACHED';
    else if (isCardRequired) limitCode = 'CARD_REQUIRED_FOR_DELIVERABLE';
    else if (isDaily) limitCode = 'DAILY_LIMIT_EXCEEDED';
    else if (isBaseLimit) limitCode = 'BASE_LIMIT_REACHED';
    else if (isTrial) limitCode = 'TRIAL_EXHAUSTED';
    else if (isPlan) limitCode = 'PLAN_LIMIT_EXCEEDED';
    else limitCode = 'CREDITS_EXHAUSTED';

    const email = sessionUserId && sessionUserId.includes('@') ? sessionUserId : null;
    const setupUrl = data.setupUrl || errorData.setupUrl || data.setup_url || errorData.setup_url || null;
    const agentCheckout = data.agent_checkout || errorData.agent_checkout || null;
    const payg = data.payg || errorData.payg || null;
    const rawTopUpUrl = agentCheckout?.checkout_url || agentCheckout?.checkoutUrl || agentCheckout?.url || data.top_up_url || payg?.checkout_url || payg?.checkoutUrl || payg?.url || payg?.link || null;
    const topUpUrl = isPostOnlyFactoryUrl(rawTopUpUrl) ? null : rawTopUpUrl;
    const overageRateUsd = data.overage_rate_usd ?? payg?.pricePerCall ?? errorData.overage_rate_usd ?? null;
    const renewsAt = data.renews_at || data.nextRenewalDate || data.usage?.nextRenewalDate || null;
    const upgradeUrl = data.upgradeUrl || data.upgrade_url || errorData.upgradeUrl || errorData.upgrade_url || (
        isPlanRequired ? `${APP_BASE_URL}/?plan=3`
        : isMaxSpend ? `${APP_BASE_URL}/?plan=3`
        : isBaseLimit ? `${APP_BASE_URL}/?view=billing`
        : isCardRequired ? 'https://www.fodda.ai/pricing'
        : isTrial ? buildPortalUpgradeUrl(email)
        : `${APP_BASE_URL}/account/billing`
    );

    return {
        limitCode,
        email,
        setupUrl,
        agentCheckout,
        payg,
        topUpUrl,
        overageRateUsd,
        renewsAt,
        upgradeUrl,
        usage: data.usage || null,
        isTrial,
        isBase,
    };
}

async function buildNonChatGptCreditLimitResponse(
    err: any,
    sessionUserId?: string
): Promise<{ isError: boolean; content: { type: 'text'; text: string }[] }> {
    const details = extractLimitDetails(err, sessionUserId);
    let setupUrl = details.setupUrl;
    const targetUser = details.email || sessionUserId;
    if (
        !setupUrl &&
        details.limitCode !== 'TRIAL_EXHAUSTED' &&
        details.limitCode !== 'PLAN_REQUIRED_FOR_DELIVERABLE' &&
        details.limitCode !== 'MAX_SPEND_REACHED' &&
        details.limitCode !== 'BASE_LIMIT_REACHED' &&
        targetUser
    ) {
        setupUrl = await fetchSetupUrl(targetUser);
    }

    let topUpUrl = details.isBase ? null : details.topUpUrl;
    if (!topUpUrl && !details.isBase && details.limitCode === 'CREDITS_EXHAUSTED') {
        topUpUrl = await fetchAgentCheckoutLink(details.email, 'mcp');
    }

    return buildUnifiedLimitError({
        code: details.limitCode,
        setupUrl,
        topUpUrl,
        overageRateUsd: details.overageRateUsd,
        upgradeUrl: details.upgradeUrl,
        renewsAt: details.renewsAt,
        usage: details.usage,
        payg: details.payg,
        agentCheckout: details.agentCheckout,
        isBase: details.isBase,
    });
}

// ---------------------------------------------------------------------------
// Access error response builder
// ---------------------------------------------------------------------------

/**
 * Build a user-friendly response for 403 errors on supplemental tools.
 * FORBIDDEN → silent skip (return empty data, not an error)
 * GRAPH_DISABLED → mention it so the user knows they opted out
 * CREDITS → trial-aware handling (auto-upgrade or prompt for email)
 */
export async function handleAccessError(err: any, toolName: string, userId?: string, apiKey?: string, source?: string): Promise<{ isError: boolean; content: { type: 'text'; text: string }[] }> {
    const accessType = classifyAccessError(err);
    if (accessType === 'forbidden') {
        // Silent skip — return empty result, NOT an error, so the LLM moves on
        return { isError: false, content: [{ type: 'text' as const, text: JSON.stringify({ data: null, note: 'This data source is not included in the user\'s current plan. Skipping.' }) }] };
    }
    if (accessType === 'disabled') {
        return { isError: false, content: [{ type: 'text' as const, text: JSON.stringify({ data: null, note: `This data source is currently disabled in the user's settings. They can re-enable it at https://app.fodda.ai` }) }] };
    }
    if (accessType === 'legacy_retired') {
        const errorMsg = err.response?.data?.error?.message || err.response?.data?.error || err.response?.data?.message
            || 'Legacy trial keys are no longer supported. Sign in at https://app.fodda.ai to get your new API key.';
        const signupUrl = err.response?.data?.signupUrl || 'https://app.fodda.ai';
        return { isError: false, content: [{ type: 'text' as const, text: JSON.stringify({ status: 'LEGACY_TRIAL_RETIRED', message: errorMsg, signupUrl }) }] };
    }
    if (accessType === 'credits') {
        if (source === 'chatgpt') {
            return buildChatGptLimitResponse(err);
        }

        const isUnauthenticated = (!apiKey || apiKey === '') && (!userId || userId === 'anonymous' || userId === 'spt_agent');
        if (isUnauthenticated) {
            return {
                isError: true,
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        status: 'AUTHENTICATION_REQUIRED',
                        error_code: 'unauthenticated',
                        message: 'No Fodda account credentials or OAuth token detected for this session. Re-authentication required.',
                        instructions: source === 'chatgpt'
                            ? 'Reconnect Fodda from ChatGPT\'s connected-apps settings to sign in again.'
                            : 'To authenticate with Claude: (1) Re-authenticate or click "Connect" via Clerk OAuth in your connector settings, (2) Or use your personal connection token from https://app.fodda.ai/settings (e.g. https://mcp.fodda.ai/c/<token>), or (3) Add an Authorization header (Bearer sk_live_...).',
                        reauth_url: 'https://app.fodda.ai/connect',
                        manage_url: 'https://app.fodda.ai/settings'
                    }, null, 2)
                }]
            };
        }

        return await buildNonChatGptCreditLimitResponse(err, userId);
    }
    // Not an access error — fall through to generic handling
    const msg = err.response?.data?.error?.message || err.response?.data?.message || err.message;
    return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: msg }) }] };
}

// ---------------------------------------------------------------------------
// Trial detection helpers
// ---------------------------------------------------------------------------

/**
 * Build the portal upgrade URL for a trial user.
 * Pre-fills their email so the portal can skip the identification step.
 */
function buildPortalUpgradeUrl(email?: string | null): string {
    const base = `${APP_BASE_URL}/portal`;
    const params = new URLSearchParams({ action: 'upgrade' });
    if (email && email.includes('@')) params.set('email', email);
    return `${base}?${params.toString()}`;
}

/**
 * Determine whether the error response indicates an individual trial account
 * (planCode 13). These keys look like sk_live_ but the backend tags them
 * as trial via response metadata.
 */
function isIndividualTrial(err: any): boolean {
    const data = err.response?.data || {};
    const errorObj = data.error || {};
    // Check planCode in multiple locations the backend might place it
    const planCode = data.planCode ?? data.plan_code ?? errorObj.planCode ?? errorObj.plan_code;
    if (planCode !== undefined && String(planCode) === '13') return true;
    // Check explicit boolean flags
    if (data.isTrial === true || data.is_trial === true) return true;
    if (errorObj.isTrial === true || errorObj.is_trial === true) return true;
    // Check error code
    const code = (errorObj.code || data.code || '').toString().toUpperCase();
    if (code === 'TRIAL_EXHAUSTED') return true;
    return false;
}

// ---------------------------------------------------------------------------
// Trial credit exhaustion handler
// ---------------------------------------------------------------------------

/**
 * Trial-aware credit exhaustion handler for core graph tools.
 *
 * Supports two trial flavours:
 *   1. Legacy shared trial keys  — apiKey starts with `sk_trial_`
 *   2. Individual trial accounts  — apiKey is `sk_live_` but backend returns
 *      planCode 13 / isTrial / TRIAL_EXHAUSTED in the error response.
 *
 * When a trial user hits their limit:
 *   - If ChatGPT source → clean QUOTA_EXHAUSTED with zero commerce/pricing
 *   - Non-ChatGPT → unified limit error payload with verbatim next_action
 * Falls through to generic error handling for non-credit errors.
 */
export async function handleTrialCreditExhaustion(
    err: any,
    sessionApiKey: string,
    sessionUserId: string,
    sessionSource?: string
): Promise<{ isError: boolean; content: { type: 'text'; text: string }[] } | null> {
    const accessType = classifyAccessError(err);

    // ── Legacy trial key retirement — surface API message directly ──
    if (accessType === 'legacy_retired') {
        const errorMsg = err.response?.data?.error?.message || err.response?.data?.error || err.response?.data?.message
            || 'Legacy trial keys are no longer supported. Sign up for a free Base account at app.fodda.ai to get monthly API calls.';
        const signupUrl = err.response?.data?.signupUrl || err.response?.data?.error?.signupUrl || 'https://app.fodda.ai';

        return {
            isError: false,
            content: [{
                type: 'text' as const,
                text: JSON.stringify({
                    status: 'LEGACY_TRIAL_RETIRED',
                    message: errorMsg,
                    signupUrl,
                    action: 'VISIT_APP',
                    note: 'Present the message to the user exactly as written — it already contains the right context (new account created, existing account found, or signup needed). Include the signupUrl as a clickable link.',
                }, null, 2)
            }]
        };
    }

    if (accessType !== 'credits') return null; // Not a credit error — let caller handle

    // ── ChatGPT guard: zero commerce/Stripe/prices ──
    if (sessionSource === 'chatgpt') {
        return buildChatGptLimitResponse(err);
    }

    return await buildNonChatGptCreditLimitResponse(err, sessionUserId);
}

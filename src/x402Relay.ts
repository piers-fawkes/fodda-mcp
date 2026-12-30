/**
 * x402 relay: lets callers with no Fodda account pay per call over A2A and MCP.
 *
 * The Fodda API already prices, verifies and settles x402. This module only carries
 * the API's own challenge to the buyer and the buyer's signed payment back to the API,
 * so there is one price list, one replay ledger and one settlement path.
 *
 * Rules that keep it safe:
 *  - Requests go out as an ordinary public buyer: no API key, no HMAC signature, no
 *    X-Fodda-Billing, no X-Onboarding-Session. Sending any of those would let an unpaid
 *    caller borrow this server's trust (the onboarding header alone comps consults).
 *  - One payment buys exactly one API call. A signed authorization can only settle once.
 *  - A request carrying a payment is never retried automatically.
 *  - Only single-step lookups are sold here. Multi-step products (brand intelligence,
 *    deep research, dossiers, plans) need an account and a plan.
 */
import axios from 'axios';
import { API_BASE_URL } from './foddaClient.js';
import type { Request } from 'express';
import type { FoddaRequestFn } from './types.js';

/**
 * The hostname that takes payments, e.g. pay.fodda.ai. Unset = payments off everywhere.
 * Kept off mcp.fodda.ai so the directory-listed connector never handles a payment.
 */
export const x402Host = (): string => (process.env.X402_HOST || '').trim().toLowerCase();
/** Reads Host only: X-Forwarded-Host is caller-supplied. */
export const isX402Request = (req: Request): boolean =>
    x402Host() !== '' && String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '') === x402Host();

export const UNKEYED_RATE_LIMIT_PER_MINUTE = 60;
/** Cloud Run appends the real client address last; earlier entries are caller-supplied. */
export const callerIp = (req: Request): string =>
    String(req.headers['x-forwarded-for'] || '').split(',').pop()?.trim() || req.ip || 'unknown';

/** Single-step routes that may be bought. Anything else is refused before any request is made. */
const SELLABLE: Array<{ method: 'GET' | 'POST'; path: RegExp }> = [
    { method: 'POST', path: /^\/v1\/search\/(domain|report)$/ },
    { method: 'GET', path: /^\/v1\/earnings\/company\/[A-Za-z0-9.%-]{1,20}(\/(qa|history))?$/ },
    { method: 'GET', path: /^\/v1\/earnings\/divergence(\?.*)?$/ },
    { method: 'POST', path: /^\/v1\/verify\/claim$/ },
    { method: 'POST', path: /^\/v1\/analysts\/consult$/ },
];
/** Public, unpaid lookups a sold call depends on. Never sent with a payment attached. */
const FREE_PATHS = new Set(['/v1/analysts']);

export interface X402PaymentRequired {
    x402Version: number;
    error?: string;
    resource?: any;
    accepts: any[];
    extensions?: any;
}
export interface X402Receipt { success: boolean; transaction: string; network: string; payer?: string }

/** The API wants payment, or refused the one supplied. */
export class X402PaymentRequiredError extends Error {
    constructor(public readonly paymentRequired: X402PaymentRequired, public readonly code: string | null, message: string) {
        super(message);
        this.name = 'X402PaymentRequiredError';
    }
}
/** The call is not for sale without an account. */
export class X402NotSellableError extends Error {
    constructor() {
        super('This request is a multi-step product and needs a Fodda account. Sign in or get a key at https://app.fodda.ai');
        this.name = 'X402NotSellableError';
    }
}

const encode = (o: unknown) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64');
const decode = (h: unknown): any => {
    if (typeof h !== 'string' || !h) return null;
    try { return JSON.parse(Buffer.from(h, 'base64').toString('utf8')); } catch { return null; }
};

export interface X402Session { request: FoddaRequestFn; receipt: () => X402Receipt | null }

/**
 * Returns a drop-in replacement for foddaRequest that pays with `payment` (or asks for one).
 * Throws X402PaymentRequiredError on 402 and X402NotSellableError for anything not listed above.
 */
export function createX402Session(payment: unknown, source: 'a2a' | 'mcp'): X402Session {
    let receipt: X402Receipt | null = null;
    let spent = false;

    const request: FoddaRequestFn = async (method, path, _apiKey, _userId, body) => {
        const isFree = method === 'GET' && FREE_PATHS.has(path);
        if (!isFree && !SELLABLE.some(s => s.method === method && s.path.test(path))) throw new X402NotSellableError();
        if (!isFree && spent) throw new Error('One x402 payment buys one call.');

        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'User-Agent': `fodda-x402-relay/1.0 (${source})`,
            'X-Fodda-Source': `x402-${source}`,
        };
        if (payment && !isFree) {
            headers['PAYMENT-SIGNATURE'] = encode(payment);
            spent = true;
        }
        const response = await axios.request({
            method,
            url: `${process.env.FODDA_API_URL || API_BASE_URL}${path}`,
            headers,
            ...(method === 'GET' ? {} : { data: body ?? {} }),
            timeout: 90000,
            validateStatus: () => true,
        });

        const settled = decode(response.headers['payment-response']);
        if (settled?.success) receipt = settled as X402Receipt;
        if (response.status >= 200 && response.status < 300) return response.data;

        const apiError = response.data?.error;
        const code: string | null = typeof apiError === 'object' ? apiError?.code ?? null : null;
        const message: string = (typeof apiError === 'object' ? apiError?.message : null) || 'Payment is required for this request.';
        const challenge = decode(response.headers['payment-required']);
        if (response.status === 402 && Array.isArray(challenge?.accepts)) {
            throw new X402PaymentRequiredError(payment ? { ...challenge, error: message } : challenge, code, message);
        }
        const err: any = new Error(message);
        err.response = { status: response.status, data: response.data };
        throw err;
    };
    return { request, receipt: () => receipt };
}

/**
 * Upstream API-key validation + per-credential rate limiting for the MCP transport.
 *
 * Why: the transport's 401 gate used to check only that *some* key was present. A made-up key
 * opened a session, and tools that run Gemini before charging (deep research, read_url) still
 * delivered when the meter rejected the key. We now confirm a client-supplied key against the
 * API once (GET /v1/account, non-billable: 0 calls) and cache the verdict by key hash.
 *
 * Fail-open on network/5xx (an API outage must not lock every user out of the MCP); fail-closed
 * only on an explicit 401 from the API.
 */
import crypto from 'crypto';

export type KeyVerdict = 'valid' | 'invalid' | 'unknown';

type Requester = (method: string, path: string, apiKey: string, userId: string) => Promise<any>;

const VALID_TTL_MS = 5 * 60 * 1000;
const INVALID_TTL_MS = 60 * 1000;
const MAX_CACHE_ENTRIES = 20_000;

const verdictCache = new Map<string, { verdict: KeyVerdict; expires: number }>();
const inflight = new Map<string, Promise<KeyVerdict>>();

export function hashCredential(secret: string): string {
    return crypto.createHash('sha256').update(secret).digest('hex');
}

function remember(hash: string, verdict: KeyVerdict, ttlMs: number) {
    if (verdictCache.size >= MAX_CACHE_ENTRIES) {
        // Drop the oldest insertion (Map preserves insertion order).
        const oldest = verdictCache.keys().next().value;
        if (oldest !== undefined) verdictCache.delete(oldest);
    }
    verdictCache.set(hash, { verdict, expires: Date.now() + ttlMs });
}

export async function checkApiKey(apiKey: string, requester: Requester): Promise<KeyVerdict> {
    if (!apiKey) return 'invalid';
    const hash = hashCredential(apiKey);
    const hit = verdictCache.get(hash);
    if (hit && hit.expires > Date.now()) return hit.verdict;

    const pending = inflight.get(hash);
    if (pending) return pending;

    const p = (async (): Promise<KeyVerdict> => {
        try {
            await requester('GET', '/v1/account', apiKey, '');
            remember(hash, 'valid', VALID_TTL_MS);
            return 'valid';
        } catch (err: any) {
            const status = err?.response?.status;
            if (status === 401) {
                remember(hash, 'invalid', INVALID_TTL_MS);
                return 'invalid';
            }
            // 402/403 (exhausted / suspended) are real accounts: let the session open so the
            // API's own per-call messages explain what to do. Network/5xx → fail open, uncached.
            if (status === 402 || status === 403) {
                remember(hash, 'valid', VALID_TTL_MS);
                return 'valid';
            }
            console.warn(`[keyValidation] upstream check inconclusive (status=${status ?? 'network'}); failing open`);
            return 'unknown';
        } finally {
            inflight.delete(hash);
        }
    })();
    inflight.set(hash, p);
    return p;
}

/** Test hook. */
export function _resetKeyValidationCache() {
    verdictCache.clear();
    inflight.clear();
    buckets.clear();
}

// ── Fixed-window rate limiter (per instance) ────────────────────────────────
// Keyed by credential hash (or a caller-chosen key such as "ip:<addr>"). Generous enough for
// interactive agents (a busy research turn is ~10–30 calls), tight enough to stop scripted abuse.
const buckets = new Map<string, { windowStart: number; count: number }>();
const WINDOW_MS = 60 * 1000;

export function rateLimitHit(key: string, limitPerMinute: number, now: number = Date.now()): { limited: boolean; retryAfterSec: number } {
    let b = buckets.get(key);
    if (!b || now - b.windowStart >= WINDOW_MS) {
        if (buckets.size >= MAX_CACHE_ENTRIES) {
            for (const [k, v] of buckets) {
                if (now - v.windowStart >= WINDOW_MS) buckets.delete(k);
            }
            if (buckets.size >= MAX_CACHE_ENTRIES) {
                const oldest = buckets.keys().next().value;
                if (oldest !== undefined) buckets.delete(oldest);
            }
        }
        b = { windowStart: now, count: 0 };
        buckets.set(key, b);
    }
    b.count += 1;
    if (b.count > limitPerMinute) {
        return { limited: true, retryAfterSec: Math.max(1, Math.ceil((b.windowStart + WINDOW_MS - now) / 1000)) };
    }
    return { limited: false, retryAfterSec: 0 };
}

export const MCP_RATE_LIMIT_PER_MINUTE = Number(process.env.MCP_RATE_LIMIT_PER_MINUTE || 240);

// Connection tokens are opaque [A-Za-z0-9_-] strings (the website enforces the same shape).
// Validating before the lookup stops `/c/..%2F..%2F<path>` from steering the secret-bearing
// request to other website paths (Express 5 decodes %2F in params; URL parsing normalises `..`).
export const MCP_CONNECTION_TOKEN_RE = /^[A-Za-z0-9_-]{1,256}$/;

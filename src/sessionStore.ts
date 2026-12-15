/**
 * Session & OAuth Token Store — Persistent storage for MCP sessions and OAuth tokens.
 *
 * Backed by Cloud Firestore with an in-memory L1 cache.
 * Ensures sessions and OAuth token resolutions survive container restarts, redeployments,
 * and multi-instance Cloud Run scaling without forcing clients into re-authentication loops.
 */

import crypto from 'crypto';
import { Firestore } from '@google-cloud/firestore';

export interface StoredSession {
    sessionId: string;
    /** Legacy: raw key on docs written before 1.46.162. New docs write '' here. */
    apiKey: string;
    /** SHA-256 of the session owner's API key. Raw keys are never persisted. */
    apiKeyHash?: string;
    userId: string;
    clerkUserId?: string | undefined;
    source?: string | undefined;
    clientSlug?: string | undefined;
    offeringSlug?: string | undefined;
    createdAt: number;
    updatedAt: number;
}

export interface StoredOAuthToken {
    apiKey: string;
    userId: string;
    clerkUserId?: string;
    expiresAt: number;
}

/**
 * Firestore shape for `mcp_oauth_tokens` (v2). The Fodda API key is AES-256-GCM encrypted with a
 * key derived (HKDF) from the bearer token itself, and the doc id is SHA-256(token). Reading the
 * collection therefore yields nothing usable without the user's live token.
 */
interface EncryptedOAuthDoc {
    v: 2;
    iv: string;
    tag: string;
    ct: string;
    expiresAt: number;
}

const SESSIONS_COLLECTION = 'mcp_sessions';
const OAUTH_TOKENS_COLLECTION = 'mcp_oauth_tokens';
const MAX_OAUTH_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour ceiling; also capped by the JWT's own exp
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;         // 7 days

// In-memory L1 caches
const l1SessionCache = new Map<string, { data: StoredSession; cachedAt: number }>();
const l1OAuthCache = new Map<string, StoredOAuthToken>();
const L1_TTL_MS = 60 * 1000; // 1 minute memory cache

let db: Firestore | null = null;

export function getDb(): Firestore | null {
    if (!db) {
        try {
            const projectId = process.env.GOOGLE_CLOUD_PROJECT || process.env.GCP_PROJECT || 'fodda-mcp';
            db = new Firestore({ projectId });
        } catch (err: any) {
            console.error('[sessionStore] Failed to initialize Firestore client:', err?.message);
            return null;
        }
    }
    return db;
}

export function setDbForTesting(customDb: Firestore | null): void {
    db = customDb;
}

// ---------------------------------------------------------------------------
// OAuth Token Resolution Persistence
// ---------------------------------------------------------------------------

export function hashOAuthToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function deriveOAuthCacheKey(rawToken: string): Buffer {
    return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(rawToken), Buffer.from('fodda-mcp-oauth-cache'), Buffer.from('v2'), 32));
}

export function encryptOAuthPayload(rawToken: string, plain: { apiKey: string; userId: string; clerkUserId?: string }, expiresAt: number): EncryptedOAuthDoc {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', deriveOAuthCacheKey(rawToken), iv);
    const ct = Buffer.concat([cipher.update(JSON.stringify(plain), 'utf8'), cipher.final()]);
    return { v: 2, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ct: ct.toString('base64'), expiresAt };
}

export function decryptOAuthPayload(rawToken: string, doc: EncryptedOAuthDoc): { apiKey: string; userId: string; clerkUserId?: string } | null {
    try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', deriveOAuthCacheKey(rawToken), Buffer.from(doc.iv, 'base64'));
        decipher.setAuthTag(Buffer.from(doc.tag, 'base64'));
        const pt = Buffer.concat([decipher.update(Buffer.from(doc.ct, 'base64')), decipher.final()]).toString('utf8');
        const parsed = JSON.parse(pt);
        if (!parsed || typeof parsed.apiKey !== 'string') return null;
        return {
            apiKey: parsed.apiKey,
            userId: String(parsed.userId || ''),
            ...(typeof parsed.clerkUserId === 'string' && parsed.clerkUserId ? { clerkUserId: parsed.clerkUserId } : {}),
        };
    } catch {
        return null;
    }
}

/**
 * Cache lifetime for a resolved token: at most 1h, and never past the JWT's own `exp`.
 * Opaque tokens (no decodable exp) get the 1h ceiling. Returns 0 for an already-expired JWT.
 */
export function oauthCacheTtlMs(rawToken: string, now: number = Date.now()): number {
    const parts = rawToken.split('.');
    if (parts.length === 3) {
        try {
            const payload = JSON.parse(Buffer.from(parts[1] || '', 'base64url').toString('utf8'));
            if (typeof payload?.exp === 'number') {
                return Math.max(0, Math.min(MAX_OAUTH_TOKEN_TTL_MS, payload.exp * 1000 - now));
            }
        } catch { /* not a JWT — fall through */ }
    }
    return MAX_OAUTH_TOKEN_TTL_MS;
}

/**
 * Retrieve a resolved OAuth token mapping for the raw bearer token.
 */
export async function getStoredOAuthToken(rawToken: string): Promise<StoredOAuthToken | null> {
    const tokenHash = hashOAuthToken(rawToken);
    const mem = l1OAuthCache.get(tokenHash);
    if (mem && mem.expiresAt > Date.now()) {
        return mem;
    }

    const firestore = getDb();
    if (!firestore) return null;

    try {
        const ref = firestore.collection(OAUTH_TOKENS_COLLECTION).doc(tokenHash);
        const doc = await ref.get();
        if (!doc.exists) return null;
        const data = doc.data() as any;
        // Legacy (pre-v2) docs hold a raw API key: scrub and treat as a miss.
        if (!data || data.v !== 2) {
            ref.delete().catch(() => {});
            return null;
        }
        if (!data.expiresAt || data.expiresAt <= Date.now()) {
            ref.delete().catch(() => {});
            return null;
        }
        const plain = decryptOAuthPayload(rawToken, data as EncryptedOAuthDoc);
        if (!plain?.apiKey) return null;
        const resolved: StoredOAuthToken = { ...plain, expiresAt: data.expiresAt };
        l1OAuthCache.set(tokenHash, resolved);
        return resolved;
    } catch (err: any) {
        console.warn(`[sessionStore] Failed to read OAuth token from Firestore:`, err?.message);
        return null;
    }
}

/**
 * Persist a resolved OAuth token mapping (encrypted at rest, TTL capped by the token's exp).
 */
export async function storeOAuthToken(
    rawToken: string,
    apiKey: string,
    userId: string,
    ttlMs: number = oauthCacheTtlMs(rawToken),
    clerkUserId?: string
): Promise<void> {
    if (ttlMs <= 0) return;
    const tokenHash = hashOAuthToken(rawToken);
    const expiresAt = Date.now() + ttlMs;

    if (l1OAuthCache.size > 10_000) {
        const now = Date.now();
        for (const [k, v] of l1OAuthCache) if (v.expiresAt <= now) l1OAuthCache.delete(k);
    }
    const payload = { apiKey, userId, ...(clerkUserId ? { clerkUserId } : {}) };
    l1OAuthCache.set(tokenHash, { ...payload, expiresAt });

    const firestore = getDb();
    if (!firestore) return;

    try {
        await firestore.collection(OAUTH_TOKENS_COLLECTION).doc(tokenHash).set(encryptOAuthPayload(rawToken, payload, expiresAt));
    } catch (err: any) {
        console.warn(`[sessionStore] Failed to persist OAuth token to Firestore:`, err?.message);
    }
}

// ---------------------------------------------------------------------------
// Session State Persistence
// ---------------------------------------------------------------------------

export function hashSessionKey(apiKey: string): string {
    return crypto.createHash('sha256').update(apiKey).digest('hex');
}

/** True when the stored session belongs to a credential (hash or legacy raw key). */
export function sessionHasOwner(s: StoredSession): boolean {
    return !!(s.apiKeyHash || s.apiKey);
}

/** Constant-time check that `apiKey` is the session owner's credential. */
export function sessionKeyMatches(s: StoredSession, apiKey: string): boolean {
    if (!apiKey) return false;
    const expected = s.apiKeyHash || (s.apiKey ? hashSessionKey(s.apiKey) : '');
    if (!expected) return false;
    const a = Buffer.from(hashSessionKey(apiKey), 'hex');
    const b = Buffer.from(expected, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Retrieve an MCP session by sessionId.
 */
export async function getStoredSession(sessionId: string): Promise<StoredSession | null> {
    const mem = l1SessionCache.get(sessionId);
    if (mem && (Date.now() - mem.cachedAt < L1_TTL_MS)) {
        return mem.data;
    }

    const firestore = getDb();
    if (!firestore) return null;

    try {
        const doc = await firestore.collection(SESSIONS_COLLECTION).doc(sessionId).get();
        if (!doc.exists) return null;
        const data = doc.data() as StoredSession;
        if (!data || !sessionHasOwner(data)) return null;

        if (data.updatedAt && (Date.now() - data.updatedAt > SESSION_TTL_MS)) {
            // Stale session
            firestore.collection(SESSIONS_COLLECTION).doc(sessionId).delete().catch(() => {});
            return null;
        }

        l1SessionCache.set(sessionId, { data, cachedAt: Date.now() });
        return data;
    } catch (err: any) {
        console.warn(`[sessionStore] Failed to read session ${sessionId} from Firestore:`, err?.message);
        return null;
    }
}

/**
 * Persist or update an MCP session.
 */
export async function storeSession(
    sessionId: string,
    data: {
        apiKey: string;
        userId: string;
        clerkUserId?: string | undefined;
        source?: string | undefined;
        clientSlug?: string | undefined;
        offeringSlug?: string | undefined;
    }
): Promise<void> {
    const now = Date.now();
    const existing = l1SessionCache.get(sessionId)?.data;

    const payload: StoredSession = {
        sessionId,
        apiKey: '', // never persist the raw key (also blanks legacy docs on merge)
        apiKeyHash: data.apiKey ? hashSessionKey(data.apiKey) : (existing?.apiKeyHash || ''),
        userId: data.userId,
        clerkUserId: data.clerkUserId || existing?.clerkUserId || '',
        source: data.source || existing?.source || '',
        clientSlug: data.clientSlug || existing?.clientSlug || '',
        offeringSlug: data.offeringSlug || existing?.offeringSlug || '',
        createdAt: existing?.createdAt || now,
        updatedAt: now,
    };

    l1SessionCache.set(sessionId, { data: payload, cachedAt: now });

    const firestore = getDb();
    if (!firestore) return;

    try {
        await firestore.collection(SESSIONS_COLLECTION).doc(sessionId).set(payload, { merge: true });
    } catch (err: any) {
        console.warn(`[sessionStore] Failed to persist session ${sessionId} to Firestore:`, err?.message);
    }
}

/**
 * Delete a session from persistent storage.
 */
export async function deleteStoredSession(sessionId: string): Promise<void> {
    l1SessionCache.delete(sessionId);
    const firestore = getDb();
    if (!firestore) return;

    try {
        await firestore.collection(SESSIONS_COLLECTION).doc(sessionId).delete();
    } catch (err: any) {
        console.warn(`[sessionStore] Failed to delete session ${sessionId} from Firestore:`, err?.message);
    }
}

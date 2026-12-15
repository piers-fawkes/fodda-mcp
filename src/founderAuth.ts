/**
 * Fail-Closed Founder Allowlist Gate
 *
 * Strictly gates founder-only MCP tools (e.g. `mint_onboarding_magic_link`) on a
 * server-verified caller identity (Clerk OAuth → clerk-resolve, /c/<token> → website
 * token store, or internal service auth). Header/query-asserted emails are NEVER
 * trusted (`identityTrusted === false` always fails closed).
 */

export const FOUNDER_ONLY_TOOLS = new Set<string>([
    'mint_onboarding_magic_link',
]);

const DEFAULT_FOUNDER_ADMIN_EMAILS = ['piers.fawkes@psfk.com'];

/**
 * Parse the allowed founder emails from `FOUNDER_ADMIN_EMAILS` (comma-separated).
 * - If the env var is undefined, defaults to `['piers.fawkes@psfk.com']`.
 * - If the env var is explicitly set (even to empty/whitespace), NEVER falls back
 *   to open or default — returns only valid trimmed lowercase emails (fail-closed).
 */
export function getFounderAdminEmails(): Set<string> {
    const raw = process.env.FOUNDER_ADMIN_EMAILS;
    if (raw === undefined) {
        return new Set(DEFAULT_FOUNDER_ADMIN_EMAILS);
    }
    const parsed = raw
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e.length > 0 && e.includes('@') && !e.includes(' '));
    return new Set(parsed);
}

/**
 * Optional Clerk user ID allowlist via `FOUNDER_ADMIN_CLERK_IDS` (comma-separated).
 * Empty unless explicitly configured.
 */
export function getFounderAdminClerkIds(): Set<string> {
    const raw = process.env.FOUNDER_ADMIN_CLERK_IDS;
    if (!raw) return new Set();
    const parsed = raw
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && id.startsWith('user_'));
    return new Set(parsed);
}

export interface FounderAuthCheckInput {
    userId?: string | null | undefined;
    clerkUserId?: string | null | undefined;
    identityTrusted: boolean;
}

export interface FounderAuthCheckResult {
    allowed: boolean;
    verifiedEmail: string | null;
    reason?: string;
}

/**
 * Fail-closed check for founder-only tool visibility and execution.
 */
export function checkFounderCaller(input: FounderAuthCheckInput): FounderAuthCheckResult {
    if (!input.identityTrusted) {
        return { allowed: false, verifiedEmail: null, reason: 'untrusted_identity' };
    }

    const allowedEmails = getFounderAdminEmails();
    const allowedClerkIds = getFounderAdminClerkIds();

    const normalizedUser = typeof input.userId === 'string' ? input.userId.trim().toLowerCase() : '';
    if (normalizedUser && allowedEmails.has(normalizedUser)) {
        return { allowed: true, verifiedEmail: normalizedUser };
    }

    const normalizedClerkId = typeof input.clerkUserId === 'string' ? input.clerkUserId.trim() : '';
    if (normalizedClerkId && allowedClerkIds.has(normalizedClerkId)) {
        const primaryEmail = Array.from(allowedEmails)[0] ?? DEFAULT_FOUNDER_ADMIN_EMAILS[0] ?? 'piers.fawkes@psfk.com';
        return { allowed: true, verifiedEmail: primaryEmail };
    }

    return { allowed: false, verifiedEmail: null, reason: 'not_on_founder_allowlist' };
}

/**
 * Strip any server secret values from error text before returning to an MCP client.
 */
export function redactSecrets(text: string): string {
    if (!text) return text;
    let out = text;
    const secrets = [
        process.env.FODDA_INTERNAL_API_KEY,
        process.env.FODDA_MCP_SECRET,
    ].filter((s): s is string => typeof s === 'string' && s.trim().length >= 8);
    for (const secret of secrets) {
        out = out.split(secret).join('[REDACTED]');
    }
    return out;
}

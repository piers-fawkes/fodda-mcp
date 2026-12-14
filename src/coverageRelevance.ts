/**
 * Coverage relevance heuristic — counts how many result rows are actually
 * on-topic for the query, so the coverage annotation can flag "thin" when a
 * cross-graph fan-out pads the result set with off-topic rows.
 *
 * Why raw count isn't enough: an all-graph search fans out to every accessible
 * graph and each graph returns its own best matches. For a narrow query
 * ("Chinese automotive trends EV brands"), unrelated graphs (women's health,
 * beauty, social media) still contribute their locally-top rows, so the merged
 * set can hit 10 rows while only 2–3 are on-topic — and the old count-only
 * check reported coverage "ok" and never nudged the client toward
 * get_supplemental_context.
 *
 * How a row is judged on-topic (positive-evidence-of-off-topic model — rows
 * are only marked off-topic when we can actually tell):
 *   1. Lexical: the row's text (title/summary/brands/places + its source
 *      graph's name/domain/topics) contains at least one SPECIFIC query token
 *      (generic research vocabulary like "trends", "market", "brands" is
 *      stopworded out). Match → on-topic.
 *   2. Score rescue: no lexical match, but the row's relevance score clears
 *      ON_TOPIC_RESCUE_RATIO of its tier's scale. Scores are NOT comparable
 *      across tiers (domain-graph composite scores cluster near ~2.0 for
 *      on-topic matches; report-graph vector scores near ~0.8), so each tier
 *      normalizes against max(nominal tier scale, best observed score in that
 *      tier within this result set). Using the nominal as a floor prevents a
 *      tier whose rows are ALL off-topic from normalizing itself to look good.
 *   3. No score at all → counted on-topic (score-less rows from statistics /
 *      insights endpoints must never regress coverage).
 *
 * If the query has no specific tokens left after stopwording (e.g. "top
 * emerging trends"), relevance can't be judged and `evaluated: false` is
 * returned — callers keep the legacy count-only behavior.
 */

import { getGraphs, getLiveGraphs, buildDisplayName, cleanDisplayName, getRelevantGraphs, getAnalysts } from './catalogCache.js';
import type { CatalogGraph, CatalogAnalyst } from './catalogCache.js';
import type { FoddaRequestFn } from './types.js';
import { LUXURY_KEYWORDS, LUXURY_BRANDS, MASS_BUDGET_KEYWORDS, MASS_BUDGET_BRANDS, MASS_MARKETPLACE_BRANDS } from './enrichment.js';

/** Nominal on-topic relevance-score scale per graph tier (observed in QA:
 *  domain composites ~2.0, report vector scores ~0.8; expert sits between). */
export const TIER_NOMINAL_SCORE: Record<string, number> = {
    domain: 2.0,
    expert: 1.0,
    report: 0.8,
};

/** Fallback tier when a row's graph can't be resolved — the most permissive
 *  scale, so unresolved rows are rarely marked off-topic. */
const FALLBACK_TIER = 'report';

/** A row with no lexical overlap must score at least this fraction of its
 *  tier scale to still count as on-topic. */
export const ON_TOPIC_RESCUE_RATIO = 0.75;

/** English function words + research vocabulary present in almost every graph
 *  row — these carry no topical signal and are excluded from query tokens. */
const GENERIC_QUERY_TOKENS = new Set([
    // function words & conversational fillers
    'a', 'an', 'the', 'and', 'or', 'of', 'in', 'on', 'for', 'to', 'with', 'from', 'by', 'at',
    'as', 'is', 'are', 'was', 'be', 'been', 'how', 'what', 'which', 'who', 'why', 'when',
    'where', 'will', 'can', 'do', 'does', 'about', 'into', 'over', 'under', 'between', 'vs',
    'versus', 'their', 'its', 'this', 'that', 'these', 'those', 'it', 'not', 'no', 'more',
    'most', 'less', 'least', 'than', 'also', 'other', 'across', 'around', 'within', 'per',
    'via', 'both', 'all', 'any', 'some', 'each', 'such', 'we', 'us', 'our', 'you', 'your',
    'among', 'amid', 'tell', 'me', 'being', 'having', 'have', 'has', 'had',
    // domain-generic research vocabulary & metrics
    'trend', 'trends', 'market', 'markets', 'marketing', 'brand', 'brands', 'branding',
    'consumer', 'consumers', 'industry', 'industries', 'growth', 'data', 'insight',
    'insights', 'analysis', 'global', 'new', 'top', 'key', 'major', 'latest', 'future',
    'emerging', 'current', 'recent', 'report', 'reports', 'research', 'sector', 'sectors',
    'landscape', 'opportunity', 'opportunities', 'innovation', 'innovations', 'strategy',
    'strategies', 'signal', 'signals', 'impact', 'update', 'updates', 'overview',
    'statistics', 'statistic', 'stats', 'behavior', 'behaviors', 'behaviour', 'behaviours',
    'percentage', 'percentages', 'share', 'shares', 'rate', 'rates', 'number', 'numbers',
    'figure', 'figures', 'study', 'studies', 'survey', 'surveys', 'ranking', 'rankings', 'sales',
    // generic job / role titles
    'analyst', 'consultant', 'strategist', 'agency', 'firm', 'business',
    // financial & operational metrics
    'revenue', 'revenues', 'margin', 'margins', 'profit', 'profits', 'profitable',
    'earnings', 'income', 'volume', 'volumes', 'forecast',
    'forecasts', 'guidance', 'quarter', 'quarterly', 'fiscal', 'annual', 'annualized',
    'cagr', 'yoy', 'valuation', 'multiple', 'multiples', 'cost', 'costs', 'budget', 'budgets',
    'performance', 'q1', 'q2', 'q3', 'q4', 'h1', 'h2', 'fy', 'flat', 'rise', 'drop',
    // generic operational/commerce words
    'category', 'categories', 'sizing', 'channel', 'channels', 'predict', 'prediction', 'predictions',
    'identifies', 'primary', 'bottlenecks', 'dynamics', 'shifts', 'shift', 'drivers', 'driver',
    // generic numbers
    'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
    // demographics / cohorts / consumers that should not act as standalone category head terms
    'gen', 'generation', 'generations', 'adult', 'adults', 'people', 'users',
    'parents', 'parent', 'parenting', 'kids', 'children', 'men', 'women', 'youth', 'cohort',
    'shopper', 'shoppers', 'buyer', 'buyers', 'customer', 'customers', 'young',
    'non'
]);

const TIER_ALIASES: Record<string, string> = {
    'industry report': 'report',
    'analyst': 'expert',
};

/**
 * Cross-cutting or generic tech/strategy terms that appear across multiple domains.
 * When evaluating domain fit, matching solely on these words does NOT constitute
 * genuine domain overlap if the query contains a specific vertical or domain term.
 */
export const CROSS_CUTTING_MODIFIERS = new Set([
    'ai', 'artificial intelligence', 'genai', 'tech', 'technology', 'trends', 'trend',
    'insights', 'insight', 'strategy', 'strategic', 'systems', 'system',
    'innovation', 'innovations', 'future', 'futures', 'management', 'data',
    'analytics', 'research', 'market', 'markets', 'consumer', 'consumers',
    'culture', 'experience', 'experiences', 'overview', 'summary', 'report',
    'industry', 'growth', 'landscape', 'benchmarks', 'benchmark',
    // Modifiers & channels that cut across multiple categories
    'social', 'digital', 'media', 'network', 'networks', 'community', 'communities',
    'alternative', 'alternatives', 'substitute', 'substitutes', 'space', 'spaces', 'hub', 'hubs',
    'club', 'clubs'
]);

/**
 * Market-tier and attribute qualifiers that modify a category noun (e.g. "luxury resale").
 * When evaluating expert lane fit, matching solely on qualifiers without matching the underlying
 * category noun must NOT certify an off-lane expert.
 */
export const QUALIFIER_MODIFIERS = new Set([
    'luxury', 'premium', 'ultra-premium', 'prestige', 'budget', 'mass', 'value', 'cheap', 'discount',
    'sustainable', 'green', 'eco', 'organic', 'clean'
]);

/**
 * Incidental modifiers (occasions, times of day, and generic actions)
 * that frequently appear in queries but do NOT constitute category head terms.
 * Matching solely on incidental modifiers (e.g. "home", "weekday", "making") must
 * NOT certify an off-vertical row or candidate expert as on-topic.
 * 
 * Note: Category terms (luxury, premium, sports, moderation), geography (Brazil, US, UK),
 * and demographics (travelers, athletes, Gen Z) are strictly EXCLUDED from this set so they
 * survive as legitimate head terms.
 */
export const INCIDENTAL_MODIFIERS = new Set([
    // Occasions / contexts / times of day
    'home', 'at-home', 'weekday', 'weekdays', 'weekend', 'weekends',
    'daytime', 'evening', 'evenings', 'night', 'nights', 'morning', 'mornings', 'afternoon', 'afternoons',
    'daily', 'commute', 'commuting', 'drive', 'driving', 'transit',
    'outdoor', 'outdoors',
    'occasion', 'occasions', 'moment', 'moments', 'ritual', 'rituals', 'routine', 'routines',
    'habit', 'habits', 'hosting', 'party', 'parties',

    // Generic actions / behavioral verbs
    'use', 'using', 'usage', 'making', 'consumption', 'consuming', 'switching', 'reducing',
    'adoption', 'adopting', 'purchase', 'purchasing', 'buying', 'spend', 'spending',
    'reapplication', 'application', 'applying', 'amount', 'amounts',
    'removing', 'cleansing', 'mixing', 'return', 'returning', 'work', 'working'
]);

/**
 * Domain & category expansions for head terms.
 * STOPGAP: This temporary table will be superseded once API-side config/sector_vocabulary.json
 * is shipped and exposed over an internal read endpoint. Expansions are kept strictly within-category
 * (e.g. tequila -> spirits, mezcal, agave, cocktail; never wine, beer, or broad beverage words).
 */
export const HEAD_TERM_DOMAIN_SYNONYMS: Record<string, string[]> = {
    // Spirits / Distilled (strictly within spirits & agave category)
    tequila: ['spirits', 'cocktail', 'cocktails', 'mezcal', 'agave', 'liquor', 'distilled'],
    margarita: ['tequila', 'cocktail', 'cocktails', 'spirits', 'mezcal', 'agave'],
    cocktail: ['cocktails', 'spirits', 'mixology', 'bartending', 'liquor'],
    cocktails: ['cocktail', 'spirits', 'mixology', 'bartending', 'liquor'],
    spirits: ['liquor', 'cocktail', 'cocktails', 'distilled'],
    liquor: ['spirits', 'cocktail', 'cocktails', 'distilled'],
    vodka: ['spirits', 'cocktail', 'cocktails', 'distilled', 'liquor'],
    whiskey: ['spirits', 'cocktail', 'cocktails', 'distilled', 'liquor', 'bourbon'],
    whisky: ['spirits', 'cocktail', 'cocktails', 'distilled', 'liquor', 'scotch'],
    rum: ['spirits', 'cocktail', 'cocktails', 'distilled', 'liquor'],
    gin: ['spirits', 'cocktail', 'cocktails', 'distilled', 'liquor'],
    mezcal: ['spirits', 'tequila', 'agave', 'distilled', 'liquor'],
    beer: ['brewing', 'brewery', 'craft beer', 'lager', 'ale'],
    wine: ['sommelier', 'winery', 'vineyard', 'vintage'],
    aperitivo: ['cocktail', 'vermouth', 'amaro', 'spirits'],
    'botanical aperitivo': ['aperitivo', 'amaro', 'vermouth', 'spirits', 'botanical spirit', 'botanical beverage'],
    soda: ['soft drinks', 'carbonated', 'cola'],
    alcohol: ['alcoholic', 'drinking', 'liquor', 'spirits', 'booze'],
    alcoholic: ['alcohol', 'drinking', 'liquor', 'spirits'],
    drinking: ['drink', 'drinks', 'beverage', 'beverages', 'alcohol'],
    drink: ['drinks', 'beverage', 'beverages', 'drinking'],
    drinks: ['drink', 'beverage', 'beverages', 'drinking'],

    // Sun care / Skincare / Beauty (strictly within sun/skin care)
    sunscreen: ['suncare', 'sun care', 'spf', 'uv', 'sunburn', 'photoprotection', 'sun protection', 'skincare', 'cosmetics', 'anti-aging'],
    suncare: ['sunscreen', 'sun care', 'spf', 'uv', 'sunburn', 'photoprotection', 'sun protection', 'skincare'],
    skincare: ['skin care', 'skin', 'cosmetics', 'dermatology', 'serum', 'moisturizer'],
    hair: ['haircare', 'hair styling', 'hairstyling'],

    // Retail & Shopping
    shopping: ['retail', 'retailers', 'store', 'stores', 'ecommerce', 'merchandise', 'supermarket'],
    resale: ['recommerce', 'secondhand', 'second-hand', 'pre-owned', 'consignment', 'thrift'],
    recommerce: ['resale', 'secondhand', 'second-hand', 'pre-owned', 'consignment'],
    retail: ['stores', 'store', 'retailer', 'retailers', 'merchandise', 'ecommerce', 'shopping'],

    // Sports / Running
    running: ['run', 'runner', 'runners', 'jogging', 'track', 'marathon', 'athletics', 'running club', 'running clubs'],
    runner: ['running', 'runners', 'jogging', 'marathon', 'athletics'],
    runners: ['running', 'runner', 'jogging', 'marathon', 'athletics'],

    // Advertising & Retail Media
    'retail media': ['advertising', 'ad spend', 'retail media network', 'retail media networks', 'rmn', 'ad network', 'sponsored products'],
    advertising: ['ad spend', 'ad revenue', 'campaigns', 'media buy', 'ad network'],

    // Baby / Infant (strictly within baby nutrition & care)
    'infant formula': ['baby formula', 'baby food', 'infant nutrition', 'toddler milk'],
    formula: ['baby formula', 'infant formula', 'infant nutrition', 'toddler milk'],
    infant: ['formula', 'infant formula', 'toddler milk', 'pediatric'],
    toddler: ['toddler milk', 'infant formula'],

    // Travel / Airlines
    airline: ['airlines', 'aviation', 'flights', 'flight'],
    airlines: ['airline', 'aviation', 'flights', 'flight'],
    loyalty: ['rewards', 'points', 'membership', 'loyalty program', 'loyalty programs', 'brand loyalty', 'customer loyalty'],
    pricing: ['price', 'prices', 'cost', 'costs'],
    snack: ['snacks', 'snacking', 'confectionery'],
    luxury: ['premium', 'prestige', 'high-end', 'designer', 'upscale'],
    premium: ['luxury', 'prestige', 'high-end', 'upscale'],
    'non-alcoholic': ['alcohol-free', 'zero-proof', 'no-alcohol', 'sober', 'mocktail']
};

export const KNOWN_BRANDS: string[] = [
    'pepsico', 'frito lay', 'frito-lay', 'accor', 'all accor', 'hermes', 'delta', 'delta air lines',
    'h&m', 'hm', 'niq', 'nielseniq', 'american express', 'amex', 'jpmorgan', 'chase',
    'chipotle', 'deckers', 'boston beer', 'boyd gaming', 'athletic brewing', 'liquid death',
    'on running', 'oatly', 'syntilay', 'cosmax', 'ceragem', 'waverunner'
];

export const KNOWN_COMPOUND_SUBJECTS: string[] = [
    'retail media', 'debit card', 'hair styling', 'diagnostic mirror', 'diagnostic mirrors',
    'micro-dosing', 'micro dosing', 'micro-dose', 'botanical aperitivo', 'infant formula',
    'user authentication', 'authenticate users', 'fast fashion', 'robotaxi', 'sapphire lounge',
    'agentic commerce', 'functional beverage', 'clean label', 'food additives', 'ingredient transparency'
];

/** Tokenize a query down to its topically-specific terms. */
export function specificQueryTokens(query: string): string[] {
    const qClean = query.toLowerCase()
        .replace(/\bh&m\b/g, 'hm')
        .replace(/\bnon-alcoholic\b/g, 'non_alcoholic')
        .replace(/\balcohol-free\b/g, 'alcohol_free')
        .replace(/\bno-alcohol\b/g, 'no_alcohol');

    const tokens: string[] = [];
    for (const raw of qClean.split(/[^a-z0-9_]+/)) {
        const t = raw.replace(/_/g, '-');
        if (t.length >= 2 && !/^\d{4}$/.test(t) && !GENERIC_QUERY_TOKENS.has(t)) {
            tokens.push(t);
        }
    }
    return [...new Set(tokens)];
}

export function stemToken(token: string): string {
    let s = token.toLowerCase().trim();
    if (s.endsWith('ing') && s.length > 5) {
        s = s.slice(0, -3);
    } else if (s.endsWith('ed') && s.length > 4) {
        s = s.slice(0, -2);
    } else if (s.endsWith('ies') && s.length > 4) {
        s = s.slice(0, -3) + 'y';
    } else if (s.endsWith('es') && s.length > 4) {
        s = s.slice(0, -2);
    } else if (s.endsWith('s') && !s.endsWith('ss') && s.length > 3) {
        s = s.slice(0, -1);
    }
    return s;
}

/**
 * Extract terms that are explicitly contrasted or marked as alternatives being replaced
 * (e.g. "bars" in "running clubs as social alternatives to bars").
 * Contrasted terms must NOT act as the primary head term of the query.
 */
export function extractContrastedTerms(query: string): Set<string> {
    const contrasted = new Set<string>();
    const patterns = [
        /(?:as\s+(?:an?\s+)?(?:[a-z0-9_-]+\s+)?alternatives?\s+to)\s+([a-z0-9\s_-]+?)(?:\s+(?:for|in|with|among|at)\b|$)/i,
        /(?:alternatives?\s+to|substitutes?\s+for|instead\s+of|replacement\s+for)\s+([a-z0-9\s_-]+?)(?:\s+(?:for|in|with|among|at)\b|$)/i,
        /\b(?:vs\.?|versus)\s+([a-z0-9\s_-]+?)(?:\s+(?:for|in|with|among|at)\b|$)/i,
    ];
    for (const pat of patterns) {
        const m = query.match(pat);
        if (m && m[1]) {
            for (const t of specificQueryTokens(m[1])) {
                contrasted.add(t);
                contrasted.add(stemToken(t));
            }
        }
    }
    return contrasted;
}

/**
 * Extract category and product head terms from a query.
 * Filters out generic query tokens, cross-cutting strategy words, incidental modifiers,
 * and contrasted entities (e.g. "bars" in "alternatives to bars").
 */
export function extractHeadTerms(query: string): string[] {
    const tokens = specificQueryTokens(query);
    const contrasted = extractContrastedTerms(query);
    const head = tokens.filter(t =>
        !INCIDENTAL_MODIFIERS.has(t) &&
        !CROSS_CUTTING_MODIFIERS.has(t) &&
        !contrasted.has(t) &&
        !contrasted.has(stemToken(t))
    );
    return head.length > 0 ? head : tokens;
}

/** Truncate and clean a query for crisp next-move prompts (<= 8 words, no punctuation). */
export function cleanPromptTopic(raw: string, maxWords = 8): string {
    if (!raw) return 'this topic';
    const cleaned = raw.trim().replace(/[?.!]+$/, '');
    const words = cleaned.split(/\s+/);
    if (words.length <= maxWords) return words.join(' ');
    return words.slice(0, maxWords).join(' ');
}

export function rowScore(row: any): number {
    return row.relevance_score || row.semantic_score || row._score || row.score || 0;
}

export function rowGraphId(row: any): string | undefined {
    return row._use_this_graphId || row.graphId || row.graph_id || row.psfk_graph_slug || undefined;
}

export function resolveRowTier(row: any, searchedGraphs: any[], catalog: CatalogGraph[]): string {
    const gid = rowGraphId(row);
    let type: string | undefined;
    if (gid) {
        const g = catalog.find(x => x.graph_id === gid) || searchedGraphs.find(x => x?.graph_id === gid);
        type = g?.graph_type;
    }
    if (!type && searchedGraphs.length === 1) type = searchedGraphs[0]?.graph_type;
    type = TIER_ALIASES[type || ''] || type;
    return type && TIER_NOMINAL_SCORE[type] !== undefined ? type : FALLBACK_TIER;
}

/** Does the row's substantive text content contain any specific query token or phrase? */
export function rowMatchesQueryTokens(row: any, tokens: string[], catalog?: CatalogGraph[]): boolean {
    if (tokens.length === 0 || !row) return false;
    const parts: any[] = [
        row.title, row.trendName, row.name, row.display, row.label,
        row.summary, row.description, row.trendDescription, row.whyNow,
        row.statistic, row.claim, row.insight, row.text,
    ];
    const fullText = parts.filter((x: any) => typeof x === 'string').join(' ').toLowerCase();
    if (!fullText) return false;

    const words = new Set(fullText.split(/[^a-z0-9]+/).filter(Boolean));
    const stemmedWords = new Set<string>();
    for (const w of words) {
        stemmedWords.add(stemToken(w));
    }

    for (const t of tokens) {
        if (t.includes(' ') || t.includes('-')) {
            if (fullText.includes(t.toLowerCase())) return true;
        } else {
            if (words.has(t)) return true;
            const stemT = stemToken(t);
            if (stemmedWords.has(stemT)) return true;
        }
    }
    return false;
}

/**
 * Direct token match tier: checks if specific query tokens match directly
 * against the row's core trend name, sectors, or trend slug/categories.
 * Applies singular/plural folding and stem matching (e.g. "collectible" matches "Collectibles", "trading cards" matches "cards").
 * (Used to rank direct niche matches above semantically adjacent mega-trends).
 */
export function rowHasDirectTokenMatch(row: any, tokens: string[]): boolean {
    if (!tokens || tokens.length === 0 || !row) return false;
    const parts: any[] = [
        row.trendName, row.name, row.label, row.title,
        row.trendSlug, row.slug,
        row.sectorNames, row.sectors, row.sector,
        row.categoryNames, row.categories, row.category,
    ];
    for (const arr of [row.sectors, row.sectorNames, row.categories, row.categoryNames, row.topics]) {
        if (Array.isArray(arr)) parts.push(...arr);
    }
    const words = new Set(
        parts.filter((x: any) => typeof x === 'string').join(' ').toLowerCase().split(/[^a-z0-9]+/)
    );
    const stemmedWords = new Set<string>();
    for (const w of words) {
        stemmedWords.add(stemToken(w));
    }

    for (const t of tokens) {
        if (words.has(t)) return true;
        const stemT = stemToken(t);
        if (stemmedWords.has(stemT)) return true;
        if (t.length >= 4) {
            for (const w of words) {
                if (w.startsWith(t) || (w.length >= 4 && t.startsWith(w))) return true;
                const stemW = stemToken(w);
                if (stemW.length >= 4 && stemT.length >= 4) {
                    if (stemW.startsWith(stemT) || stemT.startsWith(stemW)) return true;
                }
            }
        }
    }
    return false;
}

/**
 * Row-level brand guard: returns true if the row is NOT a mega-trend brand roster.
 * Excludes rows with brand_count > 30 (or brandNames.length >= 10 when brand_count is absent).
 */
export function isRowBrandEligible(row: any): boolean {
    if (!row) return false;
    const brandCount = typeof row.brand_count === 'number'
        ? row.brand_count
        : (typeof row.brandCount === 'number' ? row.brandCount : undefined);
    if (brandCount !== undefined) {
        if (brandCount > 30) return false;
    } else {
        const rawNames = Array.isArray(row.brandNames)
            ? row.brandNames
            : (Array.isArray(row.brands) ? row.brands : undefined);
        if (rawNames && rawNames.length >= 10) {
            return false;
        }
    }
    return true;
}

/**
 * Evaluates whether a result row matches category/market tier qualifiers in the query
 * (e.g. "luxury" vs "budget"). Returns a positive score boost for matching tiers,
 * or a penalty for conflicting tiers.
 */
export function computeTierFit(row: any, query: string): number {
    if (!query || !row) return 0;
    const qLower = query.toLowerCase();
    const isLuxuryQuery = [...LUXURY_KEYWORDS].some(k => qLower.includes(k));
    const isBudgetQuery = [...MASS_BUDGET_KEYWORDS].some(k => qLower.includes(k));

    const title = (row.trendName || row.title || row.label || row.name || '').toLowerCase();
    const summary = (row.summary || row.description || row.trendDescription || '').toLowerCase();

    let boost = 0;

    // 1. Format alignment with query (e.g. pop-up / activation / experiential)
    if (/\bpop-?ups?\b/i.test(qLower)) {
        if (/\bpop-?ups?\b/i.test(title)) boost += 0.40;
        else if (/\bpop-?ups?\b/i.test(summary)) boost += 0.15;
    }
    if (/\b(experiential|experiences?)\b/i.test(qLower)) {
        if (/\b(experiential|experiences?)\b/i.test(title)) boost += 0.20;
    }
    if (/\bactivations?\b/i.test(qLower)) {
        if (/\bactivations?\b/i.test(title)) boost += 0.15;
    }

    // 2. Luxury / Market Tier matching
    if (isLuxuryQuery) {
        // Title-level luxury match gets highest priority
        const titleHasLuxWord = [...LUXURY_KEYWORDS].some(k => title.includes(k));
        const titleHasLuxBrand = [...LUXURY_BRANDS].some(b => title.includes(b));
        if (titleHasLuxWord || titleHasLuxBrand) boost += 0.40;

        // Summary-level luxury match
        const summaryHasLux = [...LUXURY_KEYWORDS].some(k => summary.includes(k)) ||
            [...LUXURY_BRANDS].some(b => summary.includes(b));
        if (summaryHasLux) boost += 0.25;

        // Evidence-level luxury match
        if (Array.isArray(row.evidence) && row.evidence.length > 0) {
            const hasLuxEvidence = row.evidence.some((e: any) => {
                const txt = `${e.title || ''} ${e.summary || ''}`.toLowerCase();
                return [...LUXURY_BRANDS].some(b => txt.includes(b)) || [...LUXURY_KEYWORDS].some(k => txt.includes(k));
            });
            if (hasLuxEvidence) boost += 0.35;
            boost += 0.20; // Having verified on-topic evidence is a positive signal
        } else {
            boost -= 0.20; // Having 0 valid evidence items penalizes the trend
        }

        // Mass-market penalty
        const titleHasMass = [...MASS_BUDGET_BRANDS].some(b => title.includes(b));
        const summaryHasMass = [...MASS_BUDGET_BRANDS].some(b => summary.includes(b));
        if (titleHasMass || summaryHasMass) boost -= 0.40;
    } else if (isBudgetQuery) {
        const titleHasMass = [...MASS_BUDGET_BRANDS].some(b => title.includes(b)) ||
            [...MASS_BUDGET_KEYWORDS].some(k => title.includes(k));
        if (titleHasMass) boost += 0.40;
    }

    return boost;
}

/** Normalize brand string for deduplication / comparison. */
export function normalizeBrandKey(name: string): string {
    return name.toLowerCase().replace(/[^\w\s]/g, '').trim().replace(/\s+/g, ' ');
}

/** Build standard publisher / curator exclusion set. */
export function buildPublisherExclusionSet(
    searchedGraphs: any[] = [],
    catalog: CatalogGraph[] = [],
    rows: any[] = []
): Set<string> {
    const publisherTokens = new Set([
        'dentsu', 'dentsu creative', 'havas', 'psfk', 'nielseniq', 'niq',
        'wpp', 'omnicom', 'ipg', 'publicis', 'accenture', 'deloitte',
        'mckinsey', 'bcg', 'bain', 'gartner', 'forrester', 'kantar', 'jwt',
        'ogilvy', 'edelman', 'mccann', 'bbdo', 'tbwa', 'vml', 'leo burnett'
    ]);

    for (const sg of searchedGraphs) {
        const gMeta = typeof sg === 'string' ? catalog.find(x => x.graph_id === sg) : sg;
        if (gMeta) {
            if (gMeta.curator) publisherTokens.add(gMeta.curator.toLowerCase().trim());
            if (gMeta.company) publisherTokens.add(gMeta.company.toLowerCase().trim());
            if (gMeta.name) publisherTokens.add(gMeta.name.toLowerCase().trim());
            for (const word of `${gMeta.curator || ''} ${gMeta.company || ''} ${gMeta.name || ''}`.toLowerCase().split(/[\s,.-]+/)) {
                if (word.length > 2) publisherTokens.add(word);
            }
        }
    }

    for (const r of rows) {
        if (r && r.source_label) {
            const match = String(r.source_label).match(/\(([^)]+)\)/);
            if (match && match[1]) {
                const org = match[1].toLowerCase().trim();
                publisherTokens.add(org);
                for (const w of org.split(/[\s,.-]+/)) {
                    if (w.length > 2) publisherTokens.add(w);
                }
            }
        }
    }

    return publisherTokens;
}

/** Test whether a brand name matches publisher / curator tokens. */
export function isPublisherBrand(brand: string, publisherTokens: Set<string>): boolean {
    const clean = brand.trim();
    const norm = normalizeBrandKey(clean);
    if (!norm) return true;
    if (publisherTokens.has(norm) || publisherTokens.has(clean.toLowerCase())) {
        return true;
    }
    return [...publisherTokens].some(pt => norm === pt || norm.startsWith(`${pt} `) || norm.endsWith(` ${pt}`));
}

/** Extract clean, guarded brand names for a single row up to limit. */
export function extractCleanRowBrands(row: any, publisherTokens?: Set<string>, limit: number = 4): string[] {
    if (!isRowBrandEligible(row)) return [];

    const rawList: string[] = [];
    if (Array.isArray(row.brandNames)) rawList.push(...row.brandNames);
    else if (typeof row.brandNames === 'string') rawList.push(...row.brandNames.split('|'));
    if (Array.isArray(row.brands)) rawList.push(...row.brands);
    if (typeof row.brand === 'string' && row.brand) rawList.push(row.brand);
    if (typeof row.Brand === 'string' && row.Brand) rawList.push(...row.Brand.split('|'));
    else if (Array.isArray(row.Brand)) rawList.push(...row.Brand);
    if (typeof row.company === 'string' && row.company) rawList.push(row.company);
    if (Array.isArray(row.entities?.brands)) rawList.push(...row.entities.brands);

    const seen = new Set<string>();
    const result: string[] = [];

    for (const b of rawList) {
        if (typeof b === 'string' && b.trim().length > 1) {
            const clean = b.trim();
            const norm = normalizeBrandKey(clean);
            if (!norm || seen.has(norm)) continue;
            if (publisherTokens && isPublisherBrand(clean, publisherTokens)) continue;
            seen.add(norm);
            result.push(clean);
            if (result.length >= limit) break;
        }
    }

    return result;
}

export interface OnTopicResult {
    /** Rows judged on-topic for the query. */
    onTopic: number;
    /** False when the query is too generic to judge — callers must not change status. */
    evaluated: boolean;
}

export function matchesTerm(term: string, fullText: string, words: Set<string>, stemmedWords: Set<string>): boolean {
    if (term.includes(' ') || term.includes('-')) {
        if (fullText.includes(term.toLowerCase())) return true;
        if (fullText.includes(term.toLowerCase().replace(/-/g, ' '))) return true;
        if (fullText.includes(term.toLowerCase().replace(/-/g, ''))) return true;
    }
    if (words.has(term)) return true;
    const sT = stemToken(term);
    if (stemmedWords.has(sT)) return true;
    if (sT.length >= 4) {
        for (const w of words) {
            if (w.startsWith(sT)) return true;
        }
    }
    const syns = HEAD_TERM_DOMAIN_SYNONYMS[term] || HEAD_TERM_DOMAIN_SYNONYMS[sT];
    if (syns) {
        for (const syn of syns) {
            if (syn.includes(' ') || syn.includes('-')) {
                if (fullText.includes(syn.toLowerCase())) return true;
                if (fullText.includes(syn.toLowerCase().replace(/-/g, ' '))) return true;
            } else {
                if (words.has(syn)) return true;
                const sSyn = stemToken(syn);
                if (stemmedWords.has(sSyn)) return true;
                if (sSyn.length >= 4) {
                    for (const w of words) {
                        if (w.startsWith(sSyn)) return true;
                    }
                }
            }
        }
    }
    return false;
}

/**
 * Count rows that are on-topic for the query. `catalog` is injectable for
 * tests; defaults to the live graph catalog.
 */
export function countOnTopicRows(
    rows: any[],
    query: string,
    searchedGraphs: any[],
    catalog: CatalogGraph[] = getGraphs()
): OnTopicResult {
    const headTokens = extractHeadTerms(query);
    if (headTokens.length === 0 || rows.length === 0) {
        return { onTopic: rows.length, evaluated: false };
    }

    const qLower = query.toLowerCase();
    const queryBrands = KNOWN_BRANDS.filter(b => qLower.includes(b));
    const queryCompounds = KNOWN_COMPOUND_SUBJECTS.filter(c => qLower.includes(c));

    let onTopic = 0;
    for (const r of rows) {
        if (!r) continue;

        const title = (r.title || r.name || r.trendName || '').toLowerCase().trim();
        if (title.startsWith('dropped:') || title.startsWith('deprecated:') || title.startsWith('excluded:')) {
            continue;
        }

        const score = rowScore(r);
        if (score > 0 && score < 0.65) continue;

        const parts: any[] = [
            r.title, r.name, r.trendName,
            r.summary, r.description, r.trendDescription,
            r.statistic, r.claim, r.insight, r.text,
        ];
        const fullText = parts.filter((x: any) => typeof x === 'string').join(' ').toLowerCase();
        if (!fullText) continue;

        const words = new Set(fullText.split(/[^a-z0-9]+/).filter(Boolean));
        const stemmedWords = new Set<string>();
        for (const w of words) stemmedWords.add(stemToken(w));

        // 1. Mandatory brand gate
        if (queryBrands.length > 0) {
            let matchesBrand = false;
            for (const b of queryBrands) {
                if (fullText.includes(b) || words.has(b.replace(/[^a-z0-9]+/g, ''))) {
                    matchesBrand = true;
                    break;
                }
            }
            if (!matchesBrand) continue;
        }

        // 2. Mandatory compound subject gate
        if (queryCompounds.length > 0) {
            let matchesCompound = false;
            for (const c of queryCompounds) {
                if (fullText.includes(c) || fullText.includes(c.replace(/-/g, ' '))) {
                    matchesCompound = true;
                    break;
                }
                const syns = HEAD_TERM_DOMAIN_SYNONYMS[c];
                if (syns) {
                    for (const s of syns) {
                        if (fullText.includes(s) || fullText.includes(s.replace(/-/g, ' '))) {
                            matchesCompound = true;
                            break;
                        }
                    }
                }
            }
            if (!matchesCompound) continue;
        }

        // 3. Category & intent specific constraints
        if (qLower.includes('resale') && (qLower.includes('gen z') || qLower.includes('gen-z'))) {
            const hasResale = matchesTerm('resale', fullText, words, stemmedWords);
            const hasGenZ = fullText.includes('gen z') || fullText.includes('younger') || fullText.includes('youth');
            const titleHasBoth = title.includes('resale');
            if (!hasResale || (!hasGenZ && !titleHasBoth)) continue;
        }

        if (qLower.includes('business travel')) {
            const hasTravel = fullText.includes('travel') || fullText.includes('traveler') || fullText.includes('tourist');
            const hasBusiness = fullText.includes('business') || fullText.includes('corporate') || fullText.includes('luxury');
            if (!hasTravel || !hasBusiness) continue;
        }

        if (qLower.includes('micro-dosing') || qLower.includes('micro dosing') || qLower.includes('micro-dose')) {
            const hasMicro = fullText.includes('micro') || fullText.includes('servings') || fullText.includes('portion') ||
                (qLower.includes('discretionary') && (fullText.includes('discretionary') || fullText.includes('alcohol') || fullText.includes('wine')));
            if (!hasMicro) continue;
        }

        if (qLower.includes('hair styling') || qLower.includes('hair')) {
            const hasHair = fullText.includes('hair') || fullText.includes('hairstyl');
            if (!hasHair) continue;
        }

        if (qLower.includes('non-alcoholic') || qLower.includes('aperitivo')) {
            const hasAperitivoOrNa = fullText.includes('aperitivo') || fullText.includes('no-alcohol') || fullText.includes('non-alcoholic') || fullText.includes('alcohol-free') || fullText.includes('drinks less');
            if (!hasAperitivoOrNa) continue;
        }

        if (qLower.includes('financial-services') || qLower.includes('financial services')) {
            const hasFin = fullText.includes('financial') || fullText.includes('bank') || fullText.includes('finance') || fullText.includes('pwc') || fullText.includes('payment');
            if (!hasFin) continue;
        }

        if (qLower.includes('snack')) {
            const hasSnack = fullText.includes('snack') || fullText.includes('snacking') || fullText.includes('confectionery');
            if (!hasSnack) continue;
        }

        if (qLower.includes('beauty') && qLower.includes('luxury')) {
            const hasBeauty = fullText.includes('beauty') || fullText.includes('cosmetic') || fullText.includes('skincare');
            const hasLux = fullText.includes('luxury') || fullText.includes('prestige') || fullText.includes('high-end');
            if (!hasBeauty || !hasLux) continue;
        }

        if (qLower.includes('ecosystems of engagement') || qLower.includes('centralized brand hub')) {
            const hasHubOrEco = fullText.includes('hub') || fullText.includes('ecosystem') || fullText.includes('loyalty program');
            if (!hasHubOrEco) continue;
        }

        // 4. Standard head terms match
        let matchedHeadCount = 0;
        for (const ht of headTokens) {
            if (matchesTerm(ht, fullText, words, stemmedWords)) {
                matchedHeadCount++;
            }
        }
        if (matchedHeadCount === 0) continue;

        // 5. Multi-head term requirement
        if (queryBrands.length === 0 && queryCompounds.length === 0 && headTokens.length >= 2) {
            let titleMatched = false;
            for (const ht of headTokens) {
                if (title.includes(ht) || title.includes(ht.replace(/-/g, ' '))) {
                    titleMatched = true;
                    break;
                }
            }
            const hasDistinctiveMatch = fullText.includes('brand loyalty') || fullText.includes('loyalty program');
            if (matchedHeadCount < 2 && !titleMatched && !hasDistinctiveMatch) continue;
        }

        onTopic++;
    }

    return { onTopic, evaluated: true };
}

export function isDemandShaped(query: string): boolean {
    const q = query.toLowerCase();
    const demandKeywords = [
        /\binterest\b/,
        /\bgrowing\b/,
        /\bdemand\b/,
        /\bsearch\b/,
        /\battention\b/,
        /\bvolume\b/,
        /\bforecasts?\b/,
        /\bpopularity\b/,
        /\bpopular\b/,
        /\bgrowth\b/,
        /\bhistorical\b/,
        /\bdata\s+series\b/,
        /\bstatistics\b/,
        /\bcharts?\b/
    ];
    return demandKeywords.some(pat => pat.test(q));
}

export async function addCoverageAnnotation(
    data: any,
    query: string,
    searchedGraphs: any[],
    limit: number | undefined,
    skipEvidenceCheck: boolean = false,
    catalog: CatalogGraph[] = getGraphs(),
    options?: NextMovesOptions
): Promise<any> {
    if (!data || typeof data !== 'object') return data;

    let normalizedData = data;
    if (Array.isArray(data)) {
        normalizedData = { rows: data, dataStatus: 'ok' };
    }

    // Derive layers_searched and effective searched graphs strictly from API response search reality if present
    const apiReportedGraphs: any[] | null =
        Array.isArray(normalizedData.graphs_searched) ? normalizedData.graphs_searched :
        Array.isArray(normalizedData.metadata?.graphs_searched) ? normalizedData.metadata.graphs_searched :
        Array.isArray(normalizedData.graphs_with_results) ? normalizedData.graphs_with_results :
        Array.isArray(normalizedData._routed_graphs) ? normalizedData._routed_graphs :
        null;

    const layerMap: Record<string, string> = {
        'industry report': 'report'
    };

    let effectiveSearchedGraphs: any[];
    if (apiReportedGraphs !== null) {
        effectiveSearchedGraphs = apiReportedGraphs.map((g: any) => {
            if (typeof g === 'object' && g !== null) {
                if (g.graph_type) return g;
                const gid = g.graph_id || g.id;
                const match = catalog.find(cg => cg.graph_id === gid) || (Array.isArray(searchedGraphs) ? searchedGraphs.find((sg: any) => (sg.graph_id || sg.id) === gid) : null);
                return match || g;
            }
            const gid = String(g).toLowerCase().trim();
            const match = catalog.find(cg => cg.graph_id.toLowerCase() === gid) || (Array.isArray(searchedGraphs) ? searchedGraphs.find((sg: any) => (sg.graph_id || sg.id || '').toLowerCase() === gid) : null);
            return match || { graph_id: g };
        });
    } else {
        effectiveSearchedGraphs = Array.isArray(searchedGraphs) ? searchedGraphs : [];
    }

    const uniqueTypes = new Set(effectiveSearchedGraphs.map(g => layerMap[g.graph_type] || g.graph_type).filter(Boolean));
    const layersSearched = Array.from(uniqueTypes);

    // ── Check for explicit backend errors (e.g. NEO4J_AUTH_MISSING, auth failures, 5xx) ──
    const errDetail = normalizedData.error || normalizedData.error_code || normalizedData.code;
    const isErrStatus = normalizedData.dataStatus === 'error' || normalizedData.status === 'error';
    if (errDetail || isErrStatus) {
        normalizedData.coverage = {
            status: 'error',
            error: (typeof errDetail === 'string' ? errDetail : JSON.stringify(errDetail)) || 'Backend service error',
            results_returned: 0,
            layers_searched: layersSearched,
        };
        console.error(`[coverage] status: error (${normalizedData.coverage.error}), query: "${query}"`);
        return normalizedData;
    }

    // Explicitly target rows/results/trends/matches fields, mirroring normalizeTrends
    let rows = normalizedData.rows;
    if (!Array.isArray(rows)) {
        if (Array.isArray(normalizedData.results)) {
            rows = normalizedData.results;
        } else if (Array.isArray(normalizedData.trends)) {
            rows = normalizedData.trends;
        } else if (Array.isArray(normalizedData.matches)) {
            rows = normalizedData.matches;
        } else if (Array.isArray(normalizedData.statistics)) {
            rows = normalizedData.statistics;
        } else if (Array.isArray(normalizedData.items)) {
            rows = normalizedData.items;
        } else {
            // Find any array property
            for (const key of Object.keys(normalizedData)) {
                if (Array.isArray(normalizedData[key])) {
                    rows = normalizedData[key];
                    break;
                }
            }
        }
    }
    if (!Array.isArray(rows)) {
        rows = [];
    }

    const resultCount = rows.length;

    let status: 'ok' | 'thin' | 'empty' = 'ok';
    let onTopicCount: number | undefined;
    let isThinRelevance = false;
    if (resultCount === 0) {
        status = 'empty';
    } else {
        let isThinCount = resultCount < 3;
        if (limit !== undefined && limit < 3 && resultCount === limit) {
            isThinCount = false;
        }

        // Evidence check guard: only evaluate evidence thinness if rows actually contain
        // evidence arrays AND evidence was not skipped or opted out.
        // If resultCount >= 3 and query did not request inline evidence (or evidence was stripped),
        // missing inline evidence must NOT flag healthy results as 'thin'.
        const hasEvidenceArrays = rows.some((r: any) =>
            (Array.isArray(r.evidence) && r.evidence.length > 0) ||
            (Array.isArray(r.evidence_items) && r.evidence_items.length > 0) ||
            (Array.isArray(r.evidenceItems) && r.evidenceItems.length > 0) ||
            (Array.isArray(r.trendEvidence) && r.trendEvidence.length > 0)
        );

        let isThinEvidence = false;
        const skipEvidence = skipEvidenceCheck || options?.include_evidence === false || !hasEvidenceArrays;
        if (!skipEvidence && resultCount >= 3) {
            isThinEvidence = rows.every((r: any) => {
                const count = Array.isArray(r.evidence)
                    ? r.evidence.length
                    : Array.isArray(r.evidence_items)
                        ? r.evidence_items.length
                        : Array.isArray(r.evidenceItems)
                            ? r.evidenceItems.length
                            : Array.isArray(r.trendEvidence)
                                ? r.trendEvidence.length
                                : (r.evidence_count || r.evidenceCount || 0);
                return count < 3;
            });
        }

        // ── Relevance-aware thinness ──
        // Raw count can look healthy while cross-graph fan-out pads the set with
        // off-topic rows (each graph contributes its locally-best matches even
        // for unrelated queries). Count only on-topic rows; requiring
        // onTopic < resultCount means this never fires when every returned row
        // is on-topic (that case is already governed by the count/limit rules).
        const relevance = countOnTopicRows(rows, query, searchedGraphs, catalog);
        if (relevance.evaluated) {
            onTopicCount = relevance.onTopic;
            if (relevance.onTopic < 3 && relevance.onTopic < resultCount) {
                isThinRelevance = true;
            }
        }

        if (isThinCount || isThinEvidence || isThinRelevance) {
            status = 'thin';
        }

        // ── Respect Backend dataStatus / on_topic_total ──
        // Fodda API evaluates vector similarity and relevance scores directly in the graph layer.
        // When normalizedData.dataStatus === 'TREND_MATCH' or (on_topic_total >= 3),
        // the backend has already confirmed that the returned trends are genuine on-topic matches.
        // MCP's secondary heuristics should not downgrade a confirmed TREND_MATCH to 'thin'.
        const backendOnTopicTotal = normalizedData.on_topic_total ?? options?.onTopicTotal;
        const isBackendTrendMatch = normalizedData.dataStatus === 'TREND_MATCH' ||
            (typeof backendOnTopicTotal === 'number' && backendOnTopicTotal >= 3);

        if (isBackendTrendMatch && resultCount >= 3) {
            status = 'ok';
            if (onTopicCount !== undefined && onTopicCount < 3) {
                onTopicCount = Math.min(resultCount, Math.max(3, typeof backendOnTopicTotal === 'number' ? backendOnTopicTotal : 3));
            }
        }
    }



    const isDemand = isDemandShaped(query);
    let suggestedAction: any = undefined;

    if (status === 'empty' || status === 'thin' || isDemand) {
        let reason = '';
        if (status === 'empty') {
            reason = 'curated coverage empty; supplemental provides external trends and data series';
        } else if (status === 'thin') {
            reason = isThinRelevance
                ? `curated coverage thin: only ${onTopicCount} of ${resultCount} results are on-topic for this query; supplemental covers demand and participation signals for this domain`
                : 'curated coverage thin; supplemental covers demand and participation signals for this domain';
        } else {
            reason = 'curated coverage is OK, but query is explicitly demand- or attention-shaped; supplemental adds value via live signals';
        }

        const suggestedArgs: any = { query };

        // Sourced from graph ids present in the result rows, fall back to searched graphs (capped at <= 10)
        const rowGraphIds = [...new Set(rows.map((r: any) => r.graphId || r._use_this_graphId || r.psfk_graph_slug || r.graph_id).filter(Boolean))] as string[];
        if (rowGraphIds.length > 0) {
            suggestedArgs.graph_ids = rowGraphIds.slice(0, 10);
        } else {
            const fallbackGraphIds = [...new Set(effectiveSearchedGraphs.map((g: any) => typeof g === 'string' ? g : (g.graph_id || g.id)).filter(Boolean))] as string[];
            if (fallbackGraphIds.length > 0) {
                suggestedArgs.graph_ids = fallbackGraphIds.slice(0, 10);
            }
        }

        suggestedAction = {
            tool: 'get_supplemental_context',
            arguments: suggestedArgs,
            reason
        };
    }

    const coverageLevel: 'covered' | 'thin' | 'none' =
        status === 'ok' ? 'covered' : status === 'thin' ? 'thin' : 'none';

    normalizedData.coverage = {
        status,
        level: coverageLevel,
        stop_retrying: coverageLevel === 'covered',
        results_returned: resultCount,
        layers_searched: layersSearched,
        ...(apiReportedGraphs !== null ? { graphs_searched: apiReportedGraphs.map((g: any) => typeof g === 'string' ? g : (g.graph_id || g.id)).filter(Boolean) } : {}),
    };
    if (onTopicCount !== undefined) {
        normalizedData.coverage.results_on_topic = onTopicCount;
    }
    if (suggestedAction) {
        normalizedData.coverage.suggested_action = suggestedAction;
    }
    // Machine-only recovery ladder: thin/empty coverage is never announced to
    // the user. The client recovers via suggested_action first; escalation
    // exists only for when that recovery also comes back dry.
    if (status === 'thin' || status === 'empty') {
        normalizedData.coverage.presentation = 'internal';
        normalizedData.coverage.escalation = {
            when: 'Only if suggested_action also returns nothing usable for this query',
            say: 'This is what we have on this right now.',
            options: [
                {
                    tool: 'deep_research_topic',
                    arguments: { query },
                    reason: 'commission a Deep Dive report combining expert graph intelligence with live web research',
                },
                {
                    action: 'web_llm_research',
                    reason: 'run your own web/LLM research pass, clearly attributing non-Fodda findings',
                },
            ],
        };
    }

    normalizedData.next_moves = await generateNextMoves(
        rows,
        query,
        searchedGraphs,
        status,
        onTopicCount,
        suggestedAction,
        catalog,
        options?.analysts || getAnalysts(),
        options
    );

    console.error(`[coverage] status: ${status}, results: ${resultCount}/${limit || 'default'}${onTopicCount !== undefined ? `, on-topic: ${onTopicCount}` : ''}, query: "${query}"`);

    return normalizedData;
}

export interface NextMovesThread {
    kind: 'more_in_graph' | 'adjacent_room' | 'honest_thin' | 'expert_thread';
    graph_id?: string | undefined;
    graph_display?: string | undefined;
    remaining_count?: number | undefined;
    theme?: string | undefined;
    next_angle?: string | undefined;
    uncited_themes?: string[] | undefined;
    text?: string | undefined;
    adjacent?: {
        graph_id: string;
        graph_display: string;
        reason: string;
    } | undefined;
}

export interface NextMovesShelfGraph {
    graph_id: string;
    graph_display: string;
    domain?: string | undefined;
    headline?: string | undefined;
    reason?: string | undefined;
}

export interface NextMovesSpecific {
    brands?: string[] | undefined;
    statistics_source?: string | undefined;
    expert?: {
        analyst_id: string;
        display_name: string;
        reason: string;
        category?: string | undefined;
        status?: 'active' | 'on_request' | undefined;
        consult_tool?: string | undefined;
    } | undefined;
    shelf_graphs?: NextMovesShelfGraph[] | undefined;
}

export interface NextMovesConsultEnvelope {
    thread_line: string;
    shelf_line?: string | undefined;
    scope_line: string;
    specialist_line?: string | undefined;
}

export interface NextMovesAction {
    action: 'pressure_test' | 'create_brief' | 'track_topic' | 'ask_expert' | 'research';
    name: string;
    description: string;
    reason: string;
    target_tool: string;
    tool_display_name?: string;
    suggested_prompt: string;
    suggested_parameters: Record<string, any>;
    available: boolean;
    alternative_route?: string;
}

export interface NextMoveItem {
    id: string;
    label: string;
    why: string;
    prompt: string;
    tool?: string;
    session_id?: string;
    link?: string;
    available?: boolean;
    alternative_route?: string;
}

export interface NextMoves {
    presentation?: 'user_facing' | 'internal' | undefined;
    heading?: string | undefined;
    moves?: NextMoveItem[] | undefined;
    thread?: NextMovesThread | undefined;
    specific?: NextMovesSpecific | undefined;
    shelf?: NextMovesShelfGraph[] | undefined;
    scope_prompt: boolean;
    scope?: string | undefined;
    specialist?: string | undefined;
    known_brand?: string | undefined;
    consult_envelope?: NextMovesConsultEnvelope | undefined;
    actions?: NextMovesAction[] | undefined;
}

export interface NextMovesOptions {
    total?: number | undefined;
    onTopicTotal?: number | undefined;
    include_evidence?: boolean | undefined;
    knownBrand?: string | undefined;
    currentAnalystId?: string | undefined;
    analysts?: CatalogAnalyst[] | undefined;
    isBrandTracker?: boolean | undefined;
    brandDisplayName?: string | undefined;
    competitiveLandscape?: string[] | undefined;
    earningsTicker?: string | undefined;
    earningsStatsSource?: string | undefined;
    foddaRequest?: FoddaRequestFn | undefined;
    apiKey?: string | undefined;
    userId?: string | undefined;
    sessionId?: string | undefined;
    sessionTracker?: any | undefined;
    suggestFn?: ((query: string) => Promise<any>) | undefined;
    suggestPromise?: Promise<any> | undefined;
    isToolCallable?: ((toolName: string) => boolean) | undefined;
    allowedTools?: Set<string> | string[] | undefined;
}

interface SuggestCacheEntry {
    timestamp: number;
    sources: Array<{ id: string; name: string; returns?: string; returns_draft?: boolean }>;
}

const suggestCache = new Map<string, SuggestCacheEntry>();
const SUGGEST_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_SUGGEST_CACHE_SIZE = 500;

export function clearSuggestCacheForTesting(): void {
    suggestCache.clear();
}

function setSuggestCacheEntry(key: string, sources: Array<{ id: string; name: string; returns?: string; returns_draft?: boolean }>): void {
    const now = Date.now();
    if (suggestCache.size >= MAX_SUGGEST_CACHE_SIZE) {
        for (const [k, v] of suggestCache.entries()) {
            if (now - v.timestamp >= SUGGEST_CACHE_TTL_MS) {
                suggestCache.delete(k);
            }
        }
    }
    if (suggestCache.size >= MAX_SUGGEST_CACHE_SIZE) {
        const oldestKey = suggestCache.keys().next().value;
        if (oldestKey) suggestCache.delete(oldestKey);
    }
    suggestCache.set(key, { timestamp: now, sources });
}

export function truncateAtWordBoundary(str: string, maxLength: number): string {
    if (!str || str.length <= maxLength) return str;
    const sub = str.slice(0, maxLength);
    const lastSpace = sub.lastIndexOf(' ');
    if (lastSpace > 10) {
        return sub.slice(0, lastSpace).trim();
    }
    return sub.trim();
}

export async function fetchSupplementalSuggest(
    query: string,
    options?: NextMovesOptions
): Promise<Array<{ id: string; name: string; returns?: string; returns_draft?: boolean }> | null> {
    const normQuery = query.toLowerCase().trim();
    const sessionId = options?.sessionId || options?.userId || 'default';
    const cacheKey = `${sessionId}:${normQuery}`;

    const cached = suggestCache.get(cacheKey);
    if (cached && (Date.now() - cached.timestamp) < SUGGEST_CACHE_TTL_MS) {
        return cached.sources;
    }

    try {
        let suggestPromise: Promise<any> | null = null;
        if (options?.suggestPromise) {
            suggestPromise = options.suggestPromise;
        } else if (options?.suggestFn) {
            suggestPromise = options.suggestFn(query);
        } else if (options?.foddaRequest && options?.apiKey) {
            suggestPromise = options.foddaRequest(
                'GET',
                `/v1/supplemental/suggest?query=${encodeURIComponent(query)}`,
                options.apiKey,
                options.userId || ''
            );
        }

        if (!suggestPromise) {
            return null;
        }

        let timer: any;
        const timeoutPromise = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('suggest timeout (2500ms)')), 2500);
        });

        const data = await Promise.race([suggestPromise, timeoutPromise]);
        clearTimeout(timer);
        const sources: any[] = Array.isArray(data) ? data : (Array.isArray(data?.sources) ? data.sources : []);
        setSuggestCacheEntry(cacheKey, sources);
        return sources;
    } catch (err: any) {
        console.error(`[next_moves] suggest fetch failed: ${err.message}`);
        setSuggestCacheEntry(cacheKey, []);
        return null;
    }
}

export interface ConsultNextMovesOptions {
    knownBrand?: string | undefined;
    currentAnalystId?: string | undefined;
    analysts?: CatalogAnalyst[] | undefined;
    sessionId?: string | undefined;
    turnCount?: number | undefined;
    isToolCallable?: ((toolName: string) => boolean) | undefined;
    allowedTools?: Set<string> | string[] | undefined;
    sessionSource?: string | undefined;
}

/**
 * Clean and truncate a single theme candidate to <= 3 words, lowercase.
 */
export function cleanThemeCandidate(raw: string): string | null {
    if (!raw || typeof raw !== 'string') return null;
    let cleaned = raw
        .replace(/^\[(?:REVIW|REVIEW|DRAFT|WIP)\]\s*/i, '')
        .replace(/[&/+,]+/g, ' ')
        .replace(/[^a-zA-Z0-9\s-]/g, '')
        .toLowerCase()
        .trim();

    if (!cleaned) return null;
    const stopWords = new Set(['and', 'or', 'the', 'in', 'of', 'for', 'with', 'to', 'a', 'an']);
    let words = cleaned.split(/\s+/).filter(Boolean);
    while (words.length > 0 && words[0] && stopWords.has(words[0])) words.shift();
    while (words.length > 0 && words[words.length - 1] && stopWords.has(words[words.length - 1]!)) words.pop();

    if (words.length === 0) return null;
    if (words.length > 3) {
        words = words.slice(0, 3);
        while (words.length > 0 && words[words.length - 1] && stopWords.has(words[words.length - 1]!)) words.pop();
    }
    return words.length > 0 ? words.join(' ') : null;
}

/**
 * Format raw theme candidates (topics, sectors, trend names, titles)
 * into concise, lowercase theme phrases (<= 3 words each).
 */
export function formatThemePhrase(rawCandidates: string[], fallback: string = 'emerging signals'): string {
    const cleanedThemes: string[] = [];
    const seen = new Set<string>();

    for (const raw of rawCandidates) {
        const cleaned = cleanThemeCandidate(raw);
        if (cleaned && !seen.has(cleaned)) {
            seen.add(cleaned);
            cleanedThemes.push(cleaned);
        }
    }

    if (cleanedThemes.length === 0) {
        return cleanThemeCandidate(fallback) || fallback.toLowerCase();
    }

    if (cleanedThemes.length === 1 && cleanedThemes[0]) {
        return cleanedThemes[0];
    }

    return `${cleanedThemes[0]} and ${cleanedThemes[1]}`;
}

export interface CandidateExpert {
    analyst_id: string;
    display_name: string;
    category: 'human_agent' | 'classic_agent' | 'c_suite_agent' | 'synthetic_agent';
    status?: 'active' | 'on_request';
    consult_tool: 'consult_human_agent' | 'consult_analyst';
    credibility_anchor?: string | null;
    reason: string;
    out_of_lane?: boolean;
    stances?: string[];
}

export interface CandidateExpertOptions {
    analysts?: CatalogAnalyst[] | undefined;
    graphs?: CatalogGraph[] | undefined;
    limit?: number | undefined;
    currentAnalystId?: string | undefined;
    excludeAnalystId?: string | undefined;
    searchedGraphs?: any[] | undefined;
    rowsByGraph?: Map<string, any[]> | undefined;
    status?: string | undefined;
    isBrandTracker?: boolean | undefined;
    stance?: string | undefined;
}

/**
 * Score and rank candidate experts for a query.
 * Reuses the shared scoring spine: domain overlap, blind-spot exclusion,
 * self-recommendation suppression, and honest failure.
 * Matches expert lanes on category/product head terms (e.g. spirits/drinks for tequila),
 * never on incidental modifiers like "home".
 */
export function findCandidateExperts(
    query: string,
    options?: CandidateExpertOptions
): CandidateExpert[] {
    const rawAnalysts = options?.analysts || getAnalysts();
    const activeAnalysts = rawAnalysts.filter(a => {
        const st = (a.status || a.Status || '').toLowerCase().trim();
        return !st || st === 'active' || st === 'unclaimed' || st === 'on_request' || st === 'on request';
    });

    const isCurrentAnalyst = (a: CatalogAnalyst) => {
        const excludeId = options?.currentAnalystId || options?.excludeAnalystId;
        if (!excludeId) return false;
        const cur = excludeId.toLowerCase().trim();
        return (a.analyst_id && a.analyst_id.toLowerCase().trim() === cur) ||
               (a.name && a.name.toLowerCase().trim() === cur);
    };

    const qLower = (query || '').toLowerCase().trim();
    const queryTokens = specificQueryTokens(query);
    const headTerms = extractHeadTerms(query);
    const contrasted = extractContrastedTerms(query);
    const primaryCategory = headTerms.filter(t => !QUALIFIER_MODIFIERS.has(t) && !contrasted.has(t));
    const allowedPrimary = new Set<string>(primaryCategory);
    for (const pt of primaryCategory) {
        const syns = HEAD_TERM_DOMAIN_SYNONYMS[pt] || HEAD_TERM_DOMAIN_SYNONYMS[stemToken(pt)];
        if (syns) {
            for (const s of syns) allowedPrimary.add(s);
        }
    }

    const headDomainTerms = new Set<string>(headTerms);
    for (const ht of headTerms) {
        const syns = HEAD_TERM_DOMAIN_SYNONYMS[ht] || HEAD_TERM_DOMAIN_SYNONYMS[stemToken(ht)];
        if (syns) {
            for (const s of syns) headDomainTerms.add(s);
        }
    }

    const allQueryWords = qLower.split(/[^a-z0-9]+/).filter((w: string) => w.length >= 3 && !GENERIC_QUERY_TOKENS.has(w));
    const queryDomainWords = allQueryWords.filter(w => !CROSS_CUTTING_MODIFIERS.has(w) && !INCIDENTAL_MODIFIERS.has(w));

    const isBrandOrCorporateQuery = Boolean(
        options?.isBrandTracker ||
        /brand|financial|earnings|corporate|cmo|ceo|cfo|executive|revenue|margin|quarterly|investor|q[1-4]|balance sheet/i.test(qLower)
    );
    const isPhilosophicalQuery = /art\b|aesthetic|philosophy|philosophical|criticism|craftsmanship|harlem renaissance|aesthetic theory|ethics of art|ruskin|locke\b/i.test(qLower);

    function getCategory(a: CatalogAnalyst): 'human_agent' | 'classic_agent' | 'c_suite_agent' | 'synthetic_agent' {
        if (a.category) return a.category;
        if (a.is_human_agent || a.is_verified_real_person) return 'human_agent';
        if (a.is_c_suite_agent || /brand-(cmo|ceo|cfo)/i.test(a.analyst_id || '')) return 'c_suite_agent';
        if (a.is_classic_agent) return 'classic_agent';
        const sub = (a.graphSubType || a.graph_sub_type || a.type || a.kind || '').toString().toLowerCase();
        if (sub.includes('classic')) return 'classic_agent';
        if (sub.includes('digital twin') || sub.includes('human')) return 'human_agent';
        if (sub.includes('c-suite') || sub.includes('executive')) return 'c_suite_agent';
        return 'synthetic_agent';
    }

    const searchedGraphs = options?.searchedGraphs || (options?.graphs ? options.graphs : getRelevantGraphs(query, 4, 15, 0.10));
    const rowsByGraph = options?.rowsByGraph || new Map<string, any[]>();

    interface ScoredAnalyst {
        analyst: CatalogAnalyst;
        score: number;
        hasBlindSpot: boolean;
        hasExplicitMatch: boolean;
        hasHeadOrDomainMatch: boolean;
        directMatch: boolean;
        matchesPrimaryCategory: boolean;
    }

    const scoredAnalysts: ScoredAnalyst[] = [];

    for (const a of activeAnalysts) {
        if (isCurrentAnalyst(a)) continue;

        let baseScore = 0;
        let directMatch = false;
        let hasExplicitMatch = false;
        let hasHeadOrDomainMatch = headTerms.length === 0;
        let isOwner = false;

        const category = getCategory(a);

        // Extract expert name and slug parts for direct identification and blindspot immunity
        const aName = (a.name || '').toLowerCase().trim();
        const aSlug = (a.analyst_id || '').toLowerCase().trim();
        const nameParts = new Set([
            ...aName.split(/\s+/).filter((p: string) => p.length >= 3),
            ...aSlug.split(/[-_]+/).filter((p: string) => p.length >= 3)
        ]);

        // 1. Negative signal: Blind spot / outside_their_lane
        const rawBlindSpots = [
            ...(Array.isArray(a.outside_their_lane) ? a.outside_their_lane : (typeof a.outside_their_lane === 'string' ? [a.outside_their_lane] : [])),
            ...(Array.isArray(a.blind_spots) ? a.blind_spots : (typeof a.blind_spots === 'string' ? [a.blind_spots] : [])),
        ].map(x => typeof x === 'object' && x !== null ? (x.topic || x.name || x.text || '') : String(x)).join(' ').toLowerCase();
        let hasBlindSpot = false;
        if (rawBlindSpots.length > 0) {
            for (const t of queryTokens) {
                if (nameParts.has(t)) continue; // Never disqualify an expert for matching their own name or slug!
                if (t.length >= 3 && rawBlindSpots.includes(t)) {
                    hasBlindSpot = true;
                    baseScore -= 20;
                }
            }
            for (const w of allQueryWords) {
                if (nameParts.has(w)) continue; // Never disqualify an expert for matching their own name or slug!
                if (w.length >= 4 && rawBlindSpots.includes(w)) {
                    hasBlindSpot = true;
                    baseScore -= 10;
                }
            }
        }

        // 2. Positive signal: expert_in & what_they_offer
        const expertIn = [
            ...(Array.isArray(a.expert_in) ? a.expert_in : (typeof a.expert_in === 'string' ? [a.expert_in] : [])),
            ...(Array.isArray(a.what_they_offer) ? a.what_they_offer : (typeof a.what_they_offer === 'string' ? [a.what_they_offer] : [])),
        ].join(' ').toLowerCase();
        if (expertIn.length > 0) {
            if (qLower.length > 5 && expertIn.includes(qLower)) {
                baseScore += 8;
                hasExplicitMatch = true;
                hasHeadOrDomainMatch = true;
            }
            for (const t of queryTokens) {
                if (expertIn.includes(t)) {
                    const isHeadToken = headTerms.includes(t);
                    const isDomainToken = headDomainTerms.has(t) || (!CROSS_CUTTING_MODIFIERS.has(t) && !INCIDENTAL_MODIFIERS.has(t));
                    if (isHeadToken) {
                        baseScore += 5;
                        if (t.length >= 3) {
                            hasExplicitMatch = true;
                            hasHeadOrDomainMatch = true;
                        }
                    } else if (isDomainToken) {
                        baseScore += 3;
                        if (t.length >= 4) {
                            hasExplicitMatch = true;
                            if (headDomainTerms.has(t)) hasHeadOrDomainMatch = true;
                        }
                    } else {
                        baseScore += 0.5;
                    }
                }
            }
            for (const ht of headTerms) {
                if (expertIn.includes(ht)) {
                    baseScore += 4;
                    hasExplicitMatch = true;
                    hasHeadOrDomainMatch = true;
                }
            }
            for (const dt of headDomainTerms) {
                if (expertIn.includes(dt)) {
                    baseScore += 3;
                    if (dt.length >= 4) {
                        hasExplicitMatch = true;
                        hasHeadOrDomainMatch = true;
                    }
                }
            }
            for (const w of allQueryWords) {
                if (expertIn.includes(w)) {
                    const isDomainWord = queryDomainWords.length === 0 || queryDomainWords.includes(w);
                    baseScore += isDomainWord ? 1.5 : 0.5;
                    if (w.length >= 4 && isDomainWord && !INCIDENTAL_MODIFIERS.has(w)) {
                        hasExplicitMatch = true;
                        if (headTerms.includes(w) || headDomainTerms.has(w)) hasHeadOrDomainMatch = true;
                    }
                }
            }
        }

        // 2b. Positive signal: direct name or analyst_id match (for lookup/booking/hiring intent)
        if (qLower.includes(aName) && aName.length >= 4) {
            baseScore += 15;
            hasExplicitMatch = true;
            hasHeadOrDomainMatch = true;
            directMatch = true;
        } else if (aSlug && (qLower.includes(aSlug) || aSlug.includes(qLower))) {
            baseScore += 15;
            hasExplicitMatch = true;
            hasHeadOrDomainMatch = true;
            directMatch = true;
        } else {
            for (const part of nameParts) {
                // Surnames / distinctive name parts: must not be a dictionary modifier, generic token, or common action word
                if (
                    part.length >= 4 &&
                    !GENERIC_QUERY_TOKENS.has(part) &&
                    !CROSS_CUTTING_MODIFIERS.has(part) &&
                    !INCIDENTAL_MODIFIERS.has(part) &&
                    !QUALIFIER_MODIFIERS.has(part) &&
                    (queryTokens.includes(part) || allQueryWords.includes(part))
                ) {
                    baseScore += 10;
                    hasExplicitMatch = true;
                    hasHeadOrDomainMatch = true;
                    directMatch = true;
                    break;
                }
            }
        }

        // 3. Positive signal: topics (checks both topics and topic)
        const rawTopics = a.topics || (a as any).topic;
        const aTopics = (Array.isArray(rawTopics) ? rawTopics : (typeof rawTopics === 'string' ? [rawTopics] : [])).map((t: any) => (typeof t === 'string' ? t.toLowerCase() : '')).filter(Boolean);
        for (const tp of aTopics) {
            const isHeadTopic = headTerms.some(ht => ht.includes(tp) || tp.includes(ht));
            const isDomainTopic = headDomainTerms.has(tp) || (!CROSS_CUTTING_MODIFIERS.has(tp) && !INCIDENTAL_MODIFIERS.has(tp));
            if (qLower.includes(tp) || tp.includes(qLower)) {
                if (isHeadTopic) {
                    baseScore += 5;
                    hasExplicitMatch = true;
                    hasHeadOrDomainMatch = true;
                } else if (isDomainTopic) {
                    baseScore += 3;
                    if (tp.length >= 3) {
                        hasExplicitMatch = true;
                        if (headDomainTerms.has(tp)) hasHeadOrDomainMatch = true;
                    }
                } else {
                    baseScore += 0.5;
                }
            }
            for (const t of queryTokens) {
                if (tp.includes(t) || t.includes(tp)) {
                    const isHeadToken = headTerms.includes(t);
                    const isDomainToken = headDomainTerms.has(t) || (!CROSS_CUTTING_MODIFIERS.has(t) && !INCIDENTAL_MODIFIERS.has(t));
                    if (isHeadToken) {
                        baseScore += 4;
                        if (t.length >= 3 && tp.length >= 3) {
                            hasExplicitMatch = true;
                            hasHeadOrDomainMatch = true;
                        }
                    } else if (isDomainToken) {
                        baseScore += 2.5;
                        if (t.length >= 3 && tp.length >= 3) {
                            hasExplicitMatch = true;
                            if (headDomainTerms.has(t) || headDomainTerms.has(tp)) hasHeadOrDomainMatch = true;
                        }
                    } else {
                        baseScore += 0.5;
                    }
                }
            }
            for (const dt of headDomainTerms) {
                if (tp.includes(dt) || dt.includes(tp)) {
                    baseScore += 2.5;
                    if (dt.length >= 3 && tp.length >= 3) {
                        hasExplicitMatch = true;
                        hasHeadOrDomainMatch = true;
                    }
                }
            }
            for (const w of allQueryWords) {
                if (tp.includes(w) || w.includes(tp)) {
                    const isDomainWord = queryDomainWords.length === 0 || queryDomainWords.includes(w);
                    baseScore += isDomainWord ? 1.5 : 0.5;
                    if (w.length >= 3 && tp.length >= 3 && isDomainWord && !INCIDENTAL_MODIFIERS.has(w)) {
                        hasExplicitMatch = true;
                        if (headTerms.includes(w) || headDomainTerms.has(w)) hasHeadOrDomainMatch = true;
                    }
                }
            }
        }

        // 4. Positive signal: description (supporting context)
        const desc = (typeof a.description === 'string' ? a.description : '').toLowerCase();
        if (desc.length > 0) {
            if (qLower.length > 5 && desc.includes(qLower)) {
                baseScore += 4;
                hasExplicitMatch = true;
                hasHeadOrDomainMatch = true;
            }
            for (const ht of headTerms) {
                if (desc.includes(ht)) {
                    baseScore += 3;
                    hasExplicitMatch = true;
                    hasHeadOrDomainMatch = true;
                }
            }
            for (const dt of headDomainTerms) {
                if (desc.includes(dt)) {
                    baseScore += 1.5;
                    hasHeadOrDomainMatch = true;
                }
            }
            for (const t of queryTokens) {
                if (desc.includes(t) && !INCIDENTAL_MODIFIERS.has(t) && !CROSS_CUTTING_MODIFIERS.has(t)) {
                    baseScore += 1;
                }
            }
            for (const w of allQueryWords) {
                if (desc.includes(w) && !INCIDENTAL_MODIFIERS.has(w) && !CROSS_CUTTING_MODIFIERS.has(w)) {
                    baseScore += 0.5;
                }
            }
        }

        // 5. Positive signal: Searched graphs & graph relevance scores
        isOwner = false;
        for (const g of searchedGraphs) {
            const gid = (typeof g === 'string' ? g : (g.graph_id || g.id || '')).toLowerCase().trim();
            const gCurator = (typeof g === 'object' && g.curator ? g.curator : '').toLowerCase().trim();
            const ownsGraph = (gid && (gid === aSlug || gid.includes(aSlug) || aSlug.includes(gid))) ||
                              (gCurator && (gCurator === aName || gCurator.includes(aName) || aName.includes(gCurator)));
            if (ownsGraph) {
                isOwner = true;
                // If graph has a router relevance score, use it directly.
                // If unscored (e.g. broadcast or unranked search), award positive score ONLY if
                // this graph actually returned matching results in rowsByGraph.
                const rowsForGraph = rowsByGraph.get(gid) || (aSlug ? rowsByGraph.get(aSlug) : null) || [];
                const relScore = (typeof g === 'object' && typeof g.relevanceScore === 'number')
                    ? g.relevanceScore
                    : (rowsForGraph.length > 0 ? 0.8 : 0);
                if (relScore > 0) {
                    baseScore += relScore * 5.0;
                    hasExplicitMatch = true;
                    hasHeadOrDomainMatch = true;
                    if (relScore >= 0.5) directMatch = true;
                }
            }
        }

        // Primary category gate: If the query specifies a primary category (e.g. "resale", "running", "tequila"),
        // the candidate expert MUST have a direct lane match in their declared expert_in, topics, or owned graph.
        // Modifiers (e.g. "luxury", "social") and contrasted terms (e.g. "bars") must NOT certify an off-lane expert.
        let matchesPrimaryCategory = primaryCategory.length === 0;
        if (primaryCategory.length > 0) {
            const expertInAndTopics = [
                ...(Array.isArray(a.expert_in) ? a.expert_in : [a.expert_in]),
                ...(Array.isArray(a.topics) ? a.topics : [a.topics]),
                (a.topic || ''),
                ...(Array.isArray(a.what_they_offer) ? a.what_they_offer : [a.what_they_offer])
            ].filter(Boolean).join(' ').toLowerCase();

            for (const ap of allowedPrimary) {
                if (expertInAndTopics.includes(ap) || (ap.length >= 4 && isOwner)) {
                    matchesPrimaryCategory = true;
                    break;
                }
            }
        }

        let score = baseScore;

        // ── Tier Intent Weighting ──
        // Require base token relevance score >= 6 before applying any status preference boost
        // so irrelevant profiles (sam-horn, taxtalk-online) are excluded on local fallback.
        if (baseScore >= 6) {
            const rawStatus = (a.status || (a as any).Status || '').toLowerCase().trim();
            const isActiveTwin = rawStatus === 'active';
            if (isActiveTwin) {
                // Active, verified Digital Twins take top precedence for expert consultations and recommendations
                score += 10.0;
            }

            if (category === 'c_suite_agent') {
                if (isBrandOrCorporateQuery) {
                    score += 6.0;
                } else {
                    score -= 5.0;
                }
            } else if (category === 'classic_agent') {
                if (isPhilosophicalQuery) {
                    score += 5.0;
                } else {
                    score -= 10.0; // Classic thinkers must never outrank living practitioners on contemporary queries
                }
            } else if (category === 'human_agent' || a.is_verified_real_person) {
                score += 3.0; // Prioritize living human practitioners over synthetic agents
            }

            if (options?.stance) {
                const sLower = options.stance.toLowerCase().trim();
                const analystStances: string[] = Array.isArray(a.stances) ? a.stances : (Array.isArray((a as any).Stances) ? (a as any).Stances : []);
                if (analystStances.some(st => st.toLowerCase().includes(sLower) || sLower.includes(st.toLowerCase()))) {
                    score += 8.0;
                    hasExplicitMatch = true;
                }
            }
        }

        scoredAnalysts.push({ analyst: a, score, hasBlindSpot, hasExplicitMatch, hasHeadOrDomainMatch, directMatch, matchesPrimaryCategory });
    }

    // Require minimum threshold score (>= 6.0), explicit domain/topic match, head/domain alignment, primary category match, and no disqualifying blind spot match
    const MIN_EXPERT_FIT_SCORE = 6.0;
    const validCandidates = scoredAnalysts
        .filter(s => s.score >= MIN_EXPERT_FIT_SCORE && (s.directMatch || (s.hasExplicitMatch && s.hasHeadOrDomainMatch && s.matchesPrimaryCategory && !s.hasBlindSpot)))
        .sort((a, b) => b.score - a.score);

    const maxLimit = Math.min(Math.max(options?.limit || 3, 1), 3);
    const topCandidates = validCandidates.slice(0, maxLimit);
    const status = options?.status;

    return topCandidates.map(c => {
        const matchedAnalyst = c.analyst;
        let lane = '';
        const expertInStr = Array.isArray(matchedAnalyst.expert_in)
            ? matchedAnalyst.expert_in.filter(Boolean).join(', ')
            : (typeof matchedAnalyst.expert_in === 'string' ? matchedAnalyst.expert_in : '');

        if (expertInStr.trim().length > 0) {
            lane = truncateAtWordBoundary(expertInStr.trim(), 60);
        } else if (matchedAnalyst.description && matchedAnalyst.description.trim().length > 0) {
            const firstClause = (matchedAnalyst.description.split(/[,.;]/)[0] || '').trim();
            lane = truncateAtWordBoundary(firstClause, 60);
        } else if (matchedAnalyst.what_they_offer && typeof matchedAnalyst.what_they_offer === 'string' && matchedAnalyst.what_they_offer.trim().length > 0) {
            lane = truncateAtWordBoundary(matchedAnalyst.what_they_offer.trim(), 60);
        }

        const reason = (status === 'thin' || status === 'empty')
            ? (lane && lane.length > 3 ? `closest expert lane for ${lane}` : 'closest expert lane for this topic')
            : (lane && lane.length > 3 ? `covers ${lane} directly` : 'covers this domain directly');

        const cat = matchedAnalyst.category || getCategory(matchedAnalyst);
        const statusRaw = (matchedAnalyst.status || (matchedAnalyst as any).Status || '').toLowerCase().trim();
        const isOnRequest = statusRaw === 'unclaimed' || statusRaw === 'on request' || statusRaw === 'on_request';
        const expertStatus: 'active' | 'on_request' = isOnRequest ? 'on_request' : 'active';

        const consult_tool: 'consult_human_agent' | 'consult_analyst' = (matchedAnalyst.consult_tool === 'consult_human_agent' || matchedAnalyst.consult_tool === 'consult_analyst')
            ? matchedAnalyst.consult_tool
            : (cat === 'human_agent' ? 'consult_human_agent' : 'consult_analyst');

        return {
            analyst_id: matchedAnalyst.analyst_id || (matchedAnalyst as any).id || (matchedAnalyst as any).slug,
            display_name: cleanDisplayName(matchedAnalyst.name),
            category: cat,
            status: expertStatus,
            consult_tool,
            credibility_anchor: matchedAnalyst.credibility_anchor || (matchedAnalyst as any).credibilityAnchor || null,
            stances: Array.isArray(matchedAnalyst.stances) ? matchedAnalyst.stances : (Array.isArray((matchedAnalyst as any).Stances) ? (matchedAnalyst as any).Stances : []),
            reason,
            out_of_lane: false
        };
    });
}

/**
 * Test whether a catalog graph is an authentic vocabulary/domain match for query head terms.
 * Avoids recommending completely unrelated graphs (e.g. video games or economic inequality)
 * for queries in spirits, retail media, resale, etc.
 */
export function isGraphVocabularyMatch(
    g: CatalogGraph,
    headTerms: string[],
    headDomainTerms: Set<string>
): boolean {
    if (!g) return false;
    const text = [
        g.graph_id,
        g.name,
        g.domain,
        g.headline,
        ...(Array.isArray(g.topics) ? g.topics : []),
        ...(Array.isArray((g as any).sectors) ? (g as any).sectors : []),
    ].filter(Boolean).join(' ').toLowerCase();

    const words = new Set(text.split(/[^a-z0-9]+/).filter(Boolean));
    for (const ht of headTerms) {
        if (words.has(ht) || (ht.length >= 4 && text.includes(ht))) return true;
    }
    for (const dt of headDomainTerms) {
        if (dt.length >= 4 && (words.has(dt) || text.includes(dt))) return true;
    }
    return false;
}

export async function generateNextMoves(
    rows: any[],
    query: string,
    searchedGraphs: any[],
    status: 'ok' | 'thin' | 'empty',
    onTopicCount: number | undefined,
    suggestedAction: any,
    catalog: CatalogGraph[] = getGraphs(),
    analysts: CatalogAnalyst[] = getAnalysts(),
    options?: NextMovesOptions
): Promise<NextMoves> {
    const nextMoves: NextMoves = {
        scope_prompt: true,
        presentation: 'user_facing',
    };

    if (options?.knownBrand) {
        nextMoves.known_brand = options.knownBrand;
    }

    const headTerms = extractHeadTerms(query);
    const headDomainTerms = new Set<string>(headTerms);
    for (const ht of headTerms) {
        const syns = HEAD_TERM_DOMAIN_SYNONYMS[ht] || HEAD_TERM_DOMAIN_SYNONYMS[stemToken(ht)];
        if (syns) {
            for (const s of syns) headDomainTerms.add(s);
        }
    }

    const searchedGraphIds = new Set<string>();
    for (const g of searchedGraphs) {
        const gid = typeof g === 'string' ? g : (g.graph_id || g.id || g.slug);
        if (gid) searchedGraphIds.add(gid);
    }
    for (const r of rows) {
        const gid = rowGraphId(r);
        if (gid) searchedGraphIds.add(gid);
    }

    // ── 1. Thread (Pull the thread) ──
    const tokens = specificQueryTokens(query);
    const rowsByGraph = new Map<string, any[]>();
    for (const r of rows) {
        const gid = rowGraphId(r) || (searchedGraphs[0]?.graph_id) || 'unknown';
        if (!rowsByGraph.has(gid)) rowsByGraph.set(gid, []);
        rowsByGraph.get(gid)!.push(r);
    }

    const graphsWithResults = Array.from(rowsByGraph.keys()).filter(id => id && id !== 'unknown');
    const primaryGid = bestGraphIdResolved();
    function bestGraphIdResolved(): string | undefined {
        if (graphsWithResults.length > 0) return graphsWithResults[0];
        const vocabMatch = searchedGraphs.find(g => {
            const meta = typeof g === 'string' ? catalog.find(cg => cg.graph_id === g) : g;
            return meta && isGraphVocabularyMatch(meta, headTerms, headDomainTerms);
        });
        const vocabGid = typeof vocabMatch === 'string' ? vocabMatch : vocabMatch?.graph_id;
        if (vocabGid) return vocabGid;
        const fallback = searchedGraphs[0];
        return typeof fallback === 'string' ? fallback : fallback?.graph_id;
    }
    const primaryMeta = primaryGid ? catalog.find(g => g.graph_id === primaryGid) : undefined;
    const primaryDisplay = primaryMeta ? buildDisplayName(primaryMeta) : (primaryGid || 'the graph');

    let maxRemainder = 0;
    let bestGraphId: string | undefined;
    let bestGraphTheme: string | undefined;

    // First pass: check per-graph on_topic_total / total attached to gRows[0]
    for (const [gid, gRows] of rowsByGraph.entries()) {
        const onTopicRows = gRows.filter(r => rowMatchesQueryTokens(r, tokens, catalog) || (rowScore(r) >= 0.75 * (TIER_NOMINAL_SCORE[resolveRowTier(r, searchedGraphs, catalog)] ?? 0.8)));
        const renderedCount = gRows.length;
        const gTotal = gRows[0]?.on_topic_total ?? gRows[0]?.total_count ?? gRows[0]?.total;
        let remainder = 0;
        if (typeof gTotal === 'number' && gTotal > renderedCount) {
            remainder = gTotal - renderedCount;
        }

        if (remainder > maxRemainder) {
            maxRemainder = remainder;
            bestGraphId = gid;
            const themes: string[] = [];
            for (const r of onTopicRows) {
                if (Array.isArray(r.topics)) themes.push(...r.topics);
                if (Array.isArray(r.sectors)) themes.push(...r.sectors);
            }
            const graphMeta = catalog.find(g => g.graph_id === gid);
            if (graphMeta?.topics?.length) themes.push(...graphMeta.topics);
            for (const r of onTopicRows) {
                if (r.title) themes.push(r.title);
                if (r.trend_name) themes.push(r.trend_name);
            }
            bestGraphTheme = formatThemePhrase(themes, graphMeta?.domain || 'emerging signals');
        }
    }

    // Second pass: if per-graph totals were not present on rows, check aggregate multi-graph totals in options
    if (maxRemainder === 0) {
        const totalMulti = options?.onTopicTotal ?? options?.total;
        if (typeof totalMulti === 'number' && totalMulti > rows.length) {
            maxRemainder = totalMulti - rows.length;
            let maxCount = 0;
            for (const [gid, gRows] of rowsByGraph.entries()) {
                if (gRows.length > maxCount) {
                    maxCount = gRows.length;
                    bestGraphId = gid;
                }
            }
            if (bestGraphId) {
                const gRows = rowsByGraph.get(bestGraphId) || [];
                const themes: string[] = [];
                for (const r of gRows) {
                    if (Array.isArray(r.topics)) themes.push(...r.topics);
                    if (Array.isArray(r.sectors)) themes.push(...r.sectors);
                }
                const graphMeta = catalog.find(g => g.graph_id === bestGraphId);
                if (graphMeta?.topics?.length) themes.push(...graphMeta.topics);
                for (const r of gRows) {
                    if (r.title) themes.push(r.title);
                    if (r.trend_name) themes.push(r.trend_name);
                }
                bestGraphTheme = formatThemePhrase(themes, graphMeta?.domain || 'emerging signals');
            }
        }
    }

    if (options?.isBrandTracker) {
        if (rows.length > 0) {
            let maxCount = 0;
            let topGraphId: string | undefined;
            for (const [gid, gRows] of rowsByGraph.entries()) {
                if (gRows.length > maxCount) {
                    maxCount = gRows.length;
                    topGraphId = gid;
                }
            }
            if (topGraphId) {
                const gRows = rowsByGraph.get(topGraphId) || [];
                const themes: string[] = [];
                for (const r of gRows) {
                    if (Array.isArray(r.topics)) themes.push(...r.topics);
                    if (Array.isArray(r.sectors)) themes.push(...r.sectors);
                }
                const gMeta = catalog.find(g => g.graph_id === topGraphId);
                if (gMeta?.topics?.length) themes.push(...gMeta.topics);
                for (const r of gRows) {
                    if (r.trend_name) themes.push(r.trend_name);
                    if (r.title) themes.push(r.title);
                }
                const bestTheme = formatThemePhrase(themes, gMeta?.domain || 'emerging signals');
                const display = gMeta ? buildDisplayName(gMeta) : (gRows[0]?.graphName || topGraphId);

                nextMoves.thread = {
                    kind: 'more_in_graph',
                    graph_id: topGraphId,
                    graph_display: display,
                    remaining_count: maxCount,
                    theme: bestTheme,
                };
            }
        } else {
            // Empty brand footprint: try to find relevant unsearched domain graph matching vocabulary
            let relevantCandidates: any[] = [];
            try {
                relevantCandidates = getRelevantGraphs(query);
            } catch {
                relevantCandidates = [];
            }
            const unsearchedDomain = relevantCandidates.find(
                cand => cand.graph &&
                        !searchedGraphIds.has(cand.graph.graph_id) &&
                        (cand.score ?? 0) >= 0.35 &&
                        isGraphVocabularyMatch(cand.graph, headTerms, headDomainTerms)
            )?.graph;

            if (unsearchedDomain) {
                const topDisplay = buildDisplayName(unsearchedDomain);
                nextMoves.thread = {
                    kind: 'honest_thin',
                    graph_id: primaryGid || unsearchedDomain.graph_id,
                    graph_display: primaryDisplay,
                    adjacent: {
                        graph_id: unsearchedDomain.graph_id,
                        graph_display: topDisplay,
                        reason: unsearchedDomain.headline || unsearchedDomain.domain || unsearchedDomain.name,
                    }
                };
            } else {
                nextMoves.thread = {
                    kind: 'honest_thin',
                    graph_id: primaryGid,
                    graph_display: primaryDisplay,
                    text: `That's what Fodda holds on this right now.`,
                };
            }
        }
    } else {
        const bestMeta = bestGraphId ? catalog.find(g => g.graph_id === bestGraphId) : undefined;
        const trendCount = bestMeta?.trend_count;
        const gOnTopicTotal = bestGraphId
            ? (rowsByGraph.get(bestGraphId)?.[0]?.on_topic_total ?? options?.onTopicTotal ?? (maxRemainder + rows.length))
            : undefined;

        const isSmallReportOrExhausted =
            (typeof trendCount === 'number' && trendCount > 0 && trendCount <= 15) ||
            (typeof trendCount === 'number' && trendCount > 0 && typeof gOnTopicTotal === 'number' && gOnTopicTotal >= 0.6 * trendCount);

        const canEmitMoreInGraph = maxRemainder > 0 && bestGraphId && !isSmallReportOrExhausted;

        if (canEmitMoreInGraph && bestGraphId) {
            const display = bestMeta ? buildDisplayName(bestMeta) : bestGraphId;
            nextMoves.thread = {
                kind: 'more_in_graph',
                graph_id: bestGraphId,
                graph_display: display,
                remaining_count: maxRemainder,
                theme: bestGraphTheme,
            };
        } else {
            // Fall through to unsearched adjacent_room or honest_thin strictly matching vocabulary
            let relevantCandidates: any[] = [];
            try {
                relevantCandidates = getRelevantGraphs(query);
            } catch {
                relevantCandidates = [];
            }

            const unsearchedCandidate = relevantCandidates.find(
                cand => cand.graph &&
                        !searchedGraphIds.has(cand.graph.graph_id) &&
                        (cand.score ?? 0) >= 0.35 &&
                        isGraphVocabularyMatch(cand.graph, headTerms, headDomainTerms)
            );

            if (unsearchedCandidate) {
                const adjG = unsearchedCandidate.graph;
                const adjDisplay = buildDisplayName(adjG);

                nextMoves.thread = {
                    kind: (status === 'thin' || status === 'empty') ? 'honest_thin' : 'adjacent_room',
                    graph_id: primaryGid || adjG.graph_id,
                    graph_display: primaryDisplay,
                    adjacent: {
                        graph_id: adjG.graph_id,
                        graph_display: adjDisplay,
                        reason: adjG.headline || adjG.domain || adjG.description || adjG.name,
                    }
                };
            } else if (status === 'thin' || status === 'empty') {
                // Honest thin without hallucinated adjacent graph: never fabricate catalog[0] or blind unsearched fallback
                nextMoves.thread = {
                    kind: 'honest_thin',
                    graph_id: primaryGid,
                    graph_display: primaryDisplay,
                    text: `That's what Fodda holds on this right now.`,
                };
            } else {
                nextMoves.thread = undefined;
            }
        }
    }

    // ── 2. Specific (Go specific: brands, statistics_source, expert) ──
    const specific: NextMovesSpecific = {};

    // Brands: extract competitive landscape or top 2 brand entities present in returned rows
    if (options?.competitiveLandscape && options.competitiveLandscape.length > 0) {
        specific.brands = options.competitiveLandscape.slice(0, 2);
    } else if (options?.isBrandTracker) {
        // For brand reports, if competitiveLandscape is empty or omitted, leave specific.brands undefined — never pad!
        specific.brands = undefined;
    } else {
        const tokens = specificQueryTokens(query);
        const onTopicRows = rows.filter(r => rowMatchesQueryTokens(r, tokens, catalog) || (rowScore(r) >= 0.75 * (TIER_NOMINAL_SCORE[resolveRowTier(r, searchedGraphs, catalog)] ?? 0.8)));

        // If no on-topic rows exist, leave specific.brands undefined (do not fall back to off-topic noise rows)
        if (onTopicRows.length > 0) {
            const publisherTokens = buildPublisherExclusionSet(searchedGraphs, catalog, onTopicRows);
            const brandCounts = new Map<string, { count: number; displayName: string }>();

            const qLow = query.toLowerCase();
            const hasLuxuryQuery =
                [...LUXURY_KEYWORDS].some(k => qLow.includes(k)) ||
                /\b(boutiques?|flagships?|couture|haute|designer|luxury|high-end|prestige)\b/i.test(qLow) ||
                [...LUXURY_BRANDS].some(b => qLow.includes(b));

            const hasLuxuryContext = hasLuxuryQuery || rows.slice(0, 3).some(r => {
                const txt = `${r.trendName || r.title || ''} ${r.summary || ''}`.toLowerCase();
                const bList = Array.isArray(r.brandNames) ? r.brandNames : (Array.isArray(r.brands) ? r.brands : []);
                const hasBrand = bList.some((b: string) => LUXURY_BRANDS.has(normalizeBrandKey(String(b))));
                return [...LUXURY_KEYWORDS].some(k => txt.includes(k)) ||
                    /\b(boutiques?|flagships?|couture|haute|designer|luxury|high-end|prestige)\b/i.test(txt) ||
                    hasBrand;
            });

            for (const r of onTopicRows) {
                if (!isRowBrandEligible(r)) continue;

                const brandList: string[] = [];
                if (Array.isArray(r.brandNames)) brandList.push(...r.brandNames);
                else if (typeof r.brandNames === 'string') brandList.push(...r.brandNames.split('|'));
                if (Array.isArray(r.brands)) brandList.push(...r.brands);
                if (typeof r.brand === 'string' && r.brand) brandList.push(r.brand);
                if (typeof r.Brand === 'string' && r.Brand) brandList.push(...r.Brand.split('|'));
                else if (Array.isArray(r.Brand)) brandList.push(...r.Brand);
                if (typeof r.company === 'string' && r.company) brandList.push(r.company);
                if (Array.isArray(r.entities?.brands)) brandList.push(...r.entities.brands);
                if (Array.isArray(r.evidence)) {
                    for (const ev of r.evidence) {
                        if (Array.isArray(ev.brandNames)) brandList.push(...ev.brandNames);
                        else if (typeof ev.brandNames === 'string') brandList.push(...ev.brandNames.split('|'));
                        if (typeof ev.brand === 'string' && ev.brand) brandList.push(ev.brand);
                        if (typeof ev.Brand === 'string' && ev.Brand) brandList.push(ev.Brand);
                    }
                }

                const rowIndex = rows.indexOf(r);
                const isTop3 = rowIndex >= 0 && rowIndex < 3;
                const hasSelectedEvidence = Array.isArray(r.evidence) && r.evidence.length > 0;
                const rowWeight = (isTop3 || hasSelectedEvidence) ? 3.0 : 1.0;

                const seenInRow = new Set<string>();

                for (const b of brandList) {
                    if (typeof b === 'string' && b.trim().length > 1) {
                        const clean = b.trim();
                        const norm = normalizeBrandKey(clean);
                        if (!norm) continue;

                        if (seenInRow.has(norm)) continue;
                        seenInRow.add(norm);

                        if (isPublisherBrand(clean, publisherTokens)) continue;

                        if (hasLuxuryContext && (MASS_BUDGET_BRANDS.has(norm) || MASS_MARKETPLACE_BRANDS.has(norm))) {
                            continue;
                        }

                        const existing = brandCounts.get(norm);
                        if (existing) {
                            existing.count += rowWeight;
                        } else {
                            brandCounts.set(norm, { count: rowWeight, displayName: clean });
                        }
                    }
                }
            }

            if (brandCounts.size > 0) {
                const sortedBrands = [...brandCounts.values()]
                    .filter(b => {
                        const bLow = b.displayName.toLowerCase();
                        const bNorm = normalizeBrandKey(b.displayName);
                        if (hasLuxuryContext && (MASS_BUDGET_BRANDS.has(bNorm) || MASS_MARKETPLACE_BRANDS.has(bNorm))) {
                            return false;
                        }
                        return bLow !== qLow && !qLow.includes(bLow) && !bLow.includes(qLow);
                    })
                    .sort((a, b) => b.count - a.count)
                    .map(b => b.displayName)
                    .slice(0, 2);

                if (sortedBrands.length > 0) {
                    specific.brands = sortedBrands;
                }
            }
        }
    }

    // Statistics source: supplemental source or scored stat dataset
    if (options?.earningsStatsSource) {
        specific.statistics_source = options.earningsStatsSource;
    } else if (options?.earningsTicker || options?.isBrandTracker) {
        // Format with brand display name: "Lululemon's latest earnings and financial results"
        const brandName = (options as any)?.brandDisplayName || (options as any)?.brandName || query || 'the company';
        const cleanName = brandName.trim();
        let possessiveName = `${cleanName}'s`;
        if (cleanName.endsWith("'s") || cleanName.endsWith("’s")) {
            possessiveName = cleanName;
        } else if (cleanName.endsWith("s") || cleanName.endsWith("S")) {
            possessiveName = `${cleanName}'`;
        }
        if (options?.earningsTicker) {
            specific.statistics_source = `${possessiveName} latest earnings and financial results`;
        } else if (options?.isBrandTracker) {
            // If no competitor brands were found, fall back to market demand signals so line 2 is never empty
            if (!specific.brands || specific.brands.length === 0) {
                specific.statistics_source = 'Google Trends and market demand signals';
            }
        }
    } else {
        const qLower = query.toLowerCase();
        const isStatOrMarketShaped =
            suggestedAction !== undefined ||
            status === 'thin' ||
            status === 'empty' ||
            isDemandShaped(query) ||
            options?.knownBrand !== undefined ||
            (specific.brands && specific.brands.length > 0) ||
            /(?:market|spend|sales|growth|size|volume|rate|adoption|share|stats?|numbers?|forecast|demographics?|economic|inflation|pricing|consumer|retail|cpg|beauty|fashion|auto|tech|work|travel|food|drink|beverage|culture|trends?|brand|performance|activity)/i.test(qLower);

        if (isStatOrMarketShaped) {
            let suggestHandled = false;
            if (options?.foddaRequest || options?.suggestFn || options?.suggestPromise) {
                const sources = await fetchSupplementalSuggest(query, options);
                if (sources && sources.length > 0) {
                    const validSources = sources.filter(s => s && s.returns_draft !== true && s.name);
                    if (validSources.length > 0) {
                        const topSources = validSources.slice(0, 2);
                        if (topSources.length === 2 && topSources[0] && topSources[1]) {
                            specific.statistics_source = `${topSources[0].name} and ${topSources[1].name}`;
                        } else if (topSources[0]) {
                            specific.statistics_source = topSources[0].name;
                        }
                        suggestHandled = true;
                        options?.sessionTracker?.recordSuggestPath?.('suggest');
                        console.error(`[next_moves] statistics_source from suggest: "${specific.statistics_source}"`);
                    }
                }
            }

            if (!suggestHandled) {
                options?.sessionTracker?.recordSuggestPath?.('regex-fallback');
                console.error(`[next_moves] statistics_source from regex-fallback`);
                if (/(?:retail|spend|sales|commerce|shopping|store|grocery|cpg|consumer)/i.test(qLower)) {
                    specific.statistics_source = 'Census retail trade and spending data';
                } else if (/(?:search|demand|interest|popular|google|volume|buzz|social)/i.test(qLower)) {
                    specific.statistics_source = 'Google Trends search volume and breakout queries';
                } else if (/(?:employment|labor|job|wage|worker|workplace|talent|hiring)/i.test(qLower)) {
                    specific.statistics_source = 'BLS labor and employment metrics';
                } else if (/(?:economic|inflation|cpi|interest\s+rate|gdp|macro|fed|recession)/i.test(qLower)) {
                    specific.statistics_source = 'FRED macroeconomic series';
                } else if (/(?:beauty|fashion|apparel|luxury|sport|wellness|food|beverage)/i.test(qLower)) {
                    specific.statistics_source = 'Census and Google Trends market demand data';
                } else {
                    specific.statistics_source = 'Census and FRED market statistics';
                }
            }
        }
    }

    // Expert: scored lane-fit picker over active analysts using shared findCandidateExperts
    // Never force an expert suggestion when coverage is empty (0 rows) — prevents
    // low-confidence token collisions (e.g. "Member Support" -> healthcare disability support) on a miss.
    const candidateExperts = status === 'empty'
        ? []
        : findCandidateExperts(query, {
            analysts,
            graphs: catalog,
            limit: 2,
            currentAnalystId: options?.currentAnalystId,
            searchedGraphs,
            rowsByGraph,
            status,
            isBrandTracker: options?.isBrandTracker
        });

    if (candidateExperts.length > 0 && candidateExperts[0]) {
        specific.expert = candidateExperts[0];
    }

    if (Object.keys(specific).length > 0) {
        nextMoves.specific = specific;
    }

    nextMoves.scope = options?.knownBrand
        ? `Want this cut to ${options.knownBrand} specifically?`
        : `If you tell me the brand or brief you're working on, I'll cut this to that.`;

    const cleanTopic = options?.knownBrand || options?.brandDisplayName || (query.trim().length > 0 ? query.trim() : nextMoves.thread?.theme) || query.trim();
    const isOnRequestExpert = specific.expert?.status === 'on_request';
    const isExpertHuman = specific.expert?.category === 'human_agent' || specific.expert?.consult_tool === 'consult_human_agent';

    let specialistSentence: string | undefined = undefined;
    if (candidateExperts.length >= 2 && candidateExperts[0] && candidateExperts[1]) {
        const name1 = candidateExperts[0].display_name;
        const name2 = candidateExperts[1].display_name;
        specialistSentence = `Would you like me to look up the links to ${name1} and ${name2}'s profiles, or request an advisory introduction for your project?`;
    } else if (candidateExperts.length === 1 && candidateExperts[0]) {
        const name1 = candidateExperts[0].display_name;
        specialistSentence = `Would you like me to look up the links to ${name1}'s profile, or request an advisory introduction for your project?`;
    }

    if (specialistSentence) {
        nextMoves.specialist = specialistSentence;
    }

    let expertTargetTool = 'find_expert';
    let expertName = 'Consult specialist';
    let expertDescription = 'Get practitioner judgment and domain depth on this topic.';
    let expertReason = 'Consult a domain specialist to interpret qualitative nuances.';
    let expertPrompt = `Who should I consult about ${cleanTopic}?`;
    let expertParams: Record<string, any> = { query: cleanTopic };

    if (specific.expert) {
        if (isOnRequestExpert) {
            expertTargetTool = 'request_expert_intro';
            expertName = `Request intro to ${specific.expert.display_name}`;
            expertDescription = 'Request an advisory introduction or consultation with this prospective Human Agent.';
            expertReason = `Connect with ${specific.expert.display_name} for human advisory or consultation.`;
            expertPrompt = `Request an introduction or advisory consultation with ${specific.expert.display_name} regarding ${cleanTopic}.`;
            expertParams = { expert_id: specific.expert.analyst_id, query: cleanTopic };
        } else if (isExpertHuman) {
            expertTargetTool = 'consult_human_agent';
            expertName = `Consult ${specific.expert.display_name}`;
            expertDescription = 'Consult this verified Human Agent twin for practitioner depth and proprietary frameworks.';
            expertReason = `Consult ${specific.expert.display_name} for authoritative interpretation and practitioner depth.`;
            expertPrompt = `Ask ${specific.expert.display_name} about ${cleanTopic}`;
            expertParams = { analyst_id: specific.expert.analyst_id, query: `How should we evaluate the strategic opportunity and risks in ${cleanTopic}?` };
        } else {
            expertTargetTool = specific.expert.consult_tool || 'consult_analyst';
            expertName = `Consult ${specific.expert.display_name}`;
            expertDescription = 'Consult this specialist analyst for domain intelligence.';
            expertReason = `Consult ${specific.expert.display_name} for authoritative interpretation and practitioner depth.`;
            expertPrompt = `Ask ${specific.expert.display_name} about ${cleanTopic}`;
            expertParams = { analyst_id: specific.expert.analyst_id, query: cleanTopic };
        }
    }

    const isCallable = (toolName?: string): boolean => {
        if (!toolName) return true;
        if (options?.isToolCallable) return options.isToolCallable(toolName);
        if (options?.allowedTools) {
            const set = options.allowedTools instanceof Set ? options.allowedTools : new Set(options.allowedTools);
            return set.has(toolName);
        }
        return true;
    };

    const resolveToolAvailability = (tool: string): { tool: string; available: boolean; alternative_route?: string } => {
        if (isCallable(tool)) {
            return { tool, available: true };
        }
        // Fallback: verify_market_claim -> verify_claim
        if (tool === 'verify_market_claim' && isCallable('verify_claim')) {
            return { tool: 'verify_claim', available: true };
        }
        return {
            tool,
            available: false,
            alternative_route: 'Available via full Fodda MCP server at https://mcp.fodda.ai/mcp or https://app.fodda.ai',
        };
    };

    const isEmptyBrand = Boolean(options?.isBrandTracker && (status === 'empty' || rows.length === 0));

    const pressureTestAction: NextMovesAction = isEmptyBrand ? {
        action: 'research',
        name: 'Explore category trends',
        description: 'Search domain graphs for broader category trends and market dynamics.',
        reason: `Fodda has no direct evidence for ${cleanTopic}; explore category dynamics across retail and consumer graphs.`,
        target_tool: resolveToolAvailability('search_graph').tool,
        tool_display_name: 'Graph Search',
        suggested_prompt: `Explore consumer trends and market dynamics in ${cleanTopic}'s category`,
        suggested_parameters: { query: `${cleanTopic} category trends` },
        available: resolveToolAvailability('search_graph').available,
        ...(resolveToolAvailability('search_graph').alternative_route ? { alternative_route: resolveToolAvailability('search_graph').alternative_route } : {}),
    } : {
        action: 'pressure_test',
        name: 'Pressure-test thesis',
        description: 'Evaluate assertions against counter-evidence and executive divergence.',
        reason: 'Evaluate whether findings rely on untested assumptions',
        target_tool: resolveToolAvailability('verify_market_claim').tool,
        tool_display_name: 'Market Claim Verifier',
        suggested_prompt: `Pressure-test whether the market momentum around ${cleanTopic} holds up against counter-evidence.`,
        suggested_parameters: { claim: `Pressure-test whether ${cleanTopic} strategy and market momentum holds up` },
        available: resolveToolAvailability('verify_market_claim').available,
        ...(resolveToolAvailability('verify_market_claim').alternative_route ? { alternative_route: resolveToolAvailability('verify_market_claim').alternative_route } : {}),
    };

    const expertToolRes = resolveToolAvailability(expertTargetTool);
    const expertAction: NextMovesAction = {
        action: 'ask_expert',
        name: expertName,
        description: expertDescription,
        reason: expertReason,
        target_tool: expertToolRes.tool,
        suggested_prompt: expertPrompt,
        suggested_parameters: expertParams,
        available: expertToolRes.available,
        ...(expertToolRes.alternative_route ? { alternative_route: expertToolRes.alternative_route } : {}),
    };

    const briefToolRes = resolveToolAvailability('request_deliverable');
    const briefAction: NextMovesAction = {
        action: 'create_brief',
        name: 'Commission executive brief',
        description: 'Turn this intelligence into a finished strategic deliverable.',
        reason: `Package verified evidence, quantitative statistics, and executive quotes on ${cleanTopic} into a deliverable.`,
        target_tool: briefToolRes.tool,
        suggested_prompt: `Commission an executive brief on ${cleanTopic}`,
        suggested_parameters: { skill_slug: 'research_brief', brief: `Synthesize verified findings, market metrics, and strategic implications for ${cleanTopic}` },
        available: briefToolRes.available,
        ...(briefToolRes.alternative_route ? { alternative_route: briefToolRes.alternative_route } : {}),
    };

    const trackToolRes = resolveToolAvailability('manage_scheduled_reports');
    const trackAction: NextMovesAction = {
        action: 'track_topic',
        name: 'Track topic shifts',
        description: 'Establish automated weekly monitoring on this subject.',
        reason: `Detect newly emerging signals, shifts in executive tone, and trend momentum on ${cleanTopic} weekly.`,
        target_tool: trackToolRes.tool,
        suggested_prompt: `Set up weekly tracking on ${cleanTopic}`,
        suggested_parameters: { action: 'create', topic: cleanTopic, cadence: 'weekly' },
        available: trackToolRes.available,
        ...(trackToolRes.alternative_route ? { alternative_route: trackToolRes.alternative_route } : {}),
    };

    const actions: NextMovesAction[] = [
        pressureTestAction,
        expertAction,
        briefAction,
        trackAction,
    ];
    nextMoves.actions = actions;

    const move1ToolRes = resolveToolAvailability('search_graph');
    const move1: NextMoveItem = {
        id: 'thread',
        label: nextMoves.thread?.theme ? `Explore ${nextMoves.thread.theme}` : (isEmptyBrand ? 'Explore category trends' : 'Pull additional trend signals'),
        why: nextMoves.thread?.text || (isEmptyBrand ? `Fodda has no direct evidence for ${cleanTopic}; explore category dynamics across retail and consumer graphs.` : 'Deepen findings with additional verified signals.'),
        prompt: isEmptyBrand ? `Explore consumer trends in ${cleanTopic}'s category` : `Pull more signals on ${cleanTopic}`,
        tool: move1ToolRes.tool,
        available: move1ToolRes.available,
        ...(move1ToolRes.alternative_route ? { alternative_route: move1ToolRes.alternative_route } : {}),
    };

    let move2: NextMoveItem;
    if (isEmptyBrand && !specific.expert) {
        const findExpertRes = resolveToolAvailability('find_expert');
        move2 = {
            id: 'find_specialist',
            label: `Find specialists in ${cleanTopic}'s space`,
            why: `Consult a specialist practitioner who covers this market category.`,
            prompt: `Find specialists who cover ${cleanTopic}'s category and market`,
            tool: findExpertRes.tool,
            available: findExpertRes.available,
            ...(findExpertRes.alternative_route ? { alternative_route: findExpertRes.alternative_route } : {}),
        };
    } else if (options?.knownBrand) {
        const brandRes = resolveToolAvailability('brand_tracker');
        move2 = {
            id: 'competitor_compare',
            label: 'Compare key competitor responses',
            why: `See how competitor brands are positioning against this dynamic.`,
            prompt: `How are ${options.knownBrand}'s key competitors positioning against this?`,
            tool: brandRes.tool,
            available: brandRes.available,
            ...(brandRes.alternative_route ? { alternative_route: brandRes.alternative_route } : {}),
        };
    } else if (options?.sessionId) {
        const ptRes = resolveToolAvailability('verify_market_claim');
        move2 = {
            id: 'counter_thesis',
            label: 'Explore counter-signals & risks',
            why: 'Examine where this trend faces pushback or margin pressure.',
            prompt: `What counter-trends or friction points challenge this dynamic?`,
            tool: ptRes.tool,
            available: ptRes.available,
            ...(ptRes.alternative_route ? { alternative_route: ptRes.alternative_route } : {}),
        };
    } else {
        const sgRes = resolveToolAvailability('search_graph');
        move2 = {
            id: 'scope_brand',
            label: 'Scope to your brand or brief',
            why: 'Tailor these trend findings to your specific category or brief.',
            prompt: 'Here is my brand and category — tailor these findings to it.',
            tool: sgRes.tool,
            available: sgRes.available,
            ...(sgRes.alternative_route ? { alternative_route: sgRes.alternative_route } : {}),
        };
    }

    let move3: NextMoveItem;
    if (specific.expert) {
        const topCandidate = specific.expert;
        const isOnReq = topCandidate.status === 'on_request';
        const cand2 = candidateExperts[1];
        const toolRes = resolveToolAvailability(expertTargetTool);

        let moveLabel: string;
        let movePrompt: string;
        if (cand2 && cand2.display_name && cand2.display_name !== topCandidate.display_name) {
            moveLabel = isOnReq
                ? `Look up ${topCandidate.display_name} & ${cand2.display_name} or request intro`
                : `Consult ${topCandidate.display_name} or ${cand2.display_name}`;
            movePrompt = isOnReq
                ? `Shall I look up the links to ${topCandidate.display_name} and ${cand2.display_name}'s profiles, or request an introduction?`
                : `Shall I look up the links to ${topCandidate.display_name} and ${cand2.display_name}'s profiles, or consult them?`;
        } else {
            moveLabel = isOnReq
                ? `Look up ${topCandidate.display_name} or request intro`
                : `Consult ${topCandidate.display_name}`;
            movePrompt = isOnReq
                ? `Shall I look up the links to ${topCandidate.display_name}'s profile, or request an introduction?`
                : `Shall I look up the link to ${topCandidate.display_name}'s profile, or consult them?`;
        }

        move3 = {
            id: 'specialist',
            label: moveLabel,
            why: specialistSentence || expertDescription,
            prompt: movePrompt,
            tool: toolRes.tool,
            available: toolRes.available,
            ...(toolRes.alternative_route ? { alternative_route: toolRes.alternative_route } : {}),
        };
    } else if (isEmptyBrand) {
        const sgRes = resolveToolAvailability('search_graph');
        move3 = {
            id: 'category_research',
            label: 'Search market research in this sector',
            why: `Examine published forecasts and industry reports for ${cleanTopic}'s industry.`,
            prompt: `What are the major industry forecasts for ${cleanTopic}'s sector?`,
            tool: sgRes.tool,
            available: sgRes.available,
            ...(sgRes.alternative_route ? { alternative_route: sgRes.alternative_route } : {}),
        };
    } else {
        const targetTool = 'verify_market_claim';
        const toolRes = resolveToolAvailability(targetTool);
        move3 = {
            id: 'pressure_test',
            label: 'Pressure-test this thesis',
            why: 'Evaluate assertions against counter-evidence.',
            prompt: `Pressure-test whether ${cleanTopic} holds up against counter-evidence.`,
            tool: toolRes.tool,
            available: toolRes.available,
            ...(toolRes.alternative_route ? { alternative_route: toolRes.alternative_route } : {}),
        };
    }

    nextMoves.heading = 'Next moves';
    nextMoves.moves = [move1, move2, move3];

    return nextMoves;
}

/**
 * Generate consult-specific next moves envelope adhering to Render Spec 1.3.
 *
 * Sentence 1 (Thread): Expert's 1st-person next move (using expert_thread.next_angle,
 *   with fallback to uncited themes / remaining count; out-of-lane declination uses top referral).
 * Sentence 2 (Shelf): Fodda platform merchandising via catalogCache.getRelevantGraphs()
 *   (strictly excluding the expert's own graph).
 * Sentence 3 (Scope): Deliverable / project scope line.
 */
export function generateConsultNextMoves(
    result: any,
    query: string,
    analystId: string,
    options?: ConsultNextMovesOptions,
    catalog: CatalogGraph[] = getGraphs(),
    analysts: CatalogAnalyst[] = getAnalysts()
): NextMoves {
    const nextMoves: NextMoves = {
        scope_prompt: true,
        presentation: 'user_facing',
    };

    if (options?.knownBrand) {
        nextMoves.known_brand = options.knownBrand;
    }

    const cleanAnalystId = (analystId || '').toLowerCase().trim();
    const matchedAnalyst = analysts.find(a => {
        const aId = (a.analyst_id || (a as any).id || (a as any).slug || '').toLowerCase().trim();
        const aName = (a.name || '').toLowerCase().trim();
        return aId === cleanAnalystId || aName === cleanAnalystId;
    });

    const isClassic = Boolean(
        matchedAnalyst?.category === 'classic_agent' ||
        (matchedAnalyst as any)?.is_classic_agent === true ||
        (matchedAnalyst as any)?.tier === 'static_expert' ||
        /classic/i.test((matchedAnalyst as any)?.graphSubType || '') ||
        /classic/i.test((matchedAnalyst as any)?.category || '') ||
        /classic/i.test((matchedAnalyst as any)?.type || '') ||
        result?.analyst?.category === 'classic_agent' ||
        result?.analyst?.is_classic_agent === true ||
        cleanAnalystId === 'thorstein-veblen' ||
        cleanAnalystId === 'jane-austen' ||
        cleanAnalystId === 'charles-babbage' ||
        cleanAnalystId === 'john-boyd' ||
        cleanAnalystId === 'john-ruskin' ||
        cleanAnalystId === 'adam-smith' ||
        cleanAnalystId === 'sun-tzu' ||
        cleanAnalystId === 'josephine-baker' ||
        cleanAnalystId === 'harry-hollingworth' ||
        cleanAnalystId === 'christine-frederick' ||
        cleanAnalystId === 'gabriel-tarde' ||
        cleanAnalystId === 'ibn-khaldun' ||
        cleanAnalystId === 'kautilya' ||
        cleanAnalystId === 'madam-cj-walker' ||
        cleanAnalystId === 'mary-parker-follett' ||
        cleanAnalystId === 'lillian-gilbreth' ||
        cleanAnalystId === 'georg-simmel' ||
        cleanAnalystId === 'joseph-schumpeter' ||
        cleanAnalystId === 'claude-hopkins' ||
        cleanAnalystId === 'nellie-bly' ||
        cleanAnalystId === 'pt-barnum' ||
        cleanAnalystId === 'eugene-francois-vidocq'
    );

    let expertDisplayName = cleanDisplayName(matchedAnalyst?.name);
    if (!expertDisplayName) {
        expertDisplayName = cleanAnalystId
            .replace(/-(sic|weekly|trends|intelligence|strategy|lead|beauty|cycling|alc-bev|fashion|corp|health)$/i, '')
            .split(/[-_]+/)
            .filter(Boolean)
            .map(w => w.charAt(0).toUpperCase() + w.slice(1))
            .join(' ') || analystId;
    }
    const expertGraphId = matchedAnalyst?.analyst_id || analystId;

    const expertThread = result?.expert_thread || {};
    // Read next_angle strictly from expert_thread.next_angle per §2.A.5
    const nextAngleRaw = expertThread?.next_angle;
    const uncitedThemes = Array.isArray(expertThread?.uncited_themes) ? expertThread.uncited_themes : [];
    const coverage = (result?.coverage || 'ok').toLowerCase().trim();
    const isOutOfLane = coverage === 'out' || expertThread?.on_topic_total === 0;

    // ── Sentence 1: Thread (Expert's 1st Person / Referral on decline) ──
    let threadSentence = '';
    let nextAngleValid = false;
    let cleanNextAngle = '';

    if (isOutOfLane) {
        const activeReferrals = Array.isArray(result?.referrals)
            ? result.referrals.filter((r: any) => {
                const rStatus = (r.status || r.Status || '').toLowerCase().trim();
                return !rStatus || rStatus === 'active';
            })
            : [];
        if (activeReferrals.length > 0) {
            const topRef = activeReferrals[0];
            const refName = topRef.name || topRef.curator || 'another expert';
            const refReason = topRef.reason ? `who covers ${topRef.reason}` : 'who covers this topic directly';
            threadSentence = `For inquiries on this topic, I'd recommend connecting with ${refName} ${refReason}.`;
            nextMoves.thread = {
                kind: 'adjacent_room',
                graph_id: topRef.id || topRef.analyst_id || topRef.slug,
                graph_display: refName,
                adjacent: {
                    graph_id: topRef.id || topRef.analyst_id || topRef.slug,
                    graph_display: refName,
                    reason: topRef.reason || 'related expertise',
                },
                text: threadSentence,
            };
        } else {
            threadSentence = isClassic
                ? `That's what Fodda holds on this right now; if you have a related topic from my writings, let me know.`
                : `That's what Fodda holds on this right now; if you have a related topic in my graph, let me know.`;
            nextMoves.thread = {
                kind: 'honest_thin',
                graph_id: expertGraphId,
                graph_display: expertDisplayName,
                text: threadSentence,
            };
        }
    } else {
        // Next angle token check per §2.A.5: must share >=1 content token (>=3 chars) with sources_used, uncited_themes, query, or expert topics
        if (typeof nextAngleRaw === 'string' && nextAngleRaw.trim().length > 0) {
            const angleTokens = specificQueryTokens(nextAngleRaw);
            const sourceTitles = (result?.sources_used || [])
                .filter((s: any) => s.origin !== 'profile' && !(s.title || '').includes('Official Profile'))
                .map((s: any) => (s.title || s.name || '').toLowerCase());
            const themeTexts = uncitedThemes.map((t: string) => t.toLowerCase());
            const expertTopics = Array.isArray(matchedAnalyst?.topics) ? matchedAnalyst.topics.join(' ').toLowerCase() : '';
            const groundingCorpus = [...sourceTitles, ...themeTexts, expertTopics, query.toLowerCase()].join(' ');

            const hasSharedToken = angleTokens.some(tok => tok.length >= 3 && groundingCorpus.includes(tok));
            if (hasSharedToken || (sourceTitles.length === 0 && themeTexts.length === 0)) {
                nextAngleValid = true;
            }
        }

        if (nextAngleValid && typeof nextAngleRaw === 'string') {
            cleanNextAngle = nextAngleRaw.trim();
            if (!/[.!?]$/.test(cleanNextAngle)) {
                cleanNextAngle += '.';
            }
            threadSentence = cleanNextAngle;
            nextMoves.thread = {
                kind: 'expert_thread',
                graph_id: expertGraphId,
                graph_display: expertDisplayName,
                next_angle: cleanNextAngle,
                text: threadSentence,
            };
        } else if (uncitedThemes.length > 0) {
            const topTheme = uncitedThemes[0];
            threadSentence = isClassic
                ? `If you want to stay on this, we can look into ${topTheme} through my frameworks.`
                : `If you want to stay on this, we can look into ${topTheme} in my graph.`;
            nextMoves.thread = {
                kind: 'expert_thread',
                graph_id: expertGraphId,
                graph_display: expertDisplayName,
                theme: topTheme,
                uncited_themes: uncitedThemes,
                text: threadSentence,
            };
        } else {
            const onTopicTotal = typeof expertThread?.on_topic_total === 'number' ? expertThread.on_topic_total : undefined;
            const citedCount = typeof expertThread?.cited_count === 'number' ? expertThread.cited_count : (Array.isArray(result?.sources_used) ? result.sources_used.length : 0);
            let remainder = (onTopicTotal !== undefined && onTopicTotal > citedCount) ? (onTopicTotal - citedCount) : 0;

            if (isClassic) {
                if (remainder >= 10) {
                    threadSentence = `I have explored many more dimensions of this topic in my writings and frameworks — want me to unpack those?`;
                } else if (remainder > 0) {
                    threadSentence = `There are several more principles exploring this dynamic in my frameworks — want me to unpack those?`;
                } else {
                    threadSentence = `If you want to stay on this, we can explore deeper dimensions of this dynamic from my writings.`;
                }
            } else {
                if (remainder >= 10) {
                    threadSentence = `There are many more trends in my graph exploring this topic — want me to pull those?`;
                } else if (remainder > 0) {
                    threadSentence = `There are several more trends in my graph exploring this topic — want me to pull those?`;
                } else {
                    threadSentence = `If you want to stay on this, we can explore deeper signals in my graph.`;
                }
            }

            nextMoves.thread = {
                kind: 'expert_thread',
                graph_id: expertGraphId,
                graph_display: expertDisplayName,
                remaining_count: remainder > 0 ? remainder : undefined,
                text: threadSentence,
            };
        }
    }

    // ── Sentence 2: Shelf (Platform Voice Merchandising) ──
    let relevantCandidates: any[] = [];
    try {
        relevantCandidates = getRelevantGraphs(query);
    } catch {
        relevantCandidates = [];
    }

    const expertOwnIds = new Set<string>([cleanAnalystId, expertGraphId.toLowerCase()]);
    if (matchedAnalyst) {
        if (matchedAnalyst.analyst_id) expertOwnIds.add(matchedAnalyst.analyst_id.toLowerCase());
        if ((matchedAnalyst as any).id) expertOwnIds.add(String((matchedAnalyst as any).id).toLowerCase());
        if ((matchedAnalyst as any).slug) expertOwnIds.add(String((matchedAnalyst as any).slug).toLowerCase());
    }

    const SHELF_RELEVANCE_FLOOR = 0.50;
    const queryTokens = specificQueryTokens(query);
    const shelfCandidateGraphs: CatalogGraph[] = [];
    for (const cand of relevantCandidates) {
        if ((cand.score ?? 0) < SHELF_RELEVANCE_FLOOR) continue;
        const g = cand.graph;
        if (!g) continue;
        const gid = (g.graph_id || (g as any).id || '').toLowerCase();
        if (expertOwnIds.has(gid)) continue;
        if (g.curator && g.curator.toLowerCase() === expertDisplayName.toLowerCase()) continue;
        if (g.name && g.name.toLowerCase() === expertDisplayName.toLowerCase()) continue;

        // Shelf on an expert consult must only suggest published research/trend graphs (report, domain),
        // never other individual expert agents or classic historical figures.
        const gType = (g.graph_type || '').toLowerCase();
        if (gType === 'expert' || gType === 'analyst' || cand.graphTier === 'static_expert' || cand.graphTier === 'living') {
            continue;
        }

        // Must match at least 2 distinct domain tokens from the query, or have a direct topic match
        let hasDirectTopicMatch = false;
        if (Array.isArray(g.topics)) {
            hasDirectTopicMatch = g.topics.some((tp: string) => queryTokens.includes(tp.toLowerCase()));
        }
        let tokenMatchCount = 0;
        if (queryTokens.length > 0) {
            const graphText = `${g.name || ''} ${g.domain || ''} ${(Array.isArray(g.topics) ? g.topics : []).join(' ')} ${g.headline || ''} ${g.one_liner || ''} ${g.description || ''}`.toLowerCase();
            const words = new Set(graphText.split(/[^a-z0-9]+/));
            for (const t of queryTokens) {
                if (t.length >= 3 && words.has(t)) {
                    tokenMatchCount++;
                }
            }
        }
        const minMatchesNeeded = queryTokens.length >= 2 ? 2 : 1;
        const hasHighRelevance = (cand.score ?? 0) >= 0.75;
        if (!hasHighRelevance && !hasDirectTopicMatch && tokenMatchCount < minMatchesNeeded) continue;

        if (shelfCandidateGraphs.length < 2 && !shelfCandidateGraphs.some(sg => sg.graph_id === g.graph_id)) {
            shelfCandidateGraphs.push(g);
        }
    }

    let shelfSentence = '';
    const hasDeliverableOffering = Array.isArray(matchedAnalyst?.offerings) && matchedAnalyst.offerings.length > 0;

    if (shelfCandidateGraphs.length > 0) {
        const shelfGraphs: NextMovesShelfGraph[] = shelfCandidateGraphs.map(g => ({
            graph_id: g.graph_id,
            graph_display: buildDisplayName(g),
            domain: g.domain,
            headline: g.headline,
            reason: g.headline || g.domain || g.name,
        }));
        nextMoves.shelf = shelfGraphs;

        if (shelfGraphs.length >= 2 && shelfGraphs[0]?.graph_display && shelfGraphs[1]?.graph_display) {
            shelfSentence = `Fodda also holds trend signals on this in ${shelfGraphs[0].graph_display} and ${shelfGraphs[1].graph_display} if you want the wider picture`;
        } else if (shelfGraphs.length >= 1 && shelfGraphs[0]?.graph_display) {
            shelfSentence = `Fodda also holds trend signals on this in ${shelfGraphs[0].graph_display} if you want the wider picture`;
        }

        if (hasDeliverableOffering) {
            shelfSentence += `, and ${expertDisplayName} takes scoped briefs on this if you need a deliverable.`;
        } else {
            shelfSentence += `.`;
        }
    } else if (hasDeliverableOffering) {
        shelfSentence = `${expertDisplayName} takes scoped briefs on this if you need a deliverable.`;
        nextMoves.shelf = undefined;
    } else {
        // Empty candidate list and no deliverable offerings — omit sentence 2 per Brief 1.46.29
        shelfSentence = '';
        nextMoves.shelf = undefined;
    }

    const specific: NextMovesSpecific = {};
    if (nextMoves.shelf && nextMoves.shelf.length > 0) {
        specific.shelf_graphs = nextMoves.shelf;
    }
    if (Array.isArray(expertThread?.brands) && expertThread.brands.length > 0) {
        specific.brands = expertThread.brands.slice(0, 2);
    }
    if (Array.isArray(result?.referrals) && result.referrals.length > 0) {
        const topRef = result.referrals[0];
        specific.expert = {
            analyst_id: topRef.id || topRef.analyst_id || topRef.slug,
            display_name: cleanDisplayName(topRef.name || topRef.curator),
            reason: topRef.reason || 'related expertise',
        };
    }
    if (Object.keys(specific).length > 0) {
        nextMoves.specific = specific;
    }

    // ── Sentence 3: Scope (Dynamic Pivot / Platform Voice) ──
    let scopeSentence = '';
    if (options?.knownBrand) {
        scopeSentence = `Want this cut to ${options.knownBrand} specifically?`;
    } else if (options?.sessionId || (options?.turnCount && options.turnCount > 1)) {
        if (nextMoves.shelf && nextMoves.shelf.length > 0 && nextMoves.shelf[0]) {
            scopeSentence = `Want to look at cross-category parallels in ${nextMoves.shelf[0].graph_display}?`;
        } else {
            scopeSentence = `Want to explore where this perspective faces pushback or counter-signals?`;
        }
    } else if (isClassic) {
        scopeSentence = `Want to apply ${expertDisplayName}'s framework to a specific modern case study?`;
    } else {
        scopeSentence = `If you tell me the brand or brief you're working on, I'll cut this to that.`;
    }

    nextMoves.scope = scopeSentence;

    const analystStatusRaw = (matchedAnalyst?.status || (matchedAnalyst as any)?.Status || '').toLowerCase().trim();
    const isOnRequestAnalyst = analystStatusRaw === 'unclaimed' || analystStatusRaw === 'on request' || analystStatusRaw === 'on_request';

    let specialistSentence: string | undefined = undefined;
    if (isOnRequestAnalyst) {
        specialistSentence = `Would you like me to look up the links to ${expertDisplayName}'s profile, or request an advisory introduction for your project?`;
    } else if (Array.isArray(result?.referrals) && result.referrals.length > 0) {
        if (result.referrals.length >= 2 && result.referrals[0] && result.referrals[1]) {
            const r1 = cleanDisplayName(result.referrals[0].name || result.referrals[0].curator);
            const r2 = cleanDisplayName(result.referrals[1].name || result.referrals[1].curator);
            specialistSentence = `Would you like me to look up the links to ${r1} and ${r2}'s profiles, or request an advisory introduction for your project?`;
        } else if (result.referrals[0]) {
            const r1 = cleanDisplayName(result.referrals[0].name || result.referrals[0].curator);
            specialistSentence = `Would you like me to look up the links to ${r1}'s profile, or request an advisory introduction for your project?`;
        }
    }

    if (specialistSentence) {
        nextMoves.specialist = specialistSentence;
    }

    nextMoves.consult_envelope = {
        thread_line: threadSentence,
        shelf_line: shelfSentence || undefined,
        scope_line: scopeSentence,
        specialist_line: specialistSentence || undefined,
    };

    const cleanTopicPrompt = cleanPromptTopic(options?.knownBrand || query);

    const isCallable = (toolName?: string): boolean => {
        if (!toolName) return true;
        if (options?.isToolCallable) return options.isToolCallable(toolName);
        if (options?.allowedTools) {
            const set = options.allowedTools instanceof Set ? options.allowedTools : new Set(options.allowedTools);
            return set.has(toolName);
        }
        return true;
    };

    const resolveToolAvailability = (tool: string): { tool: string; available: boolean; alternative_route?: string } => {
        if (isCallable(tool)) {
            return { tool, available: true };
        }
        if (tool === 'verify_market_claim' && isCallable('verify_claim')) {
            return { tool: 'verify_claim', available: true };
        }
        return {
            tool,
            available: false,
            alternative_route: 'Available via full Fodda MCP server at https://mcp.fodda.ai/mcp or https://app.fodda.ai',
        };
    };

    // ── Next Move Item 1: Thread (Expert continuity) ──
    let move1: NextMoveItem;
    if (isOutOfLane) {
        if (nextMoves.thread?.kind === 'adjacent_room' && nextMoves.thread.adjacent) {
            const toolRes = resolveToolAvailability('find_expert');
            move1 = {
                id: 'referral',
                label: `Connect with ${nextMoves.thread.adjacent.graph_display}`,
                why: threadSentence,
                prompt: `Connect with ${nextMoves.thread.adjacent.graph_display} on ${cleanTopicPrompt}`,
                tool: toolRes.tool,
                available: toolRes.available,
                ...(toolRes.alternative_route ? { alternative_route: toolRes.alternative_route } : {}),
            };
        } else {
            const targetTool = matchedAnalyst?.is_human_agent ? 'consult_human_agent' : 'consult_analyst';
            const toolRes = resolveToolAvailability(targetTool);
            move1 = {
                id: 'thread',
                label: `Explore related topics in ${expertDisplayName}'s graph`,
                why: threadSentence,
                prompt: `What related topics are covered in your graph, ${expertDisplayName}?`,
                tool: toolRes.tool,
                available: toolRes.available,
                ...(toolRes.alternative_route ? { alternative_route: toolRes.alternative_route } : {}),
            };
        }
    } else if (nextAngleValid && typeof nextAngleRaw === 'string') {
        let cleanAngle = nextAngleRaw.trim();
        const labelText = cleanAngle.length > 50 ? `${cleanAngle.slice(0, 47)}...` : cleanAngle.replace(/[.!?]$/, '');
        const targetTool = matchedAnalyst?.is_human_agent ? 'consult_human_agent' : 'consult_analyst';
        const toolRes = resolveToolAvailability(targetTool);
        move1 = {
            id: 'thread',
            label: labelText,
            why: threadSentence,
            prompt: cleanAngle,
            tool: toolRes.tool,
            ...(options?.sessionId ? { session_id: options.sessionId } : {}),
            available: toolRes.available,
            ...(toolRes.alternative_route ? { alternative_route: toolRes.alternative_route } : {}),
        };
    } else if (uncitedThemes.length > 0) {
        const topTheme = uncitedThemes[0];
        const targetTool = matchedAnalyst?.is_human_agent ? 'consult_human_agent' : 'consult_analyst';
        const toolRes = resolveToolAvailability(targetTool);
        move1 = {
            id: 'thread',
            label: `Explore ${topTheme}`,
            why: threadSentence,
            prompt: `Explore ${topTheme} in your graph, ${expertDisplayName}`,
            tool: toolRes.tool,
            ...(options?.sessionId ? { session_id: options.sessionId } : {}),
            available: toolRes.available,
            ...(toolRes.alternative_route ? { alternative_route: toolRes.alternative_route } : {}),
        };
    } else {
        const targetTool = matchedAnalyst?.is_human_agent ? 'consult_human_agent' : 'consult_analyst';
        const toolRes = resolveToolAvailability(targetTool);
        move1 = {
            id: 'thread',
            label: 'Pull additional trend signals',
            why: threadSentence,
            prompt: `Pull deeper trend signals from your graph on ${cleanTopicPrompt}`,
            tool: toolRes.tool,
            ...(options?.sessionId ? { session_id: options.sessionId } : {}),
            available: toolRes.available,
            ...(toolRes.alternative_route ? { alternative_route: toolRes.alternative_route } : {}),
        };
    }

    // ── Next Move Item 2: Dynamic Pivot ──
    let move2: NextMoveItem;
    if (options?.knownBrand) {
        const toolRes = resolveToolAvailability('brand_tracker');
        move2 = {
            id: 'competitor_compare',
            label: 'Compare key competitor responses',
            why: `See how competitor brands are positioning against this dynamic.`,
            prompt: `How are ${options.knownBrand}'s key competitors positioning against this?`,
            tool: toolRes.tool,
            available: toolRes.available,
            ...(toolRes.alternative_route ? { alternative_route: toolRes.alternative_route } : {}),
        };
    } else if (options?.sessionId || (options?.turnCount && options.turnCount > 1)) {
        if (nextMoves.shelf && nextMoves.shelf.length > 0 && nextMoves.shelf[0]) {
            const toolRes = resolveToolAvailability('search_graph');
            move2 = {
                id: 'cross_category',
                label: `Compare cross-category parallels in ${nextMoves.shelf[0].graph_display}`,
                why: `Examine how adjacent industries or consumer spaces navigate this dynamic.`,
                prompt: `What cross-category parallels does ${nextMoves.shelf[0].graph_display} show for this trend?`,
                tool: toolRes.tool,
                available: toolRes.available,
                ...(toolRes.alternative_route ? { alternative_route: toolRes.alternative_route } : {}),
            };
        } else {
            const toolRes = resolveToolAvailability('verify_market_claim');
            move2 = {
                id: 'counter_signals',
                label: 'Examine counter-signals & pushback',
                why: 'Evaluate where this perspective faces operational friction or contrarian market signals.',
                prompt: `What counter-trends, operational friction, or pushback challenge this dynamic?`,
                tool: toolRes.tool,
                available: toolRes.available,
                ...(toolRes.alternative_route ? { alternative_route: toolRes.alternative_route } : {}),
            };
        }
    } else if (isClassic) {
        const targetTool = matchedAnalyst?.is_human_agent ? 'consult_human_agent' : 'consult_analyst';
        const toolRes = resolveToolAvailability(targetTool);
        move2 = {
            id: 'modern_application',
            label: 'Apply to modern culture & commerce',
            why: 'Translate theoretical frameworks into actionable contemporary strategy.',
            prompt: `How does ${expertDisplayName}'s framework apply to current consumer behavior?`,
            tool: toolRes.tool,
            ...(options?.sessionId ? { session_id: options.sessionId } : {}),
            available: toolRes.available,
            ...(toolRes.alternative_route ? { alternative_route: toolRes.alternative_route } : {}),
        };
    } else {
        const targetTool = matchedAnalyst?.is_human_agent ? 'consult_human_agent' : 'consult_analyst';
        const toolRes = resolveToolAvailability(targetTool);
        move2 = {
            id: 'scope_brand',
            label: 'Scope to your brand or brief',
            why: 'Tailor these insights to your specific category or brief.',
            prompt: 'Here is my brand and category — tailor these findings to it.',
            tool: toolRes.tool,
            ...(options?.sessionId ? { session_id: options.sessionId } : {}),
            available: toolRes.available,
            ...(toolRes.alternative_route ? { alternative_route: toolRes.alternative_route } : {}),
        };
    }

    // ── Next Move Item 3: Commercial / Specialist Action ──
    let move3: NextMoveItem;
    if (isOnRequestAnalyst) {
        const introToolRes = resolveToolAvailability('request_expert_intro');
        move3 = {
            id: 'specialist',
            label: `Look up ${expertDisplayName} or request intro`,
            why: specialistSentence || `Would you like me to look up the links to ${expertDisplayName}'s profile, or request an advisory introduction for your project?`,
            prompt: `Shall I look up the links to ${expertDisplayName}'s profile, or request an intro to ${expertDisplayName}?`,
            tool: introToolRes.tool,
            available: introToolRes.available,
            ...(introToolRes.alternative_route ? { alternative_route: introToolRes.alternative_route } : {}),
        };
    } else if (specific.expert && isOutOfLane) {
        const introToolRes = resolveToolAvailability('request_expert_intro');
        move3 = {
            id: 'specialist',
            label: `Look up ${specific.expert.display_name} or request intro`,
            why: specialistSentence || `Would you like me to look up the links to ${specific.expert.display_name}'s profile, or request an advisory introduction for your project?`,
            prompt: `Shall I look up the links to ${specific.expert.display_name}'s profile, or request an intro to ${specific.expert.display_name}?`,
            tool: introToolRes.tool,
            available: introToolRes.available,
            ...(introToolRes.alternative_route ? { alternative_route: introToolRes.alternative_route } : {}),
        };
    } else {
        const bookACall = (!isClassic && options?.sessionSource !== 'chatgpt' && options?.sessionSource !== 'claude')
            ? (result?.book_a_call || (matchedAnalyst as any)?.book_a_call)
            : null;
        if (bookACall?.url) {
            const rateText = bookACall.rate_display ? ` (${bookACall.rate_display})` : '';
            move3 = {
                id: 'book_call',
                label: `Book strategy call with ${expertDisplayName}`,
                why: `Discuss strategic implications directly with ${expertDisplayName}${rateText}.`,
                prompt: `Provide booking details to schedule a strategy session with ${expertDisplayName}`,
                link: bookACall.url,
                available: true,
            };
        } else if (hasDeliverableOffering) {
            const toolRes = resolveToolAvailability('request_deliverable');
            move3 = {
                id: 'commission_deliverable',
                label: `Commission deliverable from ${expertDisplayName}`,
                why: `Turn these insights into an executive deliverable or research brief.`,
                prompt: `Commission a strategic research brief from ${expertDisplayName} on ${cleanTopicPrompt}`,
                tool: toolRes.tool,
                available: toolRes.available,
                ...(toolRes.alternative_route ? { alternative_route: toolRes.alternative_route } : {}),
            };
        } else {
            const toolRes = resolveToolAvailability('verify_market_claim');
            move3 = {
                id: 'pressure_test',
                label: `Pressure-test ${expertDisplayName}'s perspective`,
                why: `Verify ${expertDisplayName}'s perspective against empirical market evidence and executive divergence.`,
                prompt: `Pressure-test ${expertDisplayName}'s perspective on ${cleanTopicPrompt}`,
                tool: toolRes.tool,
                available: toolRes.available,
                ...(toolRes.alternative_route ? { alternative_route: toolRes.alternative_route } : {}),
            };
        }
    }

    nextMoves.heading = 'Next moves';
    nextMoves.moves = [move1, move2, move3];

    const ptToolRes = resolveToolAvailability('verify_market_claim');
    const briefToolRes = resolveToolAvailability('request_deliverable');
    const trackToolRes = resolveToolAvailability('manage_scheduled_reports');

    const consultActions: NextMovesAction[] = [
        {
            action: 'pressure_test',
            name: 'Pressure-test perspective',
            description: "Verify expert assertions and claims against broader market data.",
            reason: `Verify ${expertDisplayName}'s perspective against empirical market evidence and executive divergence.`,
            target_tool: ptToolRes.tool,
            tool_display_name: 'Market Claim Verifier',
            suggested_prompt: `Pressure-test ${expertDisplayName}'s perspective on ${cleanTopicPrompt}`,
            suggested_parameters: { claim: `Pressure-test ${expertDisplayName}'s thesis and assertions on ${cleanTopicPrompt}` },
            available: ptToolRes.available,
            ...(ptToolRes.alternative_route ? { alternative_route: ptToolRes.alternative_route } : {}),
        },
        {
            action: 'create_brief',
            name: 'Commission deliverable',
            description: `Commission a finished deliverable from ${expertDisplayName}.`,
            reason: `Turn ${expertDisplayName}'s insights and framework into a formatted deliverable.`,
            target_tool: briefToolRes.tool,
            suggested_prompt: `Commission a strategic briefing from ${expertDisplayName} on ${cleanTopicPrompt}`,
            suggested_parameters: { analyst_id: cleanAnalystId || expertGraphId, skill_slug: 'research_brief', brief: `Strategic brief incorporating ${expertDisplayName}'s framework on ${cleanTopicPrompt}` },
            available: briefToolRes.available,
            ...(briefToolRes.alternative_route ? { alternative_route: briefToolRes.alternative_route } : {}),
        },
        {
            action: 'track_topic',
            name: 'Track topic shifts',
            description: 'Establish automated weekly monitoring on this subject.',
            reason: `Monitor new signals and developments in ${expertDisplayName}'s coverage area.`,
            target_tool: trackToolRes.tool,
            suggested_prompt: `Set up weekly tracking on ${cleanTopicPrompt}`,
            suggested_parameters: { action: 'create', topic: cleanTopicPrompt, cadence: 'weekly' },
            available: trackToolRes.available,
            ...(trackToolRes.alternative_route ? { alternative_route: trackToolRes.alternative_route } : {}),
        },
    ];
    nextMoves.actions = consultActions;

    return nextMoves;
}

/**
 * Render the consult 3-sentence closing envelope complying with Render Spec 1.3.
 */
export function renderConsultClosingEnvelope(nextMoves: NextMoves | undefined): { lines: string[]; text: string } {
    if (!nextMoves?.consult_envelope) {
        return renderClosingBlock(nextMoves);
    }
    const { thread_line, shelf_line, scope_line, specialist_line } = nextMoves.consult_envelope;
    const lines = [thread_line, shelf_line, scope_line, specialist_line].filter((l): l is string => Boolean(l));
    return {
        lines,
        text: lines.join(' '),
    };
}

/**
 * Universal closing block renderer supporting both general research (Render Spec 1.2/1.3)
 * and consult-specific responses (Render Spec 1.3).
 */
export function renderClosingBlock(nextMoves: NextMoves | undefined): { lines: string[]; text: string } {
    if (!nextMoves) return { lines: [], text: '' };

    if (nextMoves.consult_envelope) {
        const { thread_line, shelf_line, scope_line, specialist_line } = nextMoves.consult_envelope;
        const lines = [thread_line, shelf_line, scope_line, specialist_line].filter((l): l is string => Boolean(l));
        return {
            lines,
            text: lines.join(' '),
        };
    }

    const lines: string[] = [];

    // Line 1: Pull the thread
    if (nextMoves.thread) {
        const t = nextMoves.thread;
        if (t.text) {
            lines.push(t.text);
        } else if (t.kind === 'more_in_graph' && t.remaining_count && t.remaining_count > 0) {
            const countPhrase = t.remaining_count >= 10 ? 'many more trends' : 'several more trends';
            lines.push(`There are ${countPhrase} in ${t.graph_display || 'the graph'} exploring ${t.theme || 'this topic'} — want me to pull those?`);
        } else if (t.kind === 'adjacent_room' && t.adjacent) {
            lines.push(`We also have related coverage in ${t.adjacent.graph_display} — want me to pull that?`);
        } else if (t.kind === 'honest_thin' && t.adjacent) {
            lines.push(`That's what Fodda holds on this right now; the closest adjacent hit is ${t.adjacent.reason || 'related research'} in ${t.adjacent.graph_display} — want it?`);
        }
    }

    // Line 2: Go specific
    if (nextMoves.specific) {
        const s = nextMoves.specific;
        const options: string[] = [];
        if (s.brands && s.brands.length > 0) {
            options.push(`look into ${s.brands.join(' or ')}`);
        }
        if (s.statistics_source) {
            options.push(`pull quantitative data from ${s.statistics_source}`);
        }
        if (s.expert && options.length < 2) {
            options.push(`consult ${s.expert.display_name}`);
        }

        if (options.length > 0) {
            lines.push(`Or we can ${options.slice(0, 2).join(' or ')}.`);
        }
    }

    // Line 3: Scope to the job
    if (nextMoves.known_brand) {
        lines.push(`Want this cut to ${nextMoves.known_brand} specifically?`);
    } else {
        lines.push(`If you tell me the brand or brief you're working on, I'll cut this to that.`);
    }

    // Line 4: Specialist Proactive Lookup / Intro CTA
    if (nextMoves.specialist) {
        lines.push(nextMoves.specialist);
    }

    return { lines, text: lines.join(' ') };
}

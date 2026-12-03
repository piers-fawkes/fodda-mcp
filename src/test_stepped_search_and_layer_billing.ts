import assert from 'assert';
import { createServer } from './toolHandlers.js';
import { setCachedCatalogForTesting } from './catalogCache.js';

console.log('=== Running Stepped Search & 4-Layer Metering Tests ===\n');

const mockGraphs = [
    {
        graph_id: 'sports',
        name: 'PSFK Sports Trends',
        topics: ['sports', 'lifestyle', 'retail'],
        graph_type: 'domain',
        status: 'live',
        trend_count: 60,
        signal_count: 200,
        author: 'PSFK',
        company: 'PSFK',
        last_synced: '2026-12-01T00:00:00.000Z'
    },
    {
        graph_id: 'retail',
        name: 'PSFK Retail Trends',
        topics: ['retail', 'commerce', 'fashion'],
        graph_type: 'domain',
        status: 'live',
        trend_count: 100,
        signal_count: 400,
        author: 'PSFK',
        company: 'PSFK',
        last_synced: '2026-12-01T00:00:00.000Z'
    }
];

setCachedCatalogForTesting(
    { version: '1.0', generated_at: new Date().toISOString(), graph_count: mockGraphs.length, graphs: mockGraphs as any },
    []
);

async function runTests() {
    // -------------------------------------------------------------------------
    // Test 1: search_graph Turn 1 calls POST /v1/search once, merges shelf into next_moves, bills 1 call
    // -------------------------------------------------------------------------
    console.log('Test 1: search_graph Turn 1 calls POST /v1/search once, merges shelf into next_moves, bills 1 call');
    {
        const searchCalls: Array<{ path: string; body: any }> = [];
        const meterCalls: Array<{ body: any }> = [];
        const mockFoddaRequest = async (method: string, path: string, _apiKey: string, _userId: string, body?: any) => {
            if (path === '/v1/search') {
                searchCalls.push({ path, body });
                return {
                    signals: [
                        {
                            node_id: 'sig_1',
                            title: 'Independent Platforms Blending Member Support',
                            summary: 'Creator platforms integrating direct patron support and community tools.',
                            graphId: 'retail',
                            relevance_score: 0.91,
                            signal_score: 92,
                        }
                    ],
                    reports: [
                        {
                            node_id: 'rep_1',
                            title: 'Creator Economy Monetization 2026',
                            summary: 'Subscription tiers and direct support workflows.',
                            graphId: 'sports',
                            relevance_score: 0.87,
                        }
                    ],
                    statistics: [
                        { stat: '64% of independent creators rely on direct member support', source: 'Creator Report 2026' }
                    ],
                    shelf: {
                        supplemental_available: [{ source_id: 'google_trends', name: 'Google Trends', returns: 'Search interest' }],
                        earnings_available: { available: true, tickers: ['NKE'] },
                        turn_2_expert_candidates: [{ slug: 'ben-dietz', name: 'Ben Dietz' }],
                    },
                    graphs_searched: ['retail', 'sports'],
                    billing: { calls_billed: 1, layers_billed: ['graph'] },
                    dataStatus: 'ok',
                };
            }
            if (path === '/v1/research/meter') {
                meterCalls.push({ body });
                return { ok: true, remaining: 99 };
            }
            if (path.includes('/v1/capabilities/recon')) return { is_underspecified: false };
            if (path.includes('/v1/supplemental/suggest')) return [];
            return { ok: true };
        };

        const server = await createServer(
            'sk_live_test_key',
            'test_user@example.com',
            mockFoddaRequest as any,
            (async () => ({})) as any,
            () => 'widget_html',
            () => 'http://localhost',
            'claude'
        );

        const tools = (server as any)._registeredTools;
        const result = await tools.search_graph.handler({
            query: 'Independent Platforms Blending Member Support',
            limit: 5,
        });

        assert.strictEqual(searchCalls.length, 1, 'Must call POST /v1/search exactly once (no 15-graph fan-out)');
        assert.strictEqual(meterCalls.length, 1, 'Must fire 1 meter call');
        assert.strictEqual(meterCalls[0]?.body?.billable_units, 1, `Expected 1 API call billed on Turn 1, got ${meterCalls[0]?.body?.billable_units}`);
        const parsed = JSON.parse(result.content[0].text);
        const moveIds = (parsed.next_moves?.moves || []).map((m: any) => m.id);
        assert.ok(moveIds.includes('expand_supplemental'), `Expected shelf expand_supplemental in next_moves, got ${JSON.stringify(moveIds)}`);
        assert.ok(moveIds.includes('expand_earnings'), `Expected shelf expand_earnings in next_moves, got ${JSON.stringify(moveIds)}`);
        console.log('  ✅ Test 1 Passed');
    }

    // -------------------------------------------------------------------------
    // Test 2: search_graph Step-2 expand (include_core: false) bills exact calls_billed (0..2)
    // -------------------------------------------------------------------------
    console.log('\nTest 2: search_graph Step-2 expand (include_core: false) bills exact calls_billed');
    {
        const meterCalls: Array<{ body: any }> = [];
        let capturedBody: any = null;
        const mockFoddaRequest = async (method: string, path: string, _apiKey: string, _userId: string, body?: any) => {
            if (path === '/v1/search') {
                capturedBody = body;
                return {
                    signals: [],
                    reports: [],
                    statistics: [],
                    supplemental: { demand_signals: { google_trends: { interest: 82 } }, source_coverage: { returned: 1 } },
                    earnings: [{ ticker: 'NKE', quote: 'Sport offense is our differentiator.' }],
                    graphs_searched: [],
                    billing: { calls_billed: 2, layers_billed: ['supplemental', 'earnings'] },
                    dataStatus: 'ok',
                };
            }
            if (path === '/v1/research/meter') {
                meterCalls.push({ body });
                return { ok: true, remaining: 97 };
            }
            if (path.includes('/v1/capabilities/recon')) return { is_underspecified: false };
            if (path.includes('/v1/supplemental/suggest')) return [];
            return { ok: true };
        };

        const server = await createServer(
            'sk_live_test_key',
            'test_user@example.com',
            mockFoddaRequest as any,
            (async () => ({})) as any,
            () => 'widget_html',
            () => 'http://localhost',
            'claude'
        );

        const tools = (server as any)._registeredTools;
        await tools.search_graph.handler({
            query: 'Sports Leagues Diversify Engagement Through Lifestyle',
            include_core: false,
            expand: ['supplemental', 'earnings'],
        });

        assert.strictEqual(capturedBody?.include_core, false, 'Must forward include_core: false');
        assert.deepStrictEqual(capturedBody?.expand, ['supplemental', 'earnings'], 'Must forward expand array');
        assert.strictEqual(meterCalls.length, 1, 'Must fire 1 meter call');
        assert.strictEqual(meterCalls[0]?.body?.billable_units, 2, `Expected 2 API calls billed, got ${meterCalls[0]?.body?.billable_units}`);
        console.log('  ✅ Test 2 Passed');
    }

    // -------------------------------------------------------------------------
    // Test 3: Empty search_graph bills 0 calls and suppresses conflicting recovery nudges
    // -------------------------------------------------------------------------
    console.log('\nTest 3: Empty search_graph bills 0 calls and suppresses conflicting recovery nudges');
    {
        const meterCalls: Array<{ body: any }> = [];
        const mockFoddaRequest = async (method: string, path: string, _apiKey: string, _userId: string, body?: any) => {
            if (path === '/v1/search') {
                return {
                    signals: [],
                    reports: [],
                    statistics: [],
                    shelf: {
                        supplemental_available: [{ source_id: 'google_trends', name: 'Google Trends' }],
                        turn_2_expert_candidates: [{ slug: 'kylie-smith', name: 'Kylie Smith' }],
                    },
                    graphs_searched: ['retail', 'sports'],
                    billing: { calls_billed: 0, layers_billed: [] },
                    dataStatus: 'NO_MATCH',
                };
            }
            if (path.includes('/v1/capabilities/recon')) {
                return {
                    is_underspecified: true,
                    proposed_brief: 'Creator economy monetization models',
                    alternatives: [{ id: 'alt_1', label: 'Patron funding', query: 'Direct patron funding models' }],
                };
            }
            if (path === '/v1/research/meter') {
                meterCalls.push({ body });
                return { ok: true };
            }
            if (path.includes('/v1/supplemental/suggest')) return [];
            return { ok: true };
        };

        const server = await createServer(
            'sk_live_test_key',
            'test_user@example.com',
            mockFoddaRequest as any,
            (async () => ({})) as any,
            () => 'widget_html',
            () => 'http://localhost',
            'claude'
        );

        const tools = (server as any)._registeredTools;
        const result = await tools.search_graph.handler({ query: 'obscure empty query phrase' });
        const parsed = JSON.parse(result.content[0].text);

        assert.strictEqual(meterCalls.length, 0, 'Empty search must bill 0 calls (no meter call)');
        assert.ok(parsed.zero_result_recovery, 'Must preserve zero_result_recovery');
        assert.strictEqual(parsed.coverage?.suggested_action, undefined, 'Must suppress competing suggested_action when zero_result_recovery is active');
        assert.strictEqual(parsed.shelf?.turn_2_expert_candidates, undefined, 'Must suppress turn_2_expert_candidates on empty coverage');
        console.log('  ✅ Test 3 Passed');
    }

    // -------------------------------------------------------------------------
    // Test 4: brand_tracker bills 4 calls (public) and 2 calls (private)
    // -------------------------------------------------------------------------
    console.log('\nTest 4: brand_tracker bills 4 calls for public brand and 2 calls for private brand');
    {
        const runBrandCase = async (brandName: string, apiCompletedCalls: number, hasEarnings: boolean) => {
            const meterCalls: Array<{ body: any }> = [];
            let earningsSnapshotCalled = false;
            const mockFoddaRequest = async (method: string, path: string, _apiKey: string, _userId: string, body?: any) => {
                if (path.includes('/v1/brand-intelligence/')) {
                    return {
                        ok: true,
                        trend_footprint: [{ graphId: 'retail', trendName: `${brandName} Direct Retail`, trendDescription: `${brandName} expansion`, signalScore: 90, evidence: [{ title: `${brandName} story`, url: 'https://example.com' }] }],
                        co_occurring_brands: [],
                        usage: {
                            completed_calls: apiCompletedCalls,
                            completed_call_detail: hasEarnings
                                ? [{ source: 'graph', status: 'success' }, { source: 'market', status: 'success' }, { source: 'earnings', status: 'success' }]
                                : [{ source: 'graph', status: 'success' }],
                        },
                    };
                }
                if (path.includes('/v1/supplemental/earnings/snapshot')) {
                    earningsSnapshotCalled = true;
                    return { results: [] };
                }
                if (path.includes('/v1/supplemental/google-trends')) return { interest: 75 };
                if (path.includes('/v1/supplemental/wikipedia/pageviews')) return { views: 50000 };
                if (path.includes('/v1/supplemental/amazon')) return { product_count: 10 };
                if (path.includes('/v1/supplemental/census/')) return { sales: 100 };
                if (path === '/v1/research/meter') {
                    meterCalls.push({ body });
                    return { ok: true, remaining: 90 };
                }
                return { ok: true };
            };

            const server = await createServer(
                'sk_live_test_key',
                'test_user@example.com',
                mockFoddaRequest as any,
                (async () => ({})) as any,
                () => 'widget_html',
                () => 'http://localhost',
                'claude'
            );
            const tools = (server as any)._registeredTools;
            await tools.brand_tracker.handler({ brand_name: brandName });
            return { units: meterCalls[0]?.body?.billable_units ?? 0, earningsSnapshotCalled };
        };

        const nike = await runBrandCase('Nike', 3, true);
        assert.strictEqual(nike.units, 4, `Public brand Nike must bill 4 calls (Graph+Market+Earnings+Supplemental), got ${nike.units}`);
        assert.strictEqual(nike.earningsSnapshotCalled, false, 'Must skip duplicate earnings/snapshot call when API already returned earnings layer');

        const patagonia = await runBrandCase('Patagonia', 1, false);
        assert.strictEqual(patagonia.units, 2, `Private brand Patagonia must bill 2 calls (Graph+Supplemental), got ${patagonia.units}`);
        console.log('  ✅ Test 4 Passed');
    }

    // -------------------------------------------------------------------------
    // Test 5: Single-layer tools (search_statistics, get_evidence, get_supplemental_context) bill 1 on data, 0 on empty
    // -------------------------------------------------------------------------
    console.log('\nTest 5: Single-layer tools bill 1 API call on non-empty data and 0 on empty');
    {
        const meterCalls: Array<{ type: string; units: number }> = [];
        const mockFoddaRequest = async (method: string, path: string, _apiKey: string, _userId: string, body?: any) => {
            if (path === '/v1/research/meter') {
                meterCalls.push({ type: body?.type, units: body?.billable_units });
                return { ok: true };
            }
            if (path.includes('/v1/statistics')) {
                if (path.includes('empty')) return { rows: [], total: 0 };
                return { rows: [{ stat: '42% growth', source: 'PSFK' }], total: 1 };
            }
            if (path.includes('/evidence')) {
                if (path.includes('empty_node') || body?.for_node_id === 'empty_node' || body?.node_id === 'empty_node') return { evidence: [], articles: [] };
                return { evidence: [{ title: 'Case Study', url: 'https://example.com' }] };
            }
            return { ok: true };
        };

        const server = await createServer(
            'sk_live_test_key',
            'test_user@example.com',
            mockFoddaRequest as any,
            (async () => ({})) as any,
            () => 'widget_html',
            () => 'http://localhost',
            'claude'
        );
        const tools = (server as any)._registeredTools;

        await tools.search_statistics.handler({ query: 'retail growth' });
        await tools.search_statistics.handler({ query: 'empty query' });
        await tools.get_evidence.handler({ for_node_id: 'node_123', graphId: 'retail' });
        await tools.get_evidence.handler({ for_node_id: 'empty_node', graphId: 'retail' });

        assert.strictEqual(meterCalls.length, 2, `Expected exactly 2 meter calls (non-empty only), got ${JSON.stringify(meterCalls)}`);
        assert.strictEqual(meterCalls[0]?.units, 1, 'search_statistics must bill 1 call');
        assert.strictEqual(meterCalls[1]?.units, 1, 'get_evidence must bill 1 call');
        console.log('  ✅ Test 5 Passed');
    }

    console.log('\n🎉 ALL 5 STEPPED SEARCH & 4-LAYER METERING TESTS PASSED!');
}

runTests().catch(err => {
    console.error('Test failed:', err);
    process.exit(1);
});

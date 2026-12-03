import assert from 'assert';
import { createServer } from './toolHandlers.js';
import { setCachedCatalogForTesting } from './catalogCache.js';

console.log('--- Running search_graph Timeout Mitigation & Request Bounding Test Suite ---\n');

const mockGraphs = [
    {
        graph_id: 'food',
        name: 'Food & Beverage Intelligence',
        topics: ['food', 'beverage', 'alcohol', 'spirits', 'wine', 'beer', 'retail'],
        graph_type: 'domain',
        status: 'live',
        trend_count: 50,
        signal_count: 200,
        author: 'PSFK',
        company: 'PSFK',
        last_synced: '2026-04-01T00:00:00.000Z'
    },
    {
        graph_id: 'sports',
        name: 'PSFK Sports Intelligence',
        topics: ['sports', 'retail', 'beverage', 'alcohol'],
        graph_type: 'domain',
        status: 'live',
        trend_count: 40,
        signal_count: 150,
        author: 'PSFK',
        company: 'PSFK',
        last_synced: '2026-04-01T00:00:00.000Z'
    }
];

setCachedCatalogForTesting(
    { version: '1.0', generated_at: new Date().toISOString(), graph_count: mockGraphs.length, graphs: mockGraphs as any },
    []
);

async function runTests() {
    // Test 1: Query with graphId "food" routes to POST /v1/search and completes fast (<10,000 ms)
    console.log('Test 1: search_graph("alcoholic beverages retail spirits wine beer", "food") completes quickly via POST /v1/search');
    {
        const startTime = Date.now();
        const mockFoddaRequest = async (method: string, path: string) => {
            if (path === '/v1/search') {
                return {
                    signals: [
                        {
                            node_id: 'trend_craft_spirits',
                            title: 'RTD Craft Spirits in Modern Retail',
                            summary: 'Premixed premium cocktails expanding in shelf space.',
                            relevance_score: 0.92,
                            signal_score: 85,
                            graphId: 'food',
                            evidence: [
                                { title: 'RTD Retail Surge', url: 'https://example.com/rtd', source: 'Beverage Daily' }
                            ]
                        }
                    ],
                    reports: [],
                    statistics: [],
                    graphs_searched: ['food'],
                    billing: { calls_billed: 1, layers_billed: ['graph'] },
                    total: 1,
                    on_topic_total: 1,
                    dataStatus: 'ok'
                };
            }
            if (path.includes('/v1/supplemental/suggest')) return [];
            if (path.includes('/v1/capabilities/recon')) return { is_underspecified: false };
            return { ok: true };
        };

        const server = await createServer(
            'sk_live_test_key',
            'test_user@example.com',
            mockFoddaRequest as any,
            (async () => ({})) as any,
            () => 'widget_html',
            () => 'http://localhost'
        );

        const tools = (server as any)._registeredTools;
        assert.ok(tools.search_graph, 'search_graph tool should exist');

        const result = await tools.search_graph.handler({
            query: 'alcoholic beverages retail spirits wine beer',
            graphId: 'food'
        });

        const duration = Date.now() - startTime;
        console.log(`  Completed in ${duration}ms`);
        assert.ok(duration < 10000, `Expected duration < 10,000 ms, took ${duration}ms`);
        const textContent = result.content[0].text;
        assert.ok(textContent.includes('RTD Craft Spirits') || textContent.includes('trend_craft_spirits'), 'Should contain returned signal');
        console.log('  ✅ Test 1 Passed: Fast execution under 10,000 ms verified');
    }

    // Test 2: Primary search timeout (15,000 ms) returns graceful error without throwing -32001
    console.log('\nTest 2: Primary search timeout handles hanging backend gracefully');
    {
        const startTime = Date.now();
        const mockFoddaRequest = async (method: string, path: string) => {
            if (path === '/v1/search') {
                return new Promise((resolve) => setTimeout(() => resolve({ signals: [] }), 40000));
            }
            return { ok: true };
        };

        const server = await createServer(
            'sk_live_test_key',
            'test_user@example.com',
            mockFoddaRequest as any,
            (async () => ({})) as any,
            () => 'widget_html',
            () => 'http://localhost'
        );

        const tools = (server as any)._registeredTools;
        const result = await tools.search_graph.handler({
            query: 'hanging test query',
            graphId: 'food'
        });

        const duration = Date.now() - startTime;
        console.log(`  Completed in ${duration}ms with hanging primary search`);
        assert.ok(duration < 28000, `Expected duration < 28,000 ms, took ${duration}ms`);
        const textContent = result.content[0].text;
        assert.ok(textContent.includes('TIMEOUT') || textContent.includes('error') || textContent.includes('exceeded time limit'), 'Response should communicate timeout/error cleanly');
        console.log('  ✅ Test 2 Passed: Graceful response on primary backend hang verified');
    }

    // Test 3: Empty POST /v1/search still reports graphs_searched and suppresses forced fallback expert
    console.log('\nTest 3: Empty POST /v1/search reports actual graphs_searched and suppresses forced fallback expert');
    {
        const mockAnalysts = [
            {
                analyst_id: 'kylie-smith',
                name: 'Kylie Smith',
                status: 'on_request',
                category: 'human_agent',
                expert_in: 'healthcare and member support for disabilities',
                description: 'Supporting people with disabilities and member support services',
                topics: ['health', 'support', 'member']
            }
        ];
        setCachedCatalogForTesting(
            { version: '1.0', generated_at: new Date().toISOString(), graph_count: mockGraphs.length, graphs: mockGraphs as any },
            mockAnalysts as any
        );

        const mockFoddaRequest = async (method: string, path: string) => {
            if (path === '/v1/search') {
                return {
                    signals: [],
                    reports: [],
                    statistics: [],
                    graphs_searched: ['food', 'sports'],
                    coverage: { status: 'empty', graphs_searched: ['food', 'sports'] },
                    billing: { calls_billed: 0, layers_billed: [] },
                    dataStatus: 'NO_MATCH'
                };
            }
            if (path.includes('/v1/supplemental/suggest')) return [];
            if (path.includes('/v1/capabilities/recon')) return { is_underspecified: false };
            return { ok: true };
        };

        const server = await createServer(
            'sk_live_test_key',
            'test_user@example.com',
            mockFoddaRequest as any,
            (async () => ({})) as any,
            () => 'widget_html',
            () => 'http://localhost'
        );

        const tools = (server as any)._registeredTools;
        const result = await tools.search_graph.handler({
            query: 'independent platforms blending member support'
        });

        const parsed = JSON.parse(result.content[0].text);
        assert.ok(Array.isArray(parsed.coverage?.graphs_searched) && parsed.coverage.graphs_searched.length > 0, `Expected non-empty coverage.graphs_searched on 0-row search, got: ${JSON.stringify(parsed.coverage?.graphs_searched)}`);
        assert.strictEqual(parsed.next_moves?.specific?.expert, undefined, 'Expected no forced expert suggestion when coverage is empty');
        assert.strictEqual(parsed.next_moves?.specialist, undefined, 'Expected no specialist prompt when coverage is empty');
        console.log(`  ✅ Test 3 Passed: graphs_searched=${JSON.stringify(parsed.coverage.graphs_searched)}, no fallback expert emitted on empty coverage`);
    }

    console.log('\nAll search_graph timeout mitigation tests passed successfully!');
}

runTests().catch(err => {
    console.error('Test run failed:', err);
    process.exit(1);
});

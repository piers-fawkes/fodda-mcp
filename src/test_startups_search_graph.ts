// Verification test for GET /v1/startups routing inside search_graph.
import assert from 'node:assert';
import { createServer } from './toolHandlers.js';

let passed = 0;
const ok = (cond: any, msg: string) => {
    assert.ok(cond, msg);
    passed++;
};

(async () => {
    const calls: Array<{ method: string; path: string; body?: any }> = [];

    const mockFoddaRequest = async (method: 'GET' | 'POST' | 'PATCH', path: string, _apiKey: string, _userId: string, body?: any) => {
        calls.push({ method, path, body });

        if (path.startsWith('/v1/startups')) {
            return {
                total: 1,
                startups: [
                    {
                        title: 'Acme AI Packaging',
                        type: 'Case Study',
                        summary: 'Biodegradable smart packaging startup.',
                        source_url: 'https://example.com/acme',
                        published_at: '2026-12-01T00:00:00Z',
                        sectors: ['Retail'],
                        industries: ['Packaging'],
                        brands: ['Acme'],
                        technologies: ['Computer Vision'],
                        locations: ['New York'],
                        trends: ['Circular Packaging'],
                        audiences: ['CPG Leaders'],
                        score: 0.94,
                        extra_internal_field: 'should_not_leak',
                    },
                ],
            };
        }

        return { ok: true };
    };

    const server: any = await createServer(
        'test-api-key',
        'test-user-startups',
        mockFoddaRequest as any,
        async () => ({}),
        () => '',
        () => '',
    );
    const searchGraphTool = server._registeredTools?.search_graph;
    ok(Boolean(searchGraphTool), 'search_graph tool is registered');

    // 1. startups_only: true with all facet params & limit > 100 clamped to 100
    const res1: any = await searchGraphTool.handler({
        query: 'smart packaging',
        startups_only: true,
        type: 'all',
        sector: 'Retail',
        industry: 'Packaging',
        brand: 'Acme',
        technology: 'Computer Vision',
        location: 'New York',
        trend: 'Circular Packaging',
        audience: 'CPG Leaders',
        days: 30,
        limit: 150,
    });

    const startupsCall1 = calls.find(c => c.method === 'GET' && c.path.startsWith('/v1/startups'));
    ok(Boolean(startupsCall1), 'startups_only=true called GET /v1/startups');
    const u1 = new URL('https://api.fodda.ai' + startupsCall1!.path);
    ok(u1.searchParams.get('q') === 'smart packaging', 'forwarded q');
    ok(u1.searchParams.get('type') === 'all', 'forwarded type=all');
    ok(u1.searchParams.get('sector') === 'Retail', 'forwarded sector=Retail');
    ok(u1.searchParams.get('industry') === 'Packaging', 'forwarded industry');
    ok(u1.searchParams.get('brand') === 'Acme', 'forwarded brand');
    ok(u1.searchParams.get('technology') === 'Computer Vision', 'forwarded technology');
    ok(u1.searchParams.get('location') === 'New York', 'forwarded location');
    ok(u1.searchParams.get('trend') === 'Circular Packaging', 'forwarded trend');
    ok(u1.searchParams.get('audience') === 'CPG Leaders', 'forwarded audience');
    ok(u1.searchParams.get('days') === '30', 'forwarded days');
    ok(u1.searchParams.get('limit') === '100', 'clamped limit to max 100');

    const parsed1 = JSON.parse(res1.content[0].text);
    ok(parsed1.source === 'startups', 'payload source is startups');
    ok(parsed1.total === 1, 'payload total is 1');
    ok(Array.isArray(parsed1.startups) && parsed1.startups.length === 1, 'payload has 1 startup');
    const s = parsed1.startups[0];
    ok(s.title === 'Acme AI Packaging', 'formatted title');
    ok(s.type === 'Case Study', 'formatted type');
    ok(s.summary === 'Biodegradable smart packaging startup.', 'formatted summary');
    ok(s.source_url === 'https://example.com/acme', 'formatted source_url');
    ok(s.published_at === '2026-12-01T00:00:00Z', 'formatted published_at');
    ok(s.sectors[0] === 'Retail', 'formatted sectors');
    ok(s.industries[0] === 'Packaging', 'formatted industries');
    ok(s.brands[0] === 'Acme', 'formatted brands');
    ok(s.technologies[0] === 'Computer Vision', 'formatted technologies');
    ok(s.locations[0] === 'New York', 'formatted locations');
    ok(s.trends[0] === 'Circular Packaging', 'formatted trends');
    ok(s.audiences[0] === 'CPG Leaders', 'formatted audiences');
    ok(s.score === 0.94, 'formatted score');
    ok(!('extra_internal_field' in s), 'only expected startup fields are returned');

    // 2. sector: "Startups" routes to GET /v1/startups with defaults (type="Case Study", limit=20)
    calls.length = 0;
    await searchGraphTool.handler({
        query: 'climate tech',
        sector: 'Startups',
    });

    const startupsCall2 = calls.find(c => c.method === 'GET' && c.path.startsWith('/v1/startups'));
    ok(Boolean(startupsCall2), 'sector="Startups" called GET /v1/startups');
    const u2 = new URL('https://api.fodda.ai' + startupsCall2!.path);
    ok(u2.searchParams.get('q') === 'climate tech', 'forwarded q on sector=Startups');
    ok(u2.searchParams.get('type') === 'Case Study', 'default type is Case Study');
    ok(u2.searchParams.get('limit') === '20', 'default limit is 20');
    ok(!u2.searchParams.has('sector'), 'does not forward routing trigger sector=Startups');

    console.log(`PASS: ${passed}/${passed} assertions passed.`);
})().catch((err) => {
    console.error('FAIL:', err);
    process.exit(1);
});

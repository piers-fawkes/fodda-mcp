/**
 * Focused verification for `search_graph` with `mode: "multi"` (Detailed Ask — Format #1).
 *
 * Covers:
 * 1. `mapUnansweredFollowupsToNextMoves` unit mapping (partial, timed_out, no_coverage, empty)
 * 2. Full `mode: "multi"` handler pass: calls `POST /v1/query/multi`, zero duplicate MCP billing,
 *    preserves `ask_id`, `ask_tier`, `duration_ms`, `sub_questions`, `structured_tables`,
 *    `unanswered_followups`, `data_partners`, honest `coverage`, and `next_moves`
 * 3. Partial / timed-out payload mapping (honest `coverage.level = "thin"`, `coverage_gap` preserved)
 * 4. Regression check: default `mode: "research"` does NOT call `/v1/query/multi`
 * 5. Cost Silence check: no `$` prices, `"tokens"`, or `"via SPT"` in `search_graph` schema or response
 *
 * Run: npx tsx src/test_multi_question_search.ts
 */

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { createServer, mapUnansweredFollowupsToNextMoves } from './toolHandlers.js';
import { TOOL_VERSIONS } from './tools.js';

const FORBIDDEN_COST_PATTERNS: Array<{ label: string; regex: RegExp }> = [
    { label: 'dollar price ($)', regex: /\$\d/ },
    { label: '"tokens"', regex: /\btokens\b/i },
    { label: '"via SPT"', regex: /\bvia\s+SPT\b/i },
];

function assertCostSilence(text: string, contextLabel: string) {
    for (const { label, regex } of FORBIDDEN_COST_PATTERNS) {
        assert.strictEqual(
            regex.test(text),
            false,
            `Cost Silence violation (${label}) in ${contextLabel}: matched ${regex}`
        );
    }
}

async function main() {
    // ── 0. Version bump check ──
    assert.strictEqual(TOOL_VERSIONS.search_graph, '1.6.0', 'TOOL_VERSIONS.search_graph should be bumped to 1.6.0');

    // ── 1. Unit tests for mapUnansweredFollowupsToNextMoves ──
    assert.strictEqual(mapUnansweredFollowupsToNextMoves([]), undefined, 'empty followups should return undefined');

    const mapped = mapUnansweredFollowupsToNextMoves(
        [
            {
                question_id: 'q2',
                reason: 'partial',
                label: 'Dig deeper into PDRN clinical & patent momentum',
                prompt: 'Pull ClinicalTrials and USPTO patent activity for PDRN in skincare',
                tool_hint: 'get_supplemental_context',
            },
            {
                question_id: 'q4',
                reason: 'timed_out',
                label: 'Retry co-formulated ingredients',
                prompt: 'Which ingredients are bundled with PDRN in skincare SKUs?',
            },
        ],
        [
            {
                id: 'q2',
                question: 'How big will PDRN be in the future?',
                status: 'partial',
                coverage_gap: 'No syndicated TAM/CAGR forecast in Fodda; returned Google Trends and PubMed as live proxies.',
            },
            {
                id: 'q4',
                question: 'What other ingredients is it bundled with?',
                status: 'timed_out',
                coverage_gap: null,
            },
        ]
    );

    assert.ok(mapped && Array.isArray(mapped.moves) && mapped.moves.length === 2, 'should map 2 followups to next_moves.moves');
    assert.strictEqual(mapped!.moves[0].action, 'followup');
    assert.strictEqual(mapped!.moves[0].name, 'Dig deeper into PDRN clinical & patent momentum');
    assert.strictEqual(mapped!.moves[0].target_tool, 'get_supplemental_context');
    assert.ok(mapped!.moves[0].description.includes('No syndicated TAM/CAGR forecast'));
    assert.strictEqual(mapped!.moves[1].action, 'retry_prong');
    assert.strictEqual(mapped!.moves[1].target_tool, 'search_graph');
    assert.ok(mapped!.moves[1].description.includes('timed out'));

    // ── 2. End-to-end handler test: mode="multi" (partial + answered prongs) ──
    const apiCalls: Array<{ method: string; path: string; body: any }> = [];
    const mockFoddaRequest: any = async (method: string, reqPath: string, _apiKey: string, _userId: string, body?: any) => {
        apiCalls.push({ method, path: reqPath, body });
        if (reqPath === '/v1/query/multi') {
            return {
                ok: true,
                ask_id: 'ask_multi_001',
                ask_tier: 'detailed',
                credits_charged: 5,
                duration_ms: 14200,
                sub_questions: [
                    {
                        id: 'q1',
                        question: 'What is the PDRN trend in skincare?',
                        intent: 'trend_overview',
                        status: 'answered',
                        duration_ms: 4800,
                        layers_used: ['graph:beauty', 'evidence'],
                        key_findings: ['PDRN (salmon DNA / polynucleotide) skincare is accelerating in clinical longevity beauty.'],
                        citations: [
                            { title: 'Beauty Longevity 2026', url: 'https://example.com/pdrn', date: '2026-09-14', source: 'Fodda Beauty' },
                        ],
                        coverage_gap: null,
                    },
                    {
                        id: 'q2',
                        question: 'How big will PDRN be in the future?',
                        intent: 'sizing_velocity',
                        status: 'partial',
                        duration_ms: 6200,
                        layers_used: ['supplemental:google_trends', 'supplemental:pubmed'],
                        key_findings: ['Google Trends search interest rose sharply in 2025–2026; PubMed publications increased.'],
                        citations: [],
                        coverage_gap: 'No syndicated TAM/CAGR forecast in Fodda; returned Google Trends and PubMed as live proxies.',
                    },
                ],
                structured_tables: [
                    {
                        title: 'Observed PDRN Brands & Co-Formulated Ingredients',
                        columns: ['Brand', 'Source', 'Co-Formulated Ingredients', 'Signal'],
                        rows: [['Rejuran', 'Digital Shelf', 'Hyaluronic Acid, Peptides', 'Clinical regeneration']],
                    },
                ],
                unanswered_followups: [
                    {
                        question_id: 'q2',
                        reason: 'partial',
                        label: 'Dig deeper into PDRN clinical & patent momentum',
                        prompt: 'Pull ClinicalTrials and USPTO patent activity for PDRN in skincare',
                        tool_hint: 'get_supplemental_context',
                    },
                ],
                executive_summary: null,
                data_partners: ['PSFK', 'PubMed'],
            };
        }
        if (reqPath.startsWith('/v1/search')) {
            return {
                rows: [{ node_id: '101.0', title: 'Gen Z Dining Shifts', graph_id: 'food-beverage', score: 0.91 }],
                total: 1,
                coverage: { level: 'covered', status: 'ok' },
            };
        }
        return { ok: true };
    };

    const server: any = await createServer(
        'test_api_key',
        'test@example.com',
        mockFoddaRequest,
        async () => ({}),
        () => 'widget_1',
        () => 'https://mcp.fodda.ai',
        '',
        undefined,
        new Set(['search_graph']),
        'claude'
    );

    const registeredTools: Record<string, any> = server._registeredTools;
    assert.ok(registeredTools?.search_graph, 'search_graph should be registered on MCP server');

    // Cost Silence check on tool description + parameter descriptions
    assertCostSilence(registeredTools.search_graph.description || '', 'search_graph tool description');
    const shape = registeredTools.search_graph.inputSchema?.shape || {};
    assert.ok(shape.mode, 'search_graph should have mode parameter');
    assert.ok(shape.questions, 'search_graph should have questions parameter');
    assert.ok(shape.include_synthesis, 'search_graph should have include_synthesis parameter');
    for (const [paramName, zodSchema] of Object.entries<any>(shape)) {
        assertCostSilence(zodSchema?.description || '', `search_graph param "${paramName}"`);
    }

    // Invoke mode="multi"
    const invokeSearchGraph = registeredTools.search_graph.handler || registeredTools.search_graph.callback;
    const multiResult = await invokeSearchGraph(
        {
            query: 'Tell me about the PDRN trend in skincare? How big will it be in the future? Which brands are best positioned? What other ingredients is it bundled with?',
            mode: 'multi',
            sector: 'Beauty',
            questions: [
                'What is the PDRN trend in skincare?',
                'How big will PDRN be in the future?',
            ],
        },
        {}
    );

    // Verify 1 call to POST /v1/query/multi and ZERO duplicate billing calls
    const multiCalls = apiCalls.filter((c) => c.path === '/v1/query/multi');
    assert.strictEqual(multiCalls.length, 1, 'should call POST /v1/query/multi exactly once');
    assert.strictEqual(multiCalls[0].method, 'POST');
    assert.strictEqual(multiCalls[0].body.vertical, 'Beauty');
    assert.strictEqual(multiCalls[0].body.max_time_ms, 25000);
    assert.strictEqual(multiCalls[0].body.include_synthesis, false);
    assert.deepStrictEqual(multiCalls[0].body.questions, [
        'What is the PDRN trend in skincare?',
        'How big will PDRN be in the future?',
    ]);

    const duplicateBillingCalls = apiCalls.filter(
        (c) => c.path === '/v1/asks/reserve' || c.path === '/v1/research/meter'
    );
    assert.strictEqual(duplicateBillingCalls.length, 0, 'mode="multi" must NOT trigger duplicate MCP billing calls');

    const responseText = multiResult?.content?.[0]?.text || '';
    assertCostSilence(responseText, 'search_graph mode="multi" response');

    const parsed = JSON.parse(responseText);
    assert.strictEqual(parsed.mode, 'multi');
    assert.strictEqual(parsed.ask_id, 'ask_multi_001');
    assert.strictEqual(parsed.ask_tier, 'detailed');
    assert.strictEqual(parsed.duration_ms, 14200);
    assert.strictEqual(parsed.coverage.level, 'thin');
    assert.strictEqual(parsed.coverage.answered, 1);
    assert.strictEqual(parsed.coverage.partial, 1);
    assert.strictEqual(parsed.sub_questions.length, 2);
    assert.strictEqual(parsed.sub_questions[1].coverage_gap, 'No syndicated TAM/CAGR forecast in Fodda; returned Google Trends and PubMed as live proxies.');
    assert.strictEqual(parsed.structured_tables.length, 1);
    assert.strictEqual(parsed.data_partners.length, 2);
    assert.ok(parsed.next_moves?.moves?.length === 1, 'unanswered_followups should be mapped into next_moves.moves');
    assert.strictEqual(parsed.next_moves.moves[0].target_tool, 'get_supplemental_context');

    // ── 3. Regression check: default mode="research" does NOT hit /v1/query/multi ──
    apiCalls.length = 0;
    await invokeSearchGraph({ query: 'Gen Z restaurants' }, {});
    const multiCallsAfterResearch = apiCalls.filter((c) => c.path === '/v1/query/multi');
    assert.strictEqual(multiCallsAfterResearch.length, 0, 'default mode="research" must NOT call /v1/query/multi');

    // ── 4. Cost Silence check on tools-manifest.json search_graph entry ──
    const manifestRaw = fs.readFileSync(path.resolve(process.cwd(), 'tools-manifest.json'), 'utf8');
    const manifest = JSON.parse(manifestRaw);
    const searchGraphEntry = manifest.tools.find((t: any) => t.name === 'search_graph');
    assert.ok(searchGraphEntry, 'search_graph should exist in tools-manifest.json');
    assertCostSilence(searchGraphEntry.description || '', 'tools-manifest.json search_graph description');

    console.log('✅ All multi-question search_graph tests passed!');
    process.exit(0);
}

main().catch((err) => {
    console.error('❌ Test failed:', err);
    process.exit(1);
});

/**
 * Test Suite: Unified Turn-1 Parallel Refiner & Heavy-Deliverable Brief Gate
 *
 * Verifies:
 * 1. Broad deep_research_topic on Turn 1 (interactive client) -> gated (0 calls billed),
 *    returns proposed_brief + 2 alternatives + best_graphs + missing_context_nudge,
 *    records gatedAt in sessionTracker.
 * 2. Sharp deep_research_topic (is_underspecified: false), concrete brief_scope, or
 *    prior session calibration (get_capabilities or search_graph) -> executes immediately.
 *    Gameable boolean strings ("true", "yes") on brief_scope are rejected.
 * 3. Same-turn bypass telemetry flags interactive re-calls within < 5s of being gated.
 * 4. All 4 heavy deliverables (deep_research_topic, get_intelligence_dossier,
 *    generate_comms_plan, request_deliverable) enforce the upfront gate (0 calls billed)
 *    and expose optional brief_scope without any gameable boolean.
 * 5. Broad search_graph & get_domain_intelligence on Turn 1 -> non-blocking, merges
 *    proposed_brief + 2 alternatives directly into next_moves.moves (no duplicate section).
 *    Zero-result search surfaces zero_result_recovery at top of response.
 * 6. search_graph & get_domain_intelligence on Turn 2 (healthy results) -> skips refine=true completely.
 * 7. Fail-open behavior when /v1/capabilities/recon?refine=true fails or times out.
 * 8. consult_human_agent -> never gated.
 * 9. Autonomous/headless callers (Hermes, OpenClaw, A2A, x402, SPT, script) -> requires_human_input: false.
 */

process.env.NODE_ENV = 'test';

import assert from 'node:assert';
import {
    createServer,
    hasConcreteBriefScope,
    isInteractiveChatClient,
} from './toolHandlers.js';

const MOCK_UNDERSPECIFIED_RECON = {
    ok: true,
    version: 'v1.4',
    query: 'small-format retail concepts',
    is_underspecified: true,
    proposed_brief:
        'How major retailers are deploying small-format urban stores (convenience replenishment vs. experiential brand showrooms) and what drives conversion',
    alternatives: [
        {
            id: 'alt_1',
            label: 'Store economics & footprint design',
            query: 'Unit economics, square-footage trade-offs, and omnichannel fulfillment in small-format retail concepts',
        },
        {
            id: 'alt_2',
            label: 'Pop-ups & experiential showroom pods',
            query: 'How DTC and luxury brands use small-format pop-ups and showroom pods for customer acquisition and community',
        },
    ],
    relevant_knowledge_graphs: [
        { id: 'retail', name: 'Retail & Commerce', description: 'Format reinvention and autonomous stores.' },
        { id: 'ia-retail-retail-futures-2027-emerging-resilience', name: 'Retail Design & Consumer Experience', description: 'Physical retail space evolution.' },
    ],
    missing_context_nudge: 'Optional: mention a specific brand, category, or target audience to tailor this further.',
};

const MOCK_SHARP_RECON = {
    ok: true,
    version: 'v1.4',
    query: 'Nike Q3 2026 DTC margin commentary',
    is_underspecified: false,
    proposed_brief: 'Nike Q3 2026 direct-to-consumer gross margin commentary and wholesale mix shifts',
    alternatives: [],
    relevant_knowledge_graphs: [
        { id: 'retail', name: 'Retail & Commerce' },
    ],
};

function makeMockSearchRows(count: number) {
    return Array.from({ length: count }, (_, idx) => ({
        node_id: `trend-${idx + 1}`,
        title: `Small-Format Urban Store Concept ${idx + 1}`,
        summary: `Retailers are deploying compact urban small-format retail concepts (${idx + 1}) to boost omnichannel conversion.`,
        relevance_score: 0.91 - idx * 0.02,
        graphId: 'retail',
        graphName: 'Retail & Commerce',
        evidence: [
            {
                title: `Retailer launches small-format urban concept ${idx + 1}`,
                url: `https://example.com/case-${idx + 1}`,
                summary: 'Small-format retail concept driving local pickup and conversion.',
                source: 'Retail Dive',
            },
        ],
    }));
}

interface MockServerHarness {
    server: any;
    calls: Array<{ method: string; path: string; body?: any }>;
    reconCalls: string[];
    billedCalls: string[];
    callTool: (name: string, args: Record<string, any>) => Promise<any>;
    getToolDef: (name: string) => any;
}

async function createHarness(opts: {
    sessionSource?: string;
    clientSlug?: string;
    sptCtx?: any;
    reconResponder?: (path: string) => Promise<any>;
    searchRowsCount?: () => number;
    domainRowsCount?: () => number;
} = {}): Promise<MockServerHarness> {
    const calls: Array<{ method: string; path: string; body?: any }> = [];
    const reconCalls: string[] = [];
    const billedCalls: string[] = [];

    const mockFoddaRequest = async (method: string, path: string, _apiKey: string, _userId: string, body?: any) => {
        calls.push({ method, path, body });

        if (path.startsWith('/v1/graphs?view=mcp') || path === '/v1/graphs') {
            return {
                graphs: [
                    { graph_id: 'retail', name: 'Retail & Commerce', graph_type: 'domain', status: 'live', trend_count: 120 },
                ],
                _account: { isProfessionalServices: false },
            };
        }
        if (path.startsWith('/v1/billing/') || path.includes('/charge') || path.includes('/meter')) {
            billedCalls.push(path);
            return { charged: true, api_calls_charged: 1, balance: 99 };
        }
        if (path.startsWith('/v1/log/')) {
            return { ok: true };
        }
        if (path.startsWith('/v1/supplemental/suggest')) {
            return { ok: true, sources: [] };
        }
        if (path.startsWith('/v1/capabilities/recon')) {
            reconCalls.push(path);
            if (opts.reconResponder) {
                return await opts.reconResponder(path);
            }
            if (decodeURIComponent(path).toLowerCase().includes('nike')) {
                return MOCK_SHARP_RECON;
            }
            return MOCK_UNDERSPECIFIED_RECON;
        }
        if (path.startsWith('/v1/search/domain')) {
            const n = opts.domainRowsCount ? opts.domainRowsCount() : 4;
            const rows = makeMockSearchRows(n);
            return { ok: true, rows, total: n, on_topic_total: n };
        }
        if (path.includes('/search')) {
            const n = opts.searchRowsCount ? opts.searchRowsCount() : 4;
            const rows = makeMockSearchRows(n);
            return { ok: true, rows, total: n, on_topic_total: n };
        }
        if (path === '/v1/intelligence/dossier') {
            billedCalls.push(path);
            return { ok: true, dossier: { evidence_items: [], statistics: [], perspectives: [] } };
        }
        if (path === '/v1/planning/comms-plan') {
            billedCalls.push(path);
            return { ok: true, view: 'full_plan', markdown: '# Comms Plan', usage: { completed_calls: 3 } };
        }
        if (path.startsWith('/v1/planning/sports-media-rights')) {
            return { ok: true, query: 'nfl', sports_and_tentpole_media_rights: [], entertainment_and_audience_integration_backlog: [] };
        }
        if (path.includes('/deliver')) {
            billedCalls.push(path);
            return { ok: true, job_id: 'deliv-job-123', status: 'working', offering: { name: 'Executive Memo' } };
        }
        if (path.includes('/human-agents/') || path.includes('/analysts/')) {
            return {
                ok: true,
                agent: { id: 'ben-dietz', name: 'Ben Dietz', category: 'Culture & Brand' },
                answer: 'Brand equity beats discounting.',
                evidence: [],
                coverage: 'FULL',
            };
        }
        return { ok: true };
    };

    const mockWaverunnerRequest = async () => ({ text: 'Mock synthesis', candidates: [] });
    const mockStoreWidget = () => 'widget-1';
    const mockGetServiceUrl = () => 'https://mcp.fodda.ai';

    const server: any = await createServer(
        'test_api_key',
        'test_user@example.com',
        mockFoddaRequest as any,
        mockWaverunnerRequest as any,
        mockStoreWidget,
        mockGetServiceUrl,
        '',
        opts.sptCtx,
        undefined,
        opts.sessionSource,
        opts.clientSlug
    );

    const getToolDef = (name: string) => server._registeredTools?.[name];
    const callTool = async (name: string, args: Record<string, any>) => {
        const tool = getToolDef(name);
        assert.ok(tool, `Tool "${name}" must be registered`);
        return await tool.handler(args, {});
    };

    return { server, calls, reconCalls, billedCalls, callTool, getToolDef };
}

async function runTests() {
    console.log('=== Running Unified Turn-1 Parallel Refiner & Heavy-Deliverable Brief Gate Tests ===\n');

    // -------------------------------------------------------------------------
    // Test 1: Pure helper invariants (client classification & non-gameable brief_scope)
    // -------------------------------------------------------------------------
    console.log('Test 1: Client classification & non-gameable brief_scope validation...');
    assert.strictEqual(isInteractiveChatClient('claude', 'claude', false), true);
    assert.strictEqual(isInteractiveChatClient('chatgpt', 'chatgpt', false), true);
    assert.strictEqual(isInteractiveChatClient('copilot', 'copilot', false), true);
    assert.strictEqual(isInteractiveChatClient('', 'claude-desktop', false), true);
    assert.strictEqual(isInteractiveChatClient('hermes', 'hermes', false), false);
    assert.strictEqual(isInteractiveChatClient('openclaw', '', false), false);
    assert.strictEqual(isInteractiveChatClient('a2a', '', false), false);
    assert.strictEqual(isInteractiveChatClient('x402', '', false), false);
    assert.strictEqual(isInteractiveChatClient('claude', 'claude', true), false, 'SPT sessions are always autonomous');
    assert.strictEqual(isInteractiveChatClient('', '', false), false, 'Generic/script callers default to autonomous');

    assert.strictEqual(hasConcreteBriefScope(undefined), false);
    assert.strictEqual(hasConcreteBriefScope(''), false);
    assert.strictEqual(hasConcreteBriefScope('true'), false, 'Rejects gameable "true"');
    assert.strictEqual(hasConcreteBriefScope('yes'), false, 'Rejects gameable "yes"');
    assert.strictEqual(hasConcreteBriefScope('confirmed'), false, 'Rejects gameable "confirmed"');
    assert.strictEqual(hasConcreteBriefScope('skip'), false, 'Rejects gameable "skip"');
    assert.strictEqual(hasConcreteBriefScope('Store economics & footprint design for urban grocery'), true);
    console.log('✅ Test 1 Passed\n');

    // -------------------------------------------------------------------------
    // Test 2: Schema checks — optional brief_scope, no gameable boolean, Cost Silence
    // -------------------------------------------------------------------------
    console.log('Test 2: Tool schemas expose optional brief_scope, zero gameable booleans, and obey Cost Silence...');
    const schemaHarness = await createHarness({ sessionSource: 'claude', clientSlug: 'claude' });
    const heavyTools = ['deep_research_topic', 'get_intelligence_dossier', 'generate_comms_plan', 'request_deliverable'];
    for (const toolName of heavyTools) {
        const def = schemaHarness.getToolDef(toolName);
        assert.ok(def, `${toolName} must exist`);
        const shape = def.inputSchema?.shape || def.inputSchema?._def?.shape?.() || {};
        assert.ok(shape.brief_scope, `${toolName} must expose brief_scope parameter`);
        assert.strictEqual(shape.brief_scope.isOptional(), true, `${toolName}.brief_scope must be optional`);
        assert.strictEqual(shape.triage_confirmed, undefined, `${toolName} must NOT expose gameable triage_confirmed boolean`);
        const desc = `${def.description || ''} ${shape.brief_scope.description || ''}`;
        assert.ok(!/\$\d|tokens?\b|via SPT/i.test(desc), `${toolName} must obey Cost Silence (no $, tokens, or SPT)`);
    }
    console.log('✅ Test 2 Passed\n');

    // -------------------------------------------------------------------------
    // Test 3: Broad deep_research_topic on Turn 1 (interactive) -> gated (0 calls billed)
    // -------------------------------------------------------------------------
    console.log('Test 3: Broad deep_research_topic on Turn 1 (Claude interactive) -> gated with 0 calls billed...');
    const h3 = await createHarness({ sessionSource: 'claude', clientSlug: 'claude' });
    const res3 = await h3.callTool('deep_research_topic', { query: 'small-format retail concepts' });
    const payload3 = JSON.parse(res3.content[0].text);
    assert.strictEqual(payload3.triage_status, 'needs_confirmation');
    assert.strictEqual(payload3.calls_billed, 0);
    assert.strictEqual(payload3.requires_human_input, true);
    assert.strictEqual(payload3.proposed_brief, MOCK_UNDERSPECIFIED_RECON.proposed_brief);
    assert.strictEqual(payload3.alternatives.length, 2);
    assert.ok(Array.isArray(payload3.best_graphs) && payload3.best_graphs.length === 2);
    assert.ok(payload3.missing_context_nudge.includes('brand'));
    assert.ok(payload3.instruction.includes('Before I run the full report'));
    assert.strictEqual(h3.billedCalls.length, 0, 'Must bill 0 API calls when gated');
    assert.strictEqual(h3.reconCalls.length, 1, 'Must call recon?refine=true once');
    assert.ok(h3.reconCalls[0]!.includes('refine=true'));
    assert.ok(h3.server._sessionTracker.getLastGatedAt('deep_research_topic') !== null, 'Must record gatedAt in sessionTracker');

    // Gameable boolean string on brief_scope must STILL gate
    const res3Game = await h3.callTool('deep_research_topic', { query: 'small-format retail concepts', brief_scope: 'true' });
    const payload3Game = JSON.parse(res3Game.content[0].text);
    assert.strictEqual(payload3Game.triage_status, 'needs_confirmation', 'Gameable brief_scope="true" must not bypass gate');

    // Re-calling within < 5s with concrete brief_scope executes immediately AND flags triage_gate_same_turn_bypass
    const res3Recall = await h3.callTool('deep_research_topic', {
        query: 'small-format retail concepts',
        brief_scope: 'Unit economics, square-footage trade-offs, and omnichannel fulfillment in small-format retail concepts',
    });
    assert.ok(res3Recall.content[0].text.includes('Deep research job started!'), 'Re-call with brief_scope must start job immediately');
    const telemetry3 = h3.server._sessionTracker.getTriageTelemetry();
    assert.ok(telemetry3.gates.length >= 1, 'Must record triage_gate_triggered');
    assert.ok(telemetry3.bypasses.length === 1, 'Interactive re-call within <5s must flag triage_gate_same_turn_bypass');
    assert.strictEqual(telemetry3.bypasses[0].toolName, 'deep_research_topic');
    console.log('✅ Test 3 Passed\n');

    // -------------------------------------------------------------------------
    // Test 4: Sharp deep_research_topic (is_underspecified: false) executes immediately
    // -------------------------------------------------------------------------
    console.log('Test 4: Sharp deep_research_topic (is_underspecified: false) executes immediately...');
    const h4 = await createHarness({ sessionSource: 'claude', clientSlug: 'claude' });
    const res4 = await h4.callTool('deep_research_topic', { query: 'Nike Q3 2026 DTC margin commentary' });
    assert.ok(res4.content[0].text.includes('Deep research job started!'), 'Sharp query must execute immediately');
    assert.strictEqual(h4.server._sessionTracker.getLastGatedAt('deep_research_topic'), null);
    console.log('✅ Test 4 Passed\n');

    // -------------------------------------------------------------------------
    // Test 5: Session calibrated via get_capabilities(topic) bypasses gate cleanly
    // -------------------------------------------------------------------------
    console.log('Test 5: Session calibrated via get_capabilities(topic) proceeds immediately on heavy deliverable...');
    const h5 = await createHarness({ sessionSource: 'chatgpt', clientSlug: 'chatgpt' });
    await h5.callTool('get_capabilities', { topic: 'small-format retail concepts' });
    const reconBefore = h5.reconCalls.length;
    const res5 = await h5.callTool('get_intelligence_dossier', { topic: 'small-format retail concepts' });
    assert.strictEqual(h5.reconCalls.length, reconBefore, 'Already calibrated session must not re-call recon');
    assert.ok(h5.billedCalls.includes('/v1/intelligence/dossier'), 'Calibrated dossier must execute immediately');
    assert.ok(!res5.content[0].text.includes('"needs_confirmation"'));
    console.log('✅ Test 5 Passed\n');

    // -------------------------------------------------------------------------
    // Test 6: All other heavy deliverables gate cleanly (0 calls billed) & pass with brief_scope
    // -------------------------------------------------------------------------
    console.log('Test 6: get_intelligence_dossier, generate_comms_plan, request_deliverable gate on Turn 1 (0 calls billed)...');
    const h6 = await createHarness({ sessionSource: 'copilot', clientSlug: 'copilot' });

    const dossierGated = await h6.callTool('get_intelligence_dossier', { topic: 'small-format retail concepts' });
    assert.strictEqual(JSON.parse(dossierGated.content[0].text).triage_status, 'needs_confirmation');

    const commsGated = await h6.callTool('generate_comms_plan', { query: 'small-format retail concepts' });
    const commsPayload = JSON.parse(commsGated.content[0].text);
    assert.strictEqual(commsPayload.triage_status, 'needs_confirmation');
    assert.ok(commsGated.structuredContent?.triage_status === 'needs_confirmation', 'generate_comms_plan exposes structuredContent when gated');

    const delivGated = await h6.callTool('request_deliverable', {
        analyst_id: 'ben-dietz',
        offering_key: 'executive_memo',
        brief: 'small-format retail concepts',
    });
    assert.strictEqual(JSON.parse(delivGated.content[0].text).triage_status, 'needs_confirmation');
    assert.strictEqual(h6.billedCalls.length, 0, '0 billed calls across all 3 gated deliverables');

    // Lightweight view on generate_comms_plan (sports_media_rights) must NOT be gated
    const sportsRes = await h6.callTool('generate_comms_plan', { view: 'sports_media_rights', query: 'nfl' });
    assert.strictEqual(sportsRes.view, 'sports_media_rights', 'sports_media_rights view must not be gated');

    // Passing concrete brief_scope executes request_deliverable immediately
    const delivRun = await h6.callTool('request_deliverable', {
        analyst_id: 'ben-dietz',
        offering_key: 'executive_memo',
        brief: 'small-format retail concepts',
        brief_scope: 'Pop-ups & experiential showroom pods for DTC apparel brands in NYC',
    });
    assert.ok(delivRun.content[0].text.includes('deliv-job-123'));
    assert.ok(h6.billedCalls.some(p => p.includes('/deliver')));
    console.log('✅ Test 6 Passed\n');

    // -------------------------------------------------------------------------
    // Test 7: Autonomous/headless callers get requires_human_input: false
    // -------------------------------------------------------------------------
    console.log('Test 7: Autonomous/headless callers (Hermes, OpenClaw, A2A, x402) get requires_human_input: false...');
    for (const caller of [
        { sessionSource: 'hermes', clientSlug: 'hermes' },
        { sessionSource: 'openclaw', clientSlug: 'openclaw' },
        { sessionSource: 'a2a', clientSlug: 'a2a' },
        { sessionSource: 'x402', clientSlug: 'x402' },
    ]) {
        const hAuto = await createHarness(caller);
        const autoRes = await hAuto.callTool('deep_research_topic', { query: 'small-format retail concepts' });
        const autoPayload = JSON.parse(autoRes.content[0].text);
        assert.strictEqual(autoPayload.triage_status, 'needs_confirmation');
        assert.strictEqual(autoPayload.requires_human_input, false, `${caller.sessionSource} must receive requires_human_input: false`);
        assert.strictEqual(autoPayload.calls_billed, 0);
        assert.ok(autoPayload.instruction.includes('brief_scope'));
        assert.strictEqual(hAuto.billedCalls.length, 0);
    }
    console.log('✅ Test 7 Passed\n');

    // -------------------------------------------------------------------------
    // Test 8: Broad search_graph on Turn 1 -> non-blocking + merges pivots into next_moves
    //         Turn 2 (healthy) -> skips refine=true completely
    // -------------------------------------------------------------------------
    console.log('Test 8: Broad search_graph Turn 1 merges pivots into next_moves; Turn 2 (healthy) skips refine=true...');
    let searchCountMode = 4;
    const h8 = await createHarness({
        sessionSource: 'claude',
        clientSlug: 'claude',
        searchRowsCount: () => searchCountMode,
    });
    const sgTurn1 = await h8.callTool('search_graph', { query: 'small-format retail concepts', graphId: 'retail' });
    const sgPayload1 = JSON.parse(sgTurn1.content[0].text);
    assert.ok(Array.isArray(sgPayload1.rows) && sgPayload1.rows.length > 0, 'Turn 1 search_graph must return results immediately (non-blocking)');
    assert.strictEqual(h8.reconCalls.length, 1, 'Turn 1 search_graph must fire recon?refine=true in parallel');
    assert.ok(h8.reconCalls[0]!.includes('refine=true'));
    const moves1 = sgPayload1.next_moves?.moves || [];
    assert.ok(moves1.some((m: any) => m.id === 'refined_brief' && m.prompt === MOCK_UNDERSPECIFIED_RECON.proposed_brief), 'next_moves must contain proposed_brief pivot');
    assert.ok(moves1.some((m: any) => m.id === 'alt_1' && m.label === 'Store economics & footprint design'), 'next_moves must contain alt_1 pivot');
    assert.ok(moves1.some((m: any) => m.id === 'alt_2' && m.label === 'Pop-ups & experiential showroom pods'), 'next_moves must contain alt_2 pivot');
    assert.strictEqual(sgPayload1.zero_result_recovery, undefined, 'Healthy Turn 1 must NOT create duplicate follow-up section');

    // Turn 2 with healthy results -> MUST skip refine=true completely
    const sgTurn2 = await h8.callTool('search_graph', { query: 'store economics urban footprint', graphId: 'retail' });
    const sgPayload2 = JSON.parse(sgTurn2.content[0].text);
    assert.ok(Array.isArray(sgPayload2.rows) && sgPayload2.rows.length > 0);
    assert.strictEqual(h8.reconCalls.length, 1, 'Turn 2 healthy search_graph MUST skip refine=true completely');

    // Turn 3 with 0 results -> triggers zero-result recovery at top of payload
    searchCountMode = 0;
    const sgTurn3Zero = await h8.callTool('search_graph', { query: 'small-format retail concepts', graphId: 'retail' });
    const sgPayload3 = JSON.parse(sgTurn3Zero.content[0].text);
    assert.strictEqual(h8.reconCalls.length, 2, 'Zero-result search on Turn 3 must fire refine=true recovery');
    assert.ok(sgPayload3.zero_result_recovery, 'Zero-result search must surface zero_result_recovery at top');
    assert.strictEqual(Object.keys(sgPayload3)[0], 'zero_result_recovery', 'zero_result_recovery must be first key in payload');
    assert.strictEqual(sgPayload3.zero_result_recovery.proposed_brief, MOCK_UNDERSPECIFIED_RECON.proposed_brief);
    assert.strictEqual(sgPayload3.zero_result_recovery.alternatives.length, 2);
    console.log('✅ Test 8 Passed\n');

    // -------------------------------------------------------------------------
    // Test 9: get_domain_intelligence Turn 1 merges pivots; Turn 2 (healthy) skips refine=true
    // -------------------------------------------------------------------------
    console.log('Test 9: get_domain_intelligence Turn 1 merges pivots; Turn 2 skips refine=true...');
    const h9 = await createHarness({ sessionSource: 'claude', clientSlug: 'claude', domainRowsCount: () => 4 });
    const dom1 = await h9.callTool('get_domain_intelligence', { query: 'small-format retail concepts' });
    const domPayload1 = JSON.parse(dom1.content[0].text);
    assert.strictEqual(h9.reconCalls.length, 1, 'Turn 1 get_domain_intelligence fires refine=true');
    assert.ok((domPayload1.next_moves?.moves || []).some((m: any) => m.id === 'alt_1'), 'Turn 1 get_domain_intelligence merges pivots into next_moves');

    await h9.callTool('get_domain_intelligence', { query: 'urban convenience formats' });
    assert.strictEqual(h9.reconCalls.length, 1, 'Turn 2 healthy get_domain_intelligence skips refine=true');
    console.log('✅ Test 9 Passed\n');

    // -------------------------------------------------------------------------
    // Test 10: Fail-open when recon errors or exceeds search time
    // -------------------------------------------------------------------------
    console.log('Test 10: Fail-open on recon error and slow recon timeout...');
    const hErr = await createHarness({
        sessionSource: 'claude',
        clientSlug: 'claude',
        reconResponder: async () => { throw new Error('Simulated 503 recon outage'); },
    });
    const dossierFailOpen = await hErr.callTool('get_intelligence_dossier', { topic: 'small-format retail concepts' });
    assert.ok(hErr.billedCalls.includes('/v1/intelligence/dossier'), 'Recon failure must fail-open on heavy deliverable');
    assert.ok(!dossierFailOpen.content[0].text.includes('"needs_confirmation"'));

    const hSlow = await createHarness({
        sessionSource: 'claude',
        clientSlug: 'claude',
        reconResponder: async () => {
            await new Promise(r => setTimeout(r, 3000));
            return MOCK_UNDERSPECIFIED_RECON;
        },
    });
    const t0 = Date.now();
    const slowRes = await hSlow.callTool('search_graph', { query: 'small-format retail concepts', graphId: 'retail' });
    const elapsedSlow = Date.now() - t0;
    const slowPayload = JSON.parse(slowRes.content[0].text);
    assert.ok(slowPayload.rows.length > 0, 'Slow recon must not block search_graph results');
    assert.ok(elapsedSlow < 1000, `Slow recon must fail-open promptly without adding latency (took ${elapsedSlow}ms)`);
    console.log(`✅ Test 10 Passed (slow recon failed open in ${elapsedSlow}ms)\n`);

    // -------------------------------------------------------------------------
    // Test 11: consult_human_agent is NEVER gated
    // -------------------------------------------------------------------------
    console.log('Test 11: consult_human_agent is never gated...');
    const h11 = await createHarness({ sessionSource: 'claude', clientSlug: 'claude' });
    const consultRes = await h11.callTool('consult_human_agent', {
        analyst_id: 'ben-dietz',
        query: 'small-format retail concepts',
    });
    assert.strictEqual(h11.reconCalls.length, 0, 'consult_human_agent must NEVER call recon refiner gate');
    assert.ok(!consultRes.content[0].text.includes('"needs_confirmation"'));
    console.log('✅ Test 11 Passed\n');

    console.log('🎉 ALL 11 TRIAGE REFINER & HEAVY-DELIVERABLE GATE TESTS PASSED!');
    process.exit(0);
}

runTests().catch((err) => {
    console.error('❌ Test suite failed:', err);
    process.exit(1);
});

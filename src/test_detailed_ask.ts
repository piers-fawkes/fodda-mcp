/**
 * Verification for consolidated `detailed_ask` tool:
 * - mode: "market_brief" -> POST /v1/query/multi
 * - mode: "diagnostic" | "audit" -> POST /v1/query/critique
 * - Zero duplicate MCP billing (/v1/asks/reserve, /v1/research/meter)
 * - Cost Silence enforced on tool description, param descriptions, and responses
 *
 * Run: npx tsx src/test_detailed_ask.ts
 */

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { createServer } from './toolHandlers.js';
import { TOOL_VERSIONS } from './tools.js';

const FORBIDDEN_COST_PATTERNS: Array<{ label: string; regex: RegExp }> = [
    { label: 'dollar price ($)', regex: /\$/ },
    { label: '"tokens"', regex: /\btokens?\b/i },
    { label: '"via SPT"', regex: /\bvia\s+SPT\b/i },
];

function assertCostSilence(text: string, label: string) {
    for (const { label: patLabel, regex } of FORBIDDEN_COST_PATTERNS) {
        assert.strictEqual(regex.test(text), false, `Cost Silence violation (${patLabel}) in ${label}`);
    }
}

async function main() {
    assert.strictEqual(TOOL_VERSIONS.detailed_ask, '1.0.0', 'TOOL_VERSIONS.detailed_ask should be 1.0.0');

    const calls: Array<{ method: string; path: string; body: any }> = [];
    const mockFoddaRequest: any = async (method: string, reqPath: string, _k: string, _u: string, body?: any) => {
        calls.push({ method, path: reqPath, body });
        if (reqPath === '/v1/query/multi') {
            return {
                ok: true,
                ask_id: 'ask_da_multi_1',
                ask_tier: 'detailed',
                duration_ms: 11200,
                sub_questions: [
                    { id: 'q1', question: 'What is PDRN?', intent: 'trend_overview', status: 'answered', layers_used: ['graph:beauty'], key_findings: ['Finding 1'], citations: [], coverage_gap: null },
                    { id: 'q2', question: 'How big will it be?', intent: 'sizing_velocity', status: 'partial', layers_used: ['supplemental:google_trends'], key_findings: ['Rising'], citations: [], coverage_gap: 'No syndicated CAGR' },
                ],
                structured_tables: [],
                unanswered_followups: [
                    { question_id: 'q2', reason: 'partial', label: 'Dig into clinical trials', prompt: 'Check ClinicalTrials for PDRN', tool_hint: 'get_supplemental_context' },
                ],
                data_partners: ['PSFK'],
            };
        }
        if (reqPath === '/v1/query/critique') {
            return {
                ok: true,
                ask_id: 'ask_da_critique_1',
                ask_tier: 'detailed',
                duration_ms: 9400,
                verdict: 'mixed_evidence',
                findings: ['Strong Gen Z interest, but price elasticity risk in Q3 earnings.'],
                counter_signals: ['Value fatigue across mass-market beauty.'],
                unanswered_followups: [
                    { question_id: 'c1', reason: 'partial', label: 'Check brand earnings Q&A', prompt: 'Pull verbatim earnings Q&A for Ulta Beauty', tool_hint: 'get_company_earnings' },
                ],
                data_partners: ['PSFK'],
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
        new Set(['detailed_ask']),
        'claude'
    );

    const reg = server._registeredTools;
    assert.ok(reg?.detailed_ask, 'detailed_ask should be registered');
    assertCostSilence(reg.detailed_ask.description || '', 'detailed_ask description');
    const shape = reg.detailed_ask.inputSchema?.shape || {};
    for (const [k, v] of Object.entries<any>(shape)) {
        assertCostSilence(v?.description || '', `detailed_ask param "${k}"`);
    }

    const invoke = reg.detailed_ask.handler || reg.detailed_ask.callback;

    // 1. mode="market_brief" -> POST /v1/query/multi
    const r1 = await invoke({ query: 'PDRN trend and sizing', mode: 'market_brief', vertical: 'Beauty' }, {});
    const t1 = r1?.content?.[0]?.text || '';
    assertCostSilence(t1, 'detailed_ask market_brief response');
    const p1 = JSON.parse(t1);
    assert.strictEqual(p1.mode, 'market_brief');
    assert.strictEqual(p1.ask_id, 'ask_da_multi_1');
    assert.strictEqual(p1.coverage.level, 'thin');
    assert.strictEqual(p1.next_moves.moves.length, 1);
    assert.strictEqual(calls.filter((c) => c.path === '/v1/query/multi').length, 1);

    // 2. mode="diagnostic" -> POST /v1/query/critique
    const r2 = await invoke({ query: 'Pressure-test our premium pricing strategy', mode: 'diagnostic', target_brand: 'Sephora' }, {});
    const t2 = r2?.content?.[0]?.text || '';
    assertCostSilence(t2, 'detailed_ask diagnostic response');
    const p2 = JSON.parse(t2);
    assert.strictEqual(p2.mode, 'diagnostic');
    assert.strictEqual(p2.ask_id, 'ask_da_critique_1');
    assert.strictEqual(p2.next_moves.moves.length, 1);

    // 3. mode="audit" -> POST /v1/query/critique
    const r3 = await invoke({ query: 'Audit our Q4 campaign brief', mode: 'audit', context: 'Focusing on Gen Z clean beauty' }, {});
    const p3 = JSON.parse(r3?.content?.[0]?.text || '{}');
    assert.strictEqual(p3.mode, 'audit');
    assert.strictEqual(calls.filter((c) => c.path === '/v1/query/critique').length, 2);

    // 4. Zero duplicate MCP billing
    const dupBilling = calls.filter((c) => c.path === '/v1/asks/reserve' || c.path === '/v1/research/meter');
    assert.strictEqual(dupBilling.length, 0, 'detailed_ask must NOT trigger duplicate MCP billing');

    // 5. Manifest check
    const manifest = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'tools-manifest.json'), 'utf8'));
    const entry = manifest.tools.find((t: any) => t.name === 'detailed_ask');
    assert.ok(entry, 'detailed_ask should be in tools-manifest.json');
    assertCostSilence(entry.description || '', 'tools-manifest.json detailed_ask description');

    console.log('✅ All consolidated detailed_ask tests passed!');
    process.exit(0);
}

main().catch((err) => {
    console.error('❌ Test failed:', err);
    process.exit(1);
});

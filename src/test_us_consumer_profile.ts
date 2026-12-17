/**
 * Live + schema verification for Public US Consumer Intelligence Layer (`us_consumer_profile`)
 * exposed via `get_supplemental_context`.
 *
 * Run: npx tsx src/test_us_consumer_profile.ts
 */

import assert from 'assert';
import { createServer, formatUsConsumerProfileProvenanceFooter } from './toolHandlers.js';
import { foddaRequest } from './foddaClient.js';

const FORBIDDEN_COST_PATTERNS: Array<{ label: string; regex: RegExp }> = [
    { label: 'dollar price ($)', regex: /\$/ },
    { label: '"tokens"', regex: /\btokens?\b/i },
    { label: '"via SPT"', regex: /\bvia\s+SPT\b/i },
];

async function main() {
    const server: any = await createServer(
        process.env.FODDA_API_KEY || '',
        'piers.fawkes@psfk.com',
        foddaRequest,
        async () => ({}),
        () => 'widget_1',
        () => 'https://mcp.fodda.ai',
        '',
        undefined,
        new Set(['get_supplemental_context', 'check_supplemental_status']),
        'claude'
    );

    const reg = server._registeredTools;
    assert.ok(reg?.get_supplemental_context, 'get_supplemental_context should be registered');

    // 1. Schema & Cost Silence checks
    const shape = reg.get_supplemental_context.inputSchema?.shape || {};
    assert.ok(shape.sources, 'sources param should exist');
    assert.ok(shape.consumer_profile_view, 'consumer_profile_view param should exist');
    assert.ok(shape.geography, 'geography param should exist');
    assert.ok(shape.segment, 'segment param should exist');

    for (const [paramName, zodSchema] of Object.entries<any>(shape)) {
        const desc = zodSchema?.description || '';
        for (const { label, regex } of FORBIDDEN_COST_PATTERNS) {
            assert.strictEqual(regex.test(desc), false, `Cost Silence violation (${label}) in param "${paramName}": ${desc}`);
        }
    }

    const invokeSupp = reg.get_supplemental_context.handler || reg.get_supplemental_context.callback;
    const invokeCheck = reg.check_supplemental_status.handler || reg.check_supplemental_status.callback;

    // 2. Live: audience_sizing
    console.log('1) Testing consumer_profile_view="audience_sizing"...');
    const r1 = await invokeSupp({
        query: 'Gen Z and Millennial renters in top US metros',
        consumer_profile_view: 'audience_sizing',
        segment: 'Gen Z',
    }, {});
    const t1: string = r1?.content?.[0]?.text || '';
    assert.ok(t1.length > 100, 'audience_sizing should return substantive payload');
    assert.ok(t1.includes('Source & Data Basis') || t1.includes('provenance_by_metric'), 'audience_sizing should include provenance');
    console.log('   ✅ audience_sizing OK (len=' + t1.length + ', hasFooter=' + t1.includes('### Source & Data Basis') + ')');

    // 3. Live: category_spend
    console.log('2) Testing consumer_profile_view="category_spend"...');
    const r2 = await invokeSupp({
        query: 'Gen Z Millennial Gen X dining beauty pets home maintenance spend',
        consumer_profile_view: 'category_spend',
    }, {});
    const t2: string = r2?.content?.[0]?.text || '';
    assert.ok(t2.length > 100, 'category_spend should return substantive payload');
    assert.ok(/BLS|2025/i.test(t2), 'category_spend should mention BLS CE 2025 vintage');
    console.log('   ✅ category_spend OK (len=' + t2.length + ', hasFooter=' + t2.includes('### Source & Data Basis') + ')');

    // 4. Live: income_migration
    console.log('3) Testing consumer_profile_view="income_migration"...');
    const r3 = await invokeSupp({
        query: 'US metro net AGI inflows and household migration',
        consumer_profile_view: 'income_migration',
    }, {});
    const t3: string = r3?.content?.[0]?.text || '';
    assert.ok(t3.length > 100, 'income_migration should return substantive payload');
    assert.ok(/IRS|SOI|2023/i.test(t3), 'income_migration should mention IRS SOI 2023-24');
    console.log('   ✅ income_migration OK (len=' + t3.length + ', hasFooter=' + t3.includes('### Source & Data Basis') + ')');

    // 5. Live: Unified query (no consumer_profile_view)
    console.log('4) Testing unified get_supplemental_context query...');
    const r4Start = await invokeSupp({
        query: 'Gen Z US housing and dining spend trends',
    }, {});
    const startText: string = r4Start?.content?.[0]?.text || '';
    const match = startText.match(/Job ID:\s*([a-f0-9-]+)/i);
    assert.ok(match, 'unified query should return a Job ID');
    const jobId = match![1];
    const r4Final = await invokeCheck({ job_id: jobId }, {});
    const t4: string = r4Final?.content?.[0]?.text || '';
    assert.ok(t4.length > 100, 'unified query should return substantive payload');
    const hasConsumerIntel = t4.includes('consumer_intelligence');
    console.log('   ✅ unified query OK (len=' + t4.length + ', hasConsumerIntel=' + hasConsumerIntel + ', hasFooter=' + t4.includes('### Source & Data Basis') + ')');

    // 6. Unit test for formatUsConsumerProfileProvenanceFooter
    const footer = formatUsConsumerProfileProvenanceFooter({
        provenance_by_metric: {
            renter_share: { source: 'Census ACS', vintage: '2025 1-Year', data_basis: 'observed_federal_survey' },
        },
        caveats: ['IRS SOI 2022–23 series break applies to YoY comparisons.'],
    });
    assert.ok(footer.includes('### Source & Data Basis'));
    assert.ok(footer.includes('Census ACS'));
    assert.ok(footer.includes('IRS SOI 2022–23 series break'));

    console.log('✅ All Public US Consumer Intelligence Layer live + schema tests passed!');
    process.exit(0);
}

main().catch((err) => {
    console.error('❌ Test failed:', err);
    process.exit(1);
});

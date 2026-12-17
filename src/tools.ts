/**
 * Tool Metadata — version constants for the Fodda MCP server.
 *
 * The actual tool registrations live in toolHandlers.ts.
 * Research and consult tools return clean data payloads accompanied by
 * structured `next_moves` recommendations (thread, specific, shelf, scope)
 * rather than imperative server-rendered closing blocks.
 * This file provides version strings used by index.ts and toolHandlers.ts.
 */

import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const pkg = require('../package.json');

export const MCP_SERVER_VERSION: string = pkg.version;

export const TOOL_VERSIONS = {
    list_graphs: "1.4.0",
    search_graph: "1.6.0",
    detailed_ask: "1.0.0",
    get_neighbors: "1.2.0",
    get_evidence: "1.2.0",
    get_node: "1.0.0",
    get_label_values: "1.3.0",
    psfk_overview: "1.0.0",
    discover_adjacent_trends: "1.1.0",
    brand_tracker: "1.0.0",
    get_census_retail_snapshot: "1.0.0",
    get_census_demographics_snapshot: "1.1.0",
    get_fred_economic_snapshot: "1.0.0",
    get_wikipedia_pageviews: "1.0.0",
    get_worldbank_global_snapshot: "1.1.0",
    get_fda_ingredient_safety: "1.0.0",
    get_fda_recalls: "1.0.0",
    get_clinical_trials: "1.0.0",
    get_bls_economic_snapshot: "1.0.0",
    get_bea_spending_snapshot: "1.0.0",
    get_cdc_health_data: "1.0.0",
    get_pubmed_research_trends: "1.0.0",
    get_openalex_research_trends: "1.0.0",
    search_statistics: "1.0.0",
    search_insights: "1.1.0",
    get_wto_trade_snapshot: "1.0.0",
    get_pew_survey_data: "1.0.0",
    get_openfoodfacts_snapshot: "1.0.0",
    get_ridb_recreation_snapshot: "1.0.0",
    get_osm_commerce_snapshot: "1.0.0",
    get_google_trends_snapshot: "1.0.0",
    get_amazon_products_snapshot: "1.0.0",
    get_oecd_economic_snapshot: "1.0.0",
    get_cbs_nl_snapshot: "1.0.0",
    get_ptdata_pt_snapshot: "1.0.0",
    // v1.28.0 — European expansion
    get_eurostat_eu_snapshot: "1.0.0",
    get_ecb_euro_snapshot: "1.0.0",
    get_boe_uk_snapshot: "1.0.0",
    get_nordic_pxweb_snapshot: "1.0.0",
    get_bundesbank_de_snapshot: "1.0.0",
    get_ine_es_snapshot: "1.0.0",
    get_insee_fr_snapshot: "1.0.0",
    get_snb_ch_snapshot: "1.0.0",
    get_bis_global_snapshot: "1.0.0",
    // v1.28.0 — Americas expansion
    get_bcb_br_snapshot: "1.0.0",
    get_bcrp_pe_snapshot: "1.0.0",
    get_arg_ar_snapshot: "1.0.0",
    get_banxico_mx_snapshot: "1.0.0",
    get_bch_hn_snapshot: "1.0.0",
    get_boc_ca_snapshot: "1.0.0",
    get_statcan_ca_snapshot: "1.0.0",
    get_bcch_cl_snapshot: "1.0.0",
    get_socrata_us_snapshot: "1.0.0",
    // v1.28.0 — Asia-Pacific expansion
    get_abs_au_snapshot: "1.0.0",
    get_rba_au_snapshot: "1.0.0",
    get_pdh_pacific_snapshot: "1.0.0",
    get_bnm_my_snapshot: "1.0.0",
    get_hkma_hk_snapshot: "1.0.0",
    get_estat_jp_snapshot: "1.0.0",
    get_bok_kr_snapshot: "1.0.0",
    get_bot_th_snapshot: "1.0.0",
    get_bps_id_snapshot: "1.0.0",
    get_psa_ph_snapshot: "1.0.0",
    get_sg_snapshot: "1.0.0",
    get_cn_china_snapshot: "1.0.0",
    get_india_in_snapshot: "1.0.0",
    // v1.28.0 — Middle East & Africa expansion
    get_qatar_qa_snapshot: "1.0.0",
    get_bahrain_bh_snapshot: "1.0.0",
    get_boi_il_snapshot: "1.0.0",
    get_sarb_za_snapshot: "1.0.0",
    // Utility tools
    sign_up_free_account: "1.0.0",
    send_feedback: "1.0.0",
    get_my_account: "1.0.0",
    deep_research_topic: "1.0.0",
    list_analysts: "1.3.0",
    find_expert: "1.4.0",
    request_expert_intro: "1.1.0",
    consult_analyst: "1.2.0",
    consult_human_agent: "1.4.0",
    toggle_graph_preference: "1.0.0",
    get_company_earnings: "1.0.0",
    get_validated_trends: "1.0.0",
    get_capabilities: "1.0.0",
    expert_onboarding_research: "1.3.0",
    get_domain_intelligence: "1.0.0",
    get_specialist_intelligence: "1.0.0",
    get_expert_intelligence: "1.0.0",
    get_report_intelligence: "1.1.0",
    // v1.33.0 — LinkedIn content tools (evidence engine heads)
    draft_linkedin_post: "1.0.0",
    draft_linkedin_article: "1.0.0",
    // Expert Onboarding tools
    begin_expert_onboarding: "1.2.0",
    submit_basic_info: "1.3.0",
    submit_mcp_source: "1.2.0",
    finalize_byo_mcp_onboarding: "1.2.0",
    submit_expertise_analysis: "1.2.0",
    get_detected_themes: "1.3.0",
    confirm_themes: "1.3.0",
    get_onboarding_status: "1.3.0",
    schedule_interview: "1.2.0",
    verify_market_claim: "1.0.0",
    get_intelligence_dossier: "1.0.0",
    generate_comms_plan: "1.3.0",
    mint_onboarding_magic_link: "1.0.0",
};


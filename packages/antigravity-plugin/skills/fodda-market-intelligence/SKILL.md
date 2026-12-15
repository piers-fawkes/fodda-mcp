---
name: fodda-market-intelligence
description: >-
  Research consumer, retail, brand, technology, sustainability, and category
  trends using Fodda's 100+ expert knowledge graphs, curated statistics,
  primary evidence citations, and 110+ live institutional data feeds. Use when
  the user asks for market research, trend analysis, brand audits, consumer
  insights, or sourced industry statistics.
---

# Fodda Market & Brand Intelligence

Use Fodda's MCP tools to ground market, brand, and consumer trend analysis in curated knowledge graphs, empirical statistics, and live institutional data rather than generic web summaries.

## Recommended Workflow

1. **Reconnaissance (when scope is broad or unfamiliar)**
   - Call `get_capabilities` (unmetered) or `list_graphs` to see which curated verticals, corporate reports, and specialist graphs cover the user's topic.

2. **Core Signal & Trend Discovery**
   - Call `search_graph` to retrieve relevant trends, signal strengths, lifecycle stages, and cross-graph connections.
   - For a single-brand 360-degree audit (brand health, trend footprint, co-occurring themes), call `brand_tracker`.
   - For non-obvious cross-domain parallels, call `discover_adjacent_trends` or `get_neighbors` / `get_node` on high-signal trend IDs.

3. **Empirical Proof & Primary Evidence**
   - Call `search_statistics` for hard quantitative figures, survey benchmarks, and market sizing metrics.
   - Call `search_insights` for sourced practitioner claims, stances (supports/challenges/nuances), and editorial analysis.
   - Call `get_evidence` to pull primary source articles and citations for specific trend nodes.
   - Call `get_supplemental_context` (then poll `check_supplemental_status`) when macroeconomic or institutional corroboration (FRED, BLS, US Census, World Bank, etc.) strengthens the analysis.

4. **Deep Multi-Pass Research & Deliverables**
   - When the user explicitly asks for an exhaustive multi-pass report, commission `deep_research_topic` and poll `check_research_status`.
   - When the user wants a presentation-ready chart from findings, use `generate_visual`.

## Synthesis & Citation Standards
- Always attribute trends, numbers, and claims to their specific Fodda knowledge graph, report, or institutional feed.
- Separate curated graph signals from live macroeconomic/institutional data and note recency when comparing timeframes.
- Prefer concrete numbers, named brands, and primary evidence over abstract trend labels.

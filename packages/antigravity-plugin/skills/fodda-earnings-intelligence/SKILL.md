---
name: fodda-earnings-intelligence
description: >-
  Analyze corporate earnings transcripts, quarterly performance snapshots,
  executive-vs-analyst narrative divergence, and earnings-corroborated
  consumer trends across 517+ public companies on Fodda. Use when the user
  asks about a public company's earnings call, management guidance, Wall
  Street analyst pushback, or cross-company thematic earnings signals.
---

# Fodda Earnings Intelligence

Use Fodda's earnings tools to turn public-company transcripts and disclosures into structured competitive and market intelligence.

## Recommended Workflow

1. **Single-Company Quarterly Snapshot**
   - Call `get_company_earnings` (default `view='snapshot'`) for the canonical quarterly record of a covered ticker: headline themes, management commentary, Q&A exchanges, and strategic priorities.

2. **Executive vs. Analyst Narrative Divergence**
   - Call `get_earnings_divergence` to surface where Wall Street analysts pressed management and where executives deflected, hedged, or reframed the narrative.

3. **Cross-Company Thematic Comparisons**
   - Call `get_earnings_intelligence` when comparing how multiple companies in a sector (e.g., QSR, apparel, retail, CPG, cloud) are addressing the same theme such as pricing power, AI capex, tariffs, or traffic trends.

4. **Cross-Validating Consumer Trends Against Earnings**
   - Call `get_validated_trends` to find consumer and cultural trends that are empirically corroborated by corporate earnings disclosures.
   - Pair with `search_statistics` or `get_supplemental_context` when macroeconomic or category benchmarks are needed alongside company disclosures.

## Reporting Standards
- Cite the specific company, ticker, and fiscal quarter/period for every earnings claim.
- Distinguish prepared remarks from Q&A exchanges and highlight concrete tension points surfaced by `get_earnings_divergence`.
- Note explicitly if a requested company is outside the covered ticker universe rather than guessing.

---
name: fodda-consult-expert
description: >-
  Discover and consult authorized Fodda Human Agents (Digital Twins created
  with named practitioners), Classic Agents, and role-based Analyst personas.
  Use when the user wants expert perspective, domain strategy advice, a
  practitioner's framework, or an executive briefing commissioned from a
  specialist on Fodda.
---

# Fodda Expert & Human Agent Consultation

Use Fodda's expert directory and consultation tools to bring named practitioner frameworks and specialized analyst lenses into strategic work.

## Recommended Workflow

1. **Find the Right Expert**
   - Call `find_expert` with the user's topic or domain (or `list_analysts` to browse available Human Agents, Classic Agents, and Analyst personas).
   - Briefly present the best-matched expert(s) and their domain focus if the user has not already named one.

2. **Consult the Expert**
   - For an authorized living practitioner's Digital Twin, call `consult_human_agent`.
   - For role-specific executive lenses (e.g., CMO, Chief Sustainability Officer) or historical/classic strategic frameworks, call `consult_analyst`.
   - Frame the query around a specific business decision, tension, or strategic question rather than a single keyword.

3. **Executive Deliverables & Real-Person Introductions**
   - When the user asks for a formal executive document (strategic memo, board briefing, competitive audit) authored through an expert's lens, call `request_deliverable` and poll `check_deliverable_status`.
   - Call `request_expert_intro` **only** when the user explicitly asks for a real-world email introduction or to hire/book the actual human practitioner.

## Attribution Rules
- **Never fabricate direct quotation marks (`"..."`)** for a real person or Human Agent.
- Clearly distinguish the AI model from the live person: attribute insights to querying the practitioner's **Human Agent on Fodda** (e.g., *"When queried through Fodda, [Name]'s Human Agent argues that..."*).
- Explain the expert's underlying framework and practical takeaway rather than only repeating surface-level bullet points.

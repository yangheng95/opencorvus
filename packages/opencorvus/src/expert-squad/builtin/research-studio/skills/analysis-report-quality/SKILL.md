---
name: analysis-report-quality
description: Produce faithful direct writing or verified decision research from one structured model. Validate applicable analytical evidence, Markdown delivery and browser-visible reports.
---

# Analysis Report Quality

Use this Skill at the role boundary that owns the current work. The Analyst owns reproducible calculations and claim evidence. The Writer owns narrative, rendering, and delivery. Neither role silently repeats the other's work.

Read [the report template](references/decision-research-report-template.md) and [its JavaScript Object Notation (JSON) Schema](references/decision-research-report.schema.json) before creating the report model. Use a Draft 2020-12 validator on that same model at both stages. The template defines reading order, chart grammar and design tokens. The schema defines the applicable fields and evidence.

## Quantitative evidence

When decision research relies on datasets or calculations, the Analyst produces the numbers before Fact Check begins. Quoting supplied material faithfully in direct writing introduces no calculation responsibility.

1. Record the source identity, retrieval date, size, digest, schema, units, time zone, population, exclusions, and missing-data rules.
2. Materialize reproducible code and canonical result tables in the project. Snapshot them with the analysis Artifact instead of pasting large data into messages.
3. Give every load-bearing metric and finding a stable claim identifier. Map it to source inputs, formula or algorithm, result-table coordinates, uncertainty, and a positive verification result.
4. Reconcile totals across derived tables and the source population. Explain sampling, deduplication, cancellation, return, currency, cohort, and period-boundary choices.
5. Validate the analytical method, not merely the serialization of its output. Include sensitivity checks and a plausible baseline.

For transaction datasets, classify observed records by evidenced business meaning before calculating the primary population. Keep ordinary merchandise sales, returns, shipping, discounts, fees, vouchers, bad-debt or accounting adjustments, and unresolved transaction types distinguishable. Base the classification on source documentation, identifiers, descriptions, sign behavior, counterpart records, and distribution evidence together; do not implement a single keyword gate. Publish the classification table, primary inclusion rule, unresolved rows, and sensitivity result. A positive accounting adjustment is not a sale merely because its quantity and unit price are positive.

For time-series anomaly work, never equate an absent record with a measured zero. Classify dates as observed activity, structural non-operating periods, confirmed zero-activity periods, or data gaps. Establish the support set or business calendar from evidence; compare within appropriate weekday or seasonal groups; report parameter sensitivity, known-event recovery, and false-positive review. A check that only recomputes the same filled table is not independent algorithm evidence.

## One report model

Validate `stage: "content"` before rendering any presentation. Choose the writing responsibility separately from the requested medium.

- `direct-writing` preserves the supplied material in `body` with concrete source attribution. Stay within the supplied facts, qualifications and requested form.
- `decision-research` organizes accepted claims, evidence, interpretation, implications, methods, limitations and sources in template order. Include metrics and calculation resources for quantitative analysis. Use the qualitative branch for interpretive evidence.

Derive the Markdown archive and any permitted message-owned document from the validated content. Substantial Markdown research uses `primary_surface: "markdown"`. Only browser-visible delivery uses `standalone_html` and requires visual review.

## Browser-visible primary report

For that surface, derive one integrated standalone Hypertext Markup Language (HTML) `primary_report` from the same model. Preserve direct prose and attribution or the applicable decision sections. Place each visual with its explanation and include links to supporting evidence.

Use a maintained template engine, component or design system, and mature charting library already available in the environment. Apply the template's chart grammar and explicit theme to every figure; a default chart-library theme or an uncaptioned plot is incomplete. Keep the delivered report self-contained when offline use is required. Favor meaningful hierarchy, legible typography, compact decision-oriented cards, consistent color semantics, responsive chart containers, accessible labels, and printable structure. Do not hand-concatenate an entire HTML document when a renderer can encode the structure once.

## Real visual review

For a browser-visible report, completion requires the real Task-scoped preview, not source inspection:

1. Use `browser_preview` to start the real report service and persist its Task-scoped preview target; this tool does not itself navigate or capture screenshots.
2. Call `browser_preview_capture` for that exact target and requested desktop viewport. Read the returned Portable Network Graphics (PNG) attachments as image evidence instead of judging source text. If the active model cannot receive image input, report the blocker and do not substitute Document Object Model, geometry, source-string, or pixel checks.
3. Personally inspect the requested desktop delivery surface for information hierarchy, clipped or empty regions, chart readability, table overflow, contrast, spacing, navigation, and factual consistency with the accepted claims.
4. Correct the source model, renderer, or content and repeat navigation and capture until the observed defects are resolved.
5. The Writer publishes the candidate with inspection notes and capture locators after delivery validation. The Orchestrator then captures and examines fresh images independently and records its verdict before accepting the Task. When a review finds a repairable defect, the owning renderer corrects it, captures fresh evidence, and repeats the independent image review.

This is interactive acceptance work. Do not create, update, or run User Interface automation tests, reusable screenshot scripts, snapshot baselines, pixel comparisons, Document Object Model checks, or source-string assertions as a substitute.

## Delivery and role handoff

Once the outputs exist and any required Writer image review is complete, validate `stage: "delivery"` against the same schema. Populate `reproducibility_resources` with actual file paths and any capture locators. Keep project-root-relative links usable. Snapshot the complete file closure and reflect those roles and review observations in the report Artifact. Browser-visible acceptance also requires the Orchestrator's subsequent independent review of the same delivered revision.

The Writer owns faithful direct writing from supplied sources. For decision research, the Analyst publishes the claims and applicable reproducibility resources. Fact Check evaluates that evidence. The Writer consumes accepted analysis and corrections and may repair rendering or narrative defects. Return inconsistent claims to the scheduler for targeted analysis and independent review within the Task. Never self-approve a quantitative change.

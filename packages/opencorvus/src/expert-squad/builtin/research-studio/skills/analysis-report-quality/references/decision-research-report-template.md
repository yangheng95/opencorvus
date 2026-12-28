# Decision Research Report Template

Use one `report` object with `template_id: "decision-research-report/v1"`, a nonempty `title`, `report_kind`, `primary_surface` and `stage`. Validate it against `decision-research-report.schema.json` with a Draft 2020-12 validator. Choose the writing responsibility and medium independently.

## Content before rendering

At `stage: "content"`, supply the narrative and applicable evidence. Leave delivery resources for the delivered revision.

- `direct-writing` requires a faithful `body` and `sources` with a title and precise pointer to each supplied passage. Preserve the requested structure, wording constraints, attribution and uncertainty. Derive the presentations directly from this prose. The decision sequence below is specific to research.
- `decision-research` requires the decision question, audience, publication date, scope, data vintage, executive answer, confidence, analysis modes, section applicability and the evidence-backed sections below. Scope names the population, period and exclusions, with geography when relevant and currency and units for quantitative work.

Use `primary_surface: "markdown"` for text reports of any depth. Use `standalone_html` only when the requested delivery is browser-visible. The same content supplies the archive, inline document and any browser report.

## Decision research evidence

Set `section_applicability` in the sequence below. Mark each applicable section `required`. For an inapplicable scorecard or comparison, record `{"not_applicable_reason": "..."}` explaining why. Use an empty `comparisons` array when comparison is inapplicable.

- Use `analysis_modes: ["qualitative"]` for interpretive synthesis. Explain why the scorecard is inapplicable. Keep sources, method and limitations concrete.
- For quantitative analysis, choose the applicable modes from `transaction`, `time_series` and `quantitative` (other calculations). Supply the verified key performance indicators (KPIs) in `kpis`. Each needs a label, numeric value, unit, period, definition, claim identifier, evidence reference and change context. Supply `transaction_analysis` and `time_series_analysis` only for their respective modes.
- Each finding states the headline, claim identifier, evidence reference, interpretation, confidence and decision implication. Link it to a real `evidence_module_ref` or state an explicit `no_visual_reason`. Use `evidence_modules: []` when all findings are better supported in prose.

Every transaction class records evidence, primary-population treatment, record count, and amount. The classification object must close merchandise, returns, shipping, discounts, fees, vouchers, bad-debt/accounting adjustments, and unknown rows, then state the primary rule, unresolved rows, sensitivity results, and source-total reconciliation. Time-series analysis must classify the date support and record business-calendar evidence plus anomaly parameters, sensitivity, known-event recovery, and false-positive review.

`evidence_modules` is the single typed plan for chart and table evidence used by every renderer. Each module declares its stable `module_id`, `kind`, `data_ref`, conclusion-led `title`, contextual `subtitle`, population, period, unit, claim identifiers, source note, takeaway, and `presentation`. The presentation records the analytical `form`, encodings, direct annotation or decision-row emphasis, color semantics, and an accessibility description. A renderer may change implementation details for its medium, but it must not invent a second evidence plan or silently change these semantics. Every recommendation requires `action`, `evidence_claim_ids`, `expected_effect`, `owner_or_decision_maker`, `priority`, `time_horizon`, and `risk_or_tradeoff`.

## Decision research reading order

1. **Report masthead** — title, decision question, audience, data period, publication date and confidence.
2. **Executive answer** — one bounded answer paragraph and one to five supported decisions or implications.
3. **KPI scorecard** — for quantitative work, one to eight decision-relevant metrics with definitions and context. Include only supported measures.
4. **Critical findings** — one to seven ranked findings with evidence, interpretation, applicable visual and decision implication.
5. **Comparative evidence** — when required, show the segments, cohorts, alternatives or periods needed to interpret the findings.
6. **Recommended actions** — a priority-ordered action matrix tied to accepted claim identifiers, expected effect, owner, horizon, and tradeoff.
7. **Risks, limitations, and unresolved questions** — separate data limits, method sensitivity, contrary evidence, and decisions still requiring judgment.
8. **Method and reproducibility** — inputs, transformations and validation. For calculations include formulas or algorithms, canonical tables and runnable resources.
9. **Source notes** — direct source pointers, retrieval dates for volatile facts, and claim mappings.

## Delivery evidence

After rendering, reread the actual outputs. For browser delivery, inspect real captures and correct defects first. Keep the narrative unchanged when adding evidence. Validate the same model at `stage: "delivery"` with `reproducibility_resources`.

- Record each file by `role`, project-relative `path` and `description`. Include exactly one `report_model` and one `markdown_archive`. The archive is primary for Markdown.
- Quantitative research also requires `reproducibility` resources covering executed analysis and canonical result tables. Include other delivered media as `supporting_evidence`.
- Only for browser-visible delivery, include exactly one `primary_report` pointing to the standalone HTML file and at least one `visual_review`. Each review records the exact `browser_preview_capture` evidence locator in `capture_locator` and the Writer's inspection notes in `description`. Keep the locator intact with its source, artifact identity, catalog revision and digest. The Orchestrator inspects fresh images independently after publication and records its verdict against that revision.

## Chart grammar

Charts are evidence modules, not library output dumps. Select the form by analytical question:

| Question                     | Preferred form                                                          |
| ---------------------------- | ----------------------------------------------------------------------- |
| Trend or change over time    | line or indexed line, with important events annotated                   |
| Ranked comparison            | horizontal bar sorted by the decision metric                            |
| Composition                  | stacked bar; use a donut only for at most five stable parts             |
| Distribution                 | histogram, box plot, or violin with sample size                         |
| Relationship                 | scatter with meaningful encodings and a fitted line only when justified |
| Retention or cohort behavior | cohort heatmap with a perceptually ordered scale                        |
| Geography                    | map only when location itself explains the decision                     |
| Exact multi-metric lookup    | formatted table with conditional emphasis                               |

Every chart must have a conclusion-led title, a subtitle naming population and period, human-readable units, source/claim note, accessible hover text, and a one-sentence takeaway outside the plotting canvas. Annotate the decisive point directly. Use consistent series semantics across the report.

Apply a deliberate theme rather than chart-library defaults:

```yaml
chart_theme:
  font_family: "Inter, Aptos, Segoe UI, sans-serif"
  text: "#172033"
  muted_text: "#5B6475"
  surface: "#FFFFFF"
  plot_surface: "#F7F9FC"
  grid: "#DCE2EA"
  primary: "#2F6BFF"
  positive: "#168A5B"
  warning: "#C87A12"
  negative: "#C9414A"
  categorical: ["#2F6BFF", "#7A5AF8", "#10A6A6", "#D97904", "#D1498B", "#60758F"]
  title_size_px: 18
  label_size_px: 12
  plot_height_px: 360
  corner_radius_px: 14
```

Format currency, percentages, and large values consistently. Keep legends close to the data and prefer direct labels for short series. Limit categorical charts to the categories the reader can compare; group the remainder transparently. Do not use 3D effects, rainbow palettes, default blue-on-white charts, unexplained dual axes, clipped labels, decorative gauges, chart titles such as “Chart 1”, or dense figures that require zooming to read.

## Visual composition

Use a restrained editorial grid with a readable text measure, strong section rhythm, generous plot margins, card backgrounds only where they express hierarchy, and one accent system shared by KPI states, findings, and charts. Alternate evidence-module composition when it improves scanning, but keep alignment and chart dimensions consistent. Tables need sticky or repeated headers for long output, aligned numeric columns, unit-bearing headers, zebra or rule separation, and emphasized decision rows.

The desktop report must remain understandable when printed or viewed offline. Responsive behavior may prevent clipping, but desktop is the delivery target unless the request explicitly adds other devices.

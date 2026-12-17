# Rendered Visual & Interaction Pre-Flight QA Checklist

Inspect actual screenshots at the requested sizes in the intended desktop surface. Include resizable panes when the page runs there. Check nested regions when the page switches between one and several columns.

## 1. First-Impression & Above-the-Fold Audit
- [ ] Primary headline, core value/context, primary action or key controls, and focal visual/data sit cleanly inside the initial viewport without clipping.
- [ ] The page has an unmistakable domain aesthetic (not generic default browser styles or AI-purple gradient slop).
- [ ] Visual hierarchy is immediately scannable in 2 seconds: clear H1 → H2 → H3 → Body → Caption contrast.

## 2. Layout, Alignment & Overflow Audit
- [ ] The rendered page fits without unintended horizontal scrolling or clipped content.
- [ ] Related controls stay together without a single stranded action. Try the longest labels and check the same groups in other panels.
- [ ] All columns, baselines, card edges, and table headers align cleanly along the grid.
- [ ] Chinese and English text wrap naturally without orphaned single-character headers, clipped pills, or overlapping chart/axis labels.
- [ ] Generous breathing room inside cards, tables, and section transitions; no cramped 4px walls or giant accidental blank voids.

## 3. Data Visualization & Asset Integrity
- [ ] Every chart has a clear title, units, readable tick labels, zero overlapping value labels, and responsive width.
- [ ] Every KPI total, percentage, and chart value reconciles with the underlying table or source data.
- [ ] Icons share one consistent crisp SVG stroke family (zero broken images, zero unaligned emoji chrome).

## 4. Real Interactive Verification
- [ ] Exercise primary tabs, filters, sorting, search inputs, toggles, modals/drawers, and theme switchers if present.
- [ ] Verify hover, active, selected, and keyboard `:focus-visible` states are clearly legible.
- [ ] Verify empty-search / no-match states render a calm, helpful message instead of a broken blank frame.
- [ ] Zero runtime console errors or unhandled page exceptions.

## 5. Fix-and-Reverify Loop
When any visual or interaction defect is spotted in the rendered screenshot, fix the root CSS/layout/component cause and capture a fresh screenshot to confirm the fix before delivering.

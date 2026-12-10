# Layout Archetypes & Anti-Slop Composition Grammar

Never default to "centered heading + 3 identical cards + centered CTA" across an entire page. Choose and combine archetypes that match the actual information hierarchy.

## 1. Asymmetric Editorial Hero (Marketing / Showcase / Report Cover)
- **Structure**: 12-column grid (`grid-template-columns: minmax(0, 7fr) minmax(0, 5fr)` on desktop) with a crisp top utility bar (`56px–64px`, max 5 links + 1 primary action).
- **Left Column**: Clear value headline (max 2–3 lines), concise lead paragraph (`52ch` max), primary + secondary actions, and 2–3 grounded proof metrics separated by thin hairlines.
- **Right Column**: A real interactive preview, live data figure, structured artifact card, or high-contrast visual frame — NEVER an empty colored gradient rectangle.
- **Above-the-Fold Rule**: Headline, lead, primary action, and primary visual anchor must all sit cleanly inside `1440×900` without vertical crowding.

## 2. Hierarchical Bento Grid (Product Capabilities / Multi-Facet Overview)
- **Structure**: Asymmetric grid (`12` columns) where the **hero capability spans 7–8 columns** (with an embedded interactive mini-widget, live metric sparkline, or visual diagram), paired with a **4–5 column vertical companion card**, followed by a balanced lower band (`4 + 4 + 4` or `5 + 7`).
- **Discipline**: Every bento cell earns its size from content importance. Never invent filler tiles just to complete a rectangle.

## 3. Precision 3-Pane / 2-Pane Workbench (Dashboards / Analytical Tools)
- **Structure**:
  - Compact top command/filter bar (`48px–56px`) with view switcher, search, date/category filters, and export/reset controls.
  - Optional slim left rail (`220px–256px`) for navigation or facets.
  - Main analytical canvas: Top **KPI Summary Strip** (4 crisp metric tiles with value, delta badge, and subtle inline sparkline) → **Primary Visualization Row** (`7fr / 5fr` main chart + breakdown) → **Interactive Evidence Table** (searchable, sortable, sticky header, right-aligned tabular numbers, row-click detail drawer).
- **Discipline**: Keep filter controls synchronized across KPIs, charts, and tables.

## 4. Sticky-Visual Split Narrative (Walkthroughs / Product Deep-Dives / Case Studies)
- **Structure**: Left column (`40–45%`) scrolls through numbered narrative chapters or interactive step triggers; right column (`55–60%`, `position: sticky; top: 88px`) dynamically updates a live preview, diagram, code diff, or comparison chart as the user selects or scrolls steps.

## 5. Executive Comparison & Decision Matrix (Evaluations / Pricing / Benchmarks)
- **Structure**: Sticky first column (criteria/dimension labels), clearly highlighted recommended column with subtle top accent rule (not loud neon border), crisp SVG check/partial/minus indicators, expandable detail footnotes, and an interactive filter to focus on specific criteria groups.

## Hard Anti-Slop Bans
1. **No uniform card-box soup**: Do not wrap every paragraph, heading, and list in identical shadowed boxes. Use flat canvas bands, hairline dividers, and typographic contrast to create rhythm.
2. **No stacked eyebrow pills**: Do not put a tiny colored pill above every H2/H3. Reserve badges for genuine status, category tags, or metric deltas.
3. **No unstyled native widgets**: Style `<input>`, `<select>`, `<button>`, checkboxes, tabs, and tables into one coherent token system with visible `:focus-visible` rings.
4. **No dead demo buttons**: Every tab, filter chip, sort header, search box, toggle, calculator input, and modal trigger must genuinely work in the rendered page.
5. **No horizontal overflow**: Guard every table, code block, and SVG chart inside `min-width: 0` grid/flex items and responsive viewBoxes.

# Qualified office.presentation@1 profile

Read `references/design-craft.md` first for 16:9 slide design archetypes, palette discipline, and typography scales.

Create a new 16:9 PPTX presentation (`33.867 cm × 19.05 cm`) from typed `text`, `shape`, `connector`, `table`, `picture`, and `chart` elements plus native `notes` (speaker notes) and optional `background_gradient` slide fills. Editing or round-tripping an existing PPTX/POTX is outside this profile.

## Story & Visual Composition

- Give each slide ONE crisp audience-facing takeaway and an action-oriented title (24–28pt bold).
- Follow a clear narrative arc: Cover → Executive KPI Summary → Evidence & Charts → Structured Comparison/Table → Decision & Next Steps.
- Vary slide layouts deliberately — never repeat plain bullet walls across consecutive slides.
- Keep consistent safe margins (`1.5 cm` left/right, `1.2 cm` top, `1.0 cm` bottom), type scale, cohesive palette, and 30–40% breathing room.
- Use native `kind: "table"` for structured comparisons, metrics tables, and schedules instead of manually positioning dozens of rectangle shapes.
- Use `list_style: "bullet"` or `"numbered"` on text/shape blocks for clean native PowerPoint bullet formatting instead of typing manual bullet glyphs and spacing hacks.

## Deck-Level Chrome & Typed Element Capabilities

0. **Deck `theme` & `footer` (Optional top-level)**:
   - `theme`: `{ heading_font?, body_font?, heading_font_ea?, body_font_ea? }` — sets native OOXML `/theme` Latin & CJK font pairing across the presentation.
   - `footer`: `{ text?, page_numbers?: boolean, color?, skip_first_slide?: boolean }` — draws a crisp subtle hairline divider (`y=17.95 cm`) with muted footer text and right-aligned `N / Total` slide numbers (set `skip_first_slide: true` on covers!).
1. **Text (`kind: "text"`) & Shapes (`kind: "shape"`)**:
   - Coordinates: `x`, `y`, `width`, `height` in centimeters within `33.867 × 19.05 cm`.
   - For an edge-to-edge square at the right of a cover, use `x: 14.817, y: 0, width: 19.05, height: 19.05` with an actual square image. Keep titles and figures editable in the remaining space.
   - Styled runs join literally. Include spacing inside runs, e.g. `[{text:"120"}, {text:" − "}, {text:"30"}]`. Check word boundaries and equation spacing in the render.
   - **Multi-Paragraph Rich Content (`paragraphs`)**: Prefer `paragraphs: [{ text?, runs?: [{ text, bold?, italic?, color?, font_size?, font? }], list_style?: "none" | "bullet" | "numbered", font_size?, color?, bold?, align?, line_spacing?, space_before_pt?, space_after_pt? }]` on insight cards and bullet panels! This keeps a bold non-bulleted card heading cleanly separated from bulleted items (`space_after_pt: 8..10`) and lets inline `runs` accent key numbers (`+27.4%`, `94.2%`).
   - Simple Typography: `text`, `font` (e.g. `"Microsoft YaHei"` for Chinese, `"Segoe UI"` / `"Calibri"` / `"Arial"` for English), `font_size` (8–72pt), `color`, `bold`, optional `italic`, `align`, `valign`, `line_spacing` (e.g. `1.25–1.4`), `list_style` (`"bullet" | "numbered"`), `margin_cm`, `rotation` (`-360..360` degrees), and optional `shadow: true` (soft satin slate elevation shadow).
   - Surface: `geometry` (`rect`, `roundRect` — automatically uses crisp ~`0.32 cm` modern corners via native `adj`, overridable with `corner_radius: 0..50000`, `ellipse`, `triangle`, `diamond`, `rightArrow`), `fill`, `gradient` (`"HEX1-HEX2-ANGLE"`), `line`, `line_width_pt` (e.g. `0.75`), `line_dash` (`solid | dash | dot | dashDot`), `opacity`.
2. **Native Editable Tables (`kind: "table"`)**:
   - `columns` (1–12 headers), `rows` (1–20 rectangular rows), optional `col_widths_cm`, `column_alignments` (`left` / `center` / `right`), `font`, `font_size` (default 13pt), `padding_cm` (default `0.22`), `header_fill`, `header_color`, `body_fill`, `body_color`, `zebra_fill`, `border_color`, `banded_rows` (default `true`), `summary_row` (bold highlighted total row with top accent rule), `cell_styles` (`[{ row, col, color?, fill?, bold? }]` for semantic green/red deltas and hero emphasis), and `merges` (`[{ row, col, col_span?, row_span? }]`, 1-based table row including header).
   - For `cell_styles`, count only entries in `rows`, starting at 1. A table with three data rows uses style rows 1, 2 and 3. For `merges`, the header occupies row 1, so the same data rows are 2, 3 and 4.
   - Preserves literal commas, semicolons, and multi-line text safely per cell.
3. **Native Charts (`kind: "chart"`)**:
   - `chart_type`: `bar | column | line | pie | doughnut | area | scatter | waterfall | combo | radar | stackedColumn | percentStackedColumn | stackedBar | stackedArea`, `title`, `categories`, multi-`series`, optional `colors` (auto-applies cohesive executive palette when omitted!), `legend`, `data_labels` (`none | value | percent | value_percent | category` — auto high-contrast white labels inside stacked/pie/doughnut fills), optional `data_label_position` (bar/column), `data_label_number_format` (e.g. `"0.00"`, `"0.0%"`), `data_label_font_size_pt`, `axis_font_size_pt`, `disp_units`, `axis_num_fmt`, `axis_title`, `category_title`, `axis_min`, `axis_max`, `major_unit` (auto-calculated nice interval when `axis_min` & `axis_max` are set), `reference_line` (`{ value, label?, color?, dash? }`), `trendline` (`linear | exponential | logarithmic | polynomial | power | movingAvg`), `smooth` (`boolean`), and `markers` (`boolean`). Automatically includes subtle gridlines and rounded outer corners.
   - For a projected deck, start with `data_label_font_size_pt: 18` and `axis_font_size_pt: 16`. Check the smallest values, long category names and the topmost label at presentation size. Give the plot more space or shorten redundant labels if they collide. Keep the units and all material data.
   - Give each chart one coherent unit and scale; never encode source footnotes as chart categories.
4. **Native Connectors (`kind: "connector"`)**:
   - `shape`: `"straight" | "elbow" | "curve"`, `x`, `y`, `width`, `height`, `color`, `line_width_pt`, optional `line_dash` (`solid | dash | dot | dashDot`), `head_end` / `tail_end` (`none | triangle | arrow | stealth | diamond | oval`), optional inline `text` label. Ideal for clean flowcharts, pipelines, and architecture diagrams.
5. **Slide Backgrounds**:
   - Solid `background: "#FFFFFF"` or linear gradient `background_gradient: "0F172A-1E3A8A-135"` (`HEX1-HEX2-ANGLE`) for executive cover and section-divider slides.
6. **Pictures (`kind: "picture"`)**:
   - Canonical project attachment `source_url` (`/attachment/...`), meaningful `alt`, optional `crop` and `rotation` (`-360..360`); preserve original aspect ratio.
7. **Speaker Notes (`notes`)**:
   - Plain text up to 50,000 characters per slide, stored as real PowerPoint speaker notes and surfaced in the delivery Speaker notes view.

## Text Height Budgeting & Visual QA

- `font_size` is in points (`72pt = 2.54 cm`). Account for actual line pitch (~1.32× font size for Microsoft YaHei) plus frame insets (`0.254 cm` horizontal, `0.127 cm` vertical per side).
- Reference guides: one `32pt` line needs ~`1.9 cm`; one `21pt` line ~`1.4 cm`; two `21pt` lines ~`2.4 cm`.
- Call `work_artifact_inspect`, then `work_artifact_validate`, and visually inspect EVERY rendered 1280×720 PNG slide. If any label clips, overlaps, wraps awkwardly, or leaves a dead void, revise the layout and re-validate before calling `work_artifact_deliver`.

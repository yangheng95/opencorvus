# Qualified office.presentation@1 profile

Read `references/design-craft.md` first for 16:9 slide design archetypes, palette discipline, and typography scales.

Create a new 16:9 PPTX presentation (`33.867 cm × 19.05 cm`) from typed `text`, `shape`, `table`, `picture`, and `chart` elements plus native `notes` (speaker notes). Editing or round-tripping an existing PPTX/POTX is outside this profile.

## Story & Visual Composition

- Give each slide ONE crisp audience-facing takeaway and an action-oriented title (24–28pt bold).
- Follow a clear narrative arc: Cover → Executive KPI Summary → Evidence & Charts → Structured Comparison/Table → Decision & Next Steps.
- Vary slide layouts deliberately — never repeat plain bullet walls across consecutive slides.
- Keep consistent safe margins (`1.5 cm` left/right, `1.2 cm` top, `1.0 cm` bottom), type scale, cohesive palette, and 30–40% breathing room.
- Use native `kind: "table"` for structured comparisons, metrics tables, and schedules instead of manually positioning dozens of rectangle shapes.
- Use `list_style: "bullet"` or `"numbered"` on text/shape blocks for clean native PowerPoint bullet formatting instead of typing manual bullet glyphs and spacing hacks.

## Typed Element Capabilities

1. **Text (`kind: "text"`) & Shapes (`kind: "shape"`)**:
   - Coordinates: `x`, `y`, `width`, `height` in centimeters within `33.867 × 19.05 cm`.
   - Typography: `text`, `font` (e.g. `"Microsoft YaHei"` for Chinese, `"Segoe UI"` / `"Calibri"` / `"Arial"` for English), `font_size` (8–72pt), `color`, `bold`, optional `italic`, `align`, `valign`, `line_spacing` (e.g. `1.25–1.4`), `list_style` (`"bullet" | "numbered"`), `margin_cm`, and optional `shadow: true` for subtle card depth.
   - Surface: `geometry` (`rect`, `roundRect`, `ellipse`, `triangle`, `diamond`, `rightArrow`), `fill`, `line`, `opacity`.
2. **Native Editable Tables (`kind: "table"`)**:
   - `columns` (1–12 headers), `rows` (1–20 rectangular rows), optional `col_widths_cm`, `column_alignments` (`left` / `center` / `right`), `font`, `font_size` (default 13pt), `header_fill`, `header_color`, `body_fill`, `body_color`, `zebra_fill`, `border_color`, `banded_rows` (default `true`), `summary_row` (bold highlighted total row with top accent rule).
   - Preserves literal commas, semicolons, and multi-line text safely per cell.
3. **Native Charts (`kind: "chart"`)**:
   - `chart_type`: `bar | column | line | pie | doughnut | area`, `title`, `categories`, multi-`series`, `colors`, `legend`, `data_labels`, optional `data_label_position` (bar/column), `data_label_number_format` (e.g. `"0.00"`, `"0.0%"`), `data_label_font_size_pt`, `axis_font_size_pt`.
   - Give each chart one coherent unit and scale; never encode source footnotes as chart categories.
4. **Pictures (`kind: "picture"`)**:
   - Canonical project attachment `source_url` (`/attachment/...`), meaningful `alt`, optional `crop`; preserve original aspect ratio.
5. **Speaker Notes (`notes`)**:
   - Plain text up to 50,000 characters per slide, stored as real PowerPoint speaker notes and surfaced in the delivery Speaker notes view.

## Text Height Budgeting & Visual QA

- `font_size` is in points (`72pt = 2.54 cm`). Account for actual line pitch (~1.32× font size for Microsoft YaHei) plus frame insets (`0.254 cm` horizontal, `0.127 cm` vertical per side).
- Reference guides: one `32pt` line needs ~`1.9 cm`; one `21pt` line ~`1.4 cm`; two `21pt` lines ~`2.4 cm`.
- Call `work_artifact_inspect`, then `work_artifact_validate`, and visually inspect EVERY rendered 1280×720 PNG slide. If any label clips, overlaps, wraps awkwardly, or leaves a dead void, revise the layout and re-validate before calling `work_artifact_deliver`.

# Qualified office.document@1 profile

Read `references/design-craft.md` first for executive document design standards.

For a source DOCX, use `work_artifact_inspect` and check `content.data.charts` alongside `elements`, `paragraphs` and `tables`. A chart may occupy a paragraph with empty text. Check each chart's `path`, `format.title`, `format.chartType`, `format.categories` and the `format.name` and `format.values` of its `children`. A child with `format.refLine` equal to `"true"` represents a reference line. Keep it separate from the measured series.

Create a new editable DOCX from `filename`, `locale`, optional document-level styling (`theme`, `header`, `footer`), and 1–160 ordered native blocks in `paragraphs` (counting each list item as one block).

## Document-Level Styling & Running Chrome

- `theme`: `"executive"` (default render theme), `"editorial"`, `"slate"`, `"emerald"`, `"warm"`, or `"minimal"`. Applies cohesive title/heading colors, subtle H1 accent underline, callout tints, modern horizontal-only table borders, contrasting table headers, zebra rows, and comfortable `1.32` line spacing.
- `header`: `{ text, align?: "left" | "center" | "right" }` — subtle muted 9pt running header.
- `footer`: `{ text?, align?: "left" | "center" | "right", page_numbers?: boolean }` — running footer with native Word page-number field when `page_numbers: true`.
- `orientation`: `"portrait"` (default A4) or `"landscape"` (wide A4 `29.7 cm × 21 cm`, ideal for 8–12 column financial/comparison tables; allows chart/picture `width_cm` up to `24 cm`).
- `first_page_different`: `true` suppresses the running header and footer on Page 1 (native `<w:titlePg/>`) so executive title/KPI covers breathe cleanly while Page 2+ carry running chrome.

## Rich Block Types (`paragraphs`)

1. **Title & Subtitle**:
   - `{ kind: "title", text, page_break_before? }` — 22pt bold themed document title (`Title` style).
   - `{ kind: "subtitle", text, page_break_before? }` — 11.5pt muted subtitle/metadata band with subtle bottom rule (`Subtitle` style).
2. **Hierarchical Headings (`H1` / `H2` / `H3`)**:
   - `{ kind: "heading", text, level?: 1 | 2 | 3, page_break_before? }` — defaults to `level: 1`.
   - `level: 1` (`Heading1`, 15.5pt bold + subtle bottom accent hairline); `level: 2` (`Heading2`, 13pt bold accent); `level: 3` (`Heading3`, 11.5pt bold dark ink). Headings always keep lines together and stay with following content.
3. **Body Paragraphs & Inline Rich Runs**:
   - `{ kind: "paragraph", text, align?, first_line_indent_pt?, footnote?, page_break_before?, runs? }` (attach native Word footnotes via `footnote` on paragraphs or headings).
   - Use `runs: [{ text, bold?, italic?, color?, code? }, ...]` to emphasize key metrics, lead-in labels, or inline identifiers within a paragraph while keeping plain `text` equal to the concatenated run text (or omit `text` when `runs` is supplied? Supply `text` or `runs` — when `runs` is provided, `text` is optional and concatenated automatically!).
   - Modern executive layout uses clean `0pt` indent (`BodyModern` style); set `first_line_indent_pt: 22` only when traditional Chinese 2-character paragraph indentation is specifically requested.
4. **Executive Callout Box**:
   - `{ kind: "callout", title?, text, tone?: "accent" | "info" | "warn" | "success", page_break_before? }` — shaded highlight box with thick left accent border bar; when `title` is supplied it renders as a bold accented lead-in heading run above the body text.
5. **Pull Quote**:
   - `{ kind: "quote", text, attribution?, page_break_before? }` — indented quote with left accent bar and optional attribution line (automatically upright in CJK locales to prevent jagged synthetic oblique italics, italic in Latin locales).
6. **KPI Summary Strip**:
   - `{ kind: "kpi_strip", items: [{ label, value, note?, tone?: "positive" | "negative" | "neutral" | "accent" }, ...] }` (2–4 items) — renders a crisp native multi-column executive metric banner (`17pt` bold themed values + `9pt` labels + semantic colored delta notes).
7. **Section Divider, Explicit Page Break & Native TOC**:
   - `{ kind: "divider" }` — clean hairline horizontal separator between major report sections.
   - `{ kind: "page_break" }` — explicit native Word page break (`<w:br w:type="page"/>`) cleanly separating cover pages, executive summaries, or appendices.
   - `{ kind: "toc", title?, levels?: "1-2" | "1-3" | "1-4", hyperlinks?: boolean, page_numbers?: boolean }` — inserts a native Word auto-updating Table of Contents field (`TOC \o "1-3" \h \u`); Word populates/refreshes page numbers automatically on open.
8. **Native Lists**:
   - `{ kind: "list", list_type: "numbered" | "bullet", items: [...] }`. Each numbered group starts cleanly at 1. Supply literal item text without manual bullets or numbers.
9. **Styled Native Tables**:
   - `{ kind: "table", columns, rows, column_widths_twips?, column_alignments?, summary_row?, zebra?, caption?, cell_styles?: [{ row, col, color?, fill?, bold? }], merges?: [{ row, col, col_span }] }` (`row` is 1-based including header; all cells vertically centered).
   - Up to 12 columns and 100 data rows per table, up to 1,500 total cells across the document. Each cell holds up to 2,000 characters.
   - First row repeats as header across pages and rows never split awkwardly (`cantSplit: true`).
   - Set `column_alignments` (`left` text, `right` numbers, `center` short codes), `summary_row: true` for bold highlighted totals row, `cell_styles` (1-based data row/col) for semantic positive/negative/risk highlights, and `column_widths_twips` (1–31680 native twips, 1440/inch) so headers never split mid-word.
   - A4 side margins are 2.25 cm. Budget 9354 twips in portrait or 14286 in landscape. Oversized explicit grids shrink proportionally. Review the actual header and number widths after fitting.
10. **Native Editable Word Charts**:
    - `{ kind: "chart", chart_type: "column" | "bar" | "line" | "area" | "pie" | "doughnut" | "stackedColumn" | "percentStackedColumn" | "stackedBar" | "stackedArea", title, categories, series: [{ name, values }], colors?, legend?, data_labels?: boolean | "value" | "percent" | "value_percent", axis_title?, category_title?, axis_min?, axis_max?, major_unit?, disp_units?, axis_num_fmt?, reference_line?: { value, label?, color?, dash? }, trendline?: "linear" | "exponential" | "logarithmic" | "polynomial" | "power" | "movingAvg", smooth?, markers?, width_cm?, height_cm?, caption?, page_break_before? }` — embeds a real editable OOXML chart inheriting the document theme palette with automatic high-contrast white labels on stacked/pie/doughnut fills, nice auto tick intervals when `axis_min`/`axis_max` are set, and crisp outside-end labels on bar/column charts.
    - For a printed chart, start with `data_label_font_size_pt: 12` and `axis_font_size_pt: 11`. With data labels enabled, use `data_label_number_format` for the displayed precision (for example `"#,##0.00"`). Inspect the page at reading size. Keep a short equation together on its own line when the result would wrap alone.
11. **Embedded Pictures**:
    - `{ kind: "picture", source_url: "/attachment/...", alt, caption?, width_cm?, height_cm? }` — embeds verified canonical project image attachments (`PNG`/`JPEG`/`WEBP`/`GIF`) centered with optional muted caption.

## Pagination, Fidelity & Verification

- Line endings within an entry become soft line breaks; tabs and literal backslashes remain original text.
- Use `page_break_before: true` at major section starts after existing content (never on the very first block).
- Do not pass raw Markdown markup (`**bold**`, `| col |`), raw XML, shell text, or remote URLs.
- Inspect with `work_artifact_inspect`, validate with `work_artifact_validate`, and visually review EVERY returned PNG page and the derived PDF before calling `work_artifact_deliver`.
- The editable DOCX is the primary deliverable; the derived PDF uses OfficeCLI HTML + Paged.js and local browser fonts and is a review preview, not a claim of Microsoft Word pixel fidelity.

# Qualified office.document@1 profile

Read `references/design-craft.md` first for executive document design standards.

Create a new editable DOCX from `filename`, `locale`, optional document-level styling (`theme`, `header`, `footer`), and 1–160 ordered native blocks in `paragraphs` (counting each list item as one block).

## Document-Level Styling & Running Chrome

- `theme`: `"executive"` (default render theme), `"editorial"`, `"slate"`, `"emerald"`, `"warm"`, or `"minimal"`. Applies cohesive title/heading colors, subtle H1 accent underline, callout tints, modern horizontal-only table borders, contrasting table headers, zebra rows, and comfortable `1.32` line spacing.
- `header`: `{ text, align?: "left" | "center" | "right" }` — subtle muted 9pt running header.
- `footer`: `{ text?, align?: "left" | "center" | "right", page_numbers?: boolean }` — running footer with native Word page-number field when `page_numbers: true`.

## Rich Block Types (`paragraphs`)

1. **Title & Subtitle**:
   - `{ kind: "title", text, page_break_before? }` — 22pt bold themed document title (`Title` style).
   - `{ kind: "subtitle", text, page_break_before? }` — 11.5pt muted subtitle/metadata band with subtle bottom rule (`Subtitle` style).
2. **Hierarchical Headings (`H1` / `H2` / `H3`)**:
   - `{ kind: "heading", text, level?: 1 | 2 | 3, page_break_before? }` — defaults to `level: 1`.
   - `level: 1` (`Heading1`, 15.5pt bold + subtle bottom accent hairline); `level: 2` (`Heading2`, 13pt bold accent); `level: 3` (`Heading3`, 11.5pt bold dark ink). Headings always keep lines together and stay with following content.
3. **Body Paragraphs & Inline Rich Runs**:
   - `{ kind: "paragraph", text, align?, first_line_indent_pt?, page_break_before?, runs? }`.
   - Use `runs: [{ text, bold?, italic?, color?, code? }, ...]` to emphasize key metrics, lead-in labels, or inline identifiers within a paragraph while keeping plain `text` equal to the concatenated run text (or omit `text` when `runs` is supplied? Supply `text` or `runs` — when `runs` is provided, `text` is optional and concatenated automatically!).
   - Modern executive layout uses clean `0pt` indent (`BodyModern` style); set `first_line_indent_pt: 22` only when traditional Chinese 2-character paragraph indentation is specifically requested.
4. **Executive Callout Box**:
   - `{ kind: "callout", title?, text, tone?: "accent" | "info" | "warn" | "success", page_break_before? }` — shaded highlight box with thick left accent border bar for executive summaries, key conclusions, and risk alerts.
5. **Pull Quote**:
   - `{ kind: "quote", text, attribution?, page_break_before? }` — italic indented quote with left accent bar and optional attribution line.
6. **KPI Summary Strip**:
   - `{ kind: "kpi_strip", items: [{ label, value, note? }, ...] }` (2–4 items) — renders a crisp native multi-column executive metric banner (large bold themed values + concise labels + optional delta/note).
7. **Section Divider**:
   - `{ kind: "divider" }` — clean hairline horizontal separator between major report sections.
8. **Native Lists**:
   - `{ kind: "list", list_type: "numbered" | "bullet", items: [...] }`. Each numbered group starts cleanly at 1. Supply literal item text without manual bullets or numbers.
9. **Styled Native Tables**:
   - `{ kind: "table", columns, rows, column_widths_twips?, column_alignments?, summary_row?, zebra?, caption? }`.
   - Up to 12 columns and 100 data rows per table, up to 1,500 total cells across the document. Each cell holds up to 2,000 characters.
   - First row repeats as header across pages and rows never split awkwardly (`cantSplit: true`).
   - Set `column_alignments` (`left` text, `right` numbers, `center` short codes), `summary_row: true` for bold highlighted totals row, and `column_widths_twips` (1–31680 native twips, 1440/inch) so headers never split mid-word. Size columns for the actual header words as well as their values. Use concise, clear headings or redistribute the existing column widths.
10. **Embedded Pictures**:
    - `{ kind: "picture", source_url: "/attachment/...", alt, caption?, width_cm?, height_cm? }` — embeds verified canonical project image attachments (`PNG`/`JPEG`/`WEBP`/`GIF`) centered with optional muted caption.

## Pagination, Fidelity & Verification

- Line endings within an entry become soft line breaks; tabs and literal backslashes remain original text.
- Use `page_break_before: true` at major section starts after existing content (never on the very first block).
- Do not pass raw Markdown markup (`**bold**`, `| col |`), raw XML, shell text, or remote URLs.
- Inspect with `work_artifact_inspect`, validate with `work_artifact_validate`, and visually review EVERY returned PNG page and the derived PDF before calling `work_artifact_deliver`.
- The editable DOCX is the primary deliverable; the derived PDF uses OfficeCLI HTML + Paged.js and local browser fonts and is a review preview, not a claim of Microsoft Word pixel fidelity.

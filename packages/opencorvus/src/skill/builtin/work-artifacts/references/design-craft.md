# Office Document, Spreadsheet & Presentation Craft Guide

Never produce bare, monochrome, unstyled "data dumps". Treat every DOCX, XLSX, and PPTX as an executive-ready publication that could go straight to leadership or clients.

Write titles, headers, speaker notes, and source lines for the intended reader.
Preserve business identifiers and required citations. Keep working labels, test
run numbers, and local storage paths out of the publication unless requested.

## 1. Word Document (`.docx`) Editorial & Executive Craft

- **Select a Cohesive Theme**: Match `theme` to the document genre:
  - `executive` (navy `#0F2744` + cobalt `#2563EB`): business reviews, board memos, product specs, operational plans.
  - `editorial` (charcoal `#1C1917` + burnt sienna `#9A3412`): market research, industry reports, essays, whitepapers.
  - `emerald` (deep forest `#065F46`): ESG, sustainability, healthcare, growth & finance briefs.
  - `slate` (neutral slate `#334155`): technical architecture specs, legal/compliance audits, SOPs.
  - `warm` (terracotta `#7C2D12`): brand proposals, hospitality, consumer/design briefs.
  - `minimal`: plain formal correspondence or when explicitly requested.
- **Lead With Scannable Executive Hierarchy**:
  1. Running `header` (document title/classification, right-aligned) and `footer` (`page_numbers: true` + confidentiality/date).
  2. Crisp `title` + `subtitle` (date, author/scope, key framing).
  3. Top `kpi_strip` (3–4 grounded headline metrics) or `callout` (`tone: "accent"`, executive takeaway box) right on Page 1 so decision-makers grasp the conclusion in 5 seconds.
  4. Clear `heading` levels (`level: 1` for major sections with subtle accent rule, `level: 2` for subsections, `level: 3` for topic blocks) and `divider` between major report parts.
  5. Use inline `runs` to bold lead-in terms and highlight key figures inside analytical paragraphs instead of emitting walls of monotonous plain text.
- **Polish Every Table**:
  - Set `column_alignments` (`left` for text/IDs, `right` for numbers/amounts/percentages, `center` for short status codes).
  - Set `column_widths_twips` so headers never break mid-word and long description columns get proportionally wider space.
  - Enable `summary_row: true` whenever the final row is a Total/Subtotal/Average, and keep `zebra: true` for readability.
- **Embed Visual Evidence**: When project charts, diagrams, or screenshots exist as canonical attachments, include them via `kind: "picture"` with clear `caption` and `alt`.

## 2. Excel Workbook (`.xlsx`) Financial & Business Modeling Craft

- **Always Use Live Native Formulas — Never Hardcode Derived Values**:
  - Match each calculation to its scope. Put a summary-only ratio with the totals.
    When comparing rows, show each row's ratio beside its inputs. Calculate an
    overall share from the summed numerator and denominator and label both.
  - Use `{ expr: "..." }` for row-level math, variances, margins, YoY/MoM growth, weighted averages, ratios, and lookups (e.g., `"C2-B2"`, `"IFERROR((C2-B2)/B2,0)"`, `"B2*C2"`, `"SUM(D2:D12)"`, `"SUMIFS('明细'!D2:D50,'明细'!B2:B50,A2)"`).
  - Use `{ formula: { ... } }` or `{ expr: "..." }` consistently and verify zero `#DIV/0!`, `#VALUE!`, `#REF!`, `#NAME?` errors.
- **Apply Institutional Visual Standards**:
  - Choose workbook `theme` (`financial` for P&L/DCF/budgets, `executive` for KPI/ops models, `emerald` / `slate` / `warm` for domain reports).
  - Enable `financial_color_coding: true` on financial models (Wall Street standard: **blue** hardcoded inputs, **dark ink** same-sheet formulas, **green** cross-sheet links).
  - Enable `freeze_header: true` and `auto_filter: true` on detail/ledger tabs so reviewers can scroll and slice immediately.
  - Mark total/subtotal rows in `summary_rows` (1-based data row indices) for bold typography, subtle tint shading, and accounting top-thin / bottom-double borders.
  - Format every numeric column explicitly via `column_number_formats` (`$#,##0`, `¥#,##0.00`, `#,##0`, `0.0%`, `#,##0.00;[Red]-#,##0.00;0.00`, `yyyy-mm-dd`) — NEVER leave money or percentages as raw unformatted floats!
  - Set `column_alignments` (text left, numbers right) and generous `column_widths` so formatted numbers never overflow (`###`).
  - Add `conditional_formats` (`databar` on magnitude columns or `cellis` red/green highlights on variances) and paired multi-series/comparison native `charts` placed clear of data cells!

## 3. PowerPoint (`.pptx`) Visual Storytelling Craft

- **Canvas Discipline (16:9 = `33.867 × 19.05 cm`)**:
  - Outer safe margin: `1.5 cm` left/right (`content width = 30.867 cm`), `1.2 cm` top, `1.0 cm` bottom.
  - Commit to ONE deck palette: soft light canvas (`#F8FAFC` or `#FFFFFF`) or deep slate cover (`#0F2744`), primary accent (`#2563EB`), neutral card fill (`#FFFFFF` with hairline `#E2E8F0` border), dark body ink (`#1E293B`), muted caption ink (`#64748B`).
  - Maintain clear typographic scale: Cover Title `36–40pt`, Slide Action Title `24–28pt`, Subtitle/Takeaway `13–15pt`, Body/Bullets `14–16pt`, Card KPI Number `28–36pt`, Footnote/Source `10–11pt`.
- **Use 5 Varied Slide Archetypes (Never Repeat Plain Bullet Walls)**:
  1. **Executive Cover**: Dark accent or clean editorial light slide, bold title (`x=2, y=5.5, w=24`), concise subtitle, metadata footer bar, subtle vertical accent rule (`w=0.25`).
  2. **KPI Scorecard (3-Up or 4-Up)**: Action title at top (`y=1.2..2.6`), 3–4 equal `roundRect` cards (`y=3.8, h=5.2`) with big bold metric + muted label + delta, followed by a concise synthesis takeaway band (`y=10.2..16.8`).
  3. **Insight + Native Chart Split**: Left narrative column (`x=1.5, w=11.5`) with structured `list_style: "bullet"` key findings; right native `chart` (`x=14.0, w=18.3, h=12.5`) with data labels & cohesive series colors.
  4. **Native Comparison Table Slide**: Action title + native `kind: "table"` (`x=1.5, y=3.6, w=30.8, h=11.8`, `banded_rows: true`, `summary_row: true`) — NEVER hand-build fake grids from 20 tiny rectangles!
  5. **Decision & Next Steps**: Two-column split (`Recommendations` vs `Risks & Owners / Timeline`) with distinct subtle header bars and concrete milestones.
- **Breathing Room**: Keep 30–40% whitespace per slide, max 3–5 concise bullets per text block, and move dense supporting details into native `notes` (speaker notes).

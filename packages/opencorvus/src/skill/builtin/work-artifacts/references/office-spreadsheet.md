# Qualified office.spreadsheet@1 profile

Read `references/design-craft.md` first for institutional financial modeling and spreadsheet design standards.

Create a new editable XLSX from `filename`, `locale`, optional workbook `theme`, and 1–16 ordered `sheets`. Each sheet has a unique Excel `name`, 1–26 column headings (`A..Z`), and 1–200 data rows.

## Workbook Theme & Sheet Polish

- Workbook `theme`: `"executive"` (default), `"financial"`, `"slate"`, `"emerald"`, or `"warm"`. Applies contrasting dark themed headers, crisp borders, zebra tinting, and harmonious chart palettes.
- Optional per-sheet presentation & layout controls:
  - `title` & `subtitle`: adds merged executive banner rows at the top of the sheet (`row 1` 14pt bold title + optional `row 2` muted unit/scope line) and shifts the data table header cleanly to `headerRow = 1 + (title ? 1 : 0) + (subtitle ? 1 : 0)` (adjust formula row references, `conditional_formats`, and `chart.end_row` accordingly!).
  - `show_gridlines`: set `false` for clean executive presentation sheets without raw grid chrome.
  - `print_landscape` & `fit_to_page`: configures native landscape print orientation, repeat header row (`printTitleRows`), and `1×1` fit-to-page scaling.
  - `freeze_header`: `true` freezes directly below `headerRow` so headers stay visible while scrolling; add `freeze_columns: 1..6` to also freeze leading label column(s) on wide financial models.
  - `auto_filter`: `true` enables native Excel auto-filter across the data grid (right-aligned numeric headers automatically align left so the dropdown arrow never collides with header text).
  - `summary_rows`: 1-based data row indices (e.g. `[4]` for the 4th entry in `rows`) styled bold with themed summary shading and accounting top-thin / bottom-double borders.
  - `section_rows`: 1-based data row indices styled as bold tinted sub-section divider rows (top/bottom thin rules) to structure multi-section financial models cleanly inside one sheet.
  - `cell_styles`: `[{ row, col, color?, fill?, bold? }]` (1-based data row & col) for targeted semantic highlights on individual metrics or variances.
  - `validations`: `[{ range: "B4:B10", options: ["Base", "Bull", "Bear"], allow_blank?: true }]` — native Excel dropdown lists.
  - `zebra`: boolean toggling subtle alternating row shading (enabled by default when themed).
  - `column_alignments`: array of `"left" | "center" | "right"` matching `columns.length` (when omitted, numbers and formulas right-align and text left-aligns automatically).
  - `wrap_text`: `true` enables cell text wrapping for multi-line notes.
  - `tab_color`: `#RRGGBB` custom worksheet tab color.
  - `financial_color_coding`: `true` applies Wall Street modeling color conventions — institutional blue (`#1D4ED8`) for hardcoded numeric inputs, dark charcoal for same-sheet formulas, green for cross-sheet formulas.
  - Every sheet automatically receives comfortable row heights (26pt header, 22pt data, 24pt summary) and vertical centering.

## Cell Types & Live Native Formulas

Arrange a summary beside or above its ledger when that makes comparisons easier. A structured aggregate may reference later rows on the same sheet when all value and condition inputs are literal cells or blanks. Short rows leave trailing cells blank, `null` preserves an interior gap, and `[]` reserves a blank row. Include these rows when counting Excel addresses.

Every row cell is one of:
- Literal `string`, finite `number`, `boolean`, or `null` (blank). Literal strings preserve leading zeros, leading apostrophes, and text starting with `=`.
- **Safe Native Expression Formula**: `{ expr: string, number_format?: OfficeNumberFormat }`
  - Accepts pure Excel calculation formulas (with or without leading `=`), e.g.:
    - Row math & variances: `"C2-B2"`, `"B2*C2"`, `"IFERROR((C2-B2)/B2,0)"`
    - Totals & multi-criteria rollups: `"SUM(D2:D15)"`, `"SUMIFS('明细'!D2:D50,'明细'!B2:B50,A2)"`, `"AVERAGE(C2:C15)"`
    - Financial & lookup models: `"NPV(0.1,B2:F2)"`, `"IRR(B2:F2)"`, `"PMT(0.05/12,360,-500000)"`, `"IF(E2>=0.15,\"达标\",\"待改进\")"`, `"INDEX('价格表'!B2:B20,MATCH(A2,'价格表'!A2:A20,0))"`
  - Formulas can reference other formula cells (multi-step models, margins on totals, percentages of totals) and other declared sheets (`'Sheet Name'!A2:A20`).
  - Use ordinary function names in formulas. In a new workbook, avoid the exact sequence `_xlfn.` in worksheet or range names referenced by formulas because the native evaluator strips it from references. Literal text remains valid.
  - Strictly validates against a safe pure-calculation allowlist — rejects external workbook links (`[book.xlsx]`), URLs, `WEBSERVICE`, `HYPERLINK`, `INDIRECT`, `EVALUATE`, and syntax errors.
  - OfficeCLI evaluates every formula natively and verifies `evaluated === true` and non-error results (guard divisions with `IFERROR(..., 0)` when denominators may be zero!).
- **Structured Native Aggregate**: `{ formula: { function: "SUM" | "COUNT" | "COUNTA" | "AVERAGE" | "MIN" | "MAX", source_sheet?, column, start_row, end_row, where? }, number_format? }` — continues to work identically for strict literal-source single/two-condition rollups (`where: { column, equals | compare+value, and? }`).

## Professional Number Formats (`column_number_formats` & cell `number_format`)

18 qualified Excel display formats (preserving full underlying numeric precision):
- Plain numeric: `"0"`, `"0.00"`, `"0.00;[Red]-0.00;0.00"`
- Thousands separator: `"#,##0"`, `"#,##0.00"`, `"#,##0.00;[Red]-#,##0.00;0.00"`
- Percentages: `"0.0%"`, `"0.00%"`, `"0.0%;[Red]-0.0%;0.0%"`
- USD currency: `"$#,##0"`, `"$#,##0.00"`, `"$#,##0;[Red]-$#,##0;\"-\""`, `"$#,##0.00;[Red]-$#,##0.00;\"-\""`
- CNY currency: `"¥#,##0"`, `"¥#,##0.00"`, `"¥#,##0;[Red]-¥#,##0;\"-\""`, `"¥#,##0.00;[Red]-¥#,##0.00;\"-\""`
- Dates: `"yyyy-mm-dd"`
- Or `null` for `General`.

## Conditional Formatting (`conditional_formats`)

Up to 8 rules per sheet:
- Data bar: `{ kind: "databar", range: "C2:C15", color?: "#BFDBFE" }` (automatically softened to pastel high-contrast fill so dark/blue financial text remains legible on top!)
- Color scale: `{ kind: "colorscale", range: "E2:E15", min_color?: "#FEE2E2", mid_color?: "#FEF9C3", max_color?: "#DCFCE7" }`
- Value rule: `{ kind: "cellis", range: "D2:D15", operator: "greaterThan" | "lessThan" | "greaterThanOrEqual" | "lessThanOrEqual" | "equal" | "notEqual" | "between", value: "0", value2?, fill?: "#FEE2E2", color?: "#B91C1C" }`
- Icon set: `{ kind: "iconset", range: "E4:E15", iconset: "3arrows" | "3trafficLights1" | "3flags" | "3symbols" | "4arrows" | "5rating", reverse?: boolean, show_value?: boolean }`

## In-Cell Sparklines (`sparklines`)

Up to 20 native Excel sparklines per sheet (`x14` extension list):
- `{ type?: "line" | "column" | "winloss", data_range: "B4:E4", location: "G4", color?: "#2563EB", negative_color?: "#DC2626", markers?: boolean, high_point?: boolean, low_point?: boolean }` — adds crisp inline micro-charts beside summary rows or KPI trends.

## Native Multi-Series Charts (`charts`)

Up to 8 native editable charts per sheet:

Use `data_label_font_size_pt` and `axis_font_size_pt` for legible native chart text. With data labels enabled, use `data_label_number_format` to match the displayed precision of the source cells. Check the smallest values, negative labels, and axis spacing on the actual sheet preview.
- `chart_type`: `"column" | "bar" | "line" | "area" | "pie" | "doughnut" | "scatter" | "waterfall" | "combo" | "radar" | "stackedColumn" | "percentStackedColumn" | "stackedBar" | "stackedArea"`
- Single series (`value_column`) OR multi-series (`value_columns: [2, 3, 4]` for contiguous columns comparing Budget vs Actual, YoY periods, etc.!).
- `category_column`, optional `start_row` (1-based Excel row for multi-section sheets where chart data begins below a `section_rows` divider; defaults to `headerRow + 1`), `end_row` (inclusive Excel row), `anchor` (forward cell rectangle placed clear of data cells!), optional `legend` (`"none" | "top" | "bottom" | "left" | "right"`), `data_labels` (`boolean | "value" | "percent" | "value_percent"` — auto white labels inside stacked/pie/doughnut fills and outside-end slate labels on bar/column), `colors` (`#RRGGBB[]`, automatically inherits workbook `theme.chartColors` when omitted!), `disp_units` (`"thousands" | "tenThousands" | "millions" | "billions"`), `axis_num_fmt` (e.g. `"#,##0"`), `axis_title`, `category_title`, `axis_min`, `axis_max`, `major_unit` (auto-calculated nice interval when `axis_min` & `axis_max` are set), `reference_line` (`{ value, label?, color?, dash? }`), `trendline` (`"linear" | "exponential" | "logarithmic" | "polynomial" | "power" | "movingAvg"`), `smooth` (`boolean`), and `markers` (`boolean`).
- For `scatter`, `category_column` must be finite numeric X cells and uses two value axes with markers only.

## Layout Widths, Date Systems & Verification

- Supply explicit `column_widths` (1–80 Excel characters or `null` for autofit) wide enough for formatted currency/percentage amounts so previews show zero `###` truncation.
- Existing workbooks may report `dateSystem: "1904"` during `work_artifact_inspect`; newly authored workbooks always use `"1900"`.
- When inspecting an existing workbook, read classic cell notes in `content.data.sheets[].comments`. Each note has an address, author and text. Its cell may be blank or absent from the sheet's cell list.
- Inspection preserves native text. For a numeric formula, check `type: "Number"` and `evaluated: true`. Use `computedValue` for arithmetic and check the stored `cachedValue` separately when present. For example, `=251/7610` may return both as `"0.03298291721419185"` while `value` is `"3.30%"`. Display rounding loses precision.
- For numeric literals, convert `value` only when it is a nonblank, finite numeric string. Keep zero, blanks and text IDs such as `"0012"` distinct. Use actual numbers when authoring a workbook.
- For a formula such as `MINIFS`, use `content.data.sheets[].cells[].formula` to review the calculation. The native evaluator returns plain function names. To verify a storage prefix, read `inspection.storedFunctionCounts["_xlfn.MINIFS"]` from the same inspection. Counts cover supported prefixed calls in saved worksheet formulas across the workbook. A shared or spilled formula counts where its expression is stored.
- Inspect, validate, and visually inspect EVERY worksheet PNG and derived PDF preview before calling `work_artifact_deliver`.

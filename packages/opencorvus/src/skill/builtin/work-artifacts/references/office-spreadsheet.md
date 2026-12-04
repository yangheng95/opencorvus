# Qualified office.spreadsheet@1 profile

Create a new editable XLSX from `filename`, `locale`, and 1–8 ordered `sheets`.
Each sheet has a unique Excel `name`, 1–12 column headings, and 1–40 data rows.
Every row must have exactly one value per column: string, finite number,
boolean, null for a blank cell, or the bounded native aggregate object below.
Strings remain strings, including leading zeros and text starting with `=`.
Leading apostrophes belong to the supplied original text, including repeated
apostrophes and formula-looking identifiers such as `'=SUM(A1:A2)`. Supply the
original characters directly; the author preserves them as literal cell text.
Keep supplied line breaks, tabs and repeated spaces in their original text cell.
Review the indentation and tab separation as well as complete text and wrapping
in the derived previews; do not replace whitespace with escape sequences.
Macros, external links, templates and editing existing workbooks are outside
this profile.

For an existing XLSX, inspect returns `content.data.dateSystem` as `"1900"` or
`"1904"`, alongside original cell values, types and number formats. Interpret
numeric date cells using that workbook's date system: the same calendar date
has a serial 1,462 greater in the 1900 system than in the 1904 system. Preserve
the actual calendar date when creating a new report; a raw serial alone is not
a calendar date. The current native preview/validation supports the 1900 system.
A 1904 source remains inspectable, but preview validation returns the explicit
`unsupported_preview_date_system` error because its native renderer shifts dates.
This is a preview limitation, not corrupt source data: inspected original cells
and their date system remain usable when creating a new report.
New workbooks created by this profile use the 1900 system.

Each sheet can optionally declare up to four native editable `charts` with
`chart_type: "column"`, `"line"` or `"scatter"`. Supply a plain-text `title`, distinct
one-based `category_column` and `value_column`, `end_row`, and a cell rectangle
`anchor` such as `"D2:L18"`. The anchor must run forward within A1:L41.
Column/line categories come from nonempty literal text cells in rows 2 through `end_row`;
values come from numeric or native aggregate cells in those same rows, including
negative values and zero. The value column heading supplies the series name.
The chart contains actual references to these cells; do not provide another set
of chart values, category labels or series names. For example:
`{chart_type:"column",title:"类型净额",category_column:1,value_column:3,end_row:4,anchor:"E2:L18"}`.

Use `chart_type: "line"` to connect the existing numeric values in source-row
order. The text categories are equally spaced; this is a category axis, not a
continuous time axis. For chronological events, order the source rows by their
actual timestamps, accounting for supplied time-zone offsets, and retain the
original timestamps separately. Explain that equal category spacing does not
represent elapsed time or establish continuous change between events.

Use `chart_type: "scatter"` for two numeric value axes and markers only.
`category_column` supplies finite literal numeric X cells; `value_column` supplies
numeric or native aggregate Y cells. Numeric X differences determine horizontal
spacing, including zero, negative and fractional coordinates. For example,
X `0, 0.5, 7, 17.5` keeps those unequal intervals. For events, derive numeric hours
from the earliest actual UTC instant after accounting for original timezone
offsets; retain each original timestamp, UTC instant, identifier and conversion
explanation in source cells. Do not pass timestamps as numeric-looking text or
use text categories for elapsed-time spacing. Markers show recorded points;
the gaps do not establish continuous behavior, rates or causal relationships.
The same bounded source-cell ranges and anchor apply; no separate XY dataset
or chart renderer is accepted.

Declare all source cells and native summary formulas in the same complete plan.
Place the chart beside or below populated cells, retaining enough space for its
title, axes and legend; the anchor uses native worksheet cells, not pixels.
Inspect returns each sheet's `cells` and complete native `charts`, including
paths, anchor, language, actual series values and cell references. Review the
complete fresh sheet image/PDF, including negative values, zero categories and
the actual column, line or scatter chart.
The final editable workbook and derived preview come from the same source.
This profile does not claim Microsoft Excel application pixel fidelity.

An aggregate cell can set `number_format` alongside `formula`: `"0"` displays
integers, `"0.00"` displays two decimals, and `"0.00;[Red]-0.00;0.00"` displays
two decimals with red negative values and a minus sign, and zero as `0.00`.
This overrides that cell's column
format; omit it to inherit the column format. For a summary containing counts
and amounts in the same result column, use `"0"` on count cells and `"0.00"`
on amounts. Formatting changes display only, preserving the native formula and
computed precision. For example:
`{formula:{function:"COUNTA",column:1,start_row:2,end_row:4},number_format:"0"}`.

For an arithmetic mean, use the same native aggregate object with
`function: "AVERAGE"`. It includes numeric zero and negative values and skips
true blank amounts. Without conditions it writes `AVERAGE(range)`; with one or
two bounded text or numeric conditions it divides the native conditional sum by
the native conditional numeric count. The source must contain only literal
numbers or blanks, and at least one matching numeric amount must exist.
An empty numeric selection has no defined mean: the native error is returned,
not converted to zero. Use an explicit blank and explanation for such a group
when the real source has no numeric amount. Formatting affects display only;
the native formula and cached value retain the computed precision.

For recalculable extrema, use the same aggregate object with `function: "MIN"`
or `function: "MAX"`. Numeric zero and negative amounts participate; true blanks
are skipped. Without conditions the native formula is MIN(range) or MAX(range).
One or two text or numeric conditions use the same selection predicates and numeric
mask inside native FILTER, then MIN or MAX. Conditional extrema require a
FILTER-capable Excel client (Excel 2021+ or Microsoft 365) for recalculation.
The native writer stores the required future-function prefix and array metadata.
An empty numeric selection returns native zero, which does not mean a zero-valued
record exists; use COUNT/COUNTA to make that distinction when needed. This differs
from an empty AVERAGE, whose mean is undefined and returns its native error.

For a recalculable total or numeric count, use an explicit cell object such as
`{formula: {function: "SUM", column: 3, start_row: 2, end_row: 7}}` or the
same object with `function: "COUNT"`. This writes native `SUM(C2:C7)` or
`COUNT(C2:C7)`, not a text formula or a fixed result. The column is one-based
and must belong to the selected source sheet. Excel row 1 is the heading; the inclusive range
must start at row 2 or later and stay within its data rows. With the current sheet,
it must end strictly above the formula cell. Every
cell in the numeric source column must be a literal number or null. An all-blank range returns
zero; COUNT includes numeric zero. Numeric references to text, booleans, other formulas,
external workbooks or arbitrary formula strings are outside this
profile. Do not put `=SUM(...)` in a string cell to request a calculation.

For a recalculable record count, use the same object with `function: "COUNTA"`
over the identifier column. COUNTA counts non-empty literal text, numbers and
booleans (including zero and false); null represents a real blank and is skipped.
A string containing spaces is non-empty. Empty text `""` and formula sources are
outside this COUNTA profile: the native writer stores an empty string as a blank
cell, so that input returns an explicit range error. Use null for an actual blank.
For example, a record with a non-empty identifier and a null amount contributes to
COUNTA(identifier), but not COUNT(amount). Distinguish record totals from numeric
amount counts. The same row bounds and optional text or numeric conditions apply.

For a separate summary worksheet, add optional `source_sheet` inside the same
formula object, for example `{formula: {function: "SUM", source_sheet: "明细 北仓",
column: 4, start_row: 2, end_row: 9}}`. The name must exactly match a worksheet
declared in this plan, including case. Omit it to select the current sheet.
The adapter writes native `SUM('明细 北仓'!D2:D9)` and quotes the real sheet name,
including internal apostrophes. Every aggregate source and condition column uses this
one source sheet and row range. A summary formula can start at row 2 and refer
to a source sheet anywhere in the plan, including a later sheet. An explicit
reference to the current sheet still requires the range to be above its cell.
Sources remain literal cells; this does not support formula chains or external
links. Keep the original detail rows on their own sheet and reference them
directly when a separate recalculable summary is requested.

For a category subtotal, add `where: {column: 2, equals: "退款"}` inside the
same formula object. The condition column is one-based and uses the same row
range; its cells must be literal text or null. Equality ignores case and
preserves literal spaces, quotes, `*`, `?`, `~` and leading `=` or `>` characters.
For a second condition on the same row, add `and` inside `where`, such as
`where: {column: 2, equals: "退款", and: {column: 3, equals: "已处理"}}`.
Both conditions must match; each text condition column has the same text/null and range
constraints. There are at most two conditions, and the second condition has no nested `and`.
For example, `{formula: {function: "SUM", column: 3, start_row: 2, end_row: 7,
where: {column: 2, equals: "退款"}}}` sums only amounts whose type equals 退款.
Use COUNT with the same condition to count matching numeric amounts: zero
counts and a blank amount does not. No matching numeric cells returns zero.
The adapter writes one bounded native SUMPRODUCT argument: the product of
N-coerced equality predicates and N(value), N(ISNUMBER(value)) or
N(NOT(ISBLANK(value))) for SUM, COUNT or COUNTA. A conditional one-cell range
uses its cell reference; larger sources retain the full range. This preserves
singleton values, blank positions and original text through the same expression.
Inspection exposes that actual formula. Arbitrary formula strings,
wildcard criteria and nested condition expressions are outside
this profile; wildcard characters in `equals` are literal text.

For a numeric threshold, use `where: {column: 4, compare: ">", value: 0}`.
The six supported comparisons are `>`, `>=`, `=`, `<>`, `<` and `<=`; `value`
is a finite number, not text. The condition column must contain only literal
numbers or null. Every numeric predicate includes native ISNUMBER, so a true
blank never matches, including `compare: "=", value: 0`. Numeric strings,
booleans and formula sources are outside that condition contract.

Combine either kind of condition with one further text or numeric condition in
`and`. For example, `where: {column: 3, equals: "已结算", and: {column: 4,
compare: ">", value: 0}}` selects settled positive amounts; `where: {column: 4,
compare: ">=", value: 5, and: {column: 4, compare: "<", value: 15}}` selects
the numeric interval from 5 inclusive to 15 exclusive. Both predicates use the
same complete source rows, so changing an amount or status changes selection.
COUNTA can count identifiers in those rows independently of COUNT(amount).
The same shared native compiler writes numeric conditions as
`N(ISNUMBER(reference))*N(reference comparison threshold)`, combined with the
existing aggregate conversions. It does not preselect rows or precompute results
in the host. The other aggregate, blank, source-sheet, client and receipt
requirements above continue to apply.

For numeric display precision, supply optional `column_number_formats` with
exactly one entry per column: `"0"` for integers, `"0.00"` for two decimal
places, `"0.00;[Red]-0.00;0.00"` for two decimals with red negative values and a
minus sign, or `null` for General. The format applies to numbers and aggregate results;
headings, text, booleans and blank cells retain their types. For example,
`columns: ["编号", "金额", "记录数"]` can use
`column_number_formats: [null, "0.00", "0"]` and
`rows: [["001", 15.2, 3], ["002", -6, 2], ["003", 0, 1]]`.
The amounts remain numbers while displaying `15.20`, `-6.00` and `0.00`.
Use `[null, "0.00;[Red]-0.00;0.00", "0"]` for the same values with a red
`-6.00`, ordinary positive `15.20` and zero `0.00`. The native workbook format
and its derived preview use the same source; review negative, zero and positive
values in the actual preview.
Do not turn amounts into strings to preserve trailing zeros. This profile does
not accept arbitrary number-format codes, dates or currency assumptions.

For layout control, optional `column_widths` has exactly one entry per column:
a native Excel character width from 1 to 80, or null for native automatic width.
For example, `[null, 12, null]` keeps automatic widths except for the second
column. Explicit widths preserve all values, types, formulas and number formats.
Native autofit can underestimate formatted amounts; if validation reports
numeric overflow, set a suitable explicit width in the full plan and reauthor,
then validate and inspect the new render. Do not change amounts or headings to
force a wider column. The author verifies explicit widths by native readback.

Keep totals numeric and label their units. Calculate requested totals from the
actual source data before authoring. Inspect and validate the exact canonical
source. Inspection returns each sheet's original rows and native `cells` with
`address`, raw `value`, `type` and `numberFormat`; formula cells also expose their
native `formula`, `computedValue`, `evaluated` and, when available, `cachedValue`.
Raw numeric values do not include display padding. Check the expected formula,
native computed total/count, types and formats separately, then review
every worksheet PNG for complete rows, headings, numeric
values, totals and readable widths. Reauthor the full plan when needed.

Deliver the source URL, exact completed validation receipt and localized title.
XLSX is the primary deliverable; the derived PDF is a review preview. Do not
claim Microsoft Excel pixel fidelity or acceptance in an untested spreadsheet
client. The native engine evaluates the qualified aggregate expressions; cached
values can be absent after an edit and are not a replacement for computed values.

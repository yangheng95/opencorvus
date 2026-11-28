# Qualified office.spreadsheet@1 profile

Create a new editable XLSX from `filename`, `locale`, and 1–8 ordered `sheets`.
Each sheet has a unique Excel `name`, 1–12 column headings, and 1–40 data rows.
Every row must have exactly one value per column: string, finite number,
boolean, or null for a blank cell. Strings remain strings, including leading
zeros and text starting with `=`. Formulas, charts, macros, external links,
templates and editing existing workbooks are outside this profile.

For numeric display precision, supply optional `column_number_formats` with
exactly one entry per column: `"0"` for integers, `"0.00"` for two decimal
places, or `null` for General. The format applies only to numeric data cells;
headings, text, booleans and blank cells retain their types. For example,
`columns: ["编号", "金额", "记录数"]` can use
`column_number_formats: [null, "0.00", "0"]` and
`rows: [["001", 15.2, 3], ["002", -6, 2], ["003", 0, 1]]`.
The amounts remain numbers while displaying `15.20`, `-6.00` and `0.00`.
Do not turn amounts into strings to preserve trailing zeros. This profile does
not accept arbitrary number-format codes, dates or currency assumptions.

Keep totals numeric and label their units. Calculate requested totals from the
actual source data before authoring. Inspect and validate the exact canonical
source. Inspection returns each sheet's original rows and native `cells` with
`address`, raw `value`, `type` and `numberFormat`; raw numeric values do not
include display padding. Check their types and formats separately, then review
every worksheet PNG for complete rows, headings, numeric
values, totals and readable widths. Reauthor the full plan when needed.

Deliver the source URL, exact completed validation receipt and localized title.
XLSX is the primary deliverable; the derived PDF is a review preview. Do not
claim Microsoft Excel pixel fidelity or formula recalculation support.

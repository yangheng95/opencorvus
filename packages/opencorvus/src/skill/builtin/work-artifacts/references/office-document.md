# Qualified office.document@1 profile

Create a new editable DOCX from `filename`, `locale`, and 1–60 ordered
entries in `paragraphs`. A text entry has `kind` (`title`, `heading`, `paragraph`) and plain
`text`. A native editable table block has `kind: "table"`, nonempty `columns`
for its header, and rectangular `rows` of literal text cells. Entries appear in
their supplied order. Use the user's language and requested filename.
Line endings within one entry become soft line breaks in that same paragraph;
LF, CRLF and CR are accepted. Tabs and literal backslashes stay as authored.
Use separate text blocks for separate paragraphs. The same line-ending, tab
and backslash rules apply within a table cell. Keep leading zeros, negative
signs and decimal precision in the cell text; for amounts use the requested
two-decimal strings, including `0.00`. Do not align cells with padding spaces.
Tables have up to 8 columns and 40 data rows each, with at most 480 cells in
the entire document including headers. Each cell has at most 2000 characters.
The first row repeats as a header and individual rows stay together across
pages. Tables can continue across pages; inspect every fresh page and confirm
all rows, repeated headers and final content remain readable.
`title` and `heading` keep their own lines together and stay with the following
paragraph in both the editable DOCX and the paginated preview. Ordinary body
paragraphs can continue across pages. These semantics are built in; the plan
does not need a separate pagination property.
For a new version based on existing content, read the original and author its
complete ordered blocks as a new file with the requested new filename.
This creates a new source without modifying the original file.
Do not pass Markdown markup, raw commands, XML, paths, or remote resources.
Images, nested/merged tables, templates and editing existing files are outside
this profile. Never substitute a Markdown table or an image for a native table.

Inspect the canonical source, validate it, and review every returned PNG page.
Check wording, numeric totals, coverage, readable typography and pagination.
Repair by reauthoring a complete plan, then repeat inspect and validate.

Deliver the exact source URL and completed validation receipt with a localized
title. The editable DOCX is primary; the derived PDF is a review preview, not a
replacement. The renderer uses OfficeCLI HTML, Paged.js and local browser fonts; do not
claim Microsoft Word pixel fidelity.

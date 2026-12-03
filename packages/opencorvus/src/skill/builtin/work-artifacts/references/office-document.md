# Qualified office.document@1 profile

Create a new editable DOCX from `filename`, `locale`, and 1–60 ordered
actual blocks in `paragraphs`, counting each list item as one block. A text entry has `kind` (`title`, `heading`, `paragraph`) and plain
`text`. A native editable table block has `kind: "table"`, nonempty `columns`
for its header, and rectangular `rows` of literal text cells. Entries appear in
their supplied order. Use the user's language and requested filename.
For a native single-level list, use `{kind: "list", list_type: "numbered" | "bullet",
items: ["First literal item", "Second literal item"]}`. Each group is independent;
every numbered group starts at 1 and Word maintains its numbering when items are
inserted. Use headings or paragraphs between groups as needed. Supply item text
without adding display numbers or bullet symbols. Preserve a genuine numeric
prefix when it is part of the source text. Lists share the same 60 actual-block
budget with paragraphs and tables; nested lists and custom starts are outside
this profile. Native indentation controls the number/bullet and item text.
Line endings within one entry become soft line breaks in that same paragraph;
LF, CRLF and CR are accepted. Tabs and literal backslashes stay as authored.
Use separate text blocks for separate paragraphs. The same line-ending, tab
and backslash rules apply within a table cell. Keep leading zeros, negative
signs and decimal precision in the cell text; for amounts use the requested
two-decimal strings, including `0.00`. Do not align cells with padding spaces.
Tables have up to 8 columns and 40 data rows each, with at most 480 cells in
the entire document including headers. Each cell has at most 2000 characters.
For unequal columns, set `column_widths_twips` with exactly one positive integer
per column, each 1–31680 native twips (1/20 point; 1440 twips per inch).
For example, `[1800, 4904, 1600]` gives the action/evidence column more room than
the item and completion columns. The overall table fits the available page width;
the native grid distributes that width. Omit the field for native equal columns.
Inspect returns actual `columnWidthsTwips`; retain original text while revising a
complete plan and review every rendered page for wrapping and pagination.
Size columns for the actual header words as well as their values.
When translating a document, reassess the complete grid for the target
language; a narrow numeric column also has to fit its translated heading.
Use concise, clear headings or redistribute the existing column widths.
Keep source values, technical identifiers and decimal precision intact.
Review headers and cell text at a readable scale in the rendered pages.
If ordinary header words split into fragments, revise the complete plan
with suitable headings and widths, then inspect and review the new source.
The first row repeats as a header and individual rows stay together across
pages. Tables can continue across pages; inspect every fresh page and confirm
all rows, repeated headers and final content remain readable.
`title` and `heading` keep their own lines together and stay with the following
paragraph in both the editable DOCX and the paginated preview. Ordinary body
paragraphs can continue across pages. These automatic semantics are the default.
For an explicit new page, set `page_break_before: true` on the `title`, `heading`
or `paragraph` that begins the next page. For example, put it on the detail
heading after a cover and on the closing section heading after the detail table.
It is a native paragraph property, not a soft line break or content filler.
Omit it for ordinary flow; explicit `false` keeps that property off. Setting
`true` on the first block creates a leading blank page in the qualified preview,
so put section starts after existing content when a cover is already page one.
Inspect returns actual paragraph paths, original text and native
`pageBreakBefore` values alongside the original elements and tables. Native list
paragraphs also expose `numbering` with actual `numId`, `level`, `format`, `style`
and `start`. `paragraphs.text` is the original authored text; `elements.text`
includes native display numbers or bullets. Check group identity, level 0,
decimal/ordered or bullet/bullet and start 1 without stripping prefixes from
source text. Verify
every physical page after validation; a declared break alone does not prove the
requested page count, readable layout or Microsoft Word client fidelity.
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

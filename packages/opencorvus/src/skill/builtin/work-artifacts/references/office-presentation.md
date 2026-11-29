# Qualified office.presentation@1 profile

Create a new 16:9 PPTX presentation from typed text, shape, picture, and chart
elements. Editing, preserving, or round-tripping an existing PPTX/POTX is not
qualified.

## Story and layout

- Give each slide one audience-facing takeaway and use a point-making title.
- Prefer a clear sequence: context, evidence, implication, decision, next step.
- Keep a consistent margin, type scale, color system, and alignment grid.
- Keep paragraphs readable at presentation distance and use charts only when
  they materially improve comparison or magnitude.
- Give each chart one coherent unit and scale. Use separate plots, a justified
  labelled secondary axis, or an explicit normalized index for heterogeneous
  metrics; never encode source notes as chart data.
- Use supplied image attachments only when they add evidence or meaning; add
  useful alt text and preserve their aspect ratio.

## Source and typed input

- Use only content, claims, and images available through the request, project,
  attachments, connected tools, or cited research.
- Do not invent metrics, quotes, logos, or source claims.
- Supply a safe basename ending in `.pptx` and all ordered slides in one call.
- Each slide may supply `notes` as plain text, up to 50000 characters, stored as
  real PowerPoint speaker notes in the authoring locale. Keep notes separate
  from the visible slide elements. CRLF and CR become LF; blank lines, tabs,
  literal backslashes and XML-safe characters remain source text.
- Inspect and validate return the actual source `notes` array in slide order;
  an empty entry means that page has no note text. Delivery reads notes from
  the final validated PPTX for the existing page-by-page Speaker notes view
  and Markdown export; no separate notes input is supplied to deliver.
- Inspect reads the actual editable file and returns its native presentation,
  slides and elements in `content.data.results`. Element `path`, `text` and
  `format` include the identifiers used by validation, actual geometry and
  typography. Use this source content to locate a finding; do not infer the
  current file from an earlier authoring plan or preview image. If the Tool
  result is stored in a file, read the relevant complete sections there.
- All `x`, `y`, `width`, and `height` values are centimeters, never inches or pixels. The 16:9 slide is exactly 33.867 cm wide by 19.05 cm high.
- Keep every element within those centimeter slide bounds and allocate enough physical height for the requested font size and line count.
- Reference pictures only with canonical attachment URLs.
- Set `data_label_number_format` when displayed chart values need a specific
  precision, for example `0.00` for amounts to two decimal places. This writes
  the native chart label format and keeps the underlying values editable.
  Automatic labels may round or abbreviate values; check the actual labels in
  every fresh rendered slide against the source values and intended precision.
- For bar and column charts with enabled labels, `data_label_position` accepts
  `outsideEnd`, `insideEnd`, `insideBase`, or `center`. It writes the native label
  placement. Inspect negative and zero values near category labels; an inside
  position can separate a negative amount from the category axis. Use readable
  label/bar contrast and enough space. Omit this field for other chart types.
  Label placement does not repair the upstream preview's category clipping.
- Set `data_label_font_size_pt` and `axis_font_size_pt` when chart labels need
  explicit typography. Both accept 8–72 points and write native chart properties;
  they do not change values, number formats, or the chart geometry. Choose sizes
  for the editable presentation and inspect the fresh preview at reading size.
  The fixed upstream chart renderer uses its own SVG font units; previews do not
  establish Microsoft PowerPoint pixel fidelity. Do not inflate source sizes to
  compensate for that renderer's unit conversion.

## Budget text before placing it

- `font_size` is in points: 72pt equals 2.54cm. A glyph's point size is smaller
  than the full line pitch. Plan with the font's actual line height, then leave
  breathing room; do not treat a 32pt font as a 32pt-high line box.
- Text and text-bearing shapes use the native frame insets. With the current
  defaults, subtract 0.254cm from each horizontal side and 0.127cm from each
  vertical side before budgeting content. For rectangular frames, the outer
  height is the full content line height plus 0.254cm. Non-rectangular geometry
  has a smaller inscribed text area; use a rectangle for dense record tables.
- Count explicit newlines and automatic wrapping. A short Chinese category can
  wrap in a narrow column even when adjacent numeric cells stay on one line.
  Give the category enough usable width, and reserve height for the longest
  cell in that row. Align the other cells to the same row rhythm.
- Lay out independent row fields with separate `x`/`width` frames and `align`.
  Padding between fields with spaces consumes real proportional-font width and
  can wrap a short amount or category. Preserve actual whitespace inside source
  field values; use geometry to align columns instead of adding padding to them.
- For orientation, the pinned runtime measured Microsoft YaHei at about 1.32
  times the font size for single spacing. Its real checks required about
  1.75cm for one 32pt line, 1.25cm for one 21pt line, and 2.25cm for two 21pt
  lines, including default vertical insets. Start with additional room, such as
  1.9cm, 1.4cm, and 2.4cm respectively, and budget the whole slide accordingly.
  These examples are planning aids; the actual font, wrapping, shape geometry,
  validation and fresh rendering determine fit.
- When validation reports a shape path and `suggest.height`, locate that shape
  in the authored plan, inspect its text and usable column width, then revise
  the layout. Do not shrink readable type, remove records, or suppress warnings
  to make a dense plan pass. Inspect the complete new render after each revision.

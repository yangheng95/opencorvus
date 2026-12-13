# Work Artifact lifecycle

- Treat the requested editable file as the primary deliverable.
- Use only profiles listed by the mounted typed tool schema. Do not infer
  support from a filename extension, installed viewer, or underlying binary.
- Keep authoring input complete, ordered, bounded, and tied to the intended
  audience, purpose, format, sources, and acceptance criteria.
- Use canonical attachments instead of local filesystem paths or remote URLs.
- Inspect and validate with `{profile, source_url: source.url, source_filename: source.filename}`
  from the same read or author result. Only omit the filename for an unnamed
  source. The validation binds the name used for downloads, even when two
  files have identical bytes. For calculations in an available `run_script`,
  `const {output} = await tools.work_artifact_inspect({profile, source_url: source.url, source_filename: source.filename})`
  gives the inspection as JSON text. Parse it once and return the relevant
  values and discrepancies, including the source rows or slides they came from.
  With `const report = JSON.parse(output), data = report.content.data`:
  - PowerPoint slides are `data.results[0].children`. For slide index `i`,
    inspect its `children` for native objects and `report.notes[i]` for notes.
    For a table, follow its `children` to the rows and each row's `children`
    to the cells. Compare each cell's `text` and `path` against the source.
  - Word table cells are strings in reading order. Read the text directly as
    `data.tables[t].rows[r].cells[c]`. Paragraphs use `data.paragraphs[i].text`.
  - Excel has `data.dateSystem` and `data.sheets`. Match each sheet's `cells`
    by `address`, then read `value` and any `formula`. Use `charts` for series
    and ranges.
- Validate the exact authored attachment. Preserve the returned validation
  receipt with its source, runtime, and render digests.
- Review the actual fresh renders. A successful command, zero issue count,
  schema result, or file existence is not visual acceptance.
- Deliver only with the exact receipt for the final candidate. Never alter a
  receipt or reuse one after reauthoring.
- Final delivery re-renders the source and binds every ordered page image to
  the reviewed receipt. If rendering changes, validate the same source again,
  inspect all fresh images, and deliver with that new receipt.
- Successful `work_artifact_deliver` already publishes the final file's inline
  delivery card. The returned `artifactID` identifies that existing card, with
  its editable original download and format-specific review. DOCX/XLSX cards
  already include the derived PDF preview. Use that card for the file's preview
  and downloads, and explain its controls in the final answer. A separately
  titled extra view requested by the user, or different content, can have its
  own artifact.

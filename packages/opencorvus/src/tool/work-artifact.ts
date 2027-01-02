import { officeOperationSignal } from "@/work-artifact/office-runtime-base"
import stringify from "json-stringify-pretty-compact"
import { prepareInteractiveArtifact } from "@/interactive-artifact/persist"
import { WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE } from "@/prompt/fragments/interactive-artifact-guidance"
import { AuthorWorkArtifactInput as AuthorPresentationInput, DeliverWorkArtifactInput as DeliverPresentationInput, authorWorkArtifactPresentation, inspectWorkArtifactPresentation, validateWorkArtifactPresentation } from "@/work-artifact/presentation"
import { defaultOfficeRuntimeDependencies, type OfficeRuntimeDependencies } from "@/work-artifact/office-runtime-base"
import { Tool } from "./tool"
import {
  prepareAuthorizedOfficeDeliverable,
  prepareAuthorizedWorkArtifactPresentationDeliverable,
} from "@/work-artifact/validation-authority"
import { WorkArtifactProfileRegistry } from "@/work-artifact/profile-registry"
import { OfficeSourceInput } from "@/work-artifact/office-source"
import {
  AuthorOfficeInput,
  DeliverOfficeInput,
  authorOfficeArtifact,
  inspectOfficeArtifact,
  spreadsheetAuthorComparisonInput,
  validateOfficeArtifact,
} from "@/work-artifact/office-document"
import z from "zod"

const AuthorWorkArtifactInput = z.union([AuthorPresentationInput, AuthorOfficeInput])
const DeliverWorkArtifactInput = z.union([DeliverPresentationInput, DeliverOfficeInput])

// Keep small records together and large inspections addressable by physical line with read.
function formatInspection(value: unknown) {
  return stringify(value, { indent: 1, maxLength: 512 })
}

export function createWorkArtifactTools(
  dependencies: OfficeRuntimeDependencies = defaultOfficeRuntimeDependencies,
) {
  const inspect = Tool.define<typeof OfficeSourceInput, Record<string, unknown>>("work_artifact_inspect", {
    description:
      "Inspect one canonical Work Artifact without mutation. Qualified profiles accept PPTX, DOCX or XLSX canonical attachments and return package safety facts plus actual native content. For PPTX, inspection.slideCount counts slides. Slide i (zero-based) is content.data.results[0].children[i]. Its children are native objects with path, type, text and format (geometry and typography). Use shape.text once per shape, since nested paragraphs can repeat it. Table cells are table.children[row].children[col] with text and path. Use paths to locate validation findings. notes[i] is that slide's plain text or an empty string. DOCX has content.data.paragraphs and content.data.tables[].rows[].cells (each cell is a string). DOCX content.data.comments lists the native text and format (id, author, done and anchoredTo when available). The anchor path uses one-based table, row, cell and paragraph indices. XLSX sheets may include comments (address, author, text), even for blank cells. For XLSX use content.data.sheets[].cells, a flat array with address (e.g. E4), type, value, numberFormat and optional formula. The native type identifies the cell. value is native cell text and may be formatted, e.g. 3.30%. For numeric formulas use computedValue for arithmetic and compare cachedValue separately when present. Both are precision-preserving numeric strings (e.g. 0.03298291721419185). Check evaluated, type, nonblank and finiteness. For numeric literals use value only if it is a plain finite numeric string. Preserve zero, blanks and text IDs separately. The evaluator returns plain function names in cells[].formula. For actual XLSX storage prefixes, inspection.storedFunctionCounts counts supported prefixed calls such as _xlfn.MINIFS in saved worksheet formulas across the workbook. For displayed text the same sheet's rows are {row, cells} records keyed by full address: row.cells['E' + row.row] reads column E. Read totals, details and charts from this one inspection. XLSX content.data.dateSystem is 1900 or 1904; interpret numeric date cells using that original workbook date system alongside cell values, types and number formats. XLSX also includes actual native charts with geometry, series values and source-cell references. Raw commands, XML, shell text, filesystem paths, and remote URLs are not accepted.",
    parameters: OfficeSourceInput,
    async execute(args, ctx) {
      if (args.profile !== "office.presentation@1") {
        const inspected = await inspectOfficeArtifact({
          raw: args,
          executionAuthority: Tool.requireExecutionAuthority(ctx),
          abort: ctx.abort,
          extra: ctx.extra,
          dependencies,
        })
        return {
          title: `Inspected ${inspected.source.filename}`,
          metadata: { profile: args.profile, sourceSha: inspected.source.sha, ...inspected.inspection },
          output: formatInspection({
            ...inspected,
            profile: args.profile,
            next: "Validate this exact source.url and source.filename before delivery.",
          }),
        }
      }
      const inspected = await inspectWorkArtifactPresentation({
        raw: args,
        executionAuthority: Tool.requireExecutionAuthority(ctx),
        abort: ctx.abort,
        extra: ctx.extra,
        dependencies,
      })
      return {
        title: `Inspected ${inspected.source.filename ?? "presentation.pptx"}`,
        metadata: {
          profile: args.profile,
          sourceSha: inspected.source.sha,
          slideCount: inspected.inspection.slideCount,
          entryCount: inspected.inspection.entryCount,
          uncompressedBytes: inspected.inspection.uncompressedBytes,
        },
        output: formatInspection({
          profile: args.profile,
          ...inspected,
          next: "For a newly authored presentation, call work_artifact_validate with this exact source.url and source.filename.",
        }),
      }
    },
  })

  const author = Tool.define<typeof AuthorWorkArtifactInput, Record<string, unknown>>("work_artifact_author", {
    description:
      "Author one editable Work Artifact from a bounded profile-discriminated plan. Load `work-artifacts` references (`design-craft.md` + profile reference) before authoring. office.presentation@1 creates 16:9 PPTX slides with optional deck theme/footer (running text + page numbers), solid or linear gradient slide backgrounds (`background_gradient`), text & shape (adaptive smooth roundRect corner_radius, soft satin shadow, hairline line_width_pt, line_dash, rotation, linear gradient, rich multi-paragraph & inline runs in `paragraphs`, native list_style, line_spacing, margin_cm), native connectors (`kind:'connector'` straight|elbow|curve arrows), native editable tables (`kind:'table'` with padding_cm, vertical centering, cell_styles semantic highlights, merges col_span/row_span, header/zebra/summary styling, alignments), pictures (crop & rotation), multi-series charts (bar|column|line|pie|doughnut|area|scatter|waterfall|combo|radar|stackedColumn|percentStackedColumn|stackedBar|stackedArea with executive palette, high-contrast auto data labels incl. value_percent, axis_title/category_title, axis_min/axis_max/major_unit, reference_line, trendline, smooth/markers, disp_units & axis_num_fmt), and speaker notes. office.document@1 creates up to 160 ordered DOCX blocks with optional document theme (executive|editorial|slate|emerald|warm|minimal), portrait or landscape orientation, running header/footer (with page numbers & first_page_different cover support), title, subtitle, H1-H3 headings, paragraphs (inline runs & native footnotes), executive callouts (bold accented title + body run), CJK-clean quotes/captions, dividers, explicit page breaks (`kind:'page_break'`), native Word TOC (`kind:'toc'` with live paged outline & page numbers), KPI strips (with positive/negative/accent tones), embedded pictures, native editable Word charts (`kind:'chart'` incl. stacked charts, high-contrast data_labels, axis_title/category_title, axis_min/axis_max/major_unit, reference_line, trendline, smooth/markers, disp_units & axis_num_fmt), native lists, and styled tables (up to 12 cols x 100 rows, 1500 cells, vertical centering, merges col_span, cell_styles semantic highlights, alignments, zebra, summary_row, captions, twip widths). office.spreadsheet@1 creates up to 16 XLSX sheets (up to 26 cols A..Z x 200 rows) with optional workbook theme, per-sheet title/subtitle merged banners (auto-wrapped row height), comfortable row heights, show_gridlines, print_landscape, fit_to_page, freeze_header, freeze_columns, auto_filter (header-safe alignment), summary_rows, section_rows (multi-section divider headers), cell_styles (per-cell semantic highlights), validations (native dropdown lists), zebra, column_alignments, wrap_text, tab_color, financial_color_coding, contrast-safe conditional_formats (databar|colorscale|cellis|iconset), in-cell sparklines (line|column|winloss), 18 business/financial number formats, literal cells, structured native aggregates ({formula:{...}}), safe native Excel expression formulas ({expr:'...'}), smart CJK/formula column widths or explicit column_widths, and up to 8 theme-colored native single- or multi-series charts (column|bar|line|area|pie|doughnut|scatter|waterfall|combo|radar|stackedColumn|percentStackedColumn|stackedBar|stackedArea, with start_row, high-contrast data_labels, axis_title/category_title, axis_min/axis_max/major_unit, reference_line, trendline, smooth/markers, disp_units & axis_num_fmt). Does not edit existing files or accept raw XML, macros, or remote URLs.",
    parameters: AuthorWorkArtifactInput,
    repeatCallPolicy({ args }) {
      const comparisonInput = spreadsheetAuthorComparisonInput(args)
      if (!comparisonInput) return
      return {
        comparisonInput,
        skipOnSoftWarn: true,
        softWarningMessage: (count) =>
          `Repeated workbook plan (${count} repetitions). No new file was created by this call. ` +
          "An omitted source_sheet means the current worksheet. A prior successful result contains source.url and source.filename for this workbook. " +
          "Reuse that result, or address the reported issue if a prior call failed.",
      }
    },
    async execute(args, ctx) {
      if (args.profile !== "office.presentation@1") {
        const authored = await authorOfficeArtifact({
          raw: args,
          executionAuthority: Tool.requireExecutionAuthority(ctx),
          abort: ctx.abort,
          extra: ctx.extra,
          dependencies,
        })
        return {
          title: `Authored ${authored.reference.filename}`,
          metadata: { profile: args.profile, sourceSha: authored.reference.sha },
          output: JSON.stringify({
            profile: args.profile,
            source: authored.reference,
            next: "Inspect and validate with source_url: source.url and source_filename: source.filename. Review every returned render before delivery.",
          }),
        }
      }
      const authored = await authorWorkArtifactPresentation({
        raw: args,
        executionAuthority: Tool.requireExecutionAuthority(ctx),
        abort: ctx.abort,
        extra: ctx.extra,
        dependencies,
      })
      const runtime = await dependencies.runtimeIdentity()
      return {
        title: `Authored ${authored.reference.filename ?? "presentation.pptx"}`,
        metadata: {
          sourceSha: authored.reference.sha,
          slideCount: authored.slideTitles.length,
          profile: args.profile,
          runtime: runtime.label,
          runtimeLockRevision: runtime.lockRevision,
          runtimePackageSha: runtime.packageSha,
        },
        output: JSON.stringify({
          profile: args.profile,
          source: authored.reference,
          slides: authored.slideTitles.map((title, index) => ({ slide: index + 1, title })),
          next: "Call work_artifact_inspect and then work_artifact_validate with source_url: source.url and source_filename: source.filename before delivery.",
        }),
      }
    },
  })

  const validate = Tool.define<typeof OfficeSourceInput, Record<string, unknown>>("work_artifact_validate", {
    description:
      "Validate one canonical Work Artifact and return a digest-bound receipt. Inspects the Office package, runs OfficeCLI validation and issue inspection, and freshly renders every slide, document page or worksheet to PNG. DOCX/XLSX also return a derived PDF preview. XLSX preview validation supports the 1900 date system; a 1904 source returns unsupported_preview_date_system while inspect retains its original cells and dateSystem. Inspect every render; command success is not visual acceptance.",
    parameters: OfficeSourceInput,
    async execute(args, ctx) {
      if (args.profile !== "office.presentation@1") {
        const validated = await validateOfficeArtifact({
          raw: args,
          executionAuthority: Tool.requireExecutionAuthority(ctx),
          abort: ctx.abort,
          extra: ctx.extra,
          dependencies,
        })
        return {
          title: `Validated ${validated.source.filename}`,
          metadata: {
            profile: args.profile,
            sourceSha: validated.source.sha,
            pageCount: validated.renders.length,
            receiptSha: validated.receipt.reference.sha,
          },
          output: JSON.stringify({
            source: validated.source,
            inspection: validated.inspection,
            validation: validated.validation,
            issues: validated.issues,
            renders: validated.renders,
            preview: validated.preview,
            resource_usage: validated.resourceUsage,
            validation_receipt: validated.receipt.reference,
            validation_receipt_payload: validated.receipt.payload,
            next: "Inspect every render, then deliver this exact source and receipt.",
          }),
          attachments: [validated.receipt.reference, ...validated.renders].map((reference) => ({
            type: "file" as const,
            url: reference.url,
            mime: reference.mime,
            filename: reference.filename,
          })),
        }
      }
      const validated = await validateWorkArtifactPresentation({
        raw: args,
        executionAuthority: Tool.requireExecutionAuthority(ctx),
        abort: ctx.abort,
        extra: ctx.extra,
        dependencies,
      })
      const runtime = await dependencies.runtimeIdentity()
      return {
        title: `Validated ${validated.source.filename ?? "presentation.pptx"}`,
        metadata: {
          sourceSha: validated.source.sha,
          slideCount: validated.inspection.slideCount,
          entryCount: validated.inspection.entryCount,
          uncompressedBytes: validated.inspection.uncompressedBytes,
          profile: args.profile,
          runtime: runtime.label,
          receiptSha: validated.receipt.reference.sha,
        },
        output: JSON.stringify({
          source: validated.source,
          inspection: validated.inspection,
          validation: validated.validation,
          issues: validated.issues,
          notes: validated.notes,
          renders: validated.renders,
          resource_usage: validated.resourceUsage,
          validation_receipt: validated.receipt.reference,
          validation_receipt_payload: validated.receipt.payload,
          next: "Inspect every render. After resolving findings, pass this exact receipt to work_artifact_deliver.",
        }),
        attachments: [
          {
            type: "file" as const,
            url: validated.receipt.reference.url,
            mime: validated.receipt.reference.mime,
            filename: validated.receipt.reference.filename,
          },
          ...validated.renders.map((render) => ({
            type: "file" as const,
            url: render.url,
            mime: render.mime,
            filename: render.filename,
          })),
        ],
      }
    },
  })

  const deliver = Tool.define<typeof DeliverWorkArtifactInput, Record<string, unknown>>("work_artifact_deliver", {
    description: [
      "Consume the exact validation receipt from this Session, revalidate and freshly render the final Work Artifact, then publish the actual editable PPTX/DOCX/XLSX attachment on the current authorized Work or Task message. Every final page image must match the complete ordered reviewed images; if rendering changes, validate and review the fresh images before delivery. PPTX has a presentation review; DOCX/XLSX have a derived PDF preview. The preview does not replace the source file.",
      WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE,
    ].join(" "),
    parameters: DeliverWorkArtifactInput,
    async execute(args, ctx) {
      const limits = WorkArtifactProfileRegistry.require(args.profile).limits
      const deadline = performance.now() + limits.wallClockMs
      const assertActive = () => {
        ctx.abort.throwIfAborted()
        if (performance.now() >= deadline) throw new Error(`Work Artifact operation exceeded ${limits.wallClockMs}ms`)
      }
      assertActive()
      const publication = {
        requestPartID: ctx.extra?.toolPartID, ordinal: 0, signal: officeOperationSignal(ctx.abort, deadline, limits.wallClockMs), sessionID: ctx.sessionID, messageID: ctx.messageID,
      }
      if (args.profile !== "office.presentation@1") {
        const checked = await prepareAuthorizedOfficeDeliverable({
          raw: args,
          sessionID: ctx.sessionID,
          executionAuthority: Tool.requireExecutionAuthority(ctx),
          abort: ctx.abort,
          extra: ctx.extra,
          dependencies,
          deadline,
        })
        assertActive()
        const artifact = await prepareInteractiveArtifact({
          ...publication,
          payload: {
            schemaVersion: "1",
            renderer: "file-preview@1",
            kind: "pdf",
            title: checked.parsed.title,
            source: checked.preview,
          },
        })
        assertActive()
        return {
          title: checked.parsed.title,
          metadata: {
            artifactID: artifact.id,
            renderer: artifact.payload.renderer,
            profile: args.profile,
            sourceSha: checked.source.sha,
            pageCount: checked.renders.length,
            validationReceiptSha: checked.receipt.reference.sha,
          },
          output: JSON.stringify({
            artifactID: artifact.id,
            source: checked.source,
            preview: checked.preview,
            renders: checked.renders,
            final_validation_receipt: checked.receipt.reference,
            final_validation_receipt_payload: checked.receipt.payload,
            next: WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE,
            fidelity:
              "OfficeCLI package validation and local browser-derived review; Microsoft Office pixel fidelity is not claimed.",
          }),
          attachments: [checked.source, checked.preview, checked.receipt.reference, ...checked.renders].map(
            (reference) => ({
              type: "file" as const,
              url: reference.url,
              mime: reference.mime,
              filename: reference.filename,
            }),
          ),
          publications: [artifact],
          display: [{ type: "interactive-artifact" as const, artifactID: artifact.id }],
        }
      }
      const checked = await prepareAuthorizedWorkArtifactPresentationDeliverable({
        raw: args,
        sessionID: ctx.sessionID,
        executionAuthority: Tool.requireExecutionAuthority(ctx),
        abort: ctx.abort,
        extra: ctx.extra,
        dependencies,
        deadline,
      })
      assertActive()
      const runtime = await dependencies.runtimeIdentity()
      assertActive()
      const artifact = await prepareInteractiveArtifact({
        ...publication,
        payload: {
          schemaVersion: "1",
          renderer: "presentation@1",
          title: checked.parsed.title,
          aspectRatio: "16:9",
          slides: checked.parsed.slides.map((slide, index) => ({
            id: `slide-${slide.slide}`,
            title: slide.title,
            markdown: slide.markdown,
            image: checked.renders[index],
            imageAlt: slide.title,
            notes: checked.notes[index],
          })),
        },
      })
      assertActive()
      return {
        title: checked.parsed.title,
        metadata: {
          artifactID: artifact.id,
          renderer: artifact.payload.renderer,
          sourceSha: checked.source.sha,
          slideCount: checked.parsed.slides.length,
          profile: args.profile,
          runtime: runtime.label,
          validationReceiptSha: checked.receipt.reference.sha,
        },
        output: JSON.stringify({
          artifactID: artifact.id,
          source: checked.source,
          renders: checked.renders,
          notes: checked.notes,
          final_validation_receipt: checked.receipt.reference,
          final_validation_receipt_payload: checked.receipt.payload,
          next: WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE,
          fidelity: `${runtime.label} package validation and local browser rendering of its HTML; Microsoft PowerPoint pixel fidelity is not claimed.`,
        }),
        attachments: [
          {
            type: "file" as const,
            url: checked.source.url,
            mime: checked.source.mime,
            filename: checked.source.filename,
          },
          {
            type: "file" as const,
            url: checked.receipt.reference.url,
            mime: checked.receipt.reference.mime,
            filename: checked.receipt.reference.filename,
          },
          ...checked.renders.map((render) => ({
            type: "file" as const,
            url: render.url,
            mime: render.mime,
            filename: render.filename,
          })),
        ],
        publications: [artifact],
        display: [{ type: "interactive-artifact" as const, artifactID: artifact.id }],
      }
    },
  })

  return { inspect, author, validate, deliver }
}

const workArtifactTools = createWorkArtifactTools()

export const WorkArtifactInspectTool = workArtifactTools.inspect
export const WorkArtifactAuthorTool = workArtifactTools.author
export const WorkArtifactValidateTool = workArtifactTools.validate
export const WorkArtifactDeliverTool = workArtifactTools.deliver

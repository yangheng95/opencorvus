import { publishInteractiveArtifact } from "@/interactive-artifact/persist"
import { WORK_ARTIFACT_DELIVERY_PRESENTATION_GUIDANCE } from "@/prompt/fragments/interactive-artifact-guidance"
import {
  AuthorWorkArtifactInput as AuthorPresentationInput,
  DeliverWorkArtifactInput as DeliverPresentationInput,
  InspectWorkArtifactInput as InspectPresentationInput,
  authorWorkArtifactPresentation,
  defaultWorkArtifactPresentationDependencies,
  inspectWorkArtifactPresentation,
  validateWorkArtifactPresentation,
  type WorkArtifactPresentationDependencies,
} from "@/work-artifact/presentation"
import { Tool } from "./tool"
import {
  prepareAuthorizedOfficeDeliverable,
  prepareAuthorizedWorkArtifactPresentationDeliverable,
} from "@/work-artifact/validation-authority"
import { WorkArtifactProfileRegistry } from "@/work-artifact/profile-registry"
import {
  AuthorOfficeInput,
  DeliverOfficeInput,
  InspectOfficeInput,
  authorOfficeArtifact,
  inspectOfficeArtifact,
  validateOfficeArtifact,
} from "@/work-artifact/office-document"
import z from "zod"

const AuthorWorkArtifactInput = z.union([AuthorPresentationInput, AuthorOfficeInput])
const InspectWorkArtifactInput = z.union([InspectPresentationInput, InspectOfficeInput])
const DeliverWorkArtifactInput = z.union([DeliverPresentationInput, DeliverOfficeInput])
const ValidateWorkArtifactInput = InspectWorkArtifactInput

export function createWorkArtifactTools(
  dependencies: WorkArtifactPresentationDependencies = defaultWorkArtifactPresentationDependencies,
) {
  const inspect = Tool.define<typeof InspectWorkArtifactInput, Record<string, unknown>>("work_artifact_inspect", {
    description:
      "Inspect one canonical Work Artifact without mutation. Qualified profiles accept PPTX, DOCX or XLSX canonical attachments and return package safety facts plus actual native content. PPTX content includes the presentation, slides and elements with native paths, text and format (including geometry and typography); use these paths to locate validation findings in the actual source. PPTX notes is a plain-text array in slide order, read from the actual source; a page without notes has an empty string. DOCX includes paragraphs and tables; XLSX content.data.dateSystem is 1900 or 1904; interpret numeric date cells using that original workbook date system alongside cell values, types and number formats. XLSX also includes actual native charts with geometry, series values and source-cell references. Raw commands, XML, shell text, filesystem paths, and remote URLs are not accepted.",
    parameters: InspectWorkArtifactInput,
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
          output: JSON.stringify(
            {
              ...inspected,
              profile: args.profile,
              next: "Validate this exact source URL before delivery.",
            },
            null,
            2,
          ),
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
        output: JSON.stringify(
          {
            profile: args.profile,
            ...inspected,
            next: "For a newly authored presentation, call work_artifact_validate on this exact source URL.",
          },
          null,
          2,
        ),
      }
    },
  })

  const author = Tool.define<typeof AuthorWorkArtifactInput, Record<string, unknown>>("work_artifact_author", {
    description:
      "Author one Work Artifact from a bounded profile-discriminated plan: office.presentation@1 creates PPTX slides with optional plain-text notes (up to 50000 characters per slide, CR/CRLF normalized to LF and stored in the source), native charts, optional data_label_number_format for label precision (for example 0.00 for amounts), and data_label_font_size_pt/axis_font_size_pt for native label typography; office.document@1 creates ordered DOCX blocks of titles, headings, body paragraphs, native single-level list groups and editable tables with repeating headers and literal text cells. A list block has kind:list, list_type:numbered|bullet and nonempty literal items. Each numbered group starts at 1 and uses native numbering; supply original item text without adding display numbers or bullets. Each list item counts as one of the existing 60 actual document blocks. Inspect paragraphs contain authored text and native numbering (numId, level, format, style, start); elements contain native display labels. Preserve genuine numeric prefixes in source text. A document table can set column_widths_twips with one positive integer per column (1–31680 native twips, 1440 per inch); the table fits the available page width and this grid distributes width between columns. Omit for native equal columns. Inspect returns actual columnWidthsTwips; review every rendered page. Titles/headings stay with following content; body text and tables can span pages. Optional page_break_before on title/heading/paragraph starts that block on a new physical page; use it before sections after existing content for explicit pagination. office.spreadsheet@1 creates XLSX literal cells and optional per-sheet charts (up to 4 native column, line or scatter charts). Each chart declares chart_type:column|line|scatter, title, category_column/value_column (distinct one-based columns in this sheet), end_row and anchor (a forward cell rectangle within A1:L41, such as D2:L18). For column/line, categories use nonempty literal text cells. For scatter, category_column supplies finite literal numeric X cells and value_column supplies numeric or native aggregate Y cells; it uses two value axes and markers only. Actual numeric differences determine horizontal spacing; points do not imply continuous change. For elapsed-time plots, derive numeric hours from the supplied timezone-aware timestamps, retain original timestamps and UTC values, and explain the conversion. Values/Y use numeric or native aggregate cells from row 2 through end_row; the value column heading supplies the series name. Line charts connect text categories in source-row order on an equally spaced category axis, not a continuous time axis. For chronological events, order source rows by actual timestamps accounting for supplied time-zone offsets, retain original timestamps separately, and explain that equal category spacing does not represent elapsed time or establish continuous change. Source-cell references bind the editable chart; do not pass separate chart values or names. Place charts clear of populated cells and review complete actual previews. XLSX also supports explicit native aggregate cells {formula:{function:SUM|COUNT|COUNTA|AVERAGE|MIN|MAX,column:one-based,start_row:Excel-row,end_row:Excel-row}} with SUM/COUNT/AVERAGE/MIN/MAX over literal numbers or blanks; COUNTA counts non-empty literal text, numbers and booleans, excluding null blanks. Empty text and formula sources are outside the COUNTA profile. Use COUNTA on record identifiers for record totals and COUNT on amounts for numeric amount counts; an empty amount can still belong to a record. Optional formula.source_sheet must exactly match a declared worksheet name (including case); omit it for the current sheet. Cross-sheet aggregates can appear at the top of a summary sheet and reference a declared sheet anywhere in the plan. Same-sheet ranges must end strictly above the formula cell. Numeric and condition columns and row bounds belong to the selected source sheet; sources must be literal cells. Optional formula.where accepts either {column:one-based,equals:literal-text} for case-insensitive literal text equality, or {column:one-based,compare:>|>=|=|<>|<|<=,value:finite-number} for numeric comparisons. Text condition columns contain only literal text/blanks; numeric condition columns contain only literal numbers/blanks. A numeric condition excludes blanks even for =0. Either variant can add and with one further condition of either variant on the same row range; there are at most two conditions and both must match. For example, type and processing status can be checked together; spaces, quotes and wildcard characters remain literal, and COUNT includes matching numeric zero but excludes blank amounts. Conditional aggregates use one native SUMPRODUCT product of N-coerced text equality or numeric comparison predicates and numeric conversions, preserving values for single-cell and multi-cell sources and distinguishing numeric counts from non-empty counts. AVERAGE includes zero and negative amounts and skips blanks: it uses native AVERAGE for an unconditional range, or divides the same native conditional SUM by conditional COUNT. At least one matching numeric value is required; an undefined mean returns the native error instead of zero. For source groups with no numeric amounts, explicitly plan a blank and explain it. Display formatting does not replace the computed precision. MIN/MAX include numeric zero and negatives and skip blanks. Without conditions they use native MIN/MAX over the full source range; with text or numeric conditions they use native FILTER plus MIN/MAX. Conditional extrema require Excel 2021+/Microsoft 365 for client recalculation; the native writer saves the required array metadata. An empty numeric selection returns native zero, which is distinct from a matching zero-valued record; use COUNT/COUNTA to explain that distinction when needed. Optional per-sheet column_number_formats has one entry per column: null for General, 0 for integers, 0.00 for two decimals, or 0.00;[Red]-0.00;0.00 for two decimals with red negative values, a minus sign, and zero as 0.00; formats apply to numbers and aggregate results, preserving text, booleans and blanks. An aggregate cell can set optional number_format alongside formula: 0 for integers, 0.00 for two decimals, or 0.00;[Red]-0.00;0.00 for two decimals with red negative values, a minus sign, and zero as 0.00, overriding its column format. Omit it to inherit the column format. This allows integer counts and two-decimal amounts in one result column while preserving formula precision. Optional column_widths also has one entry per column: native Excel character width 1–80 or null for native autofit. Explicit widths preserve content and let a full revised plan address formatted numeric overflow. A complete block plan read from an existing document can create a new version under a new filename. Does not edit existing files or accept raw commands, arbitrary formula strings, XML, shell text, filesystem paths, or remote URLs. The editable file is the primary deliverable.",
    parameters: AuthorWorkArtifactInput,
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
            next: "Inspect and validate this exact source URL. Review every returned render before delivery.",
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
          next: "Call work_artifact_inspect and then work_artifact_validate on source.url before delivery.",
        }),
      }
    },
  })

  const validate = Tool.define<typeof ValidateWorkArtifactInput, Record<string, unknown>>("work_artifact_validate", {
    description:
      "Validate one canonical Work Artifact and return a digest-bound receipt. Inspects the Office package, runs OfficeCLI validation and issue inspection, and freshly renders every slide, document page or worksheet to PNG. DOCX/XLSX also return a derived PDF preview. XLSX preview validation supports the 1900 date system; a 1904 source returns unsupported_preview_date_system while inspect retains its original cells and dateSystem. Inspect every render; command success is not visual acceptance.",
    parameters: ValidateWorkArtifactInput,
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
        const artifact = await publishInteractiveArtifact({
          sessionID: ctx.sessionID,
          messageID: ctx.messageID,
          payload: {
            schemaVersion: "1",
            renderer: "file-preview@1",
            kind: "pdf",
            title: checked.parsed.title,
            source: checked.preview,
          },
        })
        if (ctx.abort.aborted || performance.now() > deadline)
          throw new Error(`Work Artifact operation exceeded ${limits.wallClockMs}ms`)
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
      if (ctx.abort.aborted || performance.now() > deadline) {
        throw new Error(`Work Artifact operation exceeded ${limits.wallClockMs}ms`)
      }
      const runtime = await dependencies.runtimeIdentity()
      if (ctx.abort.aborted || performance.now() > deadline) {
        throw new Error(`Work Artifact operation exceeded ${limits.wallClockMs}ms`)
      }
      const artifact = await publishInteractiveArtifact({
        sessionID: ctx.sessionID,
        messageID: ctx.messageID,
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
      if (ctx.abort.aborted || performance.now() > deadline) {
        throw new Error(`Work Artifact operation exceeded ${limits.wallClockMs}ms`)
      }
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

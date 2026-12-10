import { AttachmentStore } from "@/storage/attachment-store"
import type { SessionExecutionAuthority } from "@/engine/task-session-lineage"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { workArtifactFilename } from "./filename"
import { officeXmlText } from "./office-xml-text"
import { reviewedWorkArtifactRenders } from "./reviewed-renders"
import {
  OFFICE_DOCUMENT_PLAN_LIMITS,
  OFFICE_SPREADSHEET_PLAN_LIMITS,
  WorkArtifactProfileRegistry,
} from "./profile-registry"
import {
  defaultWorkArtifactPresentationDependencies,
  inspectOfficePackage,
  parseWorkArtifactRuntimeJson,
  assertCompleteWorkArtifactBatch,
  assertZeroWorkArtifactRuntimeIssueCount,
  assertWorkArtifactRuntimeIssues,
  projectID,
  readBoundedFile,
  requireOperationBudget,
  RuntimeReceiptIdentity,
  withOfficeWorkspace,
  WORK_ARTIFACT_VALIDATION_RECEIPT_MIME,
  WorkArtifactRuntimeError,
  type WorkArtifactPresentationDependencies,
} from "./presentation"
import { renderOfficeHtml } from "./office-html-render"

const Profile = z.enum(["office.document@1", "office.spreadsheet@1"])
const CanonicalUrl = z.string().regex(/^\/attachment\/[^/\\?#]+\/[^/\\?#]+$/)
const Digest = z.string().regex(/^[a-f0-9]{64}$/)
const Text = officeXmlText().max(8_000)
const OfficeNumberFormat = z.enum(["0", "0.00", "0.00;[Red]-0.00;0.00"])
const Locale = z
  .string()
  .regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/)
  .default("en-US")
const DocumentParagraph = z
  .object({
    kind: z.enum(["title", "heading", "paragraph"]),
    text: Text.min(1),
    page_break_before: z
      .boolean()
      .optional()
      .describe(
        "Start this text block on a new physical page using the native paragraph property. Use at section starts after existing content; true on the first block creates a leading blank page in the qualified preview.",
      ),
  })
  .strict()
const DocumentCellText = Text.max(OFFICE_DOCUMENT_PLAN_LIMITS.cellCharacters)
const DocumentList = z
  .object({
    kind: z.literal("list"),
    list_type: z.enum(["numbered", "bullet"]),
    items: z.array(Text.min(1)).min(1).max(OFFICE_DOCUMENT_PLAN_LIMITS.blocks),
  })
  .strict()
const DocumentTable = z
  .object({
    kind: z.literal("table"),
    columns: z.array(DocumentCellText.min(1)).min(1).max(OFFICE_DOCUMENT_PLAN_LIMITS.tableColumns),
    column_widths_twips: z
      .array(z.number().int().min(1).max(OFFICE_DOCUMENT_PLAN_LIMITS.maxColumnWidthTwips))
      .min(1)
      .max(OFFICE_DOCUMENT_PLAN_LIMITS.tableColumns)
      .optional()
      .describe(
        "One positive integer per column in native twips (1/20 point, 1440 per inch), up to 31680 each. The table fits the available page width; its grid distributes that width between columns. Omit for native equal columns. Inspect columnWidthsTwips and review the rendered pages before delivery.",
      ),
    rows: z
      .array(z.array(DocumentCellText).min(1).max(OFFICE_DOCUMENT_PLAN_LIMITS.tableColumns))
      .min(1)
      .max(OFFICE_DOCUMENT_PLAN_LIMITS.tableRows),
  })
  .strict()
  .superRefine((table, ctx) => {
    if (table.column_widths_twips && table.column_widths_twips.length !== table.columns.length)
      ctx.addIssue({
        code: "custom",
        path: ["column_widths_twips"],
        message: "each table column must have one width in twips",
      })
    table.rows.forEach((row, index) => {
      if (row.length !== table.columns.length)
        ctx.addIssue({ code: "custom", path: ["rows", index], message: "each table row must match the column count" })
    })
  })
export const AuthorOfficeDocumentInput = z
  .object({
    profile: z.literal("office.document@1"),
    filename: workArtifactFilename("docx"),
    locale: Locale,
    paragraphs: z
      .array(z.discriminatedUnion("kind", [DocumentParagraph, DocumentTable, DocumentList]))
      .min(1)
      .max(OFFICE_DOCUMENT_PLAN_LIMITS.blocks)
      .describe(
        "Ordered titles, headings, body paragraphs, native single-level list groups and editable tables. Each list item counts as one of the 60 actual blocks; each numbered group starts at 1. Table columns are its repeating header row; rows are literal text cells, including supplied decimal precision and leading zeros.",
      ),
  })
  .strict()
  .superRefine((plan, ctx) => {
    const blocks = plan.paragraphs.reduce((count, block) => count + (block.kind === "list" ? block.items.length : 1), 0)
    if (blocks > OFFICE_DOCUMENT_PLAN_LIMITS.blocks)
      ctx.addIssue({
        code: "custom",
        path: ["paragraphs"],
        message: `document exceeds ${OFFICE_DOCUMENT_PLAN_LIMITS.blocks} native blocks including list items`,
      })
    const cells = plan.paragraphs.reduce(
      (count, block) => count + (block.kind === "table" ? (block.rows.length + 1) * block.columns.length : 0),
      0,
    )
    if (cells > OFFICE_DOCUMENT_PLAN_LIMITS.totalTableCells)
      ctx.addIssue({
        code: "custom",
        path: ["paragraphs"],
        message: `document tables exceed ${OFFICE_DOCUMENT_PLAN_LIMITS.totalTableCells} cells including headers`,
      })
  })

type DocumentNativeBlock =
  | (z.output<typeof DocumentParagraph> & {
      list?: { group: number; type: z.output<typeof DocumentList>["list_type"]; first: boolean }
    })
  | z.output<typeof DocumentTable>

function documentNativeBlocks(plan: z.output<typeof AuthorOfficeDocumentInput>): DocumentNativeBlock[] {
  return plan.paragraphs.flatMap<DocumentNativeBlock>((block, group) =>
    block.kind === "list"
      ? block.items.map((text, index) => ({
          kind: "paragraph",
          text,
          list: { group, type: block.list_type, first: index === 0 },
        }))
      : [block],
  )
}
const TextEqualityCondition = z
  .object({
    column: z
      .number()
      .int()
      .min(1)
      .max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns)
      .describe("One-based column containing literal text or blanks, over the same start_row/end_row range."),
    equals: Text.min(1)
      .max(120)
      .describe("Literal text equality, ignoring case. Spaces, quotes, *, ? and ~ remain literal characters."),
  })
  .strict()
const NumericComparisonCondition = z
  .object({
    column: z
      .number()
      .int()
      .min(1)
      .max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns)
      .describe("One-based column containing literal numbers or blanks, over the same start_row/end_row range."),
    compare: z
      .enum([">", ">=", "=", "<>", "<", "<="])
      .describe("Native numeric comparison; a blank never matches, including =0."),
    value: z.number().finite().describe("Finite numeric threshold. Text, booleans and formula expressions are not numbers."),
  })
  .strict()
const AggregateCondition = z.union([TextEqualityCondition, NumericComparisonCondition])
const AdditionalCondition = AggregateCondition.optional().describe(
  "A second literal text equality or numeric comparison; both conditions must match the same row.",
)
const AggregateWhere = z.union([
  TextEqualityCondition.extend({ and: AdditionalCondition }),
  NumericComparisonCondition.extend({ and: AdditionalCondition }),
])
const AggregateCell = z
  .object({
    formula: z
      .object({
        function: z.enum(["SUM", "COUNT", "COUNTA", "AVERAGE", "MIN", "MAX"]),
        source_sheet: officeXmlText()
          .min(1)
          .max(31)
          .optional()
          .describe("Exact declared worksheet name, including case. Omit to use the current worksheet."),
        column: z
          .number()
          .int()
          .min(1)
          .max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns)
          .describe(
            "One-based source column: 1=A, 2=B, 3=C. SUM/COUNT/AVERAGE/MIN/MAX require literal numbers or blanks. AVERAGE includes zero and skips blanks; it requires at least one matching numeric value. MIN/MAX include zero and negatives, skip blanks, and return native zero for an empty numeric selection. Conditional MIN/MAX use FILTER and require Excel 2021+/Microsoft 365 for client recalculation. COUNTA accepts non-empty literal text, numbers, booleans or blanks; empty text and formula sources are outside this profile.",
          ),
        start_row: z
          .number()
          .int()
          .min(2)
          .max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 1),
        end_row: z
          .number()
          .int()
          .min(2)
          .max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 1)
          .describe(
            "Inclusive Excel row within the selected source worksheet data. Same-sheet ranges must end strictly above this formula cell.",
          ),
        where: AggregateWhere.optional(),
      })
      .strict(),
    number_format: OfficeNumberFormat.optional().describe(
      "Display format for this aggregate cell: 0 for integers, 0.00 for two decimals, or 0.00;[Red]-0.00;0.00 for two decimals with red negative values, a minus sign, and zero as 0.00. Overrides its column number format; omit to inherit the column format. Keeps the formula and computed precision unchanged.",
    ),
  })
  .strict()
const Cell = z.union([Text, z.number().finite(), z.boolean(), z.null(), AggregateCell])

function isAggregateCell(value: z.output<typeof Cell>): value is z.output<typeof AggregateCell> {
  return typeof value === "object" && value !== null
}

function spreadsheetCellNumberFormat(
  value: z.output<typeof Cell>,
  columnFormat: z.output<typeof OfficeNumberFormat> | null | undefined,
) {
  if (isAggregateCell(value)) return value.number_format ?? columnFormat ?? "General"
  return typeof value === "number" ? columnFormat ?? "General" : "General"
}

function aggregateConditions(formula: z.output<typeof AggregateCell>["formula"]) {
  const where = formula.where
  return where ? [where, ...(where.and ? [where.and] : [])] : []
}

function aggregateFormula(value: z.output<typeof AggregateCell>): string {
  const { function: operation, source_sheet, column, start_row, end_row } = value.formula
  const prefix = source_sheet === undefined ? "" : `'${source_sheet.replaceAll("'", "''")}'!`
  const conditions = aggregateConditions(value.formula)
  const reference = (sourceColumn: number, asRange = false) => {
    const letter = String.fromCharCode(64 + sourceColumn)
    const start = `${prefix}${letter}${start_row}`
    // Scalar conversions need a cell value for a conditional one-cell source.
    // Range consumers retain the source's blank identity, including FILTER input.
    return !asRange && conditions.length > 0 && start_row === end_row ? start : `${start}:${letter}${end_row}`
  }
  const range = reference(column, true)
  if (conditions.length === 0) return `${operation}(${range})`
  const values = reference(column)
  const selection = conditions
    .map((condition) => {
      const matchRange = reference(condition.column)
      if ("compare" in condition) {
        return `N(ISNUMBER(${matchRange}))*N(${matchRange}${condition.compare}${condition.value})`
      }
      const literal = condition.equals.replaceAll('"', '""')
      return `N(${matchRange}="${literal}")`
    })
    .join("*")
  // Native conversions preserve blank positions and distinguish numeric counts
  // from non-empty literal counts. The native engine does all arithmetic.
  const numericMask = `N(ISNUMBER(${values}))`
  if (operation === "MIN" || operation === "MAX") return `${operation}(FILTER(${range},${selection}*${numericMask},0))`
  const conversion =
    operation === "SUM" || operation === "AVERAGE"
      ? `N(${values})`
      : operation === "COUNT"
        ? numericMask
        : `N(NOT(ISBLANK(${values})))`
  const result = `SUMPRODUCT(${selection}*${conversion})`
  return operation === "AVERAGE" ? `${result}/SUMPRODUCT(${selection}*${numericMask})` : result
}
const SpreadsheetChartAnchor = z.string().regex(/^([A-Z])([1-9][0-9]*):([A-Z])([1-9][0-9]*)$/).superRefine((value, ctx) => {
  const match = /^([A-Z])([1-9][0-9]*):([A-Z])([1-9][0-9]*)$/.exec(value)
  if (!match) return
  const fromColumn = match[1]!.charCodeAt(0) - 64
  const toColumn = match[3]!.charCodeAt(0) - 64
  const fromRow = Number(match[2])
  const toRow = Number(match[4])
  if (fromColumn >= toColumn || fromRow >= toRow || toColumn > OFFICE_SPREADSHEET_PLAN_LIMITS.columns || toRow > OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 1)
    ctx.addIssue({ code: "custom", message: "chart anchor must be a forward rectangle within the worksheet plan grid" })
})
const SpreadsheetChart = z.object({
  chart_type: z.enum(["column", "line", "scatter"]),
  title: officeXmlText().trim().min(1).max(160),
  category_column: z.number().int().min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns),
  value_column: z.number().int().min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns),
  end_row: z.number().int().min(2).max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows + 1),
  anchor: SpreadsheetChartAnchor,
}).strict()

export const AuthorOfficeSpreadsheetInput = z
  .object({
    profile: z.literal("office.spreadsheet@1"),
    filename: workArtifactFilename("xlsx"),
    locale: Locale,
    sheets: z
      .array(
        z
          .object({
            name: officeXmlText()
              .trim()
              .min(1)
              .max(31)
              .refine(
                (value) => !/[\[\]:*?/\\\u0000-\u001f]/.test(value) && !/^'|'$/.test(value),
                "sheet name must be an Excel tab name",
              ),
            columns: z.array(Text.min(1).max(120)).min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns),
            rows: z
              .array(z.array(Cell).min(1).max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns))
              .min(1)
              .max(OFFICE_SPREADSHEET_PLAN_LIMITS.rows),
            charts: z.array(SpreadsheetChart).max(OFFICE_SPREADSHEET_PLAN_LIMITS.chartsPerSheet).optional()
              .describe("Native column, line or scatter charts using this sheet's existing cells. Categories/X and values/Y cover row 2 through end_row; the value column heading names the series. Column/line use nonempty literal text categories; line connects source-row values on an equally spaced category axis. Scatter plots literal numeric X cells from category_column against numeric/native aggregate Y cells from value_column on two value axes, with markers only. Numeric X spacing represents actual numeric differences; markers do not establish continuous change. Anchor is a bounded cell rectangle such as D2:L18. No separate chart data is accepted."),
            column_number_formats: z
              .array(OfficeNumberFormat.nullable())
              .min(1)
              .max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns)
              .optional()
              .describe(
                "One entry per column: 0 for integers, 0.00 for two decimal places, 0.00;[Red]-0.00;0.00 for two decimals with red negative values, a minus sign, and zero as 0.00, or null for General. Applies to numbers and native aggregate results, including optional text equality or numeric comparison conditions; headings, strings, booleans and blanks keep their original types.",
              ),
            column_widths: z
              .array(
                z
                  .number()
                  .finite()
                  .min(OFFICE_SPREADSHEET_PLAN_LIMITS.minColumnWidth)
                  .max(OFFICE_SPREADSHEET_PLAN_LIMITS.maxColumnWidth)
                  .nullable(),
              )
              .min(1)
              .max(OFFICE_SPREADSHEET_PLAN_LIMITS.columns)
              .optional()
              .describe(
                "One entry per column: native Excel character width from 1 to 80, or null to retain native autofit. Use explicit widths to fit formatted amounts, then review the actual render.",
              ),
          })
          .strict()
          .superRefine((sheet, ctx) => {
            if (sheet.column_number_formats && sheet.column_number_formats.length !== sheet.columns.length)
              ctx.addIssue({
                code: "custom",
                path: ["column_number_formats"],
                message: "column number formats must match the column count",
              })
            if (sheet.column_widths && sheet.column_widths.length !== sheet.columns.length)
              ctx.addIssue({
                code: "custom",
                path: ["column_widths"],
                message: "column widths must match the column count",
              })
            sheet.rows.forEach((row, index) => {
              if (row.length !== sheet.columns.length) {
                ctx.addIssue({ code: "custom", path: ["rows", index], message: "each row must match the column count" })
              }
            })
            sheet.charts?.forEach((chart, index) => {
              const field = ["charts", index]
              for (const key of ["category_column", "value_column"] as const)
                if (chart[key] > sheet.columns.length)
                  ctx.addIssue({ code: "custom", path: [...field, key], message: "chart column must belong to this worksheet" })
              if (chart.category_column === chart.value_column)
                ctx.addIssue({ code: "custom", path: [...field, "value_column"], message: "chart values and categories must use distinct columns" })
              if (chart.end_row > sheet.rows.length + 1)
                ctx.addIssue({ code: "custom", path: [...field, "end_row"], message: "chart end row must belong to this worksheet" })
              for (const row of sheet.rows.slice(0, chart.end_row - 1)) {
                const category = row[chart.category_column - 1]
                const value = row[chart.value_column - 1]
                if (chart.chart_type === "scatter" ? typeof category !== "number" || !Number.isFinite(category) : typeof category !== "string" || category.length === 0)
                  ctx.addIssue({ code: "custom", path: [...field, "category_column"], message: chart.chart_type === "scatter" ? "scatter X coordinates must be finite literal numeric cells" : "chart categories must be nonempty literal text cells" })
                if (value === undefined || (typeof value !== "number" && !isAggregateCell(value)))
                  ctx.addIssue({ code: "custom", path: [...field, "value_column"], message: "chart values must be numeric cells or native aggregate cells" })
              }
            })
          }),
      )
      .min(1)
      .max(OFFICE_SPREADSHEET_PLAN_LIMITS.sheets),
  })
  .strict()
  .superRefine((plan, ctx) => {
    if (new Set(plan.sheets.map((sheet) => sheet.name.toLowerCase())).size !== plan.sheets.length)
      ctx.addIssue({ code: "custom", path: ["sheets"], message: "sheet names must be unique" })
    plan.sheets.forEach((sheet, sheetIndex) => {
      sheet.rows.forEach((row, index) => {
        if (row.length !== sheet.columns.length) return
        row.forEach((value, columnIndex) => {
          if (!isAggregateCell(value)) return
          const formula = value.formula
          const field = ["sheets", sheetIndex, "rows", index, columnIndex, "formula"]
          const source =
            formula.source_sheet === undefined
              ? sheet
              : plan.sheets.find((candidate) => candidate.name === formula.source_sheet)
          if (!source) {
            ctx.addIssue({
              code: "custom",
              path: [...field, "source_sheet"],
              message: "formula source_sheet must exactly match a declared worksheet name",
            })
            return
          }
          if (formula.column > source.columns.length) {
            ctx.addIssue({
              code: "custom",
              path: [...field, "column"],
              message: "formula column must belong to the source worksheet",
            })
            return
          }
          if (
            formula.end_row < formula.start_row ||
            formula.end_row > source.rows.length + 1 ||
            (source === sheet && formula.end_row >= index + 2)
          ) {
            ctx.addIssue({
              code: "custom",
              path: [...field, "end_row"],
              message:
                source === sheet
                  ? "formula range must be ordered and strictly above its cell"
                  : "formula range must be ordered and within the source worksheet data rows",
            })
            return
          }
          const conditions = aggregateConditions(formula)
          const invalidColumn = conditions.findIndex((condition) => condition.column > source.columns.length)
          if (invalidColumn >= 0) {
            ctx.addIssue({
              code: "custom",
              path: [...field, "where", ...(invalidColumn === 1 ? ["and"] : []), "column"],
              message: "formula condition column must belong to the source worksheet",
            })
            return
          }
          for (let sourceRow = formula.start_row; sourceRow <= formula.end_row; sourceRow++) {
            const literal = source.rows[sourceRow - 2]?.[formula.column - 1]
            const validSource =
              formula.function === "COUNTA"
                ? literal === null ||
                  typeof literal === "number" ||
                  typeof literal === "boolean" ||
                  (typeof literal === "string" && literal.length > 0)
                : literal === null || typeof literal === "number"
            if (!validSource) {
              ctx.addIssue({
                code: "custom",
                path: field,
                message:
                  formula.function === "COUNTA"
                    ? "COUNTA range must contain only non-empty literal text, numbers, booleans or blanks"
                    : "formula range must contain only literal numbers or blanks",
              })
              break
            }
            const invalidMatch = conditions.findIndex((condition) => {
              const match = source.rows[sourceRow - 2]?.[condition.column - 1]
              return match !== null && typeof match !== ("compare" in condition ? "number" : "string")
            })
            if (invalidMatch >= 0) {
              ctx.addIssue({
                code: "custom",
                path: [...field, "where", ...(invalidMatch === 1 ? ["and"] : [])],
                message:
                  "compare" in conditions[invalidMatch]!
                    ? "formula numeric condition range must contain only literal numbers or blanks"
                    : "formula condition range must contain only literal text or blanks",
              })
              break
            }
          }
        })
      })
    })
  })
export const AuthorOfficeInput = z.discriminatedUnion("profile", [
  AuthorOfficeDocumentInput,
  AuthorOfficeSpreadsheetInput,
])
export const InspectOfficeInput = z.object({ profile: Profile, source_url: CanonicalUrl }).strict()
export const DeliverOfficeInput = z
  .object({
    profile: Profile,
    title: z.string().trim().min(1).max(160),
    source_url: CanonicalUrl,
    validation_receipt_url: CanonicalUrl,
    validation_receipt_sha: Digest,
  })
  .strict()
const ReviewRender = z.object({ page: z.number().int().positive(), url: CanonicalUrl, sha: Digest }).strict()
export const OfficeValidationReceiptPayload = z
  .object({
    schema_version: z.literal(1),
    profile: Profile,
    source_url: CanonicalUrl,
    source_sha: Digest,
    runtime: RuntimeReceiptIdentity,
    renderer: z
      .object({
        id: z.literal("officecli-html-browser@1"),
        version: z.string().min(1),
        playwright_version: z.string().min(1),
        node_version: z.string().min(1),
      })
      .strict(),
    resource_usage: z
      .object({
        input_bytes: z.number().int().nonnegative(),
        runtime_output_bytes: z.number().int().nonnegative(),
        render_bytes: z.number().int().nonnegative(),
        wall_clock_ms: z.number().int().positive(),
      })
      .strict(),
    renders: z.array(ReviewRender).min(1).max(40),
    preview: z.object({ url: CanonicalUrl, sha: Digest }).strict(),
  })
  .strict()
type Operation = {
  raw: unknown
  executionAuthority: SessionExecutionAuthority
  abort: AbortSignal
  extra?: Record<string, unknown>
  dependencies?: WorkArtifactPresentationDependencies
  deadline?: number
}
function format(profile: z.output<typeof Profile>) {
  return profile === "office.document@1" ? ("docx" as const) : ("xlsx" as const)
}
function mime(profile: z.output<typeof Profile>) {
  return WorkArtifactProfileRegistry.require(profile).mimeTypes[0]!
}

function documentText(text: string) {
  return text.replace(/\r\n?|\v/g, "\n")
}

function runner(input: Operation, directory: string, deadline: number, outputLimit: number, wallClockMs: number) {
  let bytes = 0
  return {
    get bytes() {
      return bytes
    },
    async run(args: string[]) {
      const maxOutputBytes = outputLimit - bytes
      if (maxOutputBytes < 1) throw new Error(`Work Artifact operation output exceeded ${outputLimit} bytes`)
      const result = await (input.dependencies ?? defaultWorkArtifactPresentationDependencies).runOfficeCli({
        executionAuthority: input.executionAuthority,
        args,
        cwd: directory,
        abort: input.abort,
        timeoutMs: requireOperationBudget(deadline, wallClockMs, input.abort),
        maxOutputBytes,
      })
      bytes += result.stdout.byteLength + result.stderr.byteLength
      if (bytes > outputLimit) throw new Error(`Work Artifact operation output exceeded ${outputLimit} bytes`)
      requireOperationBudget(deadline, wallClockMs, input.abort)
      return result
    },
    async json(args: string[]) {
      return parseWorkArtifactRuntimeJson((await this.run(args)).stdout, "OfficeCLI")
    },
  }
}

const NativeSpreadsheetChart = z.object({
  path: z.string(),
  type: z.literal("chart"),
  format: z.record(z.string(), z.unknown()),
  children: z.array(z.object({
    type: z.literal("series"),
    format: z.record(z.string(), z.unknown()),
  }).passthrough()),
}).passthrough()

async function readOfficeSpreadsheetDateSystem(native: ReturnType<typeof runner>, filename: string) {
  const result = await native.json(["get", filename, "/", "--json"])
  const workbook = z
    .object({
      results: z.array(z.object({
        path: z.literal("/"),
        type: z.literal("workbook"),
        format: z.object({ "workbook.date1904": z.boolean().optional() }),
      })).length(1),
    })
    .parse(result.data).results[0]!
  // OfficeCLI omits the flag for Excel's default 1900 date system.
  return workbook.format["workbook.date1904"] === true ? "1904" : "1900"
}

async function readOfficeSpreadsheetSheet(native: ReturnType<typeof runner>, filename: string, sheetName: string) {
  const result = await native.json(["get", filename, `/${sheetName}`, "--depth", "1", "--json"])
  const sheet = z
    .object({
      results: z
        .array(
          z.object({
            type: z.literal("sheet"),
            children: z.array(
              z.discriminatedUnion("type", [z.object({
                type: z.literal("row"),
                children: z.array(
                  z.object({
                    type: z.literal("cell"),
                    path: z.string(),
                    text: z.string(),
                    format: z.object({
                      type: z.string(),
                      numberformat: z.string().optional(),
                      formula: z.string().optional(),
                      computedValue: z.string().optional(),
                      cachedValue: z.string().optional(),
                      evaluated: z.boolean().optional(),
                    }),
                  }),
                ),
              }), z.object({ type: z.literal("chart"), path: z.string() })]),
            ),
          }),
        )
        .length(1),
    })
    .parse(result.data).results[0]!
  const cells = sheet.children.flatMap((row) =>
    row.type === "row" ? row.children.map((cell) => ({
      address: cell.path.slice(`/${sheetName}/`.length),
      value: cell.text,
      type: cell.format.type,
      numberFormat: cell.format.numberformat ?? "General",
      ...(cell.format.formula !== undefined
        ? {
            formula: cell.format.formula,
            computedValue: cell.format.computedValue,
            cachedValue: cell.format.cachedValue,
            evaluated: cell.format.evaluated,
          }
        : {}),
    })) : [],
  )
  const paths = sheet.children.filter((node) => node.type === "chart").map((node) => node.path)
  if (paths.length > OFFICE_SPREADSHEET_PLAN_LIMITS.chartsPerSheet)
    throw new Error("Office spreadsheet chart inventory exceeds the profile limit")
  const charts: z.output<typeof NativeSpreadsheetChart>[] = []
  for (const [index, chartPath] of paths.entries()) {
    if (chartPath !== `/${sheetName}/chart[${index + 1}]`)
      throw new Error("Office spreadsheet returned an invalid chart inventory")
    const read = await native.json(["get", filename, chartPath, "--json"])
    const chart = z.object({ results: z.array(NativeSpreadsheetChart).length(1) }).parse(read.data).results[0]!
    if (chart.path !== chartPath) throw new Error("Office spreadsheet returned an invalid chart path")
    charts.push(chart)
  }
  return { cells, charts }
}

function spreadsheetChartNumericValuesMatch(value: unknown, expected: readonly number[]) {
  if (typeof value !== "string") return false
  const values = value.split(",")
  return values.length === expected.length && expected.every((item, row) =>
    Number.isFinite(item) && values[row]!.trim().length > 0 && Number(values[row]) === item,
  )
}

function spreadsheetChartReferenceMatches(value: unknown, sheetName: string, column: number, startRow: number, endRow: number) {
  if (typeof value !== "string") return false
  const match = /^(?:'((?:[^']|'')+)'|([^!']+))!\$([A-Z])\$([1-9][0-9]*):\$([A-Z])\$([1-9][0-9]*)$/.exec(value)
  if (!match) return false
  const sheet = match[1] === undefined ? match[2] : match[1].replaceAll("''", "'")
  const letter = String.fromCharCode(64 + column)
  return sheet === sheetName && match[3] === letter && match[5] === letter && Number(match[4]) === startRow && Number(match[6]) === endRow
}

async function readOfficeDocumentParagraphs(native: ReturnType<typeof runner>, filename: string) {
  const result = await native.json(["get", filename, "/body", "--depth", "1", "--json"])
  const body = z
    .object({
      results: z
        .array(
          z.object({
            type: z.literal("body"),
            children: z.array(
              z.object({
                type: z.string(),
                path: z.string(),
                text: z.string().optional(),
                format: z
                  .object({
                    pageBreakBefore: z.boolean().optional(),
                    numId: z.string().optional(),
                    numLevel: z.string().optional(),
                    numFmt: z.string().optional(),
                    listStyle: z.string().optional(),
                    start: z.number().int().optional(),
                  })
                  .optional(),
              }),
            ),
          }),
        )
        .length(1),
    })
    .parse(result.data).results[0]!
  return body.children
    .filter((child) => child.type === "paragraph")
    .map((paragraph) => ({
      path: paragraph.path,
      text: documentText(paragraph.text ?? ""),
      pageBreakBefore: paragraph.format?.pageBreakBefore ?? false,
      ...(paragraph.format?.numId === undefined
        ? {}
        : {
            numbering: {
              numId: paragraph.format.numId,
              level: paragraph.format.numLevel,
              format: paragraph.format.numFmt,
              style: paragraph.format.listStyle,
              start: paragraph.format.start,
            },
          }),
    }))
}

async function readOfficeDocumentTable(native: ReturnType<typeof runner>, filename: string, tablePath: string) {
  const result = await native.json(["get", filename, tablePath, "--depth", "3", "--json"])
  const table = z
    .object({
      results: z
        .array(
          z.object({
            type: z.literal("table"),
            format: z.object({ rows: z.string(), cols: z.string(), colWidths: z.string() }),
            children: z.array(
              z.object({
                type: z.literal("row"),
                format: z.object({ header: z.boolean().optional(), cantSplit: z.boolean().optional() }).optional(),
                children: z.array(
                  z.object({
                    type: z.literal("cell"),
                    children: z.array(z.object({ type: z.literal("paragraph"), text: z.string() })),
                  }),
                ),
              }),
            ),
          }),
        )
        .length(1),
    })
    .parse(result.data).results[0]!
  const rows = table.children.map((row) => ({
    header: row.format?.header ?? false,
    keepTogether: row.format?.cantSplit ?? false,
    cells: row.children.map((cell) => cell.children.map((paragraph) => documentText(paragraph.text)).join("\n")),
  }))
  if (String(rows.length) !== table.format.rows || rows.some((row) => String(row.cells.length) !== table.format.cols))
    throw new WorkArtifactRuntimeError(
      `Office document table readback has inconsistent native dimensions at ${tablePath}`,
      { table: result.data },
    )
  const columnWidthsTwips = table.format.colWidths.split(",").map((width) => {
    const match = /^(\d+)dxa$/.exec(width)
    return match ? Number(match[1]) : NaN
  })
  if (
    columnWidthsTwips.length !== Number(table.format.cols) ||
    columnWidthsTwips.some((width) => !Number.isSafeInteger(width) || width < 0)
  )
    throw new WorkArtifactRuntimeError(
      `Office document table readback has an invalid native column grid at ${tablePath}`,
      { table: result.data },
    )
  return { path: tablePath, columns: Number(table.format.cols), columnWidthsTwips, rows }
}

export async function authorOfficeArtifact(input: Operation) {
  const plan = AuthorOfficeInput.parse(input.raw),
    profile = WorkArtifactProfileRegistry.require(plan.profile)
  const deadline = performance.now() + profile.limits.wallClockMs,
    currentProjectID = projectID(input.extra)
  return withOfficeWorkspace(
    { executionAuthority: input.executionAuthority, projectID: currentProjectID },
    async (directory) => {
      const native = runner(input, directory, deadline, profile.limits.outputBytes, profile.limits.wallClockMs)
      const output = path.join(directory, `candidate.${format(plan.profile)}`)
      await native.json(["create", output, "--type", format(plan.profile), "--locale", plan.locale, "--json"])
      const commands: Array<Record<string, unknown>> = []
      if (plan.profile === "office.document@1") {
        for (const style of new Set(
          plan.paragraphs
            .filter((paragraph) => paragraph.kind === "title" || paragraph.kind === "heading")
            .map((paragraph) => (paragraph.kind === "title" ? "Title" : "Heading1")),
        )) {
          commands.push({
            command: "add",
            parent: "/styles",
            type: "style",
            props: { id: style, type: "paragraph", basedOn: "Normal" },
          })
        }
        let tableIndex = 0
        for (const paragraph of documentNativeBlocks(plan)) {
          if (paragraph.kind === "table") {
            const tablePath = `/body/tbl[${++tableIndex}]`
            const rows = [paragraph.columns, ...paragraph.rows]
            commands.push({
              command: "add",
              parent: "/body",
              type: "table",
              props: {
                rows: String(rows.length),
                cols: String(paragraph.columns.length),
                width: "100%",
                layout: "fixed",
                padding: "80",
                ...(paragraph.column_widths_twips ? { colWidths: paragraph.column_widths_twips.join(",") } : {}),
              },
            })
            rows.forEach((row, rowIndex) => {
              const rowPath = `${tablePath}/tr[${rowIndex + 1}]`
              commands.push({
                command: "set",
                path: rowPath,
                props: { cantSplit: "true", ...(rowIndex === 0 ? { header: "true" } : {}) },
              })
              row.forEach((text, columnIndex) => {
                const cellPath = `${rowPath}/tc[${columnIndex + 1}]`
                commands.push({
                  command: "set",
                  path: `${cellPath}/p[1]`,
                  props: {
                    text: documentText(text).replaceAll("\n", "\v"),
                    size: "11pt",
                    bold: String(rowIndex === 0),
                    firstLineIndent: "0pt",
                    spaceAfter: "0pt",
                  },
                })
                if (rowIndex === 0) commands.push({ command: "set", path: cellPath, props: { shd: "E8EEF8" } })
              })
            })
            continue
          }
          const props: Record<string, string> = {
            text: documentText(paragraph.text).replaceAll("\n", "\v"),
            style: paragraph.kind === "title" ? "Title" : paragraph.kind === "heading" ? "Heading1" : "Normal",
            size: paragraph.kind === "title" ? "24pt" : paragraph.kind === "heading" ? "16pt" : "11pt",
            spaceAfter: paragraph.kind === "paragraph" ? "8pt" : "12pt",
            ...(paragraph.list
              ? {
                  listStyle: paragraph.list.type,
                  ...(paragraph.list.first ? { start: "1" } : {}),
                }
              : { firstLineIndent: paragraph.kind === "paragraph" ? "22pt" : "0pt" }),
            bold: String(paragraph.kind !== "paragraph"),
            ...(paragraph.page_break_before === undefined ? {} : { pageBreakBefore: String(paragraph.page_break_before) }),
            ...(paragraph.kind !== "paragraph" ? { keepNext: "true", keepLines: "true" } : {}),
          }
          commands.push({ command: "add", parent: "/body", type: "p", props })
        }
      } else {
        // Declare every worksheet before writing formulas, including references
        // to sheets later in the plan. Only native evaluation calculates values.
        plan.sheets.forEach((sheet, index) => {
          commands.push(
            index === 0
              ? { command: "set", path: "/Sheet1", props: { name: sheet.name } }
              : { command: "add", parent: "/", type: "sheet", props: { name: sheet.name } },
          )
        })
        // Populate all literal sources before evaluating any aggregate, so native
        // persisted caches and text readback agree for forward sheet references.
        for (const formulas of [false, true]) {
          plan.sheets.forEach((sheet) => {
            const rows: Array<Array<z.output<typeof Cell>>> = [sheet.columns, ...sheet.rows]
            rows.forEach((row, rowIndex) =>
              row.forEach((value, columnIndex) => {
                if (value === null || isAggregateCell(value) !== formulas) return
                const numberFormat = spreadsheetCellNumberFormat(value, sheet.column_number_formats?.[columnIndex])
                commands.push({
                  command: "set",
                  path: `/${sheet.name}/${String.fromCharCode(65 + columnIndex)}${rowIndex + 1}`,
                  props: {
                    ...(isAggregateCell(value)
                      ? { formula: aggregateFormula(value) }
                      : {
                          // OfficeCLI consumes one leading apostrophe as its literal-text prefix.
                          value: typeof value === "string" && value.startsWith("'") ? "'" + value : String(value),
                          type: typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "string",
                        }),
                    "font.size": "11pt",
                    ...(rowIndex === 0 ? { bold: "true", fill: "E8EEF8" } : {}),
                    ...(numberFormat === "General" ? {} : { numberFormat }),
                  },
                })
              }),
            )
          })
        }
        plan.sheets.forEach((sheet) => {
          commands.push({ command: "set", path: `/${sheet.name}`, props: { autofit: "true" } })
          sheet.column_widths?.forEach((width, column) => {
            if (width === null) return
            commands.push({
              command: "set",
              path: `/${sheet.name}/col[${String.fromCharCode(65 + column)}]`,
              props: { width: String(width) },
            })
          })
          for (const chart of sheet.charts ?? []) {
            const category = String.fromCharCode(64 + chart.category_column)
            const value = String.fromCharCode(64 + chart.value_column)
            commands.push({
              command: "add",
              parent: `/${sheet.name}`,
              type: "chart",
              props: {
                type: chart.chart_type,
                ...(chart.chart_type === "scatter" ? { scatterStyle: "marker" } : {}),
                title: chart.title,
                "title.lang": plan.locale,
                dataRange: `${value}1:${value}${chart.end_row}`,
                categories: `${category}2:${category}${chart.end_row}`,
                anchor: chart.anchor,
              },
            })
          }
        })
      }
      const batch = path.join(directory, "authoring.json")
      await fs.writeFile(batch, JSON.stringify(commands), { flag: "wx", mode: 0o600 })
      // This new file is private to the operation. Publish the complete result
      // only after every command, package inspection and content readback pass.
      assertCompleteWorkArtifactBatch(
        await native.json(["batch", output, "--input", batch, "--stop-on-error", "--json"]),
        commands.length,
      )
      const bytes = await readBoundedFile(output, profile.limits.inputBytes, "authored Office file")
      await inspectOfficePackage(bytes, format(plan.profile), {
        abort: input.abort,
        timeoutMs: requireOperationBudget(deadline, profile.limits.wallClockMs, input.abort),
      })
      const readback = await native.json(["view", output, "text", "--json"])
      if (plan.profile === "office.document@1") {
        const content = z
          .object({
            elements: z.array(z.object({ type: z.enum(["paragraph", "table"]), path: z.string(), text: z.string() })),
          })
          .parse(readback.data)
        const blocks = documentNativeBlocks(plan)
        const paragraphReadback = new Map(
          (await readOfficeDocumentParagraphs(native, output)).map((paragraph) => [paragraph.path, paragraph]),
        )
        if (
          JSON.stringify(
            content.elements.map((element) =>
              element.type === "table"
                ? { type: "table" }
                : { type: "paragraph", text: paragraphReadback.get(element.path)?.text },
            ),
          ) !==
          JSON.stringify(
            blocks.map((block) =>
              block.kind === "table" ? { type: "table" } : { type: "paragraph", text: documentText(block.text) },
            ),
          )
        )
          throw new WorkArtifactRuntimeError(
            "Office document readback does not match the complete ordered block plan",
            { plan: plan.paragraphs, actual: content },
          )
        const listGroups = new Map<number, string>()
        for (const [index, block] of blocks.entries()) {
          if (block.kind !== "table") {
            const actual = paragraphReadback.get(content.elements[index]!.path)!
            if (block.list) {
              const numbering = actual.numbering
              const expected =
                block.list.type === "numbered"
                  ? { format: "decimal", style: "ordered" }
                  : { format: "bullet", style: "bullet" }
              if (
                !numbering ||
                !/^[1-9][0-9]*$/.test(numbering.numId) ||
                numbering.level !== "0" ||
                numbering.format !== expected.format ||
                numbering.style !== expected.style ||
                numbering.start !== 1 ||
                (block.list.first
                  ? [...listGroups.values()].includes(numbering.numId)
                  : listGroups.get(block.list.group) !== numbering.numId)
              )
                throw new WorkArtifactRuntimeError(
                  `Office document native list differs from the typed group at block ${index + 1}`,
                  { path: actual.path, expected, group: block.list, actual: numbering },
                )
              listGroups.set(block.list.group, numbering.numId)
            }
            if (block.page_break_before !== undefined) {
              if (!actual || actual.pageBreakBefore !== block.page_break_before)
                throw new WorkArtifactRuntimeError(
                  `Office document paragraph pagination differs from the typed plan at block ${index + 1}`,
                  { path: content.elements[index]!.path, expected: block.page_break_before, actual },
                )
            }
            continue
          }
          const table = await readOfficeDocumentTable(native, output, content.elements[index]!.path)
          if (
            block.column_widths_twips &&
            JSON.stringify(table.columnWidthsTwips) !== JSON.stringify(block.column_widths_twips)
          )
            throw new WorkArtifactRuntimeError(
              `Office document column widths differ from the typed plan at block ${index + 1}`,
              { expected: block.column_widths_twips, actual: table },
            )
          const rows = [block.columns, ...block.rows]
          const expected = rows.map((row, index) => ({
            header: index === 0,
            keepTogether: true,
            cells: row.map(documentText),
          }))
          if (JSON.stringify(table.rows) !== JSON.stringify(expected))
            throw new WorkArtifactRuntimeError(
              `Office document readback differs from the complete table at block ${index + 1}`,
              { expected, actual: table },
            )
        }
      } else {
        const content = z
          .object({
            sheets: z.array(
              z.object({
                name: z.string(),
                rows: z.array(z.object({ row: z.number().int(), cells: z.record(z.string(), z.string()) })),
              }),
            ),
          })
          .parse(readback.data)
        if (content.sheets.length !== plan.sheets.length)
          throw new Error("Office spreadsheet readback does not match the worksheet count")
        for (const [index, sheet] of plan.sheets.entries()) {
          const actual = content.sheets[index]!
          if (actual.name !== sheet.name)
            throw new Error("Office spreadsheet readback does not match the worksheet order and names")
          const nativeSheet = await readOfficeSpreadsheetSheet(native, output, sheet.name)
          const cells = new Map(nativeSheet.cells.map((cell) => [cell.address, cell]))
          if (nativeSheet.charts.length !== (sheet.charts?.length ?? 0))
            throw new Error("Office spreadsheet chart readback differs from the complete plan")
          for (const [chartIndex, planned] of (sheet.charts ?? []).entries()) {
            const chart = nativeSheet.charts[chartIndex]!
            const series = chart.children[0]?.format
            const expected = Array.from({ length: planned.end_row - 1 }, (_, row) =>
              Number(cells.get(`${String.fromCharCode(64 + planned.value_column)}${row + 2}`)?.value),
            )
            const expectedX = Array.from({ length: planned.end_row - 1 }, (_, row) =>
              Number(cells.get(`${String.fromCharCode(64 + planned.category_column)}${row + 2}`)?.value),
            )
            if (
              chart.format.chartType !== planned.chart_type || chart.format.title !== planned.title ||
              chart.format["title.lang"] !== plan.locale || chart.format.anchor !== planned.anchor ||
              chart.children.length !== 1 || series?.name !== sheet.columns[planned.value_column - 1] ||
              (planned.chart_type === "scatter"
                ? chart.format.scatterStyle !== "marker" || !spreadsheetChartNumericValuesMatch(chart.format.categories, expectedX) || !spreadsheetChartNumericValuesMatch(series?.x, expectedX)
                : chart.format.categories !== sheet.rows.slice(0, planned.end_row - 1).map((row) => row[planned.category_column - 1]).join(",")) ||
              !spreadsheetChartReferenceMatches(series?.categoriesRef, sheet.name, planned.category_column, 2, planned.end_row) ||
              !spreadsheetChartReferenceMatches(series?.valuesRef, sheet.name, planned.value_column, 2, planned.end_row) ||
              !spreadsheetChartNumericValuesMatch(series?.values, expected)
            )
              throw new Error(`Office spreadsheet chart readback differs from its source cells at sheet ${index + 1} chart ${chartIndex + 1}`)
          }
          const columns = (sheet.column_widths ?? []).flatMap((width, column) => width === null ? [] : [{
            column, width, path: `/${sheet.name}/col[${String.fromCharCode(65 + column)}]`,
          }])
          // Read the bounded column set from one opened workbook. Repeated
          // native cold starts otherwise consume the operation's total budget.
          const columnBatch = columns.length ? await native.json([
            "batch", output, "--commands", JSON.stringify(columns.map(column => ({
              command: "get", path: column.path, depth: 0,
            }))), "--stop-on-error", "--json",
          ]) : undefined
          if (columnBatch) assertCompleteWorkArtifactBatch(columnBatch, columns.length)
          const columnResults = columnBatch
            ? z.object({ results: z.array(z.object({ output: z.unknown() })) }).parse(columnBatch.data).results
            : []
          for (const [position, { column, width: expectedWidth, path: columnPath }] of columns.entries()) {
            const actualColumn = z
              .object({
                results: z
                  .array(
                    z.object({
                      path: z.string(),
                      type: z.literal("column"),
                      format: z.object({ width: z.number(), customWidth: z.boolean() }),
                    }),
                  )
                  .length(1),
              })
              .parse(columnResults[position]!.output).results[0]!
            if (
              actualColumn.path !== columnPath ||
              actualColumn.format.width !== expectedWidth ||
              actualColumn.format.customWidth !== true
            )
              throw new WorkArtifactRuntimeError(
                `Office spreadsheet column width readback differs from the plan at sheet ${index + 1} column ${column + 1}`,
                {
                  expected: { path: columnPath, width: expectedWidth, customWidth: true },
                  actual: actualColumn,
                },
              )
          }
          ;[sheet.columns, ...sheet.rows].forEach((row, rowIndex) =>
            row.forEach((value, columnIndex) => {
              const address = `${String.fromCharCode(65 + columnIndex)}${rowIndex + 1}`
              const cell = cells.get(address)
              const formula = isAggregateCell(value) ? aggregateFormula(value) : undefined
              const expectedFormat = spreadsheetCellNumberFormat(value, sheet.column_number_formats?.[columnIndex])
              if (
                formula !== undefined &&
                (cell?.formula !== formula ||
                  cell.evaluated !== true ||
                  cell.type !== "Number" ||
                  !cell.computedValue?.trim() ||
                  !Number.isFinite(Number(cell.computedValue)) ||
                  cell.value !== cell.computedValue ||
                  cell.numberFormat !== expectedFormat ||
                  (cell.cachedValue !== undefined &&
                    (!cell.cachedValue.trim() || Number(cell.cachedValue) !== Number(cell.computedValue))))
              )
                throw new WorkArtifactRuntimeError(
                  `Office spreadsheet formula readback differs from the native plan at sheet ${index + 1} cell ${address}`,
                  {
                    expected: { formula, evaluated: true, type: "Number", numberFormat: expectedFormat },
                    actual: cell,
                  },
                )
              const expected =
                formula !== undefined
                  ? cell!.computedValue!
                  : value === null
                    ? ""
                    : typeof value === "boolean"
                      ? String(value).toUpperCase()
                      : String(value)
              if ((actual.rows.find((row) => row.row === rowIndex + 1)?.cells[address] ?? "") !== expected)
                throw new Error(
                  `Office spreadsheet readback differs from the typed plan at sheet ${index + 1} cell ${address}`,
                )
              if (value === null || value === "") return
              const expectedType =
                typeof value === "number" || formula !== undefined
                  ? "Number"
                  : typeof value === "boolean"
                    ? "Boolean"
                    : "String"
              if (cell?.value !== expected || cell.type !== expectedType || cell.numberFormat !== expectedFormat)
                throw new WorkArtifactRuntimeError(
                  `Office spreadsheet cell readback differs from the typed and formatted plan at sheet ${index + 1} cell ${address}`,
                  { expected: { value: expected, type: expectedType, numberFormat: expectedFormat }, actual: cell },
                )
            }),
          )
        }
      }
      const reference = await AttachmentStore.write(currentProjectID, bytes, mime(plan.profile), plan.filename)
      requireOperationBudget(deadline, profile.limits.wallClockMs, input.abort)
      return { reference }
    },
  )
}

export async function inspectOfficeArtifact(input: Operation) {
  const parsed = InspectOfficeInput.parse(input.raw),
    limits = WorkArtifactProfileRegistry.require(parsed.profile).limits
  const deadline = performance.now() + limits.wallClockMs
  const snapshot = await AttachmentStore.readVerifiedReference({
    projectID: projectID(input.extra),
    url: parsed.source_url,
    mime: mime(parsed.profile),
    maxBytes: limits.inputBytes,
  })
  const inspected = await inspectOfficePackage(snapshot.bytes, format(parsed.profile), {
    abort: input.abort,
    timeoutMs: limits.parserWallClockMs,
  })
  const content = await withOfficeWorkspace(
    { executionAuthority: input.executionAuthority, projectID: projectID(input.extra) },
    async (directory) => {
      const sourcePath = path.join(directory, `candidate.${format(parsed.profile)}`)
      await fs.writeFile(sourcePath, snapshot.bytes, { flag: "wx", mode: 0o600 })
      const native = runner(input, directory, deadline, limits.outputBytes, limits.wallClockMs)
      const content = await native.json(["view", sourcePath, "text", "--json"])
      if (parsed.profile === "office.document@1") {
        const elements = z
          .object({ elements: z.array(z.object({ type: z.string(), path: z.string() })) })
          .parse(content.data).elements
        const tables: Awaited<ReturnType<typeof readOfficeDocumentTable>>[] = []
        for (const element of elements)
          if (element.type === "table") tables.push(await readOfficeDocumentTable(native, sourcePath, element.path))
        const paragraphs = await readOfficeDocumentParagraphs(native, sourcePath)
        return { ...content, data: { ...(content.data as Record<string, unknown>), tables, paragraphs } }
      }
      const dateSystem = await readOfficeSpreadsheetDateSystem(native, sourcePath)
      const data = z.object({ sheets: z.array(z.object({ name: z.string() }).passthrough()) }).parse(content.data)
      const sheets: Array<{
        name: string
      } & Awaited<ReturnType<typeof readOfficeSpreadsheetSheet>>> = []
      for (const sheet of data.sheets)
        sheets.push({ ...sheet, ...await readOfficeSpreadsheetSheet(native, sourcePath, sheet.name) })
      return { ...content, data: { ...(content.data as Record<string, unknown>), dateSystem, sheets } }
    },
  )
  return {
    source: snapshot.reference,
    content,
    inspection: {
      entryCount: inspected.entryCount,
      uncompressedBytes: inspected.uncompressedBytes,
      ...(parsed.profile === "office.spreadsheet@1" ? { sheetCount: inspected.unitCount } : {}),
    },
  }
}

export async function validateOfficeArtifact(input: Operation) {
  const started = performance.now(),
    parsed = InspectOfficeInput.parse(input.raw),
    limits = WorkArtifactProfileRegistry.require(parsed.profile).limits
  const deadline = input.deadline ?? started + limits.wallClockMs,
    currentProjectID = projectID(input.extra)
  const snapshot = await AttachmentStore.readVerifiedReference({
    projectID: currentProjectID,
    url: parsed.source_url,
    mime: mime(parsed.profile),
    maxBytes: limits.inputBytes,
  })
  const inspection = await inspectOfficePackage(snapshot.bytes, format(parsed.profile), {
    abort: input.abort,
    timeoutMs: requireOperationBudget(deadline, limits.wallClockMs, input.abort),
  })
  return withOfficeWorkspace(
    { executionAuthority: input.executionAuthority, projectID: currentProjectID },
    async (directory) => {
      const native = runner(input, directory, deadline, limits.outputBytes, limits.wallClockMs),
        sourcePath = path.join(directory, `candidate.${format(parsed.profile)}`)
      await fs.writeFile(sourcePath, snapshot.bytes, { flag: "wx", mode: 0o600 })
      if (parsed.profile === "office.spreadsheet@1") {
        const dateSystem = await readOfficeSpreadsheetDateSystem(native, sourcePath)
        if (dateSystem === "1904") {
          throw new WorkArtifactRuntimeError(
            "Office XLSX previews require the 1900 date system; inspection preserves original cells and dateSystem",
            { code: "unsupported_preview_date_system", dateSystem, supportedDateSystem: "1900" },
          )
        }
      }
      const validation = await native.json(["validate", sourcePath, "--json"])
      assertZeroWorkArtifactRuntimeIssueCount(validation, "OfficeCLI validation")
      const issues = await native.json(["view", sourcePath, "issues", "--json"])
      assertWorkArtifactRuntimeIssues(issues, "OfficeCLI issue inspection")
      const documentTables: Awaited<ReturnType<typeof readOfficeDocumentTable>>[] = []
      if (parsed.profile === "office.document@1") {
        const content = await native.json(["view", sourcePath, "text", "--json"])
        const elements = z
          .object({ elements: z.array(z.object({ type: z.string(), path: z.string() })) })
          .parse(content.data).elements
        for (const element of elements)
          if (element.type === "table")
            documentTables.push(await readOfficeDocumentTable(native, sourcePath, element.path))
      }
      const html = await native.run(["view", sourcePath, "html"])
      const rendered = await renderOfficeHtml({
        html: html.stdout.toString("utf8"),
        ...(parsed.profile === "office.document@1"
          ? { format: "docx" as const, documentTables }
          : { format: "xlsx" as const }),
        directory,
        executionAuthority: input.executionAuthority,
        abort: input.abort,
        timeoutMs: requireOperationBudget(deadline, limits.wallClockMs, input.abort),
        maxBytes: limits.outputBytes - native.bytes,
        maxUnits: limits.pagesOrFrames,
      })
      if (parsed.profile === "office.spreadsheet@1" && rendered.renders.length !== inspection.unitCount)
        throw new Error("Office render does not cover every worksheet")
      let renderBytes = 0
      const renders: Array<AttachmentStore.Reference & { page: number }> = []
      for (const [index, render] of rendered.renders.entries()) {
        const bytes = await readBoundedFile(
          path.join(directory, render.name),
          limits.outputBytes - native.bytes - renderBytes,
          "Office rendered page",
        )
        if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
          throw new Error("Office rendered page is not PNG")
        renderBytes += bytes.byteLength
        const reference = await AttachmentStore.write(
          currentProjectID,
          bytes,
          "image/png",
          `${format(parsed.profile)}-page-${index + 1}.png`,
        )
        renders.push({ page: index + 1, ...reference })
      }
      const pdf = await readBoundedFile(
        path.join(directory, "office-preview.pdf"),
        limits.outputBytes - native.bytes - renderBytes,
        "Office preview PDF",
      )
      if (!pdf.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new Error("Office derived preview is not PDF")
      renderBytes += pdf.byteLength
      const preview = await AttachmentStore.write(
        currentProjectID,
        pdf,
        "application/pdf",
        `${path.parse(snapshot.reference.filename ?? "office").name}-preview.pdf`,
      )
      const runtime = await (input.dependencies ?? defaultWorkArtifactPresentationDependencies).runtimeIdentity()
      const resourceUsage = {
        input_bytes: snapshot.bytes.byteLength,
        runtime_output_bytes: native.bytes,
        render_bytes: renderBytes,
        wall_clock_ms: Math.max(1, Math.ceil(performance.now() - started)),
      }
      const payload = OfficeValidationReceiptPayload.parse({
        schema_version: 1,
        profile: parsed.profile,
        source_url: snapshot.reference.url,
        source_sha: snapshot.reference.sha,
        runtime: {
          id: runtime.id,
          version: runtime.version,
          lock_revision: runtime.lockRevision,
          package_sha: runtime.packageSha,
        },
        renderer: {
          id: "officecli-html-browser@1",
          version: rendered.version,
          playwright_version: rendered.playwright_version,
          node_version: rendered.node_version,
        },
        resource_usage: resourceUsage,
        renders: renders.map(({ page, sha, url }) => ({ page, sha, url })),
        preview: { url: preview.url, sha: preview.sha },
      })
      const reference = await AttachmentStore.write(
        currentProjectID,
        Buffer.from(JSON.stringify(payload)),
        WORK_ARTIFACT_VALIDATION_RECEIPT_MIME,
        "work-artifact-validation-receipt.json",
      )
      requireOperationBudget(deadline, limits.wallClockMs, input.abort)
      return {
        source: snapshot.reference,
        inspection,
        validation,
        issues,
        renders,
        preview,
        resourceUsage,
        receipt: { reference, payload },
      }
    },
  )
}

export async function prepareOfficeDeliverable(input: Operation) {
  const parsed = DeliverOfficeInput.parse(input.raw),
    limits = WorkArtifactProfileRegistry.require(parsed.profile).limits
  const deadline = input.deadline ?? performance.now() + limits.wallClockMs,
    currentProjectID = projectID(input.extra)
  const receipt = await AttachmentStore.readVerifiedReference({
    projectID: currentProjectID,
    url: parsed.validation_receipt_url,
    mime: WORK_ARTIFACT_VALIDATION_RECEIPT_MIME,
    maxBytes: 1024 * 1024,
  })
  if (receipt.reference.sha !== parsed.validation_receipt_sha)
    throw new Error("validation receipt attachment digest mismatch")
  const payload = OfficeValidationReceiptPayload.parse(JSON.parse(receipt.bytes.toString("utf8")))
  if (payload.profile !== parsed.profile || payload.source_url !== parsed.source_url)
    throw new Error("Office receipt does not bind the requested source and profile")
  const validated = await validateOfficeArtifact({
    ...input,
    raw: { profile: parsed.profile, source_url: parsed.source_url },
    deadline,
  })
  if (
    payload.source_sha !== validated.source.sha ||
    JSON.stringify(payload.runtime) !== JSON.stringify(validated.receipt.payload.runtime) ||
    JSON.stringify(payload.renderer) !== JSON.stringify(validated.receipt.payload.renderer) ||
    payload.renders.length !== validated.renders.length
  )
    throw new Error("Office receipt does not bind the final source, runtime and complete render")
  for (const [index, reference] of [...payload.renders, payload.preview].entries()) {
    const original = await AttachmentStore.readVerifiedReference({
      projectID: currentProjectID,
      url: reference.url,
      mime: index < payload.renders.length ? "image/png" : "application/pdf",
      maxBytes: limits.outputBytes,
    })
    if (original.reference.sha !== reference.sha) throw new Error("Office receipt review attachment digest mismatch")
  }
  requireOperationBudget(deadline, limits.wallClockMs, input.abort)
  const renders = reviewedWorkArtifactRenders(payload.renders, validated.renders)
  return { ...validated, renders, parsed, priorReceiptPayload: payload }
}

import z from "zod"
import { type SessionExecutionAuthority } from "@/engine/task-session-lineage"
import { type OfficeRuntimeDependencies, createOfficeRunner, WorkArtifactRuntimeError } from "../office-runtime-base"
import { Profile } from "./primitives"
import { WorkArtifactProfileRegistry, OFFICE_SPREADSHEET_PLAN_LIMITS } from "../profile-registry"
import { NativeOfficeChart } from "../office-chart"
import type { OfficePackageInspection } from "../office-package-inspection"

export type Operation = {
  raw: unknown
  executionAuthority: SessionExecutionAuthority
  abort: AbortSignal
  extra?: Record<string, unknown>
  dependencies?: OfficeRuntimeDependencies
  deadline?: number
}
export function format(profile: z.output<typeof Profile>) {
  return profile === "office.document@1" ? ("docx" as const) : ("xlsx" as const)
}
export function mime(profile: z.output<typeof Profile>) {
  return WorkArtifactProfileRegistry.require(profile).mimeTypes[0]!
}

export function documentText(text: string) {
  return text.replace(/\r\n?|\v/g, "\n")
}

const NativeWorkbook = z.object({
  path: z.literal("/"),
  type: z.literal("workbook"),
  format: z.object({ "workbook.date1904": z.boolean().optional() }),
  children: z.array(z.unknown()),
})

export async function readOfficeWorkbook(
  native: ReturnType<typeof createOfficeRunner>,
  filename: string,
  scope: "dates" | "sheets",
) {
  // One root read keeps all sheets and their chart inventories on the same
  // workbook revision. Validation only needs the date system.
  const result = await native.json(["get", filename, "/", ...(scope === "sheets" ? ["--depth", "3"] : []), "--json"])
  const workbook = z.object({ results: z.array(NativeWorkbook).length(1) }).parse(result.data).results[0]!
  // OfficeCLI omits the flag for Excel's default 1900 date system.
  return { dateSystem: workbook.format["workbook.date1904"] === true ? "1904" : "1900", sheets: workbook.children }
}

const NativeSheet = z.object({
  type: z.literal("sheet"),
  path: z.string(),
  children: z.array(
    z.union([
      z.object({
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
      }),
      z.object({ type: z.literal("chart"), path: z.string() }),
      z.object({ type: z.string(), path: z.string().optional() }).passthrough(),
    ]),
  ),
})

export function readOfficeSpreadsheetCells(
  sheet: z.output<typeof NativeSheet>,
  sheetName: string,
  values: Readonly<Record<string, number>>,
) {
  return sheet.children.flatMap((row) =>
    row.type === "row" && "children" in row && Array.isArray(row.children)
      ? row.children.map((cell) => {
          const address = cell.path.slice(`/${sheetName}/`.length)
          const numericValue = cell.format.type === "Number" ? values[address] : undefined
          return {
            address,
            value: cell.text,
            ...(Number.isFinite(numericValue) && { numericValue }),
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
          }
        })
      : [],
  )
}

export async function readOfficeSpreadsheetSheet(
  native: ReturnType<typeof createOfficeRunner>,
  filename: string,
  sheetName: string,
  node: unknown,
  worksheets: OfficePackageInspection["worksheets"],
) {
  const sheet = NativeSheet.parse(node)
  if (sheet.path !== `/${sheetName}`) throw new Error("Office spreadsheet returned a different worksheet identity")
  const stored = worksheets?.find((item) => item.name === sheetName)
  if (!stored) throw new Error(`Office spreadsheet is missing stored worksheet ${sheetName}`)
  const cells = readOfficeSpreadsheetCells(sheet, sheetName, stored.values)
  const paths = sheet.children
    .filter((node): node is { type: "chart"; path: string } => node.type === "chart" && typeof node.path === "string")
    .map((node) => node.path)
  if (paths.length > OFFICE_SPREADSHEET_PLAN_LIMITS.chartsPerSheet)
    throw new Error("Office spreadsheet chart inventory exceeds the profile limit")
  const charts: z.output<typeof NativeOfficeChart>[] = []
  for (const [index, chartPath] of paths.entries()) {
    if (chartPath !== `/${sheetName}/chart[${index + 1}]`)
      throw new Error("Office spreadsheet returned an invalid chart inventory")
    const read = await native.json(["get", filename, chartPath, "--json"])
    const chart = z.object({ results: z.array(NativeOfficeChart).length(1) }).parse(read.data).results[0]!
    if (chart.path !== chartPath) throw new Error("Office spreadsheet returned an invalid chart path")
    charts.push(chart)
  }
  return { cells, charts, ...(stored.comments && { comments: stored.comments }) }
}

export async function readOfficeDocumentComments(native: ReturnType<typeof createOfficeRunner>, filename: string) {
  const query = await native.json(["query", filename, "comment", "--json"])
  const { matches, results } = z
    .object({
      matches: z.number().int().nonnegative(),
      results: z.array(z.object({
        path: z.string(),
        type: z.literal("comment"),
        text: z.string(),
        format: z.object({
          id: z.string(),
          author: z.string().optional(),
          date: z.string().optional(),
          done: z.string().optional(),
          anchoredTo: z.string().optional(),
        }),
      })),
    })
    .parse(query.data)
  if (matches !== results.length || new Set(results.map((comment) => comment.format.id)).size !== matches)
    throw new WorkArtifactRuntimeError("Office document returned an invalid comment inventory", {
      matches,
      paths: results.map((comment) => comment.path),
    })
  return results
}

export async function readOfficeDocumentBody(
  native: ReturnType<typeof createOfficeRunner>,
  filename: string,
  elements: readonly { type: string; path: string }[],
) {
  const paths = elements.filter((element) => element.type === "table").map((element) => element.path)
  // Depth four includes the cell paragraphs of every table in a single read.
  const result = await native.json(["get", filename, "/body", "--depth", paths.length ? "4" : "1", "--json"])
  const body = z
    .object({
      results: z
        .array(
          z.object({
            type: z.literal("body"),
            children: z.array(z.object({ type: z.string(), path: z.string() }).passthrough()),
          }),
        )
        .length(1),
    })
    .parse(result.data).results[0]!
  const tables = body.children.filter((node) => node.type === "table").map(parseOfficeDocumentTable)
  if (tables.length !== paths.length || tables.some((table, index) => table.path !== paths[index]))
    throw new WorkArtifactRuntimeError("Office document table order differs from the text view", {
      paths,
      actual: tables.map((table) => table.path),
    })
  const Paragraph = z.object({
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
  })
  const paragraphs = body.children
    .filter((child) => child.type === "paragraph")
    .map((child) => Paragraph.parse(child))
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
  return { paragraphs, tables }
}

export function parseOfficeDocumentTable(node: unknown) {
  const table = z
    .object({
      path: z.string(),
      type: z.literal("table"),
      format: z.object({ rows: z.string(), cols: z.string(), colWidths: z.string() }),
      children: z.array(
        z.object({
          type: z.literal("row"),
          format: z.object({ header: z.boolean().optional(), cantSplit: z.boolean().optional() }).optional(),
          children: z.array(
            z.object({
              type: z.literal("cell"),
              format: z.object({ colspan: z.number().int().min(1).optional() }).optional(),
              children: z.array(z.object({ type: z.literal("paragraph"), text: z.string() })),
            }),
          ),
        }),
      ),
    })
    .parse(node)
  const tablePath = table.path
  const rows = table.children.map((row) => ({
    header: row.format?.header ?? false,
    keepTogether: row.format?.cantSplit ?? false,
    cells: row.children.map((cell) => cell.children.map((paragraph) => documentText(paragraph.text)).join("\n")),
  }))
  const rowLogicalCols = table.children.map((row) =>
    row.children.reduce((sum, cell) => sum + (cell.format?.colspan ?? 1), 0),
  )
  if (String(rows.length) !== table.format.rows || rowLogicalCols.some((cols) => String(cols) !== table.format.cols))
    throw new WorkArtifactRuntimeError(
      `Office document table readback has inconsistent native dimensions at ${tablePath}`,
      { table },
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
      { table },
    )
  return { path: tablePath, columns: Number(table.format.cols), columnWidthsTwips, rows }
}

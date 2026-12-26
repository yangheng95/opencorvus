import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import { z } from "zod"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { AttachmentStore } from "../../src/storage/attachment-store"
import { authorOfficeArtifact, inspectOfficeArtifact, validateOfficeArtifact } from "../../src/work-artifact/office-document"
import { defaultOfficeRuntimeDependencies, WorkArtifactRuntimeError } from "../../src/work-artifact/office-runtime-base"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"
import { prepareWorkArtifactRuntime } from "../../script/prepare-work-artifact-runtime"
import { prepareNativeOfficeBrowser } from "../fixture/office-native-browser"
import { observedNativeOfficeCli } from "../fixture/office-native-process"

await prepareWorkArtifactRuntime()
await prepareNativeOfficeBrowser(process.env.OPENCORVUS_TEST_PROCESS_ROOT!)
const dependencies = {
  ...defaultOfficeRuntimeDependencies,
  runOfficeCli: observedNativeOfficeCli(await defaultOfficeRuntimeDependencies.officeCliPath()),
}

afterAll(resetMemoryDatabase)

async function authority() {
  const session = await Session.create({ kind: "assistant", title: "Native workbook date system" })
  return {
    kind: "conversation" as const,
    sessionID: session.id,
    projectID: Instance.project.id,
    directory: Instance.directory,
  }
}

test("native 1904 inspection preserves the workbook epoch, numeric dates and literal source cells", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    // A genuine two-sheet XLSX with workbookPr.date1904=1, generated with
    // openpyxl 3.1.5 and independently read back before native qualification.
    const bytes = await fs.readFile(new URL("../fixture/work-artifact/source-dates-1904.xlsx", import.meta.url))
    const source = await AttachmentStore.write(
      Instance.project.id, bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "source-dates-1904.xlsx",
    )
    const operation = {
      raw: { profile: "office.spreadsheet@1", source_url: source.url },
      executionAuthority: await authority(),
      abort: new AbortController().signal,
      extra: { projectID: Instance.project.id },
      dependencies,
    }
    const reads: string[][] = []
    const inspected = await inspectOfficeArtifact({
      ...operation,
      dependencies: {
        ...dependencies,
        runOfficeCli: async (input) => {
          const [command, , ...args] = input.args
          const result = await dependencies.runOfficeCli(input)
          reads.push([command!, ...args])
          return result
        },
      },
    })
    expect(reads).toEqual([["view", "text", "--json"], ["get", "/", "--depth", "3", "--json"]])
    const data = z.object({
      dateSystem: z.string(),
      sheets: z.array(z.object({
        name: z.string(),
        cells: z.array(z.unknown()),
        rows: z.array(z.object({
          row: z.number().int(),
          cells: z.record(z.string(), z.string()),
        })),
      })),
    }).parse(inspected.content.data)
    expect(data.dateSystem).toBe("1904")
    expect(data.sheets.map(sheet => sheet.name)).toEqual(["原始明细", "交接说明"])
    expect(data.sheets[0]!.rows.find(row => row.row === 5)!.cells).toEqual({
      A5: "000089", B5: "44897", C5: "南仓", D5: "2", E5: "", F5: "CNY", G5: "金额待补，保持真正空白",
    })
    expect(data.sheets[0]!.cells).toEqual(expect.arrayContaining([
      { address: "A2", value: "000123", type: "InlineString", numberFormat: "General" },
      { address: "A4", value: "=A1+1", type: "InlineString", numberFormat: "General" },
      { address: "B2", value: "44895", numericValue: 44895, type: "Number", numberFormat: "yyyy-mm-dd" },
      { address: "B7", value: "44898", numericValue: 44898, type: "Number", numberFormat: "yyyy-mm-dd" },
      { address: "E3", value: "-9.5", numericValue: -9.5, type: "Number", numberFormat: "0.00;[Red]-0.00;0.00" },
      { address: "E4", value: "0", numericValue: 0, type: "Number", numberFormat: "0.00;[Red]-0.00;0.00" },
    ]))
    const failure = await validateOfficeArtifact(operation).catch(error => error)
    expect(failure).toBeInstanceOf(WorkArtifactRuntimeError)
    expect(failure.data.evidence).toEqual({
      code: "unsupported_preview_date_system", dateSystem: "1904", supportedDateSystem: "1900",
    })
    expect((await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: source.url })).bytes).toEqual(bytes)
  } })
}, 120_000)

test("new native reports expose the default 1900 system and validate every worksheet", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const operation = {
      executionAuthority: await authority(),
      abort: new AbortController().signal,
      extra: { projectID: Instance.project.id },
      dependencies,
    }
    const authored = await authorOfficeArtifact({ ...operation, raw: {
      profile: "office.spreadsheet@1", filename: "date-report.xlsx", locale: "zh-CN",
      sheets: [{ name: "明细", columns: ["编号", "公历日期", "金额", "占比", "日期序号", "数值"],
        column_widths: [14, 18, 16, 14, 18, 16],
        column_number_formats: [null, null, "$#,##0.00", "0.00%", "yyyy-mm-dd", "0.00"],
        rows: [
        ["000123", "2026-12-01", 129.5, 0.15238, 44895, 123.453],
        ["=A1+1", "2026-12-02", 0, 0, 44896, 0],
        ["000089", "2026-12-03", null, null, null, null],
      ] }],
    } })
    const input = { ...operation, raw: { profile: "office.spreadsheet@1", source_url: authored.reference.url } }
    const inspected = await inspectOfficeArtifact(input)
    const data = inspected.content.data as { dateSystem: string; sheets: Array<{ cells: unknown[] }> }
    expect(data.dateSystem).toBe("1900")
    expect(data.sheets[0]!.cells).toEqual(expect.arrayContaining([
      { address: "A3", value: "=A1+1", type: "String", numberFormat: "General" },
      { address: "B2", value: "2026-12-01", type: "String", numberFormat: "General" },
      expect.objectContaining({ address: "C2", numericValue: 129.5, numberFormat: "$#,##0.00" }),
      expect.objectContaining({ address: "D2", numericValue: 0.15238, numberFormat: "0.00%" }),
      expect.objectContaining({ address: "E2", numericValue: 44895, numberFormat: "yyyy-mm-dd" }),
      expect.objectContaining({ address: "F2", numericValue: 123.453, numberFormat: "0.00" }),
    ]))
    const validated = await validateOfficeArtifact(input)
    expect(validated.renders.map(render => render.page)).toEqual([1])
    expect(validated.preview).toMatchObject({ mime: "application/pdf" })
    expect((await AttachmentStore.readVerifiedReference({ projectID: Instance.project.id, url: validated.renders[0]!.url })).bytes.subarray(0, 8))
      .toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  } })
}, 120_000)

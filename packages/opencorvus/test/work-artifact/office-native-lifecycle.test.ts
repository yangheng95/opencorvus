import { afterAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { TextWriter, Uint8ArrayReader, ZipReader } from "@zip.js/zip.js"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { AttachmentStore } from "../../src/storage/attachment-store"
import { Process } from "../../src/util/process"
import { ReadTool } from "../../src/tool/read"
import { Tool } from "../../src/tool/tool"
import { createWorkArtifactTools } from "../../src/tool/work-artifact"
import { runPackagedWorkArtifactAcceptance } from "../../src/work-artifact/packaged-acceptance"
import {
  authorOfficeArtifact,
  inspectOfficeArtifact,
  validateOfficeArtifact,
  OfficeValidationReceiptPayload,
} from "../../src/work-artifact/office-document"
import { type OfficeRuntimeDependencies, prepareWorkArtifactRuntimeEnvironment, WorkArtifactRuntimeError } from "../../src/work-artifact/office-runtime-base"
import {
  WORK_ARTIFACT_TARGET_PACKAGE_MANIFEST,
  WorkArtifactTargetPackageManifestSchema,
  verifyWorkArtifactTargetPackageManifest,
} from "../../src/work-artifact/runtime/package-manifest"
import {
  parseWorkArtifactRuntimeLock,
  WORK_ARTIFACT_RUNTIME_LOCK_PACKAGE_PATH,
} from "../../src/work-artifact/runtime/runtime-lock"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"
import { WorkArtifactProfileRegistry } from "../../src/work-artifact/profile-registry"
import { ProjectRuntimePaths } from "../../src/project/runtime-paths"
import { withPackageQualificationWorkspace } from "../../../../script/package-build-environment"
import { observedNativeOfficeCli } from "../fixture/office-native-process"

const packageRoot = process.env.OPENCORVUS_WORK_ARTIFACT_PACKAGE_ROOT
const selectedProfile = process.env.OPENCORVUS_WORK_ARTIFACT_PROFILE
afterAll(resetMemoryDatabase)

for (const profile of ["office.document@1", "office.spreadsheet@1"] as const) {
  const nativeTest = packageRoot && (!selectedProfile || selectedProfile === profile) ? test : test.skip
  nativeTest(
    `${profile} native author, inspect, validate and receipt-authorized delivery`,
    async () => {
      const root = path.resolve(packageRoot!)
      const manifest = WorkArtifactTargetPackageManifestSchema.parse(
        JSON.parse(await fs.readFile(path.join(root, WORK_ARTIFACT_TARGET_PACKAGE_MANIFEST), "utf8")),
      )
      const lock = parseWorkArtifactRuntimeLock(
        JSON.parse(await fs.readFile(path.join(root, WORK_ARTIFACT_RUNTIME_LOCK_PACKAGE_PATH), "utf8")),
      )
      await verifyWorkArtifactTargetPackageManifest({ root, target: manifest.target, lock })
      const entry = manifest.files.find((file) => file.kind === "executable")!
      const executable = path.join(root, entry.path)
      const dependencies: OfficeRuntimeDependencies = {
        async officeCliPath() {
          return executable
        },
        async runtimeIdentity() {
          return {
            id: "officecli",
            label: `OfficeCLI v${lock.runtimes[0].version}`,
            version: lock.runtimes[0].version,
            lockRevision: manifest.runtime_lock_revision,
            packageSha: entry.sha256,
          }
        },
        runOfficeCli: observedNativeOfficeCli(executable),
      }
      await using project = await memoryDirectory()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const result = await withPackageQualificationWorkspace(
            process.env.OPENCORVUS_TEST_PROCESS_ROOT!,
            "work-artifact-native-check-",
            async (evidence) => {
              try {
                return await runPackagedWorkArtifactAcceptance({ profile, dependencies })
              } catch (error) {
                try {
                  await fs.cp(
                    ProjectRuntimePaths.attachmentBlobRoot(project.path),
                    path.join(evidence, "attachments"),
                    {
                      recursive: true,
                      errorOnExist: true,
                      force: false,
                    },
                  )
                  await fs.writeFile(
                    path.join(evidence, "failure.json"),
                    JSON.stringify(
                      {
                        profile,
                        projectID: Instance.project.id,
                        error:
                          error instanceof Error
                            ? { name: error.name, message: error.message, stack: error.stack }
                            : String(error),
                      },
                      null,
                      2,
                    ),
                  )
                } catch (retentionError) {
                  console.error("Native qualification evidence capture failed", retentionError)
                }
                throw error
              }
            },
          )
          expect({ source: result.source_sha, delivered: result.delivered_sha, display: result.display }).toEqual({
            source: result.source_sha,
            delivered: result.source_sha,
            display: "interactive-artifact",
          })
          const data = (result.content as { data: unknown }).data
          const chartSession = await Session.create({ kind: "assistant", title: "Native chart typography" })
          const chartAuthority = {
            kind: "conversation" as const, sessionID: chartSession.id, projectID: Instance.project.id, directory: project.path,
          }
          const labels = {
            chart_type: "column", title: "Amount", data_labels: true, data_label_font_size_pt: 12,
            axis_font_size_pt: 11, data_label_number_format: "#,##0.00;[Red]-#,##0.00;0.00",
          }
          const chartSheet = (amount: number) => ({
            name: "Report", columns: ["Region", "Amount"], rows: [["A", amount], ["B", -117.3], ["C", 0]],
            charts: [{ ...labels, category_column: 1, value_column: 2, end_row: 4, anchor: "D2:N18" }],
          })
          const chartSource = await authorOfficeArtifact({
            executionAuthority: chartAuthority,
            abort: new AbortController().signal,
            extra: { projectID: Instance.project.id },
            dependencies,
            raw: profile === "office.document@1"
              ? { profile, filename: "readable.docx", paragraphs: [{
                  ...labels, kind: "chart", categories: ["A", "B", "C"],
                  series: [{ name: "Amount", values: [1234.56, -117.3, 0] }], caption: "Quarterly amount",
                }, {
                  kind: "chart", chart_type: "stackedColumn", title: "Regional split", categories: ["East", "West"],
                  series: [{ name: "Local", values: [18, 2] }, { name: "Remote", values: [1, 7] }],
                  reference_line: { label: "Target", value: 12 },
                }] }
              : { profile, filename: "readable.xlsx", sheets: [chartSheet(1234.56)] },
          })
          const chartFile = AttachmentStore.resolveAbsolute(Instance.project.id, path.basename(chartSource.reference.url))!
          const chartPath = profile === "office.document@1" ? "/chart[1]" : "/Report/chart[1]"
          const nativeChart = await dependencies.runOfficeCli({
            executionAuthority: chartAuthority, args: ["get", chartFile, chartPath, "--json"],
            cwd: project.path, abort: new AbortController().signal, timeoutMs: 45_000, maxOutputBytes: 1024 * 1024,
          })
          expect(JSON.parse(nativeChart.stdout.toString()).data.results[0].format).toMatchObject({
            tickLabelPos: "low",
            dataLabels: "value", "labelFont.size": "12pt", axisFont: "11", "dataLabels.numFmt": "#,##0.00;[Red]-#,##0.00;0.00",
          })
          const aliasName = profile === "office.document@1" ? "同一图表·简报.docx" : "同一图表·报表.xlsx"
          const alias = await AttachmentStore.write(
            Instance.project.id, await fs.readFile(chartFile), chartSource.reference.mime, aliasName,
          )
          expect(alias).toMatchObject({ url: chartSource.reference.url, filename: aliasName })
          const chartInput = {
            executionAuthority: chartAuthority, abort: new AbortController().signal,
            extra: { projectID: Instance.project.id }, dependencies,
            raw: { profile, source_url: alias.url, source_filename: alias.filename },
          }
          const chartValidation = await validateOfficeArtifact(chartInput)
          expect(chartValidation.source).toEqual(alias)
          expect(chartValidation.preview.filename).toBe(
            profile === "office.document@1" ? "同一图表·简报-preview.pdf" : "同一图表·报表-preview.pdf",
          )
          expect(await AttachmentStore.readReference(Instance.project.id, path.basename(alias.url))).toEqual(chartSource.reference)
          const chartReader = await import(
            pathToFileURL(path.resolve(import.meta.dir, "../../../overlay/node_modules/pdfjs-dist/legacy/build/pdf.mjs")).href
          )
          const reviewedPreview = await fs.readFile(
            AttachmentStore.resolveAbsolute(Instance.project.id, `${chartValidation.preview.sha}.pdf`)!,
          )
          const revalidated = await validateOfficeArtifact({ ...chartInput, reviewedPreview })
          expect(revalidated.receipt.payload.renders).toEqual(chartValidation.receipt.payload.renders)
          if (profile === "office.spreadsheet@1") {
            const replacement = await authorOfficeArtifact({
              ...chartInput,
              raw: { profile, filename: "revised.xlsx", sheets: [chartSheet(9876.54)] },
            })
            await expect(validateOfficeArtifact({
              ...chartInput, reviewedPreview, raw: { profile, source_url: replacement.reference.url },
            })).rejects.toThrow("Office preview differs from reviewed page 1")
          }
          const chartPDF = await chartReader.getDocument({ data: new Uint8Array(reviewedPreview) }).promise
          try {
            const content = await (await chartPDF.getPage(1)).getTextContent()
            expect(content.items.map((item: { str?: string }) => item.str?.trim()))
              .toEqual(expect.arrayContaining(["1,234.56", "-117.30", "0.00"]))
          } finally {
            await chartPDF.destroy()
          }
          if (profile === "office.document@1") {
            const doc = await inspectOfficeArtifact({
              executionAuthority: chartAuthority,
              abort: new AbortController().signal,
              extra: { projectID: Instance.project.id },
              dependencies,
              raw: { profile, source_url: chartSource.reference.url },
            })
            expect(doc.content.data).toMatchObject({
              charts: [
                {
                  path: "/chart[1]",
                  format: { chartType: "column", categories: "A,B,C", title: "Amount", "labelFont.size": "12pt" },
                  children: [{ format: { name: "Amount", values: "1234.56,-117.3,0" } }],
                },
                {
                  path: "/chart[2]",
                  format: { chartType: "column_stacked", categories: "East,West", title: "Regional split" },
                  children: [
                    { format: { name: "Local", values: "18,2" } },
                    { format: { name: "Remote", values: "1,7" } },
                    { format: { name: "Target", values: "12,12", refLine: "true" } },
                  ],
                },
              ],
            })
          }
          if (profile === "office.spreadsheet@1") {
            const sourcePath = AttachmentStore.resolveAbsolute(Instance.project.id, `${result.source_sha}.xlsx`)!
            const originalBytes = await fs.readFile(sourcePath)
            const localPath = path.join(project.path, "已有工作簿.xlsx")
            await fs.writeFile(localPath, originalBytes, { flag: "wx" })
            const session = await Session.create({ kind: "assistant", title: "Read existing native workbook" })
            const executionAuthority = {
              kind: "conversation" as const,
              sessionID: session.id,
              projectID: Instance.project.id,
              directory: project.path,
            }
            const literalSource = await authorOfficeArtifact({
              executionAuthority,
              abort: new AbortController().signal,
              extra: { projectID: Instance.project.id },
              dependencies,
              raw: {
                profile,
                filename: "字面编号.xlsx",
                sheets: [{
                  name: "原文",
                  columns: ["'编号", "金额", "类型", "单元格"],
                  column_number_formats: [null, "0.00", null, "0.00"],
                  rows: [
                    ["'甲🙂乙", 12.45, "首引号", null],
                    ["''乙", -2.1, "双引号", true],
                    ["'", 0, "单引号", false],
                    ["'=SUM(A1:A2)", null, "公式样式", ""],
                    ["_x000D_", null, "字面编码", "\\r"],
                    ["'编号小计", null, "条件金额", { formula: { function: "SUM", column: 2, start_row: 2, end_row: 6,
                      where: { column: 1, equals: "'甲🙂乙" } } }],
                    ["'记录总数", null, "记录数量", { formula: { function: "COUNTA", column: 1, start_row: 2, end_row: 6 }, number_format: "0" }],
                    ["'虹桥", null, "最低金额", { formula: {
                      function: "MIN", source_sheet: "流水", column: 3, start_row: 4, end_row: 7,
                      where: { column: 1, equals: "虹桥", and: { column: 2, equals: "已核" } },
                    } }],
                    ["已核", null, "最高金额", {
                      expr: `=IF(D8>0,_xlfn.MAXIFS('流水'!C4:C7,'流水'!B4:B7,A10,'流水'!C4:C7,"<>"),0)`,
                    }],
                    ["已核", null, "最低金额", { expr: `_xlfn.MINIFS('流水'!C4:C7,'流水'!B4:B7,A11)` }],
                    ["_xlfn.MAXIFS(A1)", 6.3, "公式文字", { expr: 'IF(D8>0,"_xlfn.MINIFS(B3)",1)' }],
                    ["命名空间", null, "文字条件", { formula: {
                      function: "SUM", column: 2, start_row: 12, end_row: 12,
                      where: { column: 1, equals: "_xlfn.MAXIFS(A1)" },
                    } }],
                  ],
                }, {
                  name: "流水", title: "门店结算", subtitle: "本月流水\n单位为分", columns: ["门店", "状态", "金额", "已核合计"],
                  cell_styles: [{ row: 4, col: 4, fill: "#FFF8EA" }],
                  rows: [
                    ["虹桥", "已核", -204.8, { formula: {
                      function: "SUM", column: 3, start_row: 4, end_row: 9, where: { column: 2, equals: "已核" },
                    } }],
                    ["虹桥", "待核", -400], ["虹桥", "已核"], ["青浦", "已核", -500],
                    [], ["昆山", "已核", 4.8],
                    ["昆山", "退回率", 251, { expr: "C10/7610", number_format: "0.00%" }],
                    ["签名", "已填", null, { expr: "COUNTA(D7:D8)" }],
                    [],
                  ],
                }],
              },
            })
            const literalInspection = await inspectOfficeArtifact({
              executionAuthority,
              abort: new AbortController().signal,
              extra: { projectID: Instance.project.id },
              dependencies,
              raw: { profile, source_url: literalSource.reference.url },
            })
            expect(literalInspection.inspection).toMatchObject({
              storedFunctionCounts: { "_xlfn.MAXIFS": 1, "_xlfn.MINIFS": 1 },
            })
            const literalSheets = (literalInspection.content as {
              data: { sheets: Array<{ cells: Array<Record<string, unknown>> }> }
            }).data.sheets
            const apostropheCells = literalSheets[0]!.cells
            expect(literalSheets[1]!.cells.find(cell => cell.address === "A2")).toMatchObject({ value: "本月流水\n单位为分" })
            expect(literalSheets[1]!.cells.find(cell => cell.address === "D10")).toMatchObject({
              type: "Number", formula: "C10/7610", numberFormat: "0.00%", value: "3.30%",
              computedValue: "0.03298291721419185", cachedValue: "0.03298291721419185", evaluated: true,
            })
            expect(literalSheets[1]!.cells.find(cell => cell.address === "D11")).toMatchObject({
              type: "Number", formula: "COUNTA(D7:D8)", computedValue: "0", cachedValue: "0", evaluated: true,
            })
            expect(apostropheCells.find(cell => cell.address === "B3")).toMatchObject({
              type: "Number", value: "-2.1", numberFormat: "0.00",
            })
            expect(apostropheCells.find(cell => cell.address === "B4")).toMatchObject({
              type: "Number", value: "0", numberFormat: "0.00",
            })
            expect(literalSheets[1]!.cells.find(cell => cell.address === "D4")).toMatchObject({
              formula: 'SUMPRODUCT(N(B4:B9="已核")*(C4:C9+0))',
              type: "Number", computedValue: "-700", cachedValue: "-700", evaluated: true,
            })
            expect(literalSheets[1]!.cells.find(cell => cell.address === "C9")).toMatchObject({ value: "4.8", type: "Number" })
            for (const [address, value] of [
              ["A1", "'编号"], ["A2", "'甲🙂乙"], ["A3", "''乙"], ["A4", "'"],
              ["A5", "'=SUM(A1:A2)"], ["A6", "_x000D_"], ["D6", "\\r"],
            ]) expect(apostropheCells.find(cell => cell.address === address)).toMatchObject({ address, value, type: "String" })
            expect(apostropheCells.find(cell => cell.address === "D3")).toMatchObject({ value: "TRUE", type: "Boolean" })
            expect(apostropheCells.find(cell => cell.address === "D4")).toMatchObject({ value: "FALSE", type: "Boolean" })
            expect(apostropheCells.find(cell => cell.address === "D7")).toMatchObject({
              value: "12.45", type: "Number", computedValue: "12.45", evaluated: true, numberFormat: "0.00",
              formula: "SUMPRODUCT(N(A2:A6=\"'甲🙂乙\")*(B2:B6+0))",
            })
            expect(apostropheCells.find(cell => cell.address === "D8")).toMatchObject({
              value: "5", type: "Number", computedValue: "5", evaluated: true, numberFormat: "0", formula: "COUNTA(A2:A6)",
            })
            expect(apostropheCells.find(cell => cell.address === "D9")).toMatchObject({
              type: "Number", computedValue: "-204.8", evaluated: true, numberFormat: "0.00",
            })
            expect(apostropheCells.find(cell => cell.address === "D10")).toMatchObject({
              formula: `IF(D8>0,MAXIFS('流水'!C4:C7,'流水'!B4:B7,A10,'流水'!C4:C7,"<>"),0)`,
              type: "Number", computedValue: "-204.8", cachedValue: "-204.8", evaluated: true,
            })
            expect(apostropheCells.find(cell => cell.address === "D11")).toMatchObject({
              formula: `MINIFS('流水'!C4:C7,'流水'!B4:B7,A11)`,
              type: "Number", computedValue: "-500", cachedValue: "-500", evaluated: true,
            })
            expect(apostropheCells.find(cell => cell.address === "D12")).toMatchObject({
              formula: 'IF(D8>0,("_xlfn"&".MINIFS(B3)"),1)',
              value: "_xlfn.MINIFS(B3)", cachedValue: "_xlfn.MINIFS(B3)", evaluated: true,
            })
            expect(apostropheCells.find(cell => cell.address === "D13")).toMatchObject({
              computedValue: "6.3", cachedValue: "6.3", evaluated: true, numberFormat: "0.00",
            })
            const readContext: Tool.Context = {
              sessionID: session.id,
              messageID: "message_native_office_read",
              agent: "coding",
              abort: new AbortController().signal,
              messages: [],
              metadata() {},
              executionAuthority,
              executionSurface: Tool.executionSurface(["read", "work_artifact_inspect"], []),
              extra: { projectID: Instance.project.id },
            }
            const read = await ReadTool.init()
            const snapshot = await read.execute({ filePath: localPath }, readContext)
            expect(snapshot.metadata).toMatchObject({
              profile,
              source: { sha: result.source_sha, filename: "已有工作簿.xlsx" },
            })
            const source = "source" in snapshot.metadata ? snapshot.metadata.source : undefined
            if (!source || typeof source !== "object" || !("url" in source) || typeof source.url !== "string") {
              throw new Error("Expected an office snapshot source URL")
            }
            const inspected = await inspectOfficeArtifact({
              raw: { profile, source_url: source.url },
              executionAuthority,
              abort: new AbortController().signal,
              extra: { projectID: Instance.project.id },
              dependencies,
            })
            expect<unknown>(inspected.content).toEqual(result.content)
            const inspect = await createWorkArtifactTools(dependencies).inspect.init()
            const inline = await inspect.execute({ profile, source_url: literalSource.reference.url }, readContext)
            expect(JSON.parse(inline.output)).toMatchObject({
              source: { sha: literalSource.reference.sha },
              content: literalInspection.content,
              inspection: literalInspection.inspection,
              profile,
            })
            // A complete short cell record is readable on a single physical line.
            expect(inline.output.split("\n").some(line =>
              line.includes('"address": "D10"') && line.includes('"computedValue": "0.03298291721419185"'),
            )).toBe(true)
            const inspectedTool = await inspect.execute({ profile, source_url: source.url }, readContext)
            expect(inspectedTool.metadata.truncated).toBe(true)
            expect(typeof inspectedTool.metadata.outputPath).toBe("string")
            const recoveredLines: string[] = []
            let readPages = 0
            let offset = 1
            while (true) {
              const page = await read.execute(
                { filePath: String(inspectedTool.metadata.outputPath), offset, limit: 200 },
                readContext,
              )
              const count = Number(page.metadata.lines)
              expect(Number.isSafeInteger(count) && count > 0).toBe(true)
              if (!("offset" in page.metadata)) throw new Error("Expected paged text metadata")
              expect(page.metadata.offset).toBe(offset)
              const content = page.output.slice(
                page.output.indexOf("<content>") + "<content>".length,
                page.output.indexOf("</content>"),
              )
              const numbered = [...content.matchAll(/^(\d+): (.*)$/gm)]
              expect(numbered.map((line) => Number(line[1]))).toEqual(
                Array.from({ length: count }, (_, index) => offset + index),
              )
              recoveredLines.push(...numbered.map((line) => line[2]!))
              readPages++
              offset += count
              if (offset > Number(page.metadata.totalLines)) break
            }
            expect(readPages).toBeGreaterThan(1)
            expect(JSON.parse(recoveredLines.join("\n"))).toMatchObject({
              source: { sha: result.source_sha },
              content: result.content,
            })
            expect(await fs.readFile(localPath)).toEqual(originalBytes)
            for (const [columnPath, expectedWidth] of [
              ["/工时汇总/col[A]", undefined],
              ["/原文匹配/col[B]", 12],
            ] as const) {
              const column = JSON.parse(
                (
                  await Process.runHost(
                    [
                      executable,
                      "get",
                      AttachmentStore.resolveAbsolute(Instance.project.id, `${result.source_sha}.xlsx`)!,
                      columnPath,
                      "--depth",
                      "0",
                      "--json",
                    ],
                    {
                      cwd: project.path,
                      env: await prepareWorkArtifactRuntimeEnvironment(project.path),
                      timeoutMs: 30_000,
                      maxOutputBytes: 100_000,
                      inactivityTimeoutMs: 30_000,
                    },
                  )
                ).stdout.toString(),
              )
              expect(column.data.results[0].format.customWidth).toBe(true)
              if (expectedWidth === undefined) expect(column.data.results[0].format.width).toBeGreaterThan(10)
              else expect(column.data.results[0].format.width).toBe(expectedWidth)
            }
            const sheets = (
              data as { sheets: Array<{ name: string; rows: Array<{ row: number; cells: Record<string, string> }> }> }
            ).sheets
            expect(sheets.map((sheet) => sheet.name)).toEqual([
              "跨表汇总",
              "工时汇总",
              "类型",
              "金额",
              "原生汇总",
              "分类汇总",
              "原文匹配",
              "类型 状'态",
            ])
            const charts = (data as {
              sheets: Array<{ charts: Array<{ path: string; format: Record<string, unknown>; children: Array<{ format: Record<string, unknown> }> }> }>
            }).sheets
            for (const [index, sheetName, sheetReference, chartType, title, anchor, categoryColumn, valueColumn, endRow, values] of [
              [0, "跨表汇总", "跨表汇总", "column", "跨表原生金额", "A29:H41", "A", "C", 8, "17.65,17.3,6.35,-4.85,-1.15,0,0"],
              [3, "金额", "金额", "scatter", "数值坐标复核", "A8:L25", "F", "C", 5, "15.2,-6,0,2.1"],
              [7, "类型 状'态", "'类型 状''态'", "line", "带符号金额与零", "A18:H34", "A", "D", 7, "15.2,-4.85,0,6.35,-1.15,2.1"],
            ] as const) {
              const chart = charts[index]!.charts[0]!
              expect(chart.path).toBe(`/${sheetName}/chart[1]`)
              expect(chart.format).toMatchObject({ chartType, title, anchor, "title.lang": "zh-CN", seriesCount: 1 })
              expect(chart.children[0]!.format).toMatchObject({
                values,
                categoriesRef: `${sheetReference}!$${categoryColumn}$2:$${categoryColumn}$${endRow}`,
                valuesRef: `${sheetReference}!$${valueColumn}$2:$${valueColumn}$${endRow}`,
              })
              if (chartType === "scatter") {
                expect(chart.format.scatterStyle).toBe("marker")
                expect(String(chart.format.categories).split(",").map(Number)).toEqual([1e-7, -0.5, 0, 17.5])
                expect(String(chart.children[0]!.format.x).split(",").map(Number)).toEqual([1e-7, -0.5, 0, 17.5])
              }
            }
            expect(sheets[1]!.rows.find((row) => row.row === 6)?.cells).toEqual({
              A6: "合计",
              B6: "36",
              C6: "25",
              D6: "-11",
            })
            expect(sheets[2]!.rows.find((row) => row.row === 2)?.cells).toEqual({
              A2: "001",
              B2: "=1+1\n第二行\t原文",
              C2: "TRUE",
            })
            expect(sheets[2]!.rows.find((row) => row.row === 3)?.cells).toEqual({
              A3: "002",
              B3: "工时",
              C3: "FALSE",
              D3: "  正常  ",
            })
            expect(sheets[2]!.rows.find((row) => row.row === 4)?.cells).toEqual({ A4: "2", B4: "2", C4: "2", D4: "1" })
            expect(sheets[2]!.rows.find((row) => row.row === 5)?.cells).toEqual({ A5: "1" })
            expect(sheets[2]!.rows.find((row) => row.row === 6)?.cells).toEqual({
              A6: "单格布尔计数",
              B6: "1",
              C6: "1",
              D6: "0",
            })
            const amountCells = (
              data as {
                sheets: Array<{ cells: Array<{ address: string; value: string; numericValue?: number; type: string; numberFormat: string }> }>
              }
            ).sheets[3]!.cells
            expect(amountCells.filter((cell) => cell.address.startsWith("C"))).toEqual([
              { address: "C1", value: "金额", type: "String", numberFormat: "General" },
              { address: "C2", value: "15.2", numericValue: 15.2, type: "Number", numberFormat: "0.00;[Red]-0.00;0.00" },
              { address: "C3", value: "-6", numericValue: -6, type: "Number", numberFormat: "0.00;[Red]-0.00;0.00" },
              { address: "C4", value: "0", numericValue: 0, type: "Number", numberFormat: "0.00;[Red]-0.00;0.00" },
              { address: "C5", value: "2.1", numericValue: 2.1, type: "Number", numberFormat: "0.00;[Red]-0.00;0.00" },
            ])
            expect(amountCells.filter((cell) => ["A2", "D2", "D5", "E2", "E3"].includes(cell.address))).toEqual([
              { address: "A2", value: "001", type: "String", numberFormat: "General" },
              { address: "D2", value: "3", numericValue: 3, type: "Number", numberFormat: "0" },
              { address: "E2", value: "=1+1", type: "String", numberFormat: "General" },
              { address: "E3", value: "TRUE", type: "Boolean", numberFormat: "General" },
              { address: "D5", value: "0", numericValue: 0, type: "Number", numberFormat: "0" },
            ])
            expect(sheets[4]!.rows.find((row) => row.row === 8)?.cells).toEqual({
              B8: "17.65",
              C8: "6",
              D8: "0",
              E8: "0",
              F8: "2.94166666666667",
              G8: "-4.85",
              H8: "15.2",
            })
            expect((data as { sheets: Array<{ cells: Array<Record<string, unknown>> }> }).sheets[4]!.cells
              .find((cell) => cell.address === "G8")).toMatchObject({
              address: "G8", value: "-4.85", type: "Number",
              formula: "MIN(A2:A7)", computedValue: "-4.85", cachedValue: "-4.85", evaluated: true,
              numberFormat: "0.00;[Red]-0.00;0.00",
            })
            const formulaCells = (
              data as {
                sheets: Array<{
                  cells: Array<{
                    address: string
                    value: string
                    type: string
                    numberFormat: string
                    formula?: string
                    computedValue?: string
                    evaluated?: boolean
                  }>
                }>
              }
            ).sheets[4]!.cells.filter((cell) => ["B8", "C8", "D8", "E8", "F8"].includes(cell.address))
            expect(
              formulaCells.map(({ address, value, type, numberFormat, formula, computedValue, evaluated }) => ({
                address,
                value,
                type,
                numberFormat,
                formula,
                computedValue,
                evaluated,
              })),
            ).toEqual([
              {
                address: "B8",
                value: "17.65",
                type: "Number",
                numberFormat: "0.00",
                formula: "SUM(A2:A7)",
                computedValue: "17.65",
                evaluated: true,
              },
              {
                address: "C8",
                value: "6",
                type: "Number",
                numberFormat: "0",
                formula: "COUNT(A2:A7)",
                computedValue: "6",
                evaluated: true,
              },
              {
                address: "D8",
                value: "0",
                type: "Number",
                numberFormat: "0.00",
                formula: "SUM(D2:D7)",
                computedValue: "0",
                evaluated: true,
              },
              {
                address: "E8",
                value: "0",
                type: "Number",
                numberFormat: "0",
                formula: "COUNT(E2:E7)",
                computedValue: "0",
                evaluated: true,
              },
              {
                address: "F8",
                value: expect.any(String),
                type: "Number",
                numberFormat: "0.00",
                formula: "AVERAGE(A2:A7)",
                computedValue: expect.any(String),
                evaluated: true,
              },
            ])
            expect(
              sheets[5]!.rows
                .filter((row) => row.row >= 8)
                .map(({ row, cells }) => [cells[`C${row}`], cells[`D${row}`], cells[`E${row}`]]),
            ).toEqual([
              ["普通订单", "23.65", "3"],
              ["退款", "-6", "2"],
              ["免费样品", "0", "1"],
              ["未出现", "0", "0"],
            ])
            expect(
              sheets[6]!.rows
                .filter((row) => row.row >= 17)
                .map(({ row, cells }) => [cells[`C${row}`], cells[`D${row}`], cells[`E${row}`]]),
            ).toEqual([
              ["A*B", "1", "1"],
              ["A?B", "4", "1"],
              ["A~B", "8", "1"],
              ['含"引号', "16", "1"],
              [" 退款 ", "32", "1"],
              ["001", "64", "1"],
              ["1", "128", "1"],
              ["ABC", "768", "2"],
              ["退款", "-6", "2"],
              ["=退款", "1024", "1"],
              [">退款", "2048", "1"],
              ["不存在", "0", "0"],
              ["单条A*B", "1", "1"],
            ])
            const literalCells = (data as { sheets: Array<{ cells: Array<Record<string, unknown>> }> }).sheets[6]!.cells
            for (const [address, value, formula, numberFormat] of [
              ["D17", "1", 'SUMPRODUCT(N(A2:A16="A*B")*(B2:B16+0))', "0.00"],
              ["D20", "16", 'SUMPRODUCT(N(A2:A16="含""引号")*(B2:B16+0))', "0.00"],
              ["D25", "-6", 'SUMPRODUCT(N(A2:A16="退款")*(B2:B16+0))', "0.00"],
              ["E25", "2", 'SUMPRODUCT(N(A2:A16="退款")*N(ISNUMBER(B2:B16)))', "0"],
            ])
              expect(literalCells.find((cell) => cell.address === address)).toMatchObject({
                address,
                value,
                computedValue: value,
                formula,
                numberFormat,
                type: "Number",
                evaluated: true,
              })
            const combined = (data as { sheets: Array<{ cells: Array<Record<string, unknown>> }> }).sheets[7]!.cells
            for (const [row, category, status, amount, count] of [
              [10, "普通订单", "已结算", "17.3", "2"],
              [11, "普通订单", "待结算", "6.35", "1"],
              [12, "退款", "已处理", "-4.85", "2"],
              [13, "退款", "待处理", "-1.15", "1"],
              [14, "免费样品", "已结算", "0", "1"],
              [15, "未出现", "已结算", "0", "0"],
            ] as const) {
              for (const [column, value, conversion, numberFormat] of [
                ["G", amount, "(D2:D9+0)", "0.00"],
                ["H", count, "N(ISNUMBER(D2:D9))", "0"],
              ])
                expect(combined.find((cell) => cell.address === `${column}${row}`)).toMatchObject({
                  address: `${column}${row}`,
                  value,
                  computedValue: value,
                  type: "Number",
                  evaluated: true,
                  numberFormat,
                  formula: `SUMPRODUCT(N(B2:B9="${category}")*N(C2:C9="${status}")*${conversion})`,
                })
            }
            expect(combined.find((cell) => cell.address === "G16")).toMatchObject({
              value: "17.65",
              computedValue: "17.65",
              formula: "SUM(D2:D9)",
              evaluated: true,
            })
            expect(combined.find((cell) => cell.address === "H16")).toMatchObject({
              value: "7",
              computedValue: "7",
              formula: "COUNT(D2:D9)",
              evaluated: true,
            })
            const crossSheet = (data as { sheets: Array<{ cells: Array<Record<string, unknown>> }> }).sheets[0]!.cells
            const numericValues = "'类型 状''态'!D2:D9"
            const numeric = (compare: string, value: number) => `N(ISNUMBER(${numericValues}))*N(${numericValues}${compare}${value})`
            const numericCases: Array<readonly [number, string, string, string, number | undefined, string, string, number?]> = [
              [14, numeric(">", 0), "23.65", "3", 23.65 / 3, "2.1", "15.2"],
              [15, numeric("=", 0), "0", "2", 0, "0", "0"],
              [16, numeric("<", 0), "-6", "2", -3, "-4.85", "-1.15"],
              [17, numeric(">=", 6.35), "21.55", "2", 10.775, "6.35", "15.2"],
              [18, numeric("<=", -1.15), "-6", "2", -3, "-4.85", "-1.15"],
              [19, numeric("<>", 0), "17.65", "5", 3.53, "-4.85", "15.2"],
              [20, `${numeric(">=", 5)}*${numeric("<", 15)}`, "6.35", "1", 6.35, "6.35", "6.35"],
              [21, `N('类型 状''态'!C2:C9="已结算")*${numeric(">", 0)}`, "17.3", "2", 8.65, "2.1", "15.2"],
              [22, `${numeric(">", 0)}*N('类型 状''态'!C2:C9="已结算")`, "17.3", "2", 8.65, "2.1", "15.2"],
              [23, "N(ISNUMBER('类型 状''态'!D5))*N('类型 状''态'!D5>5)", "6.35", "1", 6.35, "6.35", "6.35", 5],
              [24, "N(ISNUMBER('类型 状''态'!D4))*N('类型 状''态'!D4=0)", "0", "1", 0, "0", "0", 4],
              [25, "N(ISNUMBER('类型 状''态'!D8))*N('类型 状''态'!D8=0)", "0", "0", undefined, "0", "0", 8],
              [26, numeric(">=", 1e-7), "23.65", "3", 23.65 / 3, "2.1", "15.2"],
              [27, numeric(">", 100), "0", "0", undefined, "0", "0"],
            ]
            for (const [row, selected, amount, count, mean, minimum, maximum, sourceRow] of numericCases) {
              const values = sourceRow === undefined ? numericValues : `'类型 状''态'!D${sourceRow}`
              const fullRange = sourceRow === undefined ? numericValues : `${values}:D${sourceRow}`
              const identifiers = sourceRow === undefined ? "'类型 状''态'!A2:A9" : `'类型 状''态'!A${sourceRow}`
              const sum = `SUMPRODUCT(${selected}*(${values}+0))`
              const numericCount = `SUMPRODUCT(${selected}*N(ISNUMBER(${values})))`
              for (const [column, expected, formula, numberFormat] of [
                ["C", Number(amount), sum, "0.00"],
                ["D", Number(count), numericCount, "0"],
                ["E", Number(count), `SUMPRODUCT(${selected}*N(NOT(ISBLANK(${identifiers}))))`, "0"],
                ["F", mean, `${sum}/${numericCount}`, "0.00"],
                ["G", Number(minimum), `MIN(FILTER(${fullRange},${selected}*N(ISNUMBER(${values})),0))`, "0.00"],
                ["H", Number(maximum), `MAX(FILTER(${fullRange},${selected}*N(ISNUMBER(${values})),0))`, "0.00"],
              ] as const) {
                if (expected === undefined) continue
                const actual = crossSheet.find(cell => cell.address === `${column}${row}`)!
                expect(actual).toMatchObject({ address: `${column}${row}`, formula, type: "Number", evaluated: true, numberFormat })
                expect(Number(actual.computedValue)).toBeCloseTo(expected, 12)
                expect(actual.value).toBe(actual.computedValue)
                expect(Number(actual.cachedValue)).toBe(Number(actual.computedValue))
              }
            }
            for (const [row, category, status, amount, count, records] of [
              [2, "全部", "全部", "17.65", "7", "8"],
              [3, "普通订单", "已结算", "17.3", "2", "3"],
              [4, "普通订单", "待结算", "6.35", "1", "1"],
              [5, "退款", "已处理", "-4.85", "2", "2"],
              [6, "退款", "待处理", "-1.15", "1", "1"],
              [7, "免费样品", "已结算", "0", "1", "1"],
              [8, "未出现", "已结算", "0", "0", "0"],
            ] as const) {
              for (const [column, value, operation, conversion, numberFormat] of [
                ["C", amount, "SUM", "('类型 状''态'!D2:D9+0)", "0.00"],
                ["D", count, "COUNT", "N(ISNUMBER('类型 状''态'!D2:D9))", "0"],
                ["E", records, "COUNTA", "N(NOT(ISBLANK('类型 状''态'!A2:A9)))", "0"],
              ])
                expect(crossSheet.find((cell) => cell.address === `${column}${row}`)).toMatchObject({
                  address: `${column}${row}`,
                  value,
                  cachedValue: value,
                  computedValue: value,
                  type: "Number",
                  evaluated: true,
                  numberFormat,
                  formula:
                    row === 2
                      ? `${operation}('类型 状''态'!${operation === "COUNTA" ? "A2:A9" : "D2:D9"})`
                      : `SUMPRODUCT(N('类型 状''态'!B2:B9="${category}")*N('类型 状''态'!C2:C9="${status}")*${conversion})`,
                })
            }
            for (const [row, category, status, sourceRow, amount, count, records] of [
              [10, "普通订单", "已结算", 2, "15.2", "1", "1"],
              [11, "退款", "已处理", 2, "0", "0", "0"],
              [12, "免费样品", "已结算", 4, "0", "1", "1"],
              [13, "普通订单", "已结算", 8, "0", "0", "1"],
            ] as const) {
              const selected = `N('类型 状''态'!B${sourceRow}="${category}")*N('类型 状''态'!C${sourceRow}="${status}")`
              for (const [column, expected, conversion, numberFormat] of [
                ["C", amount, `('类型 状''态'!D${sourceRow}+0)`, "0.00"],
                ["D", count, `N(ISNUMBER('类型 状''态'!D${sourceRow}))`, "0"],
                ["E", records, `N(NOT(ISBLANK('类型 状''态'!A${sourceRow})))`, "0"],
              ])
                expect(crossSheet.find((cell) => cell.address === `${column}${row}`)).toMatchObject({
                  address: `${column}${row}`,
                  value: expected,
                  computedValue: expected,
                  cachedValue: expected,
                  type: "Number",
                  evaluated: true,
                  numberFormat,
                  formula: `SUMPRODUCT(${selected}*${conversion})`,
                })
            }
            for (const [sheetIndex, address, expected] of [
              [0, "F2", 17.65 / 7],
              [0, "F3", 8.65],
              [0, "F4", 6.35],
              [0, "F5", -2.425],
              [0, "F6", -1.15],
              [0, "F7", 0],
              [0, "F9", 23.65 / 3],
              [4, "F8", 17.65 / 6],
              [5, "F8", 23.65 / 3],
              [5, "F9", -3],
              [5, "F10", 0],
              [6, "F17", 1],
              [6, "F18", 4],
              [6, "F19", 8],
              [6, "F20", 16],
              [6, "F21", 32],
              [6, "F22", 64],
              [6, "F23", 128],
              [6, "F24", 384],
              [6, "F25", -3],
              [6, "F26", 1024],
              [6, "F27", 2048],
              [0, "F10", 15.2],
              [0, "F12", 0],
              [6, "F29", 1],
            ] as const) {
              const actual = (data as { sheets: Array<{ cells: Array<Record<string, unknown>> }> }).sheets[
                sheetIndex
              ]!.cells.find((cell) => cell.address === address)!
              expect(actual).toMatchObject({ address, type: "Number", evaluated: true, numberFormat: "0.00" })
              expect(Number(actual.computedValue)).toBeCloseTo(expected, 12)
              expect(actual.value).toBe(actual.computedValue)
              expect(Number(actual.cachedValue)).toBe(Number(actual.computedValue))
            }
            const extremaCases: Array<readonly [number, string, number]> = [
              ...(
                [
                  [2, -4.85, 15.2],
                  [3, 2.1, 15.2],
                  [4, 6.35, 6.35],
                  [5, -4.85, 0],
                  [6, -1.15, -1.15],
                  [7, 0, 0],
                  [8, 0, 0],
                  [9, 2.1, 15.2],
                  [10, 15.2, 15.2],
                  [11, 0, 0],
                  [12, 0, 0],
                  [13, 0, 0],
                ] as const
              ).flatMap(
                ([row, min, max]) =>
                  [
                    [0, `G${row}`, min],
                    [0, `H${row}`, max],
                  ] as const,
              ),
              [4, "H8", 15.2],
              [4, "G9", 0],
              [4, "H9", 0],
              [4, "G10", 15.2],
              [4, "H10", -4.85],
              [5, "G8", 2.1],
              [5, "H8", 15.2],
              [5, "G9", -4.85],
              [5, "H9", -1.15],
              [5, "G10", 0],
              [5, "H10", 0],
              [5, "G11", 0],
              [5, "H11", 0],
              ...(
                [
                  [17, 1, 1],
                  [18, 4, 4],
                  [19, 8, 8],
                  [20, 16, 16],
                  [21, 32, 32],
                  [22, 64, 64],
                  [23, 128, 128],
                  [24, 256, 512],
                  [25, -6, 0],
                  [26, 1024, 1024],
                  [27, 2048, 2048],
                  [28, 0, 0],
                  [29, 1, 1],
                ] as const
              ).flatMap(
                ([row, min, max]) =>
                  [
                    [6, `G${row}`, min],
                    [6, `H${row}`, max],
                  ] as const,
              ),
            ]
            for (const [sheetIndex, address, expected] of extremaCases) {
              const actual = (data as { sheets: Array<{ cells: Array<Record<string, unknown>> }> }).sheets[
                sheetIndex
              ]!.cells.find((cell) => cell.address === address)!
              expect(actual).toMatchObject({ address, type: "Number", evaluated: true, numberFormat: "0.00" })
              expect(Number(actual.computedValue)).toBe(expected)
              expect(actual.value).toBe(actual.computedValue)
              expect(Number(actual.cachedValue)).toBe(expected)
              expect(String(actual.formula).startsWith(`${address.startsWith("G") ? "MIN" : "MAX"}(`)).toBe(true)
            }
            expect(
              (data as { sheets: Array<{ cells: Array<Record<string, unknown>> }> }).sheets[0]!.cells.find(
                (cell) => cell.address === "G10",
              ),
            ).toMatchObject({
              formula:
                "MIN(FILTER('类型 状''态'!D2:D2,N('类型 状''态'!B2=\"普通订单\")*N('类型 状''态'!C2=\"已结算\")*N(ISNUMBER('类型 状''态'!D2)),0))",
              computedValue: "15.2",
              cachedValue: "15.2",
            })
            for (const [amount, where, type, value, evaluated] of [
              [8.4, { column: 1, equals: "退款" }, "Error", "#DIV/0!", true],
              [null, undefined, "Number", "#OCLI_NOTEVAL!", false],
            ] as const) {
              const error = await authorOfficeArtifact({
                raw: {
                  profile,
                  filename: "无数值平均.xlsx",
                  sheets: [
                    {
                      name: "无数值",
                      columns: ["类型", "金额", "平均"],
                      rows: [
                        ["普通订单", amount, null],
                        [
                          null,
                          null,
                          {
                            formula: {
                              function: "AVERAGE",
                              column: 2,
                              start_row: 2,
                              end_row: 2,
                              ...(where ? { where } : {}),
                            },
                          },
                        ],
                      ],
                    },
                  ],
                },
                executionAuthority,
                abort: new AbortController().signal,
                extra: { projectID: Instance.project.id },
                dependencies,
              }).catch((error: unknown) => error)
              expect(error).toBeInstanceOf(WorkArtifactRuntimeError)
              expect((error as WorkArtifactRuntimeError).toObject()).toMatchObject({
                name: "WorkArtifactRuntimeError",
                data: { evidence: { actual: { address: "C3", type, value, evaluated } } },
              })
            }
            const receipt = OfficeValidationReceiptPayload.parse(
              JSON.parse(
                await fs.readFile(
                  AttachmentStore.resolveAbsolute(Instance.project.id, `${result.receipt_sha}.json`)!,
                  "utf8",
                ),
              ),
            )
            expect(receipt.renderer.version.split("; ")[1]).toBe("xlsx-layout@11")
            const pdfjs = await import(
              pathToFileURL(
                path.resolve(import.meta.dir, "../../../overlay/node_modules/pdfjs-dist/legacy/build/pdf.mjs"),
              ).href
            )
            const previewPDF = await pdfjs.getDocument({
              data: new Uint8Array(await fs.readFile(
                AttachmentStore.resolveAbsolute(Instance.project.id, path.basename(receipt.preview.url))!,
              )),
            }).promise
            try {
              expect(previewPDF.numPages).toBe(receipt.renders.length)
              const outline = await previewPDF.getOutline()
              const firstPageText = await (await previewPDF.getPage(1)).getTextContent()
              const outlineObservation = {
                observation: "native workbook PDF text and outline",
                platform: process.platform,
                arch: process.arch,
                renderer: receipt.renderer,
                outlineTitles: outline?.map((item: { title: string }) => item.title),
                firstPageText: firstPageText.items.map((item: { str?: string }) => item.str ?? ""),
                textStyles: firstPageText.styles,
              }
              console.log(JSON.stringify(outlineObservation))
              await withPackageQualificationWorkspace(
                process.env.OPENCORVUS_TEST_PROCESS_ROOT!,
                "office-pdf-outline-",
                async (evidence) => {
                  await fs.copyFile(
                    AttachmentStore.resolveAbsolute(Instance.project.id, path.basename(receipt.preview.url))!,
                    path.join(evidence, "workbook-preview.pdf"),
                  )
                  await fs.writeFile(path.join(evidence, "observation.json"), JSON.stringify(outlineObservation, null, 2))
                  expect(outline?.map((item: { title: string }) => item.title)).toEqual(sheets.map((sheet) => sheet.name))
                },
              )
              for (const [index, item] of outline!.entries()) {
                const destination = typeof item.dest === "string"
                  ? await previewPDF.getDestination(item.dest)
                  : item.dest
                expect(await previewPDF.getPageIndex(destination![0])).toBe(index)
              }
              for (const render of receipt.renders) {
                const page = await previewPDF.getPage(render.page)
                const image = await fs.readFile(
                  AttachmentStore.resolveAbsolute(Instance.project.id, path.basename(render.url))!,
                )
                expect(Math.abs(page.view[2] - page.view[0] - (image.readUInt32BE(16) + 32) * 0.75)).toBeLessThan(1)
                expect(Math.abs(page.view[3] - page.view[1] - (image.readUInt32BE(20) + 32) * 0.75)).toBeLessThan(1)
              }
              const amountText = await (await previewPDF.getPage(4)).getTextContent({ disableNormalization: true })
              expect(amountText.items.map((item: { str?: string }) => item.str ?? "").join("")).toContain("金额")
              for (const value of ["15.20", "-6.00", "0.00", "2.10"]) {
                const item = amountText.items.find((item: { str?: string }) => item.str?.trim() === value)
                expect(item).toMatchObject({ str: value })
                expect(Math.abs(item.transform[3] - 11)).toBeLessThan(0.02)
              }
            } finally {
              await previewPDF.destroy()
            }
            const evidenceDirectory = process.env.OPENCORVUS_WORK_ARTIFACT_REVIEW_DIR
            if (evidenceDirectory) {
              await fs.mkdir(evidenceDirectory, { recursive: true })
              for (const [url, filename] of [
                [receipt.source_url, "native-formats.xlsx"],
                [receipt.preview.url, "native-formats.pdf"],
                ...receipt.renders.map((render) => [render.url, `native-sheet-${render.page}.png`]),
              ])
                await fs.copyFile(
                  AttachmentStore.resolveAbsolute(Instance.project.id, path.basename(url!))!,
                  path.join(evidenceDirectory, filename!),
                )
              await fs.writeFile(
                path.join(evidenceDirectory, "native-readback.json"),
                JSON.stringify({ data, receipt }, null, 2) + "\n",
              )
            }
          } else {
            const document = data as {
              elements: Array<{ type: string; text: string }>
              paragraphs: Array<{
                text: string
                numbering?: { numId: string; level: string; format: string; style: string; start: number }
              }>
              tables: Array<{
                columns: number
                columnWidthsTwips: number[]
                rows: Array<{ header: boolean; keepTogether: boolean; cells: string[] }>
              }>
            }
            expect(document.elements.slice(0, 6).map((element) => element.text)).toEqual([
              "工时周报",
              "本周进展",
              "四模块进展：设计完成、实现完成、验证进行中、交付待确认。",
              "计划36小时，实际25小时，差值−11小时。",
              "来源 sales.csv，净金额35.60；退款金额-2.05。",
              "换行首行\v第二行\v\v第三行\t制表符\v",
            ])
            expect(document.elements.slice(6).map((element) => ({ type: element.type, text: element.text }))).toEqual([
              { type: "paragraph", text: "第一组原生核对步骤" },
              { type: "paragraph", text: "1. 核对原始编号与金额。" },
              { type: "paragraph", text: "2. 1. 原文字面前缀\v第二行\t制表符\\原文" },
              { type: "paragraph", text: "第二组独立编号步骤" },
              { type: "paragraph", text: "1. 保留原始单据。" },
              { type: "paragraph", text: "2. 交接完成记录留空。" },
              { type: "paragraph", text: "• 退款保留负号。" },
              { type: "paragraph", text: "• 免费样品保留0.00。" },
              { type: "paragraph", text: "原生单元格核对" },
              { type: "table", text: "[Table: 4 rows]" },
              { type: "paragraph", text: "两表之间的原始正文。" },
              { type: "table", text: "[Table: 3 rows]" },
              { type: "paragraph", text: "表后原始内容完整结束。" },
            ])
            const listParagraphs = document.paragraphs.filter((paragraph) => paragraph.numbering)
            expect(listParagraphs.map((paragraph) => paragraph.text)).toEqual([
              "核对原始编号与金额。",
              "1. 原文字面前缀\n第二行\t制表符\\原文",
              "保留原始单据。",
              "交接完成记录留空。",
              "退款保留负号。",
              "免费样品保留0.00。",
            ])
            const groupIDs = [0, 2, 4].map((index) => listParagraphs[index]!.numbering!.numId)
            expect(new Set(groupIDs).size).toBe(3)
            expect(listParagraphs.map((paragraph) => paragraph.numbering)).toEqual([
              ...[0, 1].flatMap((group) =>
                Array.from({ length: 2 }, () => ({
                  numId: groupIDs[group],
                  level: "0",
                  format: "decimal",
                  style: "ordered",
                  start: 1,
                })),
              ),
              ...Array.from({ length: 2 }, () => ({
                numId: groupIDs[2],
                level: "0",
                format: "bullet",
                style: "bullet",
                start: 1,
              })),
            ])
            expect(document.tables.map((table) => ({ columns: table.columns, rows: table.rows }))).toEqual([
              {
                columns: 3,
                rows: [
                  { header: true, keepTogether: true, cells: ["记录编号", "类型与原文", "金额"] },
                  { header: false, keepTogether: true, cells: ["001", '中文逗号,分号;与"引号"', "-4.85"] },
                  { header: false, keepTogether: true, cells: ["N03", "首行\n第二行\t制表符\\原文", "0.00"] },
                  { header: false, keepTogether: true, cells: ["N04", "", "6.35"] },
                ],
              },
              {
                columns: 2,
                rows: [
                  { header: true, keepTogether: true, cells: ["核对项", "字面值"] },
                  { header: false, keepTogether: true, cells: ["免费样品", "0.00"] },
                  { header: false, keepTogether: true, cells: ["退款", "-4.85"] },
                ],
              },
            ])
            expect(document.tables.map((table) => table.columnWidthsTwips)).toEqual([
              [1800, 4904, 1600],
              [2304, 6000],
            ])
            const sourcePath = AttachmentStore.resolveAbsolute(Instance.project.id, `${result.source_sha}.docx`)!
            const zip = new ZipReader(new Uint8ArrayReader(Uint8Array.from(await fs.readFile(sourcePath))))
            try {
              const entries = await zip.getEntries()
              const entry = entries.find((entry) => entry.filename === "word/document.xml")!
              const xml = await entry.getData!(new TextWriter())
              const paragraphs = [...xml.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)].map((match) => match[0])
              for (const paragraph of paragraphs.slice(0, 2)) {
                expect(paragraph).toMatch(/<w:keepNext(?:\s+w:val="(?:true|1|on)")?\s*\/>/)
                expect(paragraph).toMatch(/<w:keepLines(?:\s+w:val="(?:true|1|on)")?\s*\/>/)
              }
              expect(paragraphs[5]!.match(/<w:br\s*\/>/g)?.length).toBe(4)
              expect(paragraphs[5]!.match(/<w:tab\s*\/>/g)?.length).toBe(1)
              expect(xml.match(/<w:tbl\b/g)?.length).toBe(2)
              expect(xml.match(/<w:tblHeader\s*\/>/g)?.length).toBe(2)
              const numbered = paragraphs.filter((paragraph) => /<w:numPr>/.test(paragraph))
              expect(numbered.length).toBe(6)
              expect(numbered.map((paragraph) => paragraph.match(/<w:numId w:val="([0-9]+)"/)![1])).toEqual(
                groupIDs.flatMap((id) => [id, id]),
              )
              for (const paragraph of numbered) expect(paragraph).toMatch(/<w:ilvl w:val="0"\s*\/>/)
              const numbering = await entries.find((entry) => entry.filename === "word/numbering.xml")!.getData!(
                new TextWriter(),
              )
              expect(numbering.match(/<w:numFmt w:val="decimal"\s*\/>/g)!.length).toBeGreaterThanOrEqual(2)
              expect(numbering.match(/<w:numFmt w:val="bullet"\s*\/>/g)!.length).toBeGreaterThanOrEqual(1)
            } finally {
              await zip.close()
            }

            // Native document acceptance, not a product UI/browser test: the
            // output is an editable DOCX, rendered PNGs and a searchable PDF.
            const paragraphs = [
              { kind: "title", text: "Pagination acceptance" },
              {
                kind: "paragraph",
                text: Array.from(
                  { length: 55 },
                  (_, index) =>
                    `Opening ${index + 1}: This paragraph keeps every original sentence in its supplied order.`,
                ).join(" "),
              },
              { kind: "heading", text: "Review details" },
              { kind: "heading", text: "Continuous heading" },
              {
                kind: "paragraph",
                text: Array.from(
                  { length: 80 },
                  (_, index) =>
                    `Entry ${index + 1}: Long paragraphs flow across pages with all source characters preserved.`,
                ).join(" "),
              },
              { kind: "heading", text: "Closing review" },
              { kind: "paragraph", text: "昆山、青浦、山南的发货金额" },
              { kind: "paragraph", text: "The final body ends here, with the source total 35.60 and refund -2.05." },
            ] as const
            const session = await Session.create({ kind: "orchestrator", title: "Native pagination acceptance" })
            const operation = {
              executionAuthority: {
                kind: "conversation" as const,
                sessionID: session.id,
                projectID: Instance.project.id,
                directory: project.path,
              },
              abort: new AbortController().signal,
              extra: { projectID: Instance.project.id },
              dependencies,
            }
            const authored = await authorOfficeArtifact({
              ...operation,
              raw: { profile, filename: "pagination.docx", locale: "zh-CN", paragraphs },
            })
            const validation = await validateOfficeArtifact({
              ...operation,
              raw: { profile, source_url: authored.reference.url },
            })
            const pdfjs = await import(
              pathToFileURL(
                path.resolve(import.meta.dir, "../../../overlay/node_modules/pdfjs-dist/legacy/build/pdf.mjs"),
              ).href
            )
            const pdf = await pdfjs.getDocument({
              data: new Uint8Array(
                await fs.readFile(
                  AttachmentStore.resolveAbsolute(Instance.project.id, `${validation.preview.sha}.pdf`)!,
                ),
              ),
            }).promise
            try {
              const pages: string[] = []
              for (let page = 1; page <= pdf.numPages; page++) {
                const nativePage = await pdf.getPage(page)
                expect(Math.abs(nativePage.view[2] - nativePage.view[0] - 595.3)).toBeLessThan(0.5)
                expect(Math.abs(nativePage.view[3] - nativePage.view[1] - 841.9)).toBeLessThan(0.5)
                const content = await nativePage.getTextContent({ disableNormalization: true })
                pages.push(content.items.map((item: { str?: string }) => item.str ?? "").join(""))
              }
              const normalize = (text: string) => text.normalize("NFKC").replace(/\s+/g, "")
              expect(pages.join("")).toContain("昆山、青浦、山南的发货金额")
              expect(normalize(pages.join(""))).toBe(normalize(paragraphs.map((paragraph) => paragraph.text).join("")))
              expect(pdf.numPages).toBeGreaterThan(2)
              expect(validation.renders.length).toBe(pdf.numPages)
              expect(validation.receipt.payload.renderer.version.split("; ")[1]).toBe("pagedjs@0.4.3")
              expect(validation.receipt.payload.renderer.version.split("; ")[2]).toBe("layout@9")
              const outline = await pdf.getOutline()
              expect(outline?.map((item: { title: string }) => item.title)).toEqual(
                paragraphs.filter((paragraph) => paragraph.kind !== "paragraph").map((paragraph) => paragraph.text),
              )
              for (const item of outline!) {
                const destination = typeof item.dest === "string" ? await pdf.getDestination(item.dest) : item.dest
                const pageIndex = await pdf.getPageIndex(destination![0])
                expect(normalize(pages[pageIndex]!)).toContain(normalize(item.title))
              }
              const details = pages.find((page) => page.includes("Review details"))!
              expect(details).toContain("Continuous heading")
              expect(details).toContain("Entry 1:")
              const closing = pages.find((page) => page.includes("Closing review"))!
              expect(closing).toContain("The final body ends here")
            } finally {
              await pdf.destroy()
            }
            const tableRows = Array.from({ length: 40 }, (_, index) => [
              `R${String(index + 1).padStart(2, "0")}`,
              `Evidence ${index + 1}: Every supplied sentence remains editable in the native cell. Wrapped text keeps the row together while the complete table can continue on another page.`,
              index === 0 ? "-4.85" : "0.00",
            ])
            const tableBlocks = [
              { kind: "title", text: "Native table pagination" },
              { kind: "table", columns: ["Record", "Evidence", "Amount"], rows: tableRows },
              { kind: "heading", text: "Closing verification" },
              { kind: "paragraph", text: "All 40 original rows precede this final paragraph." },
            ]
            const tableSource = await authorOfficeArtifact({
              ...operation,
              raw: { profile, filename: "table-pagination.docx", locale: "en-US", paragraphs: tableBlocks },
            })
            const tableValidation = await validateOfficeArtifact({
              ...operation,
              raw: { profile, source_url: tableSource.reference.url },
            })
            const tablePDF = await pdfjs.getDocument({
              data: new Uint8Array(
                await fs.readFile(
                  AttachmentStore.resolveAbsolute(Instance.project.id, `${tableValidation.preview.sha}.pdf`)!,
                ),
              ),
            }).promise
            try {
              const pages: string[] = []
              for (let page = 1; page <= tablePDF.numPages; page++) {
                const content = await (await tablePDF.getPage(page)).getTextContent()
                pages.push(content.items.map((item: { str?: string }) => item.str ?? "").join(""))
              }
              const evidenceDirectory = process.env.OPENCORVUS_WORK_ARTIFACT_REVIEW_DIR
              if (evidenceDirectory) {
                await fs.mkdir(evidenceDirectory, { recursive: true })
                await fs.copyFile(
                  AttachmentStore.resolveAbsolute(Instance.project.id, path.basename(tableSource.reference.url))!,
                  path.join(evidenceDirectory, "table-pagination.docx"),
                )
                await fs.copyFile(
                  AttachmentStore.resolveAbsolute(Instance.project.id, path.basename(tableValidation.preview.url))!,
                  path.join(evidenceDirectory, "table-pagination.pdf"),
                )
                for (const render of tableValidation.renders)
                  await fs.copyFile(
                    AttachmentStore.resolveAbsolute(Instance.project.id, path.basename(render.url))!,
                    path.join(evidenceDirectory, `table-page-${render.page}.png`),
                  )
                await fs.writeFile(
                  path.join(evidenceDirectory, "native-table-pagination.json"),
                  JSON.stringify({ pages, rows: tableRows, receipt: tableValidation.receipt.payload }, null, 2) + "\n",
                )
              }
              const normalize = (text: string) => text.normalize("NFKC").replace(/\s+/g, "")
              expect(tablePDF.numPages).toBeGreaterThan(1)
              expect(tableValidation.renders.length).toBe(tablePDF.numPages)
              const body = pages
                .map(normalize)
                .map((text) => text.replaceAll("RecordEvidenceAmount", ""))
                .join("")
              expect(body).toBe(
                normalize(
                  "Native table pagination" +
                    tableRows.flat().join("") +
                    "Closing verification" +
                    "All 40 original rows precede this final paragraph.",
                ),
              )
              for (const page of pages.filter((text) => /R\d{2}/.test(text)))
                expect(normalize(page)).toContain("RecordEvidenceAmount")
              for (const row of tableRows)
                expect(pages.filter((page) => normalize(page).includes(normalize(row.join(""))))).toHaveLength(1)
            } finally {
              await tablePDF.destroy()
            }
          }
        },
      })
    },
    // This integration case exercises author, inspect, validate and deliver,
    // plus their source readback contracts. Keep each stage's existing budget.
    WorkArtifactProfileRegistry.require(profile).limits.wallClockMs * 4,
  )
}

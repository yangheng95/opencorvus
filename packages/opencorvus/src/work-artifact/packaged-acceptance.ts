import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import { Identifier } from "../id/id"
import { Instance } from "../project/instance"
import { requireRuntimePackage } from "../runtime/package-require"
import { Session } from "../session"
import { Message } from "../session/message"
import { stampSessionToolParts } from "../tool/dispatcher"
import { AttachmentStore } from "../storage/attachment-store"
import { Tool } from "../tool/tool"
import { createWorkArtifactTools } from "../tool/work-artifact"
import type { WorkArtifactProfileID } from "./profile-registry"
import type { WorkArtifactPresentationDependencies } from "./presentation"

const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")

function conditionalAggregate(operation: "SUM" | "COUNT" | "AVERAGE" | "MIN" | "MAX", equals: string, end_row: number) {
  return { formula: { function: operation, column: 2, start_row: 2, end_row, where: { column: 1, equals } } }
}

/** Exercise the same request identity and completion transaction as a live Tool invocation. */
export async function prepareAcceptanceDelivery(
  deliver: ReturnType<typeof createWorkArtifactTools>["deliver"],
  args: Tool.InferParameters<typeof deliver>,
  context: Tool.Context,
) {
  const { sessionID, messageID } = context
  const id = Identifier.ascending("part")
  const callID = "delivery-" + id
  const request = { type: "tool" as const, tool: deliver.id, sessionID, messageID, id, callID }
  const start = Date.now()
  await Session.updatePart({ ...request, state: { status: "running", input: args, time: { start } } })
  const delivered = await (await deliver.init()).execute(args, {
    ...context, callID, extra: { ...context.extra, toolPartID: id },
  })
  const completion = {
    tool: {
      ...request,
      state: {
        status: "completed" as const, input: args, time: Message.completedToolTime(start),
        title: delivered.title, output: delivered.output, metadata: delivered.metadata,
        attachments: stampSessionToolParts(delivered.attachments, context)?.map((file) => Message.FilePart.parse(file)),
      },
    },
    signal: context.abort,
    publications: delivered.publications,
    display: stampSessionToolParts(delivered.display, context),
  }
  return { delivered, completion }
}

export async function runPackagedWorkArtifactAcceptance(input: {
  profile: WorkArtifactProfileID
  dependencies?: WorkArtifactPresentationDependencies
}): Promise<{
  source_sha: string
  receipt_sha: string
  delivered_sha: string
  display: string | undefined
  content?: unknown
}> {
  const session = await Session.create({ kind: "orchestrator", title: "Packaged Work Artifact acceptance" })
  const authority = {
    kind: "conversation" as const,
    sessionID: session.id,
    projectID: Instance.project.id,
    directory: Instance.project.worktree,
  }
  const user = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: session.id,
    role: "user",
    author: "user",
    time: { created: Date.now() },
    agent: "orchestrator",
    model: { providerID: "qualification", modelID: "qualification" },
  })
  // The assistant stays in flight for the whole lifecycle, exactly as a real turn does. Its Tool
  // Parts are the Artifact's provenance, and a completed assistant may not receive a new Tool
  // request Part, so completion is the last thing that happens rather than the first.
  const assistant = {
    id: Identifier.ascending("message"),
    sessionID: session.id,
    parentID: user.id,
    role: "assistant" as const,
    author: "orchestrator",
    time: { created: Date.now() },
    agent: "orchestrator",
    providerID: "qualification",
    modelID: "qualification",
    path: { cwd: Instance.project.worktree, root: Instance.project.worktree },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
  }
  await Session.updateMessage(assistant)
  const tools = createWorkArtifactTools(input.dependencies)
  const context: Tool.Context = {
    sessionID: session.id,
    messageID: assistant.id,
    callID: "call_packaged_work_artifact_acceptance",
    agent: "orchestrator",
    abort: new AbortController().signal,
    messages: [],
    executionAuthority: authority,
    executionSurface: Tool.executionSurface(["read", ...Object.values(tools).map((tool) => tool.id)], []),
    extra: { projectID: Instance.project.id },
    metadata() {},
  }
  const picture = await AttachmentStore.write(
    Instance.project.id,
    await sharp({ create: { width: 32, height: 32, channels: 4, background: "#2563EB" } })
      .png()
      .toBuffer(),
    "image/png",
    "qualification-picture.png",
  )
  const authored = await tools.author.init().then((tool) =>
    tool.execute(
      input.profile === "office.document@1"
        ? {
            profile: input.profile,
            filename: "周报资格验证.docx",
            locale: "zh-CN",
            paragraphs: [
              { kind: "title", text: "工时周报", page_break_before: false },
              { kind: "heading", text: "本周进展" },
              { kind: "paragraph", text: "四模块进展：设计完成、实现完成、验证进行中、交付待确认。" },
              { kind: "paragraph", text: "计划36小时，实际25小时，差值−11小时。" },
              { kind: "paragraph", text: "来源 sales.csv，净金额35.60；退款金额-2.05。" },
              { kind: "paragraph", text: "换行首行\n第二行\r\n\r第三行\t制表符\n" },
              { kind: "heading", text: "第一组原生核对步骤" },
              { kind: "list", list_type: "numbered", items: ["核对原始编号与金额。", "1. 原文字面前缀\n第二行\t制表符\\原文"] },
              { kind: "heading", text: "第二组独立编号步骤" },
              { kind: "list", list_type: "numbered", items: ["保留原始单据。", "交接完成记录留空。"] },
              { kind: "list", list_type: "bullet", items: ["退款保留负号。", "免费样品保留0.00。"] },
              { kind: "heading", text: "原生单元格核对", page_break_before: true },
              {
                kind: "table",
                columns: ["记录编号", "类型与原文", "金额"],
                column_widths_twips: [1800, 4904, 1600],
                rows: [
                  ["001", '中文逗号,分号;与"引号"', "-4.85"],
                  ["N03", "首行\n第二行\t制表符\\原文", "0.00"],
                  ["N04", "", "6.35"],
                ],
              },
              { kind: "paragraph", text: "两表之间的原始正文。" },
              {
                kind: "table",
                columns: ["核对项", "字面值"],
                column_widths_twips: [2304, 6000],
                rows: [
                  ["免费样品", "0.00"],
                  ["退款", "-4.85"],
                ],
              },
              { kind: "paragraph", text: "表后原始内容完整结束。", page_break_before: true },
            ],
          }
        : input.profile === "office.spreadsheet@1"
          ? {
              profile: input.profile,
              filename: "工时汇总资格验证.xlsx",
              locale: "zh-CN",
              sheets: [
                {
                  name: "跨表汇总",
                  charts: [{ chart_type: "column", title: "跨表原生金额", category_column: 1, value_column: 3, end_row: 8, anchor: "A29:H41" }],
                  columns: ["类型", "状态", "金额", "数值笔数", "记录总数", "平均金额", "最小金额", "最大金额"],
                  column_number_formats: [null, null, "0.00", "0", "0", "0.00", "0.00", "0.00"],
                  column_widths: [22, 18, 16, 14, 14, 16, 16, 16],
                  rows: [
                    [
                      "全部",
                      "全部",
                      ...(["SUM", "COUNT", "COUNTA", "AVERAGE", "MIN", "MAX"] as const).map((operation) => ({
                        formula: {
                          function: operation,
                          source_sheet: "类型 状'态",
                          column: operation === "COUNTA" ? 1 : 4,
                          start_row: 2,
                          end_row: 9,
                        },
                      })),
                    ],
                    ...(
                      [
                        ["普通订单", "已结算"],
                        ["普通订单", "待结算"],
                        ["退款", "已处理"],
                        ["退款", "待处理"],
                        ["免费样品", "已结算"],
                        ["未出现", "已结算"],
                      ] as const
                    ).map(([category, status]) => [
                      category,
                      status,
                      ...(["SUM", "COUNT", "COUNTA", "AVERAGE", "MIN", "MAX"] as const).map((operation) =>
                        operation === "AVERAGE" && category === "未出现"
                          ? null
                          : {
                              formula: {
                                function: operation,
                                source_sheet: "类型 状'态",
                                column: operation === "COUNTA" ? 1 : 4,
                                start_row: 2,
                                end_row: 9,
                                where: { column: 2, equals: category, and: { column: 3, equals: status } },
                              },
                            },
                      ),
                    ]),
                    [
                      "普通订单",
                      "不限状态",
                      null,
                      null,
                      null,
                      ...(["AVERAGE", "MIN", "MAX"] as const).map((operation) => ({
                        formula: {
                          function: operation,
                          source_sheet: "类型 状'态",
                          column: 4,
                          start_row: 2,
                          end_row: 9,
                          where: { column: 2, equals: "普通订单" },
                        },
                      })),
                    ],
                    ...(
                      [
                        ["单条匹配", "普通订单", "已结算", 2, true],
                        ["单条未匹配", "退款", "已处理", 2, false],
                        ["单条零金额", "免费样品", "已结算", 4, true],
                        ["单条空金额", "普通订单", "已结算", 8, false],
                      ] as const
                    ).map(([label, category, status, sourceRow, definedMean]) => [
                      label,
                      status,
                      ...(["SUM", "COUNT", "COUNTA", "AVERAGE", "MIN", "MAX"] as const).map((operation) =>
                        operation === "AVERAGE" && !definedMean
                          ? null
                          : {
                              formula: {
                                function: operation,
                                source_sheet: "类型 状'态",
                                column: operation === "COUNTA" ? 1 : 4,
                                start_row: sourceRow,
                                end_row: sourceRow,
                                where: { column: 2, equals: category, and: { column: 3, equals: status } },
                              },
                            },
                      ),
                    ]),
                    ...([
                      ["正数阈值", { column: 4, compare: ">", value: 0 }, 2, 9, true],
                      ["真实零额", { column: 4, compare: "=", value: 0 }, 2, 9, true],
                      ["负数阈值", { column: 4, compare: "<", value: 0 }, 2, 9, true],
                      ["包含下界", { column: 4, compare: ">=", value: 6.35 }, 2, 9, true],
                      ["包含上界", { column: 4, compare: "<=", value: -1.15 }, 2, 9, true],
                      ["非零阈值", { column: 4, compare: "<>", value: 0 }, 2, 9, true],
                      ["数值区间", { column: 4, compare: ">=", value: 5, and: { column: 4, compare: "<", value: 15 } }, 2, 9, true],
                      ["状态与数值", { column: 3, equals: "已结算", and: { column: 4, compare: ">", value: 0 } }, 2, 9, true],
                      ["数值与状态", { column: 4, compare: ">", value: 0, and: { column: 3, equals: "已结算" } }, 2, 9, true],
                      ["单格正额", { column: 4, compare: ">", value: 5 }, 5, 5, true],
                      ["单格零额", { column: 4, compare: "=", value: 0 }, 4, 4, true],
                      ["单格空额", { column: 4, compare: "=", value: 0 }, 8, 8, false],
                      ["科学计数阈值", { column: 4, compare: ">=", value: 1e-7 }, 2, 9, true],
                      ["无匹配阈值", { column: 4, compare: ">", value: 100 }, 2, 9, false],
                    ] as const).map(([label, where, start_row, end_row, definedMean]) => [
                      label,
                      "原生条件",
                      ...(["SUM", "COUNT", "COUNTA", "AVERAGE", "MIN", "MAX"] as const).map((operation) =>
                        operation === "AVERAGE" && !definedMean
                          ? null
                          : { formula: {
                              function: operation,
                              source_sheet: "类型 状'态",
                              column: operation === "COUNTA" ? 1 : 4,
                              start_row,
                              end_row,
                              where,
                            } },
                      ),
                    ]),
                  ],
                },
                {
                  name: "工时汇总",
                  columns: ["模块", "计划", "实际", "差值"],
                  rows: [
                    ["登录与注册", 8, 6, -2],
                    ["实现", 12, 10, -2],
                    ["验证", 10, 5, -5],
                    ["交付", 6, 4, -2],
                    ["合计", 36, 25, -11],
                  ],
                },
                {
                  name: "类型",
                  columns: ["编号", "字面文本", "完成", "空值"],
                  column_widths: [14, 35, 14, 22],
                  rows: [
                    ["001", "=1+1\n第二行\t原文", true, null],
                    ["002", "工时", false, "  正常  "],
                    [1, 2, 3, 4].map((column) => ({
                      formula: { function: "COUNTA", column, start_row: 2, end_row: 3 },
                    })),
                    [
                      {
                        formula: {
                          function: "COUNTA",
                          column: 3,
                          start_row: 2,
                          end_row: 3,
                          where: { column: 2, equals: "工时" },
                        },
                      },
                      null,
                      null,
                      null,
                    ],
                    [
                      "单格布尔计数",
                      {
                        formula: {
                          function: "COUNTA",
                          column: 3,
                          start_row: 2,
                          end_row: 2,
                          where: { column: 1, equals: "001" },
                        },
                      },
                      {
                        formula: {
                          function: "COUNTA",
                          column: 3,
                          start_row: 3,
                          end_row: 3,
                          where: { column: 1, equals: "002" },
                        },
                      },
                      {
                        formula: {
                          function: "COUNTA",
                          column: 4,
                          start_row: 2,
                          end_row: 2,
                          where: { column: 1, equals: "001" },
                        },
                      },
                    ],
                  ],
                },
                {
                  name: "金额",
                  charts: [{ chart_type: "scatter", title: "数值坐标复核", category_column: 6, value_column: 3, end_row: 5, anchor: "A8:L25" }],
                  columns: ["编号", "类型", "金额", "记录数", "原文", "数值横坐标"],
                  column_number_formats: ["0", null, "0.00;[Red]-0.00;0.00", "0", "0.00", null],
                  rows: [
                    ["001", "普通订单", 15.2, 3, "=1+1", 1e-7],
                    ["002", "退款", -6, 2, true, -0.5],
                    ["003", "免费样品", 0, 1, null, 0],
                    ["004", "普通订单", 2.1, 0, "", 17.5],
                  ],
                },
                {
                  name: "原生汇总",
                  columns: ["金额", "合计", "笔数", "空白求和", "空白计数", "平均金额", "最小金额", "最大金额"],
                  column_number_formats: ["0.00", "0.00", "0", "0.00", "0", "0.00", "0.00", "0.00"],
                  rows: [
                    ...[15.2, -4.85, 0, 6.35, -1.15, 2.1].map((amount) => [
                      amount,
                      null,
                      null,
                      null,
                      null,
                      null,
                      null,
                      null,
                    ]),
                    [
                      null,
                      { formula: { function: "SUM", column: 1, start_row: 2, end_row: 7 } },
                      { formula: { function: "COUNT", column: 1, start_row: 2, end_row: 7 } },
                      { formula: { function: "SUM", column: 4, start_row: 2, end_row: 7 } },
                      { formula: { function: "COUNT", column: 5, start_row: 2, end_row: 7 } },
                      { formula: { function: "AVERAGE", column: 1, start_row: 2, end_row: 7 } },
                      {
                        formula: { function: "MIN", column: 1, start_row: 2, end_row: 7 },
                        number_format: "0.00;[Red]-0.00;0.00",
                      },
                      { formula: { function: "MAX", column: 1, start_row: 2, end_row: 7 } },
                    ],
                    [
                      "空位最值",
                      null,
                      null,
                      null,
                      null,
                      null,
                      { formula: { function: "MIN", column: 4, start_row: 2, end_row: 7 } },
                      { formula: { function: "MAX", column: 4, start_row: 2, end_row: 7 } },
                    ],
                    [
                      "单格最值",
                      null,
                      null,
                      null,
                      null,
                      null,
                      { formula: { function: "MIN", column: 1, start_row: 2, end_row: 2 } },
                      { formula: { function: "MAX", column: 1, start_row: 3, end_row: 3 } },
                    ],
                  ],
                },
                {
                  name: "分类汇总",
                  columns: ["类型", "金额", "分类", "分类金额", "数值笔数", "平均金额", "最小金额", "最大金额"],
                  column_number_formats: [null, "0.00", null, "0.00", "0", "0.00", "0.00", "0.00"],
                  rows: [
                    ...(
                      [
                        ["普通订单", 15.2],
                        ["退款", -4.85],
                        ["免费样品", 0],
                        ["普通订单", 6.35],
                        ["退款", -1.15],
                        ["普通订单", 2.1],
                      ] as Array<[string, number]>
                    ).map(([category, amount]) => [category, amount, null, null, null, null, null, null]),
                    ...["普通订单", "退款", "免费样品", "未出现"].map((category) => [
                      null,
                      null,
                      category,
                      conditionalAggregate("SUM", category, 7),
                      conditionalAggregate("COUNT", category, 7),
                      category === "未出现" ? null : conditionalAggregate("AVERAGE", category, 7),
                      conditionalAggregate("MIN", category, 7),
                      conditionalAggregate("MAX", category, 7),
                    ]),
                  ],
                },
                {
                  name: "原文匹配",
                  columns: ["类型", "金额", "分类", "分类金额", "数值笔数", "平均金额", "最小金额", "最大金额"],
                  column_number_formats: [null, "0.00", null, "0.00", "0", "0.00", "0.00", "0.00"],
                  column_widths: [null, 12, null, null, null, null, null, null],
                  rows: [
                    ...(
                      [
                        ["A*B", 1],
                        ["AXXB", 2],
                        ["A?B", 4],
                        ["A~B", 8],
                        ['含"引号', 16],
                        [" 退款 ", 32],
                        ["001", 64],
                        ["1", 128],
                        ["ABC", 256],
                        ["abc", 512],
                        ["退款", null],
                        ["退款", 0],
                        ["退款", -6],
                        ["=退款", 1024],
                        [">退款", 2048],
                      ] as Array<[string, number | null]>
                    ).map(([category, amount]) => [category, amount, null, null, null, null, null, null]),
                    ...[
                      "A*B",
                      "A?B",
                      "A~B",
                      '含"引号',
                      " 退款 ",
                      "001",
                      "1",
                      "ABC",
                      "退款",
                      "=退款",
                      ">退款",
                      "不存在",
                    ].map((category) => [
                      null,
                      null,
                      category,
                      conditionalAggregate("SUM", category, 16),
                      conditionalAggregate("COUNT", category, 16),
                      category === "不存在" ? null : conditionalAggregate("AVERAGE", category, 16),
                      conditionalAggregate("MIN", category, 16),
                      conditionalAggregate("MAX", category, 16),
                    ]),
                    [
                      null,
                      null,
                      "单条A*B",
                      conditionalAggregate("SUM", "A*B", 2),
                      conditionalAggregate("COUNT", "A*B", 2),
                      conditionalAggregate("AVERAGE", "A*B", 2),
                      conditionalAggregate("MIN", "A*B", 2),
                      conditionalAggregate("MAX", "A*B", 2),
                    ],
                  ],
                },
                {
                  name: "类型 状'态",
                  charts: [{ chart_type: "line", title: "带符号金额与零", category_column: 1, value_column: 4, end_row: 7, anchor: "A18:H34" }],
                  columns: ["编号", "类型", "状态", "金额", "汇总类型", "汇总状态", "汇总金额", "数值笔数"],
                  column_number_formats: [null, null, null, "0.00", null, null, "0.00", "0"],
                  column_widths: [14, 18, 18, 14, 18, 18, 16, 14],
                  rows: [
                    ...(
                      [
                        ["N01", "普通订单", "已结算", 15.2],
                        ["N02", "退款", "已处理", -4.85],
                        ["N03", "免费样品", "已结算", 0],
                        ["N04", "普通订单", "待结算", 6.35],
                        ["N05", "退款", "待处理", -1.15],
                        ["N06", "普通订单", "已结算", 2.1],
                        ["N07", "普通订单", "已结算", null],
                        ["N08", "退款", "已处理", 0],
                      ] as Array<[string, string, string, number | null]>
                    ).map((row) => [...row, null, null, null, null]),
                    ...(
                      [
                        ["普通订单", "已结算"],
                        ["普通订单", "待结算"],
                        ["退款", "已处理"],
                        ["退款", "待处理"],
                        ["免费样品", "已结算"],
                        ["未出现", "已结算"],
                      ] as const
                    ).map(([category, status]) => [
                      null,
                      null,
                      null,
                      null,
                      category,
                      status,
                      ...(["SUM", "COUNT"] as const).map((operation) => ({
                        formula: {
                          function: operation,
                          column: 4,
                          start_row: 2,
                          end_row: 9,
                          where: { column: 2, equals: category, and: { column: 3, equals: status } },
                        },
                      })),
                    ]),
                    [
                      null,
                      null,
                      null,
                      null,
                      "总计",
                      null,
                      { formula: { function: "SUM", column: 4, start_row: 2, end_row: 9 } },
                      { formula: { function: "COUNT", column: 4, start_row: 2, end_row: 9 } },
                    ],
                  ],
                },
              ],
            }
          : {
              profile: "office.presentation@1",
              filename: "packaged-qualification.pptx",
              locale: "en-US",
              aspect_ratio: "16:9",
              slides: [
                {
                  title: "Packaged qualification",
                  background: "#FFFFFF",
                  elements: [
                    {
                      kind: "chart",
                      x: 2,
                      y: 2,
                      width: 29,
                      height: 14,
                      chart_type: "column",
                      title: "Qualified values",
                      categories: ["A", "B"],
                      series: [{ name: "Value", values: [28.25, 7.35] }],
                      colors: ["#2563EB"],
                      legend: "bottom",
                      data_labels: "value",
                      data_label_number_format: "0.00",
                      data_label_font_size_pt: 18,
                      axis_font_size_pt: 16,
                    },
                    {
                      kind: "picture",
                      x: 29.5,
                      y: 0.5,
                      width: 2,
                      height: 2,
                      source_url: picture.url,
                      alt: "Qualification blue square",
                    },
                  ],
                },
              ],
            },
      context,
    ),
  )
  const source = JSON.parse(authored.output).source as { url: string; sha: string }
  const inspected = await tools.inspect
    .init()
    .then((tool) => tool.execute({ profile: input.profile, source_url: source.url }, context))
  const inspection = JSON.parse(
    inspected.metadata.truncated ? await fs.readFile(String(inspected.metadata.outputPath), "utf8") : inspected.output,
  )
  if (inspection.source.sha !== source.sha) throw new Error("Packaged inspect did not bind the authored source")
  const validated = await tools.validate
    .init()
    .then((tool) => tool.execute({ profile: input.profile, source_url: source.url }, context))
  const validation = JSON.parse(validated.output)
  const now = Date.now()
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: session.id,
    messageID: assistant.id,
    type: "tool",
    callID: "call_packaged_work_artifact_validate",
    tool: "work_artifact_validate",
    state: {
      status: "completed",
      input: { profile: input.profile, source_url: source.url },
      output: validated.output,
      title: validated.title,
      metadata: { truncated: false },
      time: { start: now, end: now + 1 },
    },
  })
  const deliveryReceipt = {
    title: "Packaged qualification",
    source_url: source.url,
    validation_receipt_url: validation.validation_receipt.url,
    validation_receipt_sha: validation.validation_receipt.sha,
  }
  const { delivered, completion } = await prepareAcceptanceDelivery(
    tools.deliver,
    input.profile === "office.presentation@1"
      ? {
          ...deliveryReceipt,
          profile: input.profile,
          slides: [{ slide: 1, title: "Packaged qualification", markdown: "Compiled package acceptance." }],
        }
      : { ...deliveryReceipt, profile: input.profile },
    context,
  )
  const committed = await Session.persistCompletedToolResult(completion)
  await Session.updateMessage({
    ...assistant,
    time: { ...assistant.time, completed: Date.now() },
    finish: "tool-calls",
  })
  const deliveredSource = JSON.parse(delivered.output).source as { sha: string }
  const receiptDigest = createHash("sha256").update(JSON.stringify(validation.validation_receipt_payload)).digest("hex")
  if (receiptDigest !== validation.validation_receipt.sha || deliveredSource.sha !== source.sha) {
    throw new Error("Packaged delivery did not preserve receipt/source identity")
  }
  return {
    source_sha: source.sha,
    receipt_sha: receiptDigest,
    delivered_sha: deliveredSource.sha,
    display: committed.parts.find((part) => part.type === "interactive-artifact")?.type,
    content: inspection.content,
  }
}

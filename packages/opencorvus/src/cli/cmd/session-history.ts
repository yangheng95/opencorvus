import { local, number } from "../interactive/i18n"
import type { Argv } from "yargs"
import { cmd } from "./cmd"
import { sessionForExport } from "./export"
import type { Session } from "../../session"
import { HarnessOpSchema, HarnessStreamQueryBoundSchema } from "../../runtime/harness-protocol"
import fs from "node:fs/promises"
import { EOL } from "os"
import path from "path"
import { targetOptions } from "../run-options"
import { coerceOutputPath } from "../output/result"
import { CliInputError, CliValidationTypeError } from "../error"
import { Identifier } from "../../id/id"

export function assertCanonicalSessionID(sessionID: string): void {
  const parsed = Identifier.schema("session").safeParse(sessionID)
  if (!parsed.success) {
    throw new CliValidationTypeError(
      `Invalid sessionID: ${parsed.error.issues[0]?.message ?? "Invalid canonical session identifier"}`,
    )
  }
}

export function targetDirectory(dir?: string): string {
  const raw: unknown = dir
  if (Array.isArray(raw)) {
    throw new CliValidationTypeError(local("--dir may only be specified once", "--dir 只能指定一次"))
  }
  return typeof raw === "string" && raw.trim() ? path.resolve(raw.trim()) : process.cwd()
}

export function validateRolloutViewSelection(args: {
  summary?: boolean
  timeline?: boolean
  benchmark?: boolean
}): void {
  const selected = [args.summary, args.timeline, args.benchmark].filter(Boolean).length
  if (selected > 1) {
    throw new Error(
      local(
        "Specify at most one of --summary, --timeline, or --benchmark",
        "--summary、--timeline、--benchmark 最多只能指定一个",
      ),
    )
  }
}

export const SessionRolloutCommand = cmd({
  command: "rollout <sessionID>",
  describe: local(
    "export a JSONL session rollout including messages, interactive artifacts and attachment bytes (re-import with 'session import-rollout'), or summarize its events",
    "导出包含消息、交互产物和附件字节的 JSONL 会话记录（可用 'session import-rollout' 导入），或汇总其事件",
  ),
  builder: (yargs: Argv) =>
    yargs
      .positional("sessionID", {
        describe: local("session ID to export or summarize", "要导出或汇总的会话标识"),
        type: "string",
        demandOption: true,
      })
      .option("summary", {
        type: "boolean",
        describe: local("display projected event summary instead of raw JSONL lines", "显示事件摘要"),
        default: false,
      })
      .option("timeline", {
        type: "boolean",
        describe: local(
          "display chronological rollout trajectory with token/cache/tool latency metrics",
          "按时间显示词元、缓存与工具耗时",
        ),
        default: false,
      })
      .option("benchmark", {
        type: "boolean",
        describe: local(
          "evaluate deterministic SOTA Harness Benchmark Scorecard (KV cache hit rate, first-turn budget, tool error rate, micro-compaction savings)",
          "计算缓存命中率、首轮预算、工具错误率和微压缩节省量",
        ),
        default: false,
      })
      .option("json", {
        type: "boolean",
        describe: local("output summary, timeline, or benchmark scorecard as JSON", "以 JSON 输出摘要、时间线或评分卡"),
        default: false,
      })
      .option("output", {
        alias: "o",
        type: "string",
        requiresArg: true,
        coerce: coerceOutputPath,
        describe: local("write rollout output to a file path instead of stdout", "将记录写入指定文件"),
      })
      .option("dir", targetOptions.dir)
      .check((args) => {
        assertCanonicalSessionID(args.sessionID)
        validateRolloutViewSelection(args)
        return true
      }),
  handler: async (args) => {
    const { SessionEventLog } = await import("../../session/event-log")
    const { bootstrap } = await import("../bootstrap")
    await bootstrap(
      targetDirectory(args.dir),
      async () => {
        if (args.json) {
          const { getActiveProjectSession } = await import("../../server/active-project-session")
          await getActiveProjectSession(args.sessionID)
        } else if (!(await sessionForExport(args.sessionID))) {
          return
        }
        let rendered: string
        if (args.benchmark) {
          const scorecard = SessionEventLog.evaluateHarnessScorecard(args.sessionID)
          rendered = args.json
            ? JSON.stringify(scorecard, null, 2) + EOL
            : SessionEventLog.formatHarnessScorecard(scorecard, EOL) + EOL
        } else if (args.timeline) {
          const events = SessionEventLog.list(args.sessionID)
          const timeline = SessionEventLog.projectTimeline(events)
          if (args.json) {
            rendered = JSON.stringify({ sessionID: args.sessionID, ...timeline }, null, 2) + EOL
          } else {
            const lines = timeline.entries.map((entry) => `  #${entry.seq} ${entry.label}`)
            rendered =
              [
                local(
                  `Session Rollout Timeline (historical assistant events): ${args.sessionID}`,
                  `会话时间线（历史助手事件）：${args.sessionID}`,
                ),
                local(
                  `Events: ${timeline.summary.totalEvents} | Input: ${timeline.totals.inputTokens} | Cache read: ${timeline.totals.cacheReadTokens} | Output: ${timeline.totals.outputTokens} | Tool time: ${timeline.totals.toolDurationMs}ms`,
                  `事件 ${number(timeline.summary.totalEvents)} | 输入 ${number(timeline.totals.inputTokens)} | 缓存读取 ${number(timeline.totals.cacheReadTokens)} | 输出 ${number(timeline.totals.outputTokens)} | 工具耗时 ${number(timeline.totals.toolDurationMs)} 毫秒`,
                ),
                ...(lines.length > 0 ? ["Trajectory:", ...lines] : []),
              ].join(EOL) + EOL
          }
        } else if (args.summary) {
          const summary = SessionEventLog.readSummary(args.sessionID)
          if (args.json) {
            rendered = JSON.stringify({ sessionID: args.sessionID, ...summary }, null, 2) + EOL
          } else {
            const toolCounts = Object.entries(summary.toolCallCounts)
              .sort(([left], [right]) => left.localeCompare(right))
              .map(([name, count]) => `  - ${name}: ${count}`)
            rendered =
              [
                local(`Session Rollout Summary: ${args.sessionID}`, `会话记录摘要 ${args.sessionID}`),
                local(
                  `Total events: ${summary.totalEvents} | Latest seq: ${summary.latestSeq}`,
                  `事件总数 ${number(summary.totalEvents)} | 最新序号 ${summary.latestSeq}`,
                ),
                `By kind: ${
                  Object.entries(summary.counts)
                    .filter(([, count]) => count > 0)
                    .map(([kind, count]) => `${kind}=${count}`)
                    .join(", ") || "none"
                }`,
                ...(summary.lastCompactionSeq !== undefined
                  ? [
                      local(
                        `Last compaction seq: ${summary.lastCompactionSeq}`,
                        `最近压缩序号 ${summary.lastCompactionSeq}`,
                      ),
                    ]
                  : []),
                ...(toolCounts.length > 0 ? [local("Tool calls:", "工具调用"), ...toolCounts] : []),
              ].join(EOL) + EOL
          }
        } else if (args.json) {
          const events = SessionEventLog.list(args.sessionID)
          rendered = JSON.stringify({ sessionID: args.sessionID, events }, null, 2) + EOL
        } else {
          const jsonl = await SessionEventLog.exportJsonl(args.sessionID)
          rendered = jsonl ? jsonl + EOL : ""
        }
        if (args.output) {
          await fs.mkdir(path.dirname(path.resolve(args.output)), { recursive: true })
          await fs.writeFile(args.output, rendered, "utf8")
          if (!args.json) {
            process.stderr.write(
              local(
                `Wrote rollout for ${args.sessionID} to ${args.output}${EOL}`,
                `已将会话 ${args.sessionID} 的记录写入 ${args.output}${EOL}`,
              ),
            )
          }
        } else {
          process.stdout.write(rendered)
        }
      },
      "identity",
      { persistRegistration: false },
    )
  },
})

export const SessionImportRolloutCommand = cmd({
  command: "import-rollout <sessionID> <file>",
  describe: local(
    "import a JSONL session rollout exported by 'session rollout' into an empty target session in the active project",
    "将 'session rollout' 导出的 JSONL 会话记录导入当前项目的空白目标会话",
  ),
  builder: (yargs: Argv) =>
    yargs
      .positional("sessionID", {
        describe: local("empty target session ID to import the JSONL rollout into", "用于导入 JSONL 记录的空白目标会话标识"),
        type: "string",
        demandOption: true,
      })
      .positional("file", {
        describe: local("path to a JSONL rollout file exported by 'session rollout'", "'session rollout' 导出的 JSONL 记录文件路径"),
        type: "string",
        demandOption: true,
      })
      .option("json", {
        type: "boolean",
        describe: local("output import summary as JSON", "以 JSON 输出导入摘要"),
        default: false,
      })
      .option("dir", targetOptions.dir)
      .check((args) => {
        assertCanonicalSessionID(args.sessionID)
        return true
      }),
  handler: async (args) => {
    const filePath = path.resolve(args.file)
    let raw: string
    try {
      const bytes = await fs.readFile(filePath)
      raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    } catch (error) {
      throw new CliInputError(
        {
          message:
            error instanceof TypeError
              ? local(
                  `Rollout file ${filePath} is not valid UTF-8`,
                  `记录文件 ${filePath} 不是有效的 UTF-8 文本`,
                )
              : local(
                  `Failed to read rollout file ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
                  `读取记录文件 ${filePath} 失败：${error instanceof Error ? error.message : String(error)}`,
                ),
        },
        { cause: error },
      )
    }
    const { SessionEventLog } = await import("../../session/event-log")
    const { getActiveProjectSession } = await import("../../server/active-project-session")
    const { bootstrap } = await import("../bootstrap")
    await bootstrap(
      targetDirectory(args.dir),
      async () => {
        await getActiveProjectSession(args.sessionID)
        const imported = await SessionEventLog.importJsonl(args.sessionID, raw)
        if (args.json) {
          process.stdout.write(
            JSON.stringify(
              {
                sessionID: args.sessionID,
                file: filePath,
                importedEvents: imported.length,
              },
              null,
              2,
            ) + EOL,
          )
          return
        }
        process.stdout.write(
          local(
            `Imported ${imported.length} rollout event(s) into session ${args.sessionID} from ${filePath}${EOL}`,
            `已从 ${filePath} 向会话 ${args.sessionID} 导入 ${number(imported.length)} 条记录事件${EOL}`,
          ),
        )
      },
      "identity",
      { persistRegistration: false },
    )
  },
})

// Numeric yargs options turn an empty argument into zero before validation.
function eventNumber(field: "--after-seq" | "--max-events") {
  return (raw: unknown) => {
    const result = HarnessStreamQueryBoundSchema.safeParse(raw)
    if (!result.success)
      throw new Error(local(`${field} must be a nonnegative safe integer`, `${field} 必须是非负安全整数`))
    return result.data
  }
}

export const SessionEventsCommand = cmd({
  command: "events <sessionID>",
  describe: local(
    "stream replayable or live HarnessEvent NDJSON records from a session's HarnessProtocol port",
    "按行输出可重放或实时的会话事件",
  ),
  builder: (yargs: Argv) =>
    yargs
      .positional("sessionID", {
        describe: local("session ID to stream events from", "事件流所属会话标识"),
        type: "string",
        demandOption: true,
      })
      .option("after-seq", {
        type: "string",
        coerce: eventNumber("--after-seq"),
        describe: local(
          "only emit events after this nonnegative integer sequence cursor (default 0)",
          "仅显示指定序号之后的事件（非负整数，默认 0）",
        ),
      })
      .option("follow", {
        alias: "f",
        type: "boolean",
        describe: local(
          "continue streaming live committed events until interrupted or --idle-exit settles",
          "跟随已提交事件直到中断或达到空闲退出条件",
        ),
        default: false,
      })
      .option("live", {
        type: "boolean",
        describe: local(
          "stream real-time token deltas, tool progress, permission requests, and status transitions alongside committed events",
          "流式显示实时词元增量",
        ),
        default: false,
      })
      .option("idle-exit", {
        type: "boolean",
        describe: local(
          "when paired with --follow or --live, exit automatically once the session is no longer busy",
          "配合 --follow 或 --live 使用，会话空闲后退出",
        ),
        default: false,
      })
      .option("max-events", {
        type: "string",
        coerce: eventNumber("--max-events"),
        describe: local(
          "maximum number of events to emit (nonnegative integer, zero closes immediately)",
          "最多输出的事件数（非负整数，0 立即退出）",
        ),
      })
      .option("dir", targetOptions.dir)
      .check((args) => {
        assertCanonicalSessionID(args.sessionID)
        return true
      }),
  handler: async (args) => {
    const { Plugin } = await import("@/plugin")
    const { bootstrap } = await import("../bootstrap")
    await bootstrap(targetDirectory(args.dir), async () => {
      const port = await Plugin.openHarnessPort(args.sessionID)
      if (args.live) {
        for await (const frame of port.stream({
          afterSeq: args.afterSeq,
          follow: true,
          stopWhenIdle: Boolean(args.idleExit),
          maxEvents: args.maxEvents,
        })) {
          process.stdout.write(JSON.stringify(frame) + EOL)
        }
        return
      }
      for await (const event of port.events({
        afterSeq: args.afterSeq,
        follow: Boolean(args.follow),
        stopWhenIdle: Boolean(args.idleExit),
        maxEvents: args.maxEvents,
      })) {
        process.stdout.write(JSON.stringify(event) + EOL)
      }
    }, "runtime", { persistRegistration: false })
  },
})

export const SessionSubmitCommand = cmd({
  command: "submit <sessionID>",
  describe: local(
    "submit a typed HarnessOp JSON payload to a session's HarnessProtocol port",
    "提交 JSON 格式的 HarnessOp 操作",
  ),
  builder: (yargs: Argv) =>
    yargs
      .positional("sessionID", {
        describe: local("target session ID", "目标会话标识"),
        type: "string",
        demandOption: true,
      })
      .option("op", {
        type: "string",
        describe: local("JSON-encoded HarnessOp payload", "JSON 格式的 HarnessOp 操作内容"),
        demandOption: true,
      })
      .option("dir", targetOptions.dir)
      .check((args) => {
        assertCanonicalSessionID(args.sessionID)
        return true
      }),
  handler: async (args) => {
    let rawParsed: unknown
    try {
      rawParsed = JSON.parse(args.op)
    } catch (error) {
      throw new CliInputError(
        {
          message: local(
            `Invalid --op JSON: ${error instanceof Error ? error.message : String(error)}`,
            `--op 的 JSON 无效，${error instanceof Error ? error.message : String(error)}`,
          ),
        },
        { cause: error },
      )
    }
    const parsedOp = HarnessOpSchema.safeParse(rawParsed)
    if (!parsedOp.success) {
      const issue = parsedOp.error.issues[0]
      const fieldPath = issue && issue.path.length > 0 ? `${issue.path.join(".")}: ` : ""
      throw new CliInputError(
        {
          message: local(
            `Invalid --op payload: ${fieldPath}${issue?.message ?? "invalid HarnessOp"}`,
            `--op 载荷无效：${fieldPath}${issue?.message ?? "invalid HarnessOp"}`,
          ),
        },
        { cause: parsedOp.error },
      )
    }
    const { Plugin } = await import("@/plugin")
    const { bootstrap } = await import("../bootstrap")
    await bootstrap(
      targetDirectory(args.dir),
      async () => {
        const port = await Plugin.openHarnessPort(args.sessionID)
        const receipt = await port.submit(parsedOp.data)
        process.stdout.write(JSON.stringify(receipt) + EOL)
      },
      "runtime",
      { persistRegistration: false },
    )
  },
})

export const SessionContextCommand = cmd({
  command: "context <sessionID>",
  describe: local(
    "inspect token budget, cache hit rate, and tool output breakdown for a session",
    "查看词元预算、缓存命中率和工具输出明细",
  ),
  builder: (yargs: Argv) =>
    yargs
      .positional("sessionID", {
        describe: local("session ID to inspect", "要检查的会话标识"),
        type: "string",
        demandOption: true,
      })
      .option("json", {
        type: "boolean",
        describe: local("output diagnostics as JSON", "以 JSON 输出诊断"),
        default: false,
      })
      .option("dir", targetOptions.dir)
      .check((args) => {
        assertCanonicalSessionID(args.sessionID)
        return true
      }),
  handler: async (args) => {
    const { assertActiveProjectSession } = await import("../../server/active-project-session")
    const { SessionContextDiagnostics } = await import("../../session/context-diagnostics")
    const { bootstrap } = await import("../bootstrap")
    await bootstrap(targetDirectory(args.dir), async () => {
      await assertActiveProjectSession(args.sessionID)
      const report = await SessionContextDiagnostics.inspect(args.sessionID)
      if (args.json) {
        process.stdout.write(JSON.stringify(report, null, 2) + EOL)
      } else {
        process.stdout.write(SessionContextDiagnostics.formatReport(report) + EOL)
      }
    }, "identity", { persistRegistration: false })
  },
})

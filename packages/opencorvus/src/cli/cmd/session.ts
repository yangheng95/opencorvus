import { local, language, number, t } from "../interactive/i18n"
import { ExitCode } from "../exit"
import { commands } from "../command-info"
import { displayWidth, padCells } from "../terminal/width"
import type { Argv } from "yargs"
import { cmd } from "./cmd"
import { sessionForExport } from "./export"
import { coerceOutputPath } from "../output/result"
import type { Session } from "../../session"
import { HarnessOpSchema, HarnessStreamQueryBoundSchema } from "../../runtime/harness-protocol"
import fs from "node:fs/promises"
import { UI } from "../ui"
import { Locale } from "../../util/locale"
import { Flag } from "../../flag/flag"
import { EOL } from "os"
import path from "path"
import type { SessionDeleteResult } from "@/task-api"
import { randomUUID } from "node:crypto"
import { targetOptions } from "../run-options"
import { assertPublicSessionOperationAuthority } from "@/mission/public-session-authority"
import { HttpQueryLimit } from "@/server/query-schema"

export function targetDirectory(dir?: string): string {
  const raw: unknown = dir
  if (Array.isArray(raw)) {
    throw new TypeError(local("--dir may only be specified once", "--dir 只能指定一次"))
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

async function pagerCmd() {
  const { Filesystem } = await import("../../util/filesystem")
  const { which } = await import("@/util/which")
  const lessOptions = ["-R", "-S"]
  if (process.platform !== "win32") {
    const less = which("less")
    return less ? [less, ...lessOptions] : undefined
  }

  // user could have less installed via other options
  const lessOnPath = which("less")
  if (lessOnPath) {
    if (Filesystem.stat(lessOnPath)?.size) return [lessOnPath, ...lessOptions]
  }

  if (Flag.OPENCORVUS_GIT_BASH_PATH) {
    const less = path.join(Flag.OPENCORVUS_GIT_BASH_PATH, "..", "..", "usr", "bin", "less.exe")
    if (Filesystem.stat(less)?.size) return [less, ...lessOptions]
  }

  const git = which("git")
  if (git) {
    const less = path.join(git, "..", "..", "usr", "bin", "less.exe")
    if (Filesystem.stat(less)?.size) return [less, ...lessOptions]
  }

  return undefined
}

export const SessionCommand = cmd({
  ...commands.session,
  builder: (yargs: Argv) =>
    yargs
      .command(SessionListCommand)
      .command(SessionForkCommand)
      .command(SessionDeleteCommand)
      .command(SessionContextCommand)
      .command(SessionRewindCommand)
      .command(SessionRolloutCommand)
      .command(SessionEventsCommand)
      .command(SessionSubmitCommand)
      .demandCommand(),
  async handler() {},
})

const SessionRolloutCommand = cmd({
  command: "rollout <sessionID>",
  describe: local(
    "export a session rollout including messages, interactive artifacts and attachment bytes, or summarize its events",
    "导出包含消息、交互产物和附件字节的会话记录，或汇总其事件",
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
                local(`Session Rollout Timeline: ${args.sessionID}`, `会话时间线 ${args.sessionID}`),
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
        } else {
          const jsonl = await SessionEventLog.exportJsonl(args.sessionID)
          rendered = jsonl ? jsonl + EOL : ""
        }
        if (args.output) {
          await fs.mkdir(path.dirname(path.resolve(args.output)), { recursive: true })
          await fs.writeFile(args.output, rendered, "utf8")
          process.stdout.write(
            local(
              `Wrote rollout for ${args.sessionID} to ${args.output}${EOL}`,
              `已将会话 ${args.sessionID} 的记录写入 ${args.output}${EOL}`,
            ),
          )
        } else {
          process.stdout.write(rendered)
        }
      },
      "identity",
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

const SessionEventsCommand = cmd({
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
      .option("dir", targetOptions.dir),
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
    })
  },
})

const SessionSubmitCommand = cmd({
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
      .option("dir", targetOptions.dir),
  handler: async (args) => {
    const { Plugin } = await import("@/plugin")
    const { bootstrap } = await import("../bootstrap")
    await bootstrap(targetDirectory(args.dir), async () => {
      let rawParsed: unknown
      try {
        rawParsed = JSON.parse(args.op)
      } catch (error) {
        throw new Error(
          local(
            `Invalid --op JSON: ${error instanceof Error ? error.message : String(error)}`,
            `--op 的 JSON 无效，${error instanceof Error ? error.message : String(error)}`,
          ),
          {
            cause: error,
          },
        )
      }
      const op = HarnessOpSchema.parse(rawParsed)
      const port = await Plugin.openHarnessPort(args.sessionID)
      const receipt = await port.submit(op)
      process.stdout.write(JSON.stringify(receipt) + EOL)
    })
  },
})

const SessionContextCommand = cmd({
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
      .option("dir", targetOptions.dir),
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
    })
  },
})

const SessionForkCommand = cmd({
  command: "fork <sessionID>",
  describe: local(
    "branch an existing session into an independent root session with KV-cache and context continuity",
    "派生保留缓存和上下文的独立根会话",
  ),
  builder: (yargs: Argv) =>
    yargs
      .positional("sessionID", {
        describe: local("source session ID to fork", "来源会话标识"),
        type: "string",
        demandOption: true,
      })
      .option("through", {
        type: "string",
        describe: local(
          "inclusive message ID checkpoint to fork through (keeps this message and earlier turns)",
          "派生至此消息（包含该消息）",
        ),
      })
      .option("before", {
        type: "string",
        describe: local(
          "exclusive message ID boundary to fork strictly before (omits this message and later turns)",
          "派生至此消息之前（不含该消息）",
        ),
      })
      .option("title", {
        type: "string",
        describe: local("custom title for the forked session", "派生会话标题"),
      })
      .option("worktree", {
        type: "boolean",
        describe: local(
          "create an isolated managed Git worktree for the forked session",
          "为派生会话创建独立托管 Git 工作树",
        ),
        default: false,
      })
      .option("settled-only", {
        type: "boolean",
        describe: local(
          "fork only through the latest completed assistant reply when the source is running",
          "运行中仅派生至最后一条已完成的回复",
        ),
        default: false,
      })
      .option("json", {
        type: "boolean",
        describe: local("output forked session metadata as JSON", "以 JSON 输出派生会话元数据"),
        default: false,
      })
      .option("dir", targetOptions.dir),
  handler: async (args) => {
    const { Session } = await import("../../session")
    const { Plugin } = await import("@/plugin")
    const { bootstrap } = await import("../bootstrap")
    if (args.through && args.before) {
      throw new Error(
        "Cannot combine --through and --before; choose either an inclusive or exclusive message boundary.",
      )
    }
    await bootstrap(targetDirectory(args.dir), async () => {
      const port = await Plugin.openHarnessPort(args.sessionID)
      const receipt = await port.submit({
        type: "fork",
        ...(args.before ? { messageID: args.before } : {}),
        ...(args.through ? { throughMessageID: args.through } : {}),
        ...(args.title ? { title: args.title } : {}),
        ...(args.worktree ? { isolation: "worktree" as const } : {}),
        ...(args.settledOnly ? { settledOnly: true } : {}),
      })
      const forked = receipt.detail?.session as Session.Info
      if (args.json) {
        process.stdout.write(JSON.stringify(forked, null, 2) + EOL)
        return
      }
      const lineage = Session.forkLineage(forked.metadata)
      process.stdout.write(local(`Forked session: ${forked.id}${EOL}`, `派生会话 ${forked.id}${EOL}`))
      process.stdout.write(local(`Title: ${forked.title}${EOL}`, `标题 ${forked.title}${EOL}`))
      process.stdout.write(local(`Directory: ${forked.directory}${EOL}`, `目录 ${forked.directory}${EOL}`))
      if (lineage) {
        process.stdout.write(
          `Lineage: source=${lineage.sourceSessionID} | boundary=${lineage.boundaryMode}${
            lineage.forkPointMessageID ? ` (${lineage.forkPointMessageID})` : ""
          } | inherited=${lineage.inheritedMessageCount} messages | isolation=${lineage.isolation}${
            lineage.worktreeBranch ? ` (${lineage.worktreeBranch})` : ""
          }${EOL}`,
        )
      }
    })
  },
})

const SessionRewindCommand = cmd({
  command: "rewind <sessionID>",
  describe: t("rewindHelp"),
  builder: (yargs: Argv) =>
    yargs
      .positional("sessionID", {
        describe: t("rewindID"),
        type: "string",
        demandOption: true,
      })
      .option("to", {
        type: "string",
        describe: t("rewindTarget"),
        demandOption: true,
      })
      .option("preview-token", { type: "string", describe: t("previewFlag") })
      .option("apply", {
        type: "boolean",
        describe: t("rewindApply"),
        default: false,
      })
      .option("fork", {
        type: "boolean",
        describe: t("rewindFork"),
        default: false,
      })
      .option("json", {
        type: "boolean",
        describe: t("rewindJSON"),
        default: false,
      })
      .option("dir", targetOptions.dir),
  handler: async (args) => {
    const { SessionRewind } = await import("../../session/rewind")
    const { bootstrap } = await import("../bootstrap")
    const { writeRunError } = await import("../run-error")
    const fail = (name: string, message: string) => {
      process.exitCode = ExitCode.FAILURE
      if (args.json) writeRunError({ name, data: { message } })
      else UI.error(message)
    }
    if ((args.apply || args.fork) && !args.previewToken) {
      return fail("RewindPreviewRequiredError", t("needPreview"))
    }
    await bootstrap(targetDirectory(args.dir), async () => {
      const result = await SessionRewind.rewindAndFork({
        expectedPreviewToken: args.previewToken,
        sessionID: args.sessionID,
        targetMessageID: args.to,
        applyFiles: Boolean(args.apply),
        forkConversation: Boolean(args.fork),
      }).catch((error) => {
        if (error?.name === "RewindPreviewStaleError") return fail(error.name, t("stalePreviewFlag"))
        if (!args.json) throw error
        return fail(error instanceof Error ? error.name : "Error", error instanceof Error ? error.message : String(error))
      })
      if (!result) return
      if (args.json) {
        process.stdout.write(JSON.stringify(result, null, 2) + EOL)
        return
      }
      const status = args.apply
        ? t(result.filesReverted ? "restored" : "unchanged")
        : args.fork
          ? t("forkOnly")
          : t("dryPreview")
      process.stdout.write(status + " · " + result.sessionID + " → " + result.targetMessageID + EOL)
      process.stdout.write(
        t("rewindCounts", {
          count: result.messagesAfterTarget,
          patches: result.patchCount,
          files: result.affectedFiles.length,
        }) + EOL,
      )
      const skipped = new Set(result.skippedFiles)
      for (const file of result.affectedFiles) {
        process.stdout.write(`  - ${file}${skipped.has(file) ? " " + t("fileSkipped") : ""}${EOL}`)
      }
      if (result.forkedSession) {
        process.stdout.write(t("forkedID", { id: result.forkedSession.id }) + EOL)
      }
      if (!args.apply && !args.fork) {
        process.stdout.write(t("previewKey", { token: result.previewToken }) + EOL + t("needPreview") + EOL)
      }
    })
  },
})

export function deletionCandidates(list: typeof Session.listGlobal, projectID: string) {
  const roots: Session.Info[] = []
  let cursor: { cursorUpdated: number; cursorSessionID: string } | undefined
  const limit = 500
  for (;;) {
    const page = [...list({ roots: true, archived: true, limit, ...cursor })]
    roots.push(...page.filter((s) => s.projectID === projectID))
    const last = page.at(-1)
    if (!last || page.length < limit) return roots
    cursor = { cursorUpdated: last.time.updated, cursorSessionID: last.id }
  }
}

export function assertSessionDeleteTargets(targets: Session.Info[]): void {
  for (const target of targets) {
    assertPublicSessionOperationAuthority(target, "session.delete")
  }
}

export function coerceDeleteSearch(raw: unknown): string | undefined {
  if (raw === undefined) return undefined
  if (Array.isArray(raw)) {
    throw new TypeError(local("--search may only be specified once", "--search 只能指定一次"))
  }
  if (typeof raw !== "string" || !raw.trim()) {
    throw new TypeError(local("--search requires a nonblank query", "--search 需要非空搜索条件"))
  }
  return raw
}

export function validateSessionDeleteSelector(args: { sessionID?: string; all?: boolean; search?: string }): void {
  if (args.sessionID && (args.all || args.search !== undefined)) {
    throw new Error(
      local(
        "Cannot combine a session ID with --all or --search",
        "不能将指定会话标识与 --all 或 --search 同时使用",
      ),
    )
  }
}

const SessionDeleteCommand = cmd({
  command: "delete [sessionID]",
  aliases: ["rm", "remove"],
  describe: local("delete sessions", "删除会话"),
  builder: (yargs: Argv) =>
    yargs
      .positional("sessionID", {
        describe: local("session ID to delete", "要删除的会话标识"),
        type: "string",
      })
      .option("all", {
        type: "boolean",
        describe: local("delete all filtered root sessions", "删除筛选后的所有根会话"),
        default: false,
      })
      .option("search", {
        type: "string",
        requiresArg: true,
        coerce: coerceDeleteSearch,
        describe: local("filter root sessions by title or id", "按标题或标识筛选根会话"),
      })
      .option("yes", {
        alias: "y",
        type: "boolean",
        describe: local("skip confirmation prompt", "跳过确认"),
        default: false,
      })
      .option("dir", targetOptions.dir)
      .check((args) => {
        validateSessionDeleteSelector(args)
        return true
      }),
  handler: async (args) => {
    const { Session } = await import("../../session")
    const { bootstrap } = await import("../bootstrap")
    const prompts = await import("@clack/prompts")
    const { EngineService } = await import("@/task-api")
    await bootstrap(targetDirectory(args.dir), async () => {
      const { Instance } = await import("../../project/instance")
      const roots = args.sessionID ? [] : deletionCandidates(Session.listGlobal, Instance.project.id)
      const term = args.search?.toLowerCase()
      const filtered =
        term === undefined
          ? roots
          : roots.filter((x) => x.title.toLowerCase().includes(term) || x.id.toLowerCase().includes(term))

      if (!args.sessionID && filtered.length === 0) {
        console.log(local("No sessions found", "尚无会话，运行 opencorvus 新建会话。"))
        return
      }

      let targets: Session.Info[] = []

      if (args.sessionID) {
        const session = await Session.get(args.sessionID).catch(() => null)
        if (!session) {
          UI.error(local(`Session not found: ${args.sessionID}`, `未找到会话 ${args.sessionID}`))
          process.exitCode = ExitCode.FAILURE
          return
        }
        if (session.projectID !== Instance.project.id) {
          UI.error(
            local(
              `Session ${args.sessionID} belongs to project "${session.directory}", not "${Instance.directory}". Re-run with --dir "${session.directory}".`,
              `会话 ${args.sessionID} 属于项目“${session.directory}”，而非当前目录“${Instance.directory}”。请使用 --dir "${session.directory}" 重试。`,
            ),
          )
          process.exitCode = ExitCode.FAILURE
          return
        }
        targets = [session]
      }

      if (!args.sessionID && args.all) {
        targets = filtered
      }

      if (!args.sessionID && !args.all) {
        const selected = await prompts.multiselect({
          message: local("Select sessions to delete", "选择要删除的会话"),
          options: filtered.map((session) => ({
            label: session.title,
            value: session.id,
            hint: `${session.id} | ${Locale.todayTimeOrDateTime(session.time.updated)}`,
          })),
        })
        if (prompts.isCancel(selected)) throw new UI.CancelledError()
        const ids = new Set(selected)
        targets = filtered.filter((x) => ids.has(x.id))
      }

      if (targets.length === 0) {
        UI.println(local("No sessions selected", "未选择会话"))
        return
      }

      assertSessionDeleteTargets(targets)

      if (!args.yes) {
        const message =
          targets.length === 1
            ? local(`Delete session "${targets[0]!.title}"?`, `删除会话“${targets[0]!.title}”？`)
            : local(`Delete ${targets.length} sessions?`, `删除 ${number(targets.length)} 个会话？`)
        const confirm = await prompts.confirm({
          message,
          initialValue: false,
        })
        if (prompts.isCancel(confirm) || !confirm) throw new UI.CancelledError()
      }

      const suffix = targets.length === 1 ? "" : "s"
      const spinner = prompts.spinner()
      spinner.start(
        local(`Deleting ${targets.length} session${suffix}...`, `正在删除 ${number(targets.length)} 个会话…`),
      )
      const results: SessionDeleteResult[] = []
      try {
        for (const target of targets) {
          results.push(
            await EngineService.deleteSession(target.id, {
              cancellationOrigin: {
                actor: "user",
                source: "session.delete",
                surface: "api",
                requestID: randomUUID(),
                reason: "session deleted from the command-line interface",
              },
            }),
          )
        }
      } catch (error) {
        spinner.stop(local("Session deletion failed", "删除会话失败"), 1)
        throw error
      }
      const retained = results.filter((result) => result.sessionHistoryRetained).length
      const authorizationAudit = results.filter((result) => result.authorizationAuditRetained).length
      const residue = results.filter((result) => result.status === "physically_deleted_with_residue").length
      const physical = results.length - retained - residue
      spinner.stop(
        local(
          `Settled ${targets.length} session${suffix}: ${retained} with Session history retained, ${physical} physically deleted, ${residue} with runtime cleanup pending; authorization audit retained for ${authorizationAudit}`,
          `已处理 ${number(targets.length)} 个会话，保留历史 ${retained} 个，物理删除 ${physical} 个，等待清理 ${residue} 个，保留授权审计 ${authorizationAudit} 个`,
        ),
      )
    })
  },
})

const SessionListCommand = cmd({
  command: "list",
  describe: local("list sessions", "列出会话"),
  builder: (yargs: Argv) => {
    return yargs
      .option("max-count", {
        alias: "n",
        describe: local("limit to N most recent sessions", "最近会话的最大数量"),
        type: "string",
        coerce(raw: unknown) {
          const limit = HttpQueryLimit.safeParse(raw)
          if (typeof raw !== "string" || !/^[1-9]\d*$/.test(raw) || !limit.success)
            throw new TypeError(local("--max-count must be an integer from 1 to 200", "--max-count 必须是 1 到 200 之间的整数"))
          return limit.data
        },
      })
      .option("format", {
        describe: local("output format", "输出格式"),
        type: "string",
        choices: ["table", "json"] as const,
        default: "table" as const,
        coerce(raw: unknown) {
          if (Array.isArray(raw)) {
            throw new TypeError(local("--format may only be specified once", "--format 只能指定一次"))
          }
          if (raw !== "table" && raw !== "json") {
            throw new TypeError(local("Invalid --format value: must be table or json", "无效的 --format 值：必须为 table 或 json"))
          }
          return raw
        },
      })
      .option("dir", targetOptions.dir)
  },
  handler: async (args) => {
    const { Session } = await import("../../session")
    const { bootstrap } = await import("../bootstrap")
    await bootstrap(
      targetDirectory(args.dir),
      async () => {
        const sessions = [...Session.list({ roots: true, limit: args.maxCount })]
        if (args.format === "json") {
          console.log(formatSessionJSON(sessions, Session.forkLineage))
          return
        }
        if (sessions.length === 0) return

        const output = formatSessionTable(
          sessions.map((session) => ({
            id: session.id,
            time: session.time,
            title: formatSessionDisplayTitle(session, Session.forkLineage(session.metadata)),
          })),
        )
        if (process.stdout.isTTY && !args.maxCount) {
          const { Process } = await import("../../util/process")
          try {
            const command = await pagerCmd()
            if (!command) return console.log(output)
            const proc = await Process.spawnHost(command, { stdin: "pipe", stdout: "inherit", stderr: "inherit" })
            if (!proc.stdin) return console.log(output)
            try {
              await proc.stdin.write(new TextEncoder().encode(output))
            } finally {
              await proc.stdin.close()
            }
            if ((await proc.exited) !== 0) console.log(output)
          } catch {
            console.log(output)
          }
        } else {
          console.log(output)
        }
      },
      "identity",
    )
  },
})

function formatSessionDisplayTitle(session: Session.Info, lineage: ReturnType<typeof Session.forkLineage>): string {
  if (!lineage) return session.title
  const suffix = lineage.isolation === "worktree" ? `[fork·wt]` : `[fork]`
  return `${session.title} ${suffix}`
}

export function formatSessionTable(
  sessions: readonly { id: string; title: string; time: { updated: number } }[],
): string {
  const lines: string[] = []

  const maxIdWidth = Math.max(20, ...sessions.map((s) => displayWidth(s.id)))
  const maxTitleWidth = Math.max(25, ...sessions.map((s) => displayWidth(s.title)))

  const header =
    padCells(local("Session ID", "会话标识"), maxIdWidth) +
    "  " +
    padCells(local("Title", "标题"), maxTitleWidth) +
    "  " +
    local("Updated", "更新时间")
  lines.push(header)
  lines.push("─".repeat(displayWidth(header)))
  for (const session of sessions) {
    const timeStr = new Date(session.time.updated).toLocaleString(language())
    const line = `${padCells(session.id, maxIdWidth)}  ${padCells(session.title, maxTitleWidth)}  ${timeStr}`
    lines.push(line)
  }

  return lines.join(EOL)
}

function formatSessionJSON(sessions: Session.Info[], forkLineage: typeof Session.forkLineage): string {
  const jsonData = sessions.map((session) => {
    const lineage = forkLineage(session.metadata)
    return {
      id: session.id,
      title: session.title,
      updated: session.time.updated,
      created: session.time.created,
      projectId: session.projectID,
      directory: session.directory,
      ...(lineage
        ? {
            fork: {
              sourceSessionId: lineage.sourceSessionID,
              rootSessionId: lineage.rootSessionID,
              boundaryMode: lineage.boundaryMode,
              ...(lineage.forkPointMessageID ? { forkPointMessageId: lineage.forkPointMessageID } : {}),
              inheritedMessageCount: lineage.inheritedMessageCount,
              isolation: lineage.isolation,
              ...(lineage.worktreeBranch ? { worktreeBranch: lineage.worktreeBranch } : {}),
            },
          }
        : {}),
    }
  })
  return JSON.stringify(jsonData, null, 2)
}

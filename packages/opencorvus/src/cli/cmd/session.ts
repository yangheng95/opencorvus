import { t } from "../interactive/i18n"
import { ExitCode } from "../exit"
import { commands } from "../command-info"
import { displayWidth, padCells } from "../terminal/width"
import type { Argv } from "yargs"
import { cmd } from "./cmd"
import { sessionForExport } from "./export"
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
import { assertPublicSessionOperationAuthority } from "@/mission/public-session-authority"

async function pagerCmd() {
  const { Filesystem } = await import("../../util/filesystem")
  const { which } = await import("@/util/which")
  const lessOptions = ["-R", "-S"]
  if (process.platform !== "win32") {
    return ["less", ...lessOptions]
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

  // Fall back to Windows built-in more (via cmd.exe)
  return ["cmd", "/c", "more"]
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
  describe:
    "export a session rollout including messages, interactive artifacts and attachment bytes, or summarize its events",
  builder: (yargs: Argv) =>
    yargs
      .positional("sessionID", {
        describe: "session ID to export or summarize",
        type: "string",
        demandOption: true,
      })
      .option("summary", {
        type: "boolean",
        describe: "display projected event summary instead of raw JSONL lines",
        default: false,
      })
      .option("timeline", {
        type: "boolean",
        describe: "display chronological rollout trajectory with token/cache/tool latency metrics",
        default: false,
      })
      .option("benchmark", {
        type: "boolean",
        describe:
          "evaluate deterministic SOTA Harness Benchmark Scorecard (KV cache hit rate, first-turn budget, tool error rate, micro-compaction savings)",
        default: false,
      })
      .option("json", {
        type: "boolean",
        describe: "output summary, timeline, or benchmark scorecard as JSON",
        default: false,
      })
      .option("output", {
        alias: "o",
        type: "string",
        describe: "write rollout output to a file path instead of stdout",
      }),
  handler: async (args) => {
    const { SessionEventLog } = await import("../../session/event-log")
    const { bootstrap } = await import("../bootstrap")
    await bootstrap(
      process.cwd(),
      async () => {
        if (!(await sessionForExport(args.sessionID))) return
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
                `Session Rollout Timeline: ${args.sessionID}`,
                `Events: ${timeline.summary.totalEvents} | Input: ${timeline.totals.inputTokens} | Cache read: ${timeline.totals.cacheReadTokens} | Output: ${timeline.totals.outputTokens} | Tool time: ${timeline.totals.toolDurationMs}ms`,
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
                `Session Rollout Summary: ${args.sessionID}`,
                `Total events: ${summary.totalEvents} | Latest seq: ${summary.latestSeq}`,
                `By kind: ${
                  Object.entries(summary.counts)
                    .filter(([, count]) => count > 0)
                    .map(([kind, count]) => `${kind}=${count}`)
                    .join(", ") || "none"
                }`,
                ...(summary.lastCompactionSeq !== undefined
                  ? [`Last compaction seq: ${summary.lastCompactionSeq}`]
                  : []),
                ...(toolCounts.length > 0 ? ["Tool calls:", ...toolCounts] : []),
              ].join(EOL) + EOL
          }
        } else {
          const jsonl = await SessionEventLog.exportJsonl(args.sessionID)
          rendered = jsonl ? jsonl + EOL : ""
        }
        if (args.output) {
          await fs.mkdir(path.dirname(path.resolve(args.output)), { recursive: true })
          await fs.writeFile(args.output, rendered, "utf8")
          process.stdout.write(`Wrote rollout for ${args.sessionID} to ${args.output}${EOL}`)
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
    if (!result.success) throw new Error(`${field} must be a nonnegative safe integer`)
    return result.data
  }
}

const SessionEventsCommand = cmd({
  command: "events <sessionID>",
  describe: "stream replayable or live HarnessEvent NDJSON records from a session's HarnessProtocol port",
  builder: (yargs: Argv) =>
    yargs
      .positional("sessionID", {
        describe: "session ID to stream events from",
        type: "string",
        demandOption: true,
      })
      .option("after-seq", {
        type: "string",
        coerce: eventNumber("--after-seq"),
        describe: "only emit events after this nonnegative integer sequence cursor (default 0)",
      })
      .option("follow", {
        alias: "f",
        type: "boolean",
        describe: "continue streaming live committed events until interrupted or --idle-exit settles",
        default: false,
      })
      .option("live", {
        type: "boolean",
        describe:
          "stream real-time token deltas, tool progress, permission requests, and status transitions alongside committed events",
        default: false,
      })
      .option("idle-exit", {
        type: "boolean",
        describe: "when paired with --follow or --live, exit automatically once the session is no longer busy",
        default: false,
      })
      .option("max-events", {
        type: "string",
        coerce: eventNumber("--max-events"),
        describe: "maximum number of events to emit (nonnegative integer, zero closes immediately)",
      }),
  handler: async (args) => {
    const { Plugin } = await import("@/plugin")
    const { bootstrap } = await import("../bootstrap")
    await bootstrap(process.cwd(), async () => {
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
  describe: "submit a typed HarnessOp JSON payload to a session's HarnessProtocol port",
  builder: (yargs: Argv) =>
    yargs
      .positional("sessionID", {
        describe: "target session ID",
        type: "string",
        demandOption: true,
      })
      .option("op", {
        type: "string",
        describe: 'JSON-encoded HarnessOp payload (e.g. \'{"type":"steer","text":"continue"}\')',
        demandOption: true,
      }),
  handler: async (args) => {
    const { Plugin } = await import("@/plugin")
    const { bootstrap } = await import("../bootstrap")
    await bootstrap(process.cwd(), async () => {
      let rawParsed: unknown
      try {
        rawParsed = JSON.parse(args.op)
      } catch (error) {
        throw new Error(`Invalid --op JSON: ${error instanceof Error ? error.message : String(error)}`, {
          cause: error,
        })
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
  describe: "inspect token budget, cache hit rate, and tool output breakdown for a session",
  builder: (yargs: Argv) =>
    yargs
      .positional("sessionID", {
        describe: "session ID to inspect",
        type: "string",
        demandOption: true,
      })
      .option("json", {
        type: "boolean",
        describe: "output diagnostics as JSON",
        default: false,
      }),
  handler: async (args) => {
    const { SessionContextDiagnostics } = await import("../../session/context-diagnostics")
    const { bootstrap } = await import("../bootstrap")
    await bootstrap(process.cwd(), async () => {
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
  describe: "branch an existing session into an independent root session with KV-cache and context continuity",
  builder: (yargs: Argv) =>
    yargs
      .positional("sessionID", {
        describe: "source session ID to fork",
        type: "string",
        demandOption: true,
      })
      .option("through", {
        type: "string",
        describe: "inclusive message ID checkpoint to fork through (keeps this message and earlier turns)",
      })
      .option("before", {
        type: "string",
        describe: "exclusive message ID boundary to fork strictly before (omits this message and later turns)",
      })
      .option("title", {
        type: "string",
        describe: "custom title for the forked session",
      })
      .option("worktree", {
        type: "boolean",
        describe: "create an isolated managed Git worktree for the forked session",
        default: false,
      })
      .option("settled-only", {
        type: "boolean",
        describe: "fork only through the latest completed assistant reply when the source is running",
        default: false,
      })
      .option("json", {
        type: "boolean",
        describe: "output forked session metadata as JSON",
        default: false,
      }),
  handler: async (args) => {
    const { Session } = await import("../../session")
    const { Plugin } = await import("@/plugin")
    const { bootstrap } = await import("../bootstrap")
    if (args.through && args.before) {
      throw new Error(
        "Cannot combine --through and --before; choose either an inclusive or exclusive message boundary.",
      )
    }
    await bootstrap(process.cwd(), async () => {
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
      process.stdout.write(`Forked session: ${forked.id}${EOL}`)
      process.stdout.write(`Title: ${forked.title}${EOL}`)
      process.stdout.write(`Directory: ${forked.directory}${EOL}`)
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
      }),
  handler: async (args) => {
    const { SessionRewind } = await import("../../session/rewind")
    const { bootstrap } = await import("../bootstrap")
    await bootstrap(process.cwd(), async () => {
      if ((args.apply || args.fork) && !args.previewToken) {
        process.exitCode = ExitCode.FAILURE
        return UI.error(t("needPreview"))
      }
      const result = await SessionRewind.rewindAndFork({
        expectedPreviewToken: args.previewToken,
        sessionID: args.sessionID,
        targetMessageID: args.to,
        applyFiles: Boolean(args.apply),
        forkConversation: Boolean(args.fork),
      }).catch(error => {
        if (error?.name !== "RewindPreviewStaleError") throw error
        process.exitCode = ExitCode.FAILURE
        UI.error(t("stalePreviewFlag"))
      })
      if (!result) return
      if (args.json) {
        process.stdout.write(JSON.stringify(result, null, 2) + EOL)
        return
      }
      const status = args.apply ? t(result.filesReverted ? "restored" : "unchanged")
        : args.fork ? t("forkOnly") : t("dryPreview")
      process.stdout.write(status + " · " + result.sessionID + " → " + result.targetMessageID + EOL)
      process.stdout.write(t("rewindCounts", {
        count: result.messagesAfterTarget, patches: result.patchCount, files: result.affectedFiles.length,
      }) + EOL)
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

export function assertSessionDeleteTargets(targets: Session.Info[]): void {
  for (const target of targets) {
    assertPublicSessionOperationAuthority(target, "session.delete")
  }
}

const SessionDeleteCommand = cmd({
  command: "delete [sessionID]",
  aliases: ["rm", "remove"],
  describe: "delete sessions",
  builder: (yargs: Argv) =>
    yargs
      .positional("sessionID", {
        describe: "session ID to delete",
        type: "string",
      })
      .option("all", {
        type: "boolean",
        describe: "delete all filtered root sessions",
        default: false,
      })
      .option("search", {
        type: "string",
        describe: "filter root sessions by title or id",
      })
      .option("yes", {
        alias: "y",
        type: "boolean",
        describe: "skip confirmation prompt",
        default: false,
      }),
  handler: async (args) => {
    const { Session } = await import("../../session")
    const { bootstrap } = await import("../bootstrap")
    const prompts = await import("@clack/prompts")
    const { EngineService } = await import("@/task-api")
    await bootstrap(process.cwd(), async () => {
      const all = args.sessionID ? [] : [...Session.list({ limit: 10_000 })]
      const roots = all.filter((x) => !x.parentID)
      const term = args.search?.toLowerCase()
      const filtered =
        term === undefined
          ? roots
          : roots.filter((x) => x.title.toLowerCase().includes(term) || x.id.toLowerCase().includes(term))

      if (!args.sessionID && filtered.length === 0) {
        UI.println("No sessions found")
        return
      }

      let targets: Session.Info[] = []

      if (args.sessionID) {
        const session = await Session.get(args.sessionID).catch(() => null)
        if (!session) {
          UI.error(`Session not found: ${args.sessionID}`)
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
          message: "Select sessions to delete",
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
        UI.println("No sessions selected")
        return
      }

      assertSessionDeleteTargets(targets)

      if (!args.yes) {
        const message =
          targets.length === 1 ? `Delete session "${targets[0]!.title}"?` : `Delete ${targets.length} sessions?`
        const confirm = await prompts.confirm({
          message,
          initialValue: false,
        })
        if (prompts.isCancel(confirm) || !confirm) throw new UI.CancelledError()
      }

      const suffix = targets.length === 1 ? "" : "s"
      const spinner = prompts.spinner()
      spinner.start(`Deleting ${targets.length} session${suffix}...`)
      const results: SessionDeleteResult[] = []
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
      const retained = results.filter((result) => result.sessionHistoryRetained).length
      const authorizationAudit = results.filter((result) => result.authorizationAuditRetained).length
      const residue = results.filter((result) => result.status === "physically_deleted_with_residue").length
      const physical = results.length - retained - residue
      spinner.stop(
        `Settled ${targets.length} session${suffix}: ${retained} with Session history retained, ${physical} physically deleted, ${residue} with runtime cleanup pending; authorization audit retained for ${authorizationAudit}`,
      )
    })
  },
})

const SessionListCommand = cmd({
  command: "list",
  describe: "list sessions",
  builder: (yargs: Argv) => {
    return yargs
      .option("max-count", {
        alias: "n",
        describe: "limit to N most recent sessions",
        type: "number",
      })
      .option("format", {
        describe: "output format",
        type: "string",
        choices: ["table", "json"],
        default: "table",
      })
  },
  handler: async (args) => {
    const { Session } = await import("../../session")
    const { bootstrap } = await import("../bootstrap")
    await bootstrap(
      process.cwd(),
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
          const proc = await Process.spawnHost(await pagerCmd(), {
            stdin: "pipe",
            stdout: "inherit",
            stderr: "inherit",
          })

          if (!proc.stdin) {
            console.log(output)
            return
          }

          await proc.stdin.write(new TextEncoder().encode(output))
          await proc.stdin.close()
          await proc.exited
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

  const header = `${padCells("Session ID", maxIdWidth)}  ${padCells("Title", maxTitleWidth)}  Updated`
  lines.push(header)
  lines.push("─".repeat(displayWidth(header)))
  for (const session of sessions) {
    const timeStr = Locale.todayTimeOrDateTime(session.time.updated)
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

import { targetDirectory, validateRolloutViewSelection, SessionRolloutCommand, SessionImportRolloutCommand, SessionEventsCommand, SessionSubmitCommand, SessionContextCommand } from "./session-history"
export { targetDirectory, validateRolloutViewSelection }
import { local, language, number, t } from "../interactive/i18n"
import { ExitCode } from "../exit"
import { commands, sessionDeleteCommand } from "../command-info"
import { resolveTableOrJsonOutputFormat } from "../run-error"
import { coerceOptionalSingleChoice } from "./attach-options"
import { displayWidth, padCells } from "../terminal/width"
import type { Argv } from "yargs"
import { cmd } from "./cmd"
import type { Session } from "../../session"
import { UI } from "../ui"
import { CliInputError, CliValidationTypeError } from "../error"
import { Locale } from "../../util/locale"
import { Flag } from "../../flag/flag"
import { EOL } from "os"
import path from "path"
import type { SessionDeleteResult } from "@/task-api"
import { randomUUID } from "node:crypto"
import { targetOptions } from "../run-options"
import { assertPublicSessionOperationAuthority } from "@/mission/public-session-authority"
import { HttpQueryLimit } from "@/server/query-schema"
import { Identifier } from "@/id/id"
import { NotFoundError } from "@/storage/db"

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
      .command(SessionImportRolloutCommand)
      .command(SessionEventsCommand)
      .command(SessionSubmitCommand)
      .demandCommand(),
  async handler() {},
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
        requiresArg: true,
        describe: local(
          "inclusive message ID checkpoint to fork through (keeps this message and earlier turns)",
          "派生至此消息（包含该消息）",
        ),
      })
      .option("before", {
        type: "string",
        requiresArg: true,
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
      .option("dir", targetOptions.dir)
      .check((args) => {
        const parsedSession = Identifier.schema("session").safeParse(args.sessionID)
        if (!parsedSession.success) {
          throw new CliValidationTypeError(
            `Invalid sessionID: ${parsedSession.error.issues[0]?.message ?? "Invalid canonical session identifier"}`,
          )
        }
        if (args.through !== undefined && args.before !== undefined) {
          throw new CliValidationTypeError(
            "Cannot combine --through and --before; choose either an inclusive or exclusive message boundary.",
          )
        }
        if (args.through !== undefined && !Identifier.isCanonical("message", args.through)) {
          throw new CliValidationTypeError("Invalid --through message ID: Invalid canonical message identifier")
        }
        if (args.before !== undefined && !Identifier.isCanonical("message", args.before)) {
          throw new CliValidationTypeError("Invalid --before message ID: Invalid canonical message identifier")
        }
        return true
      }),
  handler: async (args) => {
    const parsedSessionID = Identifier.schema("session").parse(args.sessionID)
    const { Session } = await import("../../session")
    let validatedTitle: string | undefined
    if (args.title !== undefined) {
      const parsedTitle = Session.TitleSchema.safeParse(args.title)
      if (!parsedTitle.success) {
        throw new CliInputError({
          message: `Invalid --title: ${parsedTitle.error.issues[0]?.message ?? "Title must be 1 to 200 non-blank characters"}`,
        })
      }
      validatedTitle = parsedTitle.data
    }
    const { Plugin } = await import("@/plugin")
    const { bootstrap } = await import("../bootstrap")
    await bootstrap(targetDirectory(args.dir), async () => {
      const port = await Plugin.openHarnessPort(parsedSessionID)
      const receipt = await port.submit({
        type: "fork",
        ...(args.before !== undefined ? { messageID: args.before } : {}),
        ...(args.through !== undefined ? { throughMessageID: args.through } : {}),
        ...(validatedTitle !== undefined ? { title: validatedTitle } : {}),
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
    }, "identity", { persistRegistration: false })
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
      .option("dir", targetOptions.dir)
      .check((args) => {
        const parsedSession = Identifier.schema("session").safeParse(args.sessionID)
        if (!parsedSession.success) {
          throw new CliValidationTypeError(
            `Invalid sessionID: ${parsedSession.error.issues[0]?.message ?? "Invalid canonical session identifier"}`,
          )
        }
        if (!Identifier.isCanonical("message", args.to)) {
          throw new CliValidationTypeError("Invalid --to message ID: Invalid canonical message identifier")
        }
        return true
      }),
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
      const textOutput = formatSessionRewindText(result, { apply: Boolean(args.apply), fork: Boolean(args.fork) })
      process.stdout.write(textOutput)
    }, "identity", { persistRegistration: false })
  },
})

export function formatSessionRewindText(
  result: {
    sessionID: string
    targetMessageID: string
    previewToken: string
    completeness: "complete" | "partial"
    evictedCount: number
    messagesAfterTarget: number
    patchCount: number
    affectedFiles: readonly string[]
    skippedFiles?: readonly string[]
    uncheckpointedFiles?: readonly string[]
    filesReverted: boolean
    forkedSession?: { id: string }
  },
  options: { apply?: boolean; fork?: boolean },
): string {
  const lines: string[] = []
  const status = options.apply
    ? t(result.filesReverted ? "restored" : "unchanged")
    : options.fork
      ? t("forkOnly")
      : t("dryPreview")
  lines.push(status + " · " + result.sessionID + " → " + result.targetMessageID)
  lines.push(
    t("rewindCounts", {
      count: result.messagesAfterTarget,
      patches: result.patchCount,
      files: result.affectedFiles.length,
    }),
  )
  const skipped = new Set(result.skippedFiles)
  for (const file of result.affectedFiles) {
    lines.push(`  - ${file}${skipped.has(file) ? " " + t("fileSkipped") : ""}`)
  }
  if (result.completeness === "partial") {
    lines.push(
      result.evictedCount > 0
        ? t("rewindPartialWarningEvicted", { count: result.evictedCount })
        : t("rewindPartialWarning"),
    )
    if (result.uncheckpointedFiles?.length) {
      lines.push(t("rewindUncheckpointedHeader"))
      for (const file of result.uncheckpointedFiles) {
        lines.push(`  - ${file}`)
      }
    }
  }
  if (result.forkedSession) {
    lines.push(t("forkedID", { id: result.forkedSession.id }))
  }
  if (!options.apply && !options.fork) {
    lines.push(t("previewKey", { token: result.previewToken }))
    lines.push(t("needPreview"))
  }
  return lines.join(EOL) + EOL
}

export function deletionCandidates(list: typeof Session.listGlobal, projectID: string, directory?: string) {
  const roots: Session.Info[] = []
  let cursor: { cursorUpdated: number; cursorSessionID: string } | undefined
  const limit = 500
  for (;;) {
    const page = [...list({ roots: true, archived: true, limit, ...cursor, ...(directory ? { directory } : {}) })]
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
    throw new CliValidationTypeError(
      local(
        "Cannot combine a session ID with --all or --search",
        "不能将指定会话标识与 --all 或 --search 同时使用",
      ),
    )
  }
}

const SessionDeleteCommand = cmd({
  command: sessionDeleteCommand.command,
  aliases: [...sessionDeleteCommand.aliases],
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
      .option(sessionDeleteCommand.confirmation.name, {
        ...sessionDeleteCommand.confirmation.option,
        describe: local("skip confirmation prompt", "跳过确认"),
      })
      .option("dir", targetOptions.dir)
      .check((args) => {
        validateSessionDeleteSelector(args)
        if (args.sessionID !== undefined) {
          const parsedSession = Identifier.schema("session").safeParse(args.sessionID)
          if (!parsedSession.success) {
            throw new CliValidationTypeError(
              `Invalid sessionID: ${parsedSession.error.issues[0]?.message ?? "Invalid canonical session identifier"}`,
            )
          }
        }
        return true
      }),
  handler: async (args) => {
    const validatedSessionID = args.sessionID ? Identifier.schema("session").parse(args.sessionID) : undefined
    const { Session } = await import("../../session")
    const { bootstrap } = await import("../bootstrap")
    const prompts = await import("@clack/prompts")
    const { EngineService } = await import("@/task-api")
    await bootstrap(targetDirectory(args.dir), async () => {
      const { Instance } = await import("../../project/instance")
      const roots = validatedSessionID ? [] : deletionCandidates(Session.listGlobal, Instance.project.id, Instance.directory)
      const term = args.search?.toLowerCase()
      const filtered =
        term === undefined
          ? roots
          : roots.filter((x) => x.title.toLowerCase().includes(term) || x.id.toLowerCase().includes(term))

      if (!validatedSessionID && filtered.length === 0) {
        console.log(local("No sessions found", "尚无会话，运行 opencorvus 新建会话。"))
        return
      }

      let targets: Session.Info[] = []

      if (validatedSessionID) {
        const session = await Session.get(validatedSessionID).catch((error) => {
          if (NotFoundError.isInstance(error)) return null
          throw error
        })
        if (!session) {
          UI.error(local(`Session not found: ${validatedSessionID}`, `未找到会话 ${validatedSessionID}`))
          process.exitCode = ExitCode.FAILURE
          return
        }
        if (session.projectID !== Instance.project.id) {
          UI.error(
            local(
              `Session ${validatedSessionID} belongs to project "${session.directory}", not "${Instance.directory}". Re-run with --dir "${session.directory}".`,
              `会话 ${validatedSessionID} 属于项目“${session.directory}”，而非当前目录“${Instance.directory}”。请使用 --dir "${session.directory}" 重试。`,
            ),
          )
          process.exitCode = ExitCode.FAILURE
          return
        }
        targets = [session]
      }

      if (!validatedSessionID && args.all) {
        targets = filtered
      }

      if (!validatedSessionID && !args.all) {
        const { requireInteractiveTerminal } = await import("../execution/session")
        requireInteractiveTerminal(
          local(
            "Interactive terminal required to select sessions to delete. Pass a <sessionID> or --all (optionally with --search) and --yes.",
            "选择要删除的会话需要交互式终端。请显式提供 <sessionID> 或 --all（可配合 --search）并传入 --yes。",
          ),
          { output: process.stdout },
        )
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
        const { requireInteractiveTerminal } = await import("../execution/session")
        requireInteractiveTerminal(
          local(
            "Interactive terminal required to confirm session deletion. Re-run with --yes to confirm non-interactively.",
            "确认删除会话需要交互式终端。请传入 --yes 进行非交互确认。",
          ),
          { output: process.stdout },
        )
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
    }, "identity", { persistRegistration: false })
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
        requiresArg: true,
        coerce(raw: unknown) {
          const limit = HttpQueryLimit.safeParse(raw)
          if (typeof raw !== "string" || !limit.success)
            throw new TypeError(local("--max-count must be an integer from 1 to 200", "--max-count 必须是 1 到 200 之间的整数"))
          return limit.data
        },
      })
      .option("format", {
        describe: local("output format (table or json)", "输出格式（table 或 json）"),
        type: "string",
        requiresArg: true,
        choices: ["table", "json"] as const,
        coerce: coerceOptionalSingleChoice(["table", "json"] as const, "--format"),
      })
      .option("json", {
        describe: local("output sessions as JSON", "以 JSON 格式输出会话列表"),
        type: "boolean",
      })
      .option("archived", {
        describe: local("include archived sessions (pass --no-archived for active sessions only)", "包含已归档会话（传入 --no-archived 仅列出活跃会话）"),
        type: "boolean",
        default: true,
      })
      .option("dir", targetOptions.dir)
  },
  handler: async (args) => {
    const outputFormat = resolveTableOrJsonOutputFormat({ format: args.format, json: args.json })
    const { Session } = await import("../../session")
    const { bootstrap } = await import("../bootstrap")
    const directory = targetDirectory(args.dir)
    await bootstrap(
      directory,
      async () => {
        const sessions = [
          ...Session.list({
            roots: true,
            limit: args.maxCount,
            archived: args.archived,
            directory: args.dir === undefined ? undefined : directory,
          }),
        ]
        if (outputFormat === "json") {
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
      { persistRegistration: false },
    )
  },
})

export function formatSessionDisplayTitle(
  session: Pick<Session.Info, "title" | "time">,
  lineage: ReturnType<typeof Session.forkLineage>,
): string {
  const tags: string[] = []
  if (lineage) tags.push(lineage.isolation === "worktree" ? `[fork·wt]` : `[fork]`)
  if (session.time.archived !== undefined) tags.push(local("[archived]", "[已归档]"))
  return tags.length > 0 ? `${session.title} ${tags.join(" ")}` : session.title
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

export function formatSessionJSON(sessions: Session.Info[], forkLineage: typeof Session.forkLineage): string {
  const jsonData = sessions.map((session) => {
    const lineage = forkLineage(session.metadata)
    return {
      id: session.id,
      title: session.title,
      updated: session.time.updated,
      created: session.time.created,
      ...(session.time.archived !== undefined ? { archived: session.time.archived } : {}),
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

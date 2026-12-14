import path from "node:path"
import z from "zod"
import { Tool } from "./tool"
import { BackgroundWakeup } from "@/session/background-wakeup"
import { BackgroundProcessRegistry, type BackgroundProcessSnapshot } from "@/shell/background-registry"
import { PersistentShellRegistry, type PersistentShellSnapshot } from "@/shell/persistent-shell"
import { redactInlinePayloads } from "@/util/inline-base64"

export const LIVE_PROCESS_POLL_SOFT_THRESHOLD = 25
export const LIVE_PROCESS_POLL_HARD_THRESHOLD = 30

function exitLabel(snapshot: BackgroundProcessSnapshot) {
  return snapshot.exitCode ?? (snapshot.status === "running" ? "running" : "unavailable")
}

function livePollProgress(sessionID: string, args: unknown): string | undefined {
  if (!args || typeof args !== "object" || Array.isArray(args)) return
  const record = args as Record<string, unknown>
  if (record.action === "output") {
    const processID = record.process_id
    if (typeof processID !== "string" && typeof processID !== "number") return
    const entry = BackgroundProcessRegistry.find(sessionID, processID)
    if (entry?.status === "running") {
      // Include the absolute cursor even when the retained ring is full.
      return JSON.stringify([entry.id, entry.startedAt, entry.bufferStartCursor + entry.retainedChars])
    }
    const shellEntry = PersistentShellRegistry.find(sessionID, processID)
    if (shellEntry?.busy) {
      return JSON.stringify([
        `shell:${shellEntry.shellID}`,
        shellEntry.createdAt,
        (shellEntry.bufferStartCursor ?? 0) + (shellEntry.retainedChars ?? 0),
      ])
    }
    return
  }
  if (record.action === "list") {
    const items = BackgroundProcessRegistry.list(sessionID)
    const shells = PersistentShellRegistry.list(sessionID)
    if (items.some((item) => item.status === "running") || shells.some((sh) => sh.busy)) {
      return JSON.stringify([
        items.map((item) => [item.id, item.startedAt, item.status, item.outputBytes]),
        shells.map((sh) => [sh.shellID, sh.createdAt, sh.busy, sh.outputBytes ?? 0]),
      ])
    }
  }
}

interface ProcessToolMetadata {
  [key: string]: unknown
  count?: number
  processes?: BackgroundProcessSnapshot[]
  persistentShells?: PersistentShellSnapshot[]
  stoppedPersistentShellID?: string
  snapshot?: BackgroundProcessSnapshot
  nextCursor?: number
  pageChars?: number
  hasMore?: boolean
  truncated?: boolean
}

const ProcessParams = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("list"),
    })
    .strict(),
  z
    .object({
      action: z.literal("output"),
      process_id: z.union([z.string().min(1), z.number().int().positive()]),
      cursor: z.coerce.number().int().nonnegative().optional(),
      max_chars: z.coerce.number().int().min(256).max(65_536).optional(),
      wait_ms: z.coerce.number().int().min(0).max(30_000).optional().describe("Wait ms at EOF (prefer 15000-30000)"),
    })
    .strict(),
  z
    .object({
      action: z.literal("input"),
      process_id: z.union([z.string().min(1), z.number().int().positive()]),
      input: z.string().describe("UTF-8 stdin (include '\\n')"),
      eof: z.boolean().optional(),
      wait_ms: z.coerce.number().int().min(0).max(30_000).optional(),
      max_chars: z.coerce.number().int().min(256).max(65_536).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("stop"),
      process_id: z.union([z.string().min(1), z.number().int().positive()]).describe("Process ID, PID, or `shell:<id>`"),
    })
    .strict(),
])

export const ProcessTool = Tool.define<typeof ProcessParams, ProcessToolMetadata>("process", {
  description:
    "List, stream output from, send stdin to, or stop session background processes (`bash(background: true)`) and persistent shells (`shell:<shell_id>`).",
  parameters: ProcessParams,
  repeatCallPolicy({ sessionID, toolName, args }) {
    if (args && typeof args === "object" && "action" in args && args.action === "input") {
      return {
        comparisonOutput: ({ output, metadata }) => {
          // Cursor and elapsed time advance even when the program just echoes the same reply.
          const length = metadata.pageChars
          if (metadata.truncated !== false || metadata.hasMore !== false) return
          if (typeof length === "number" && length > 0) return output.slice(-length)
        },
      }
    }
    const progressKey = livePollProgress(sessionID, args)
    if (progressKey === undefined) return
    return {
      progressKey,
      comparisonOutput: null,
      softThreshold: LIVE_PROCESS_POLL_SOFT_THRESHOLD,
      hardThreshold: LIVE_PROCESS_POLL_HARD_THRESHOLD,
      liveProcessPoll: true,
      softWarningMessage: (count) =>
        `${toolName} was polled ${count} times in a row while the background process is still running; execution was skipped for this call. ` +
        `Pass a longer wait_ms (15000–30000) to avoid tight polling, or inspect/stop the process if it is hung. ` +
        `Continuing identical tight polls past ${LIVE_PROCESS_POLL_HARD_THRESHOLD} calls will halt this turn.`,
      hardBreakerMessage: (count) =>
        `${toolName} was polled ${count} times in a row while the background process is still running. ` +
        `Pass a longer wait_ms (15000–30000) to avoid tight polling, or inspect/stop the process if it is hung.`,
    }
  },
  async execute(params, ctx) {
    if (params.action === "list") {
      const items = BackgroundProcessRegistry.list(ctx.sessionID)
      const shells = PersistentShellRegistry.list(ctx.sessionID)
      const totalCount = items.length + shells.length
      const lines =
        totalCount === 0
          ? ["No background processes or persistent shells recorded in this session."]
          : [
              ...items.map(
                (item) =>
                  `- ${item.id} (pid=${item.pid ?? "unknown"}, tty=${item.tty}, status=${item.status}, exit=${item.exitCode ?? "n/a"}, bytes=${item.outputBytes}): ${item.description} [${item.command}]`,
              ),
              ...shells.map(
                (sh) =>
                  `- shell:${sh.shellID} (pid=${sh.pid ?? "unknown"}, shell=${path.basename(sh.shell)}, busy=${sh.busy}, commands=${sh.commandCount}, cwd=${sh.cwd}, sandbox=${sh.sandboxBackend ?? "none"})`,
              ),
            ]
      return {
        title: `Background processes (${totalCount})`,
        output: lines.join("\n"),
        metadata: { count: totalCount, processes: items, persistentShells: shells },
      }
    }

    if (params.action === "output" || params.action === "input") {
      const explicitShellPrefix = typeof params.process_id === "string" && params.process_id.startsWith("shell:")
      const readFromBg = () =>
        params.action === "output"
          ? BackgroundProcessRegistry.readOutput({
              sessionID: ctx.sessionID,
              processID: params.process_id,
              cursor: params.cursor,
              maxChars: params.max_chars,
              waitMs: params.wait_ms,
              abort: ctx.abort,
            })
          : BackgroundProcessRegistry.writeInput({
              sessionID: ctx.sessionID,
              processID: params.process_id,
              data: params.input,
              eof: params.eof,
              waitMs: params.wait_ms ?? 1_000,
              maxChars: params.max_chars,
              abort: ctx.abort,
            })
      const readFromPersistentShell = () =>
        params.action === "output"
          ? PersistentShellRegistry.readOutput({
              sessionID: ctx.sessionID,
              shellID: params.process_id,
              cursor: params.cursor,
              maxChars: params.max_chars,
              waitMs: params.wait_ms,
              abort: ctx.abort,
            })
          : PersistentShellRegistry.writeInput({
              sessionID: ctx.sessionID,
              shellID: params.process_id,
              data: params.input,
              eof: params.eof,
              waitMs: params.wait_ms ?? 1_000,
              maxChars: params.max_chars,
              abort: ctx.abort,
            })
      const result = explicitShellPrefix
        ? await readFromPersistentShell()
        : ((await readFromBg()) ?? (await readFromPersistentShell()))
      if (!result) {
        throw new Error(`Background process '${params.process_id}' was not found in session ${ctx.sessionID}.`)
      }
      const { output, ...metadata } = result
      const { snapshot } = metadata
      if (snapshot.status !== "running") {
        BackgroundWakeup.retirePendingProcessWake(ctx.sessionID, snapshot.id)
      }
      const elapsedMs = Math.max(0, (snapshot.endedAt ?? Date.now()) - snapshot.startedAt)
      const input = params.action === "input"
      const header = [
        `process_id: ${snapshot.id}`,
        `pid: ${snapshot.pid ?? "unknown"}`,
        `tty: ${snapshot.tty}`,
        `status: ${snapshot.status}`,
        `exit_code: ${exitLabel(snapshot)}`,
        ...(input ? [`stdin_open: ${snapshot.canAcceptInput}`] : []),
        `next_cursor: ${metadata.nextCursor}`,
        `has_more: ${metadata.hasMore}`,
        `elapsed_ms: ${elapsedMs}`,
        ...(metadata.truncated ? ["note: earlier output rolled out of ring buffer"] : []),
      ].join(" | ")
      const running = snapshot.status === "running"
      const emptyNote = input
        ? running
          ? "(stdin written; no new output within wait_ms — call action='output' with wait_ms if more output is expected)"
          : "(stdin written; process settled with no additional output)"
        : running
          ? "(no new output yet; process is still running — pass wait_ms 15000–30000 to wait efficiently)"
          : "(no new output)"
      const safeOutput = output ? redactInlinePayloads(output) : ""
      return {
        title: `${input ? "Input" : "Output"} ${snapshot.id}`,
        output: `${header}\n\n${safeOutput || emptyNote}`,
        metadata: { ...metadata, pageChars: safeOutput.length },
      }
    }

    if (typeof params.process_id === "string" && params.process_id.startsWith("shell:")) {
      const shellID = params.process_id.slice("shell:".length).trim()
      if (!shellID || !(await PersistentShellRegistry.reset(ctx.sessionID, shellID))) {
        throw new Error(`Persistent shell '${shellID || params.process_id}' was not found in session ${ctx.sessionID}.`)
      }
      BackgroundWakeup.retirePendingProcessWake(ctx.sessionID, `shell:${shellID}`)
      return {
        title: `Stopped shell:${shellID}`,
        output: `Stopped persistent shell shell:${shellID}.`,
        metadata: {
          stoppedPersistentShellID: shellID,
        },
      }
    }

    const stopped = await BackgroundProcessRegistry.stop({
      sessionID: ctx.sessionID,
      processID: params.process_id,
    })
    if (!stopped) {
      if (typeof params.process_id === "string" && (await PersistentShellRegistry.reset(ctx.sessionID, params.process_id))) {
        BackgroundWakeup.retirePendingProcessWake(ctx.sessionID, `shell:${params.process_id}`)
        return {
          title: `Stopped shell:${params.process_id}`,
          output: `Stopped persistent shell shell:${params.process_id}.`,
          metadata: {
            stoppedPersistentShellID: params.process_id,
          },
        }
      }
      throw new Error(`Background process '${params.process_id}' was not found in session ${ctx.sessionID}.`)
    }
    const { snapshot } = stopped
    BackgroundWakeup.retirePendingProcessWake(ctx.sessionID, snapshot.id)
    const exited = snapshot.status === "exited"
    const action = exited ? `Background process ${snapshot.id} already exited` : `Stopped background process ${snapshot.id}`
    const safeTail = stopped.output ? redactInlinePayloads(stopped.output) : ""
    return {
      title: exited ? `Already exited ${snapshot.id}` : `Stopped ${snapshot.id}`,
      output: [
        `${action} (pid=${snapshot.pid ?? "unknown"}, status=${snapshot.status}, exit=${exitLabel(snapshot)}).`,
        ...(safeTail ? ["", "Recent output tail:", safeTail] : []),
      ].join("\n"),
      metadata: {
        snapshot: stopped.snapshot,
        nextCursor: stopped.nextCursor,
      },
    }
  },
})

import path from "node:path"
import z from "zod"
import { numericInput } from "@opencorvus-ai/util/fn"
import { Tool } from "./tool"
import { createToolWaitDeadline, observeToolExecutionDeadline } from "./execution-deadline"
import { Truncate } from "./truncation"
import { BackgroundWakeup } from "@/session/background-wakeup"
import { toolOutputRecoveryHint } from "@/session/tool-output-authority"
import { PROCESS_WAIT_MAX_MS } from "@/shell/timeout"
import { MAX_PROCESS_PAGE_CHARS, MIN_PROCESS_PAGE_CHARS } from "@/shell/process-output"
import { BackgroundProcessRegistry, type BackgroundProcessSnapshot } from "@/shell/background-registry"
import { PersistentShellRegistry, type PersistentShellSnapshot } from "@/shell/persistent-shell"
import { redactInlinePayloads } from "@/util/inline-base64"

export const LIVE_PROCESS_POLL_SOFT_THRESHOLD = 25
export const LIVE_PROCESS_POLL_HARD_THRESHOLD = 30

function exitLabel(snapshot: BackgroundProcessSnapshot) {
  return snapshot.exitCode ?? (snapshot.status === "running" ? "running" : "unavailable")
}

function processTarget(sessionID: string, identifier: string | number) {
  const name = typeof identifier === "string" ? identifier.trim() : ""
  if (name.startsWith("shell:")) return { shell: name }
  return { background: BackgroundProcessRegistry.find(sessionID, identifier) }
}

function livePollProgress(sessionID: string, args: unknown): string | undefined {
  if (!args || typeof args !== "object" || Array.isArray(args)) return
  const record = args as Record<string, unknown>
  if (record.action === "output") {
    const processID = record.process_id
    if (typeof processID !== "string" && typeof processID !== "number") return
    const { background: entry } = processTarget(sessionID, processID)
    if (entry) {
      if (entry.status !== "running") return
      // Include the absolute cursor even when the retained ring is full.
      return JSON.stringify([entry.id, entry.startedAt, entry.output.end])
    }
    const shellEntry = PersistentShellRegistry.find(sessionID, processID)
    if (shellEntry?.busy) {
      return JSON.stringify([
        `shell:${shellEntry.shellID}`,
        shellEntry.createdAt,
        shellEntry.commandCount,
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
        shells.map((sh) => [sh.shellID, sh.createdAt, sh.commandCount, sh.busy, sh.outputBytes ?? 0]),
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

const waitMs = numericInput(z.number().int().min(0).max(PROCESS_WAIT_MAX_MS)).optional()
const maxChars = numericInput(z.number().int().min(MIN_PROCESS_PAGE_CHARS).max(MAX_PROCESS_PAGE_CHARS)).optional()
const followOutput =
  'Use action="output" with the process_id you want to follow. Pass the last next_cursor as cursor. ' +
  `At the end of the stream, wait_ms waits up to ${PROCESS_WAIT_MAX_MS} ms for new output.`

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
      cursor: numericInput(z.number().int().nonnegative()).optional(),
      max_chars: maxChars,
      wait_ms: waitMs.describe(`Wait at the end of output (prefer 15000-${PROCESS_WAIT_MAX_MS} ms)`),
    })
    .strict(),
  z
    .object({
      action: z.literal("input"),
      process_id: z.union([z.string().min(1), z.number().int().positive()]),
      input: z.string().describe("Process stdin (include '\\n') or a new command for an idle persistent shell"),
      eof: z.boolean().optional(),
      wait_ms: waitMs,
      max_chars: maxChars,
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
    "List, read output, send input or stop a session background process or persistent shell (`shell:<shell_id>`).",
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
        `${toolName} poll ${count} was skipped because no progress was observed. ${followOutput} ` +
        `More than ${LIVE_PROCESS_POLL_HARD_THRESHOLD} unchanged polls will halt this turn.`,
      hardBreakerMessage: (count) =>
        `This turn stopped after ${count} ${toolName} polls without progress. ${followOutput}`,
    }
  },
  async execute(params, ctx) {
    ctx.abort.throwIfAborted()
    if (params.action === "list") {
      const items = BackgroundProcessRegistry.list(ctx.sessionID)
      const shells = PersistentShellRegistry.list(ctx.sessionID)
      const totalCount = items.length + shells.length
      const title = `Background processes (${totalCount})`
      const listing = (details: boolean) => [
        ...items.map(item =>
          `- ${item.id} (pid=${item.pid ?? "unknown"}, tty=${item.tty}, status=${item.status}, exit=${item.exitCode ?? "n/a"}, bytes=${item.outputBytes})` +
          (details ? `: ${item.description} [${item.command}]` : ""),
        ),
        ...shells.map(sh =>
          `- shell:${sh.shellID} (pid=${sh.pid ?? "unknown"}, shell=${path.basename(sh.shell)}, busy=${sh.busy}, commands=${sh.commandCount}` +
          (details ? `, cwd=${sh.cwd}, sandbox=${sh.sandboxBackend ?? "none"})` : ")"),
        ),
      ].join("\n")
      return {
        title,
        output: totalCount ? listing(true) : "No background processes or persistent shells recorded in this session.",
        summarize: (file?: string) => [
          `${title}. Showing status only.`,
          Truncate.headTailPreview(listing(false), { maxBytes: Truncate.MAX_BYTES, recoverable: !!file }),
          ...(file ? [toolOutputRecoveryHint(file)] : []),
        ].join("\n"),
        metadata: { count: totalCount, processes: items, persistentShells: shells },
      }
    }

    const { background, shell } = processTarget(ctx.sessionID, params.process_id)
    const missing = () => new Error(
      `${shell ? "Persistent shell" : "Background process"} '${shell ?? params.process_id}' was not found in session ${ctx.sessionID}.`,
    )
    if (params.action === "output" || params.action === "input") {
      const waitMs = params.wait_ms ?? (params.action === "input" ? 1_000 : 0)
      using deadline = waitMs > 0 ? createToolWaitDeadline(waitMs, ctx.abort) : undefined
      if (deadline) await observeToolExecutionDeadline(ctx.extra, deadline)
      const abort = deadline?.signal ?? ctx.abort
      abort.throwIfAborted()
      const options = { sessionID: ctx.sessionID, maxChars: params.max_chars, waitMs, abort, delivery: ctx.delivery }
      let result
      if (params.action === "output") {
        const page = { ...options, cursor: params.cursor }
        result = background
          ? await BackgroundProcessRegistry.readOutput({ ...page, processID: background.id })
          : await PersistentShellRegistry.readOutput({ ...page, shellID: params.process_id })
      } else {
        const input = { ...options, data: params.input, eof: params.eof }
        result = background
          ? await BackgroundProcessRegistry.writeInput({ ...input, processID: background.id })
          : await PersistentShellRegistry.writeInput({
              ...input, shellID: params.process_id,
              onBackgroundSettled: BackgroundWakeup.bindProcessSettlement(ctx),
            })
      }
      if (!result) throw missing()
      const { output, ...metadata } = result
      const { snapshot } = metadata
      const elapsedMs = Math.max(0, (snapshot.endedAt ?? Date.now()) - snapshot.startedAt)
      const input = params.action === "input"
      const running = snapshot.status === "running"
      const shellState = running ? "busy" : snapshot.canAcceptInput ? "idle" : "closed"
      const header = [
        `process_id: ${snapshot.id}`,
        `pid: ${snapshot.pid ?? "unknown"}`,
        `tty: ${snapshot.tty}`,
        background ? `status: ${snapshot.status}` : `shell_state: ${shellState} | command_status: ${snapshot.status}`,
        `exit_code: ${exitLabel(snapshot)}`,
        ...(snapshot.termination ? [`termination: ${snapshot.termination}`] : []),
        ...(input && background ? [`stdin_open: ${snapshot.canAcceptInput}`] : []),
        `next_cursor: ${metadata.nextCursor}`,
        `has_more: ${metadata.hasMore}`,
        `elapsed_ms: ${elapsedMs}`,
        ...(metadata.truncated ? ["note: earlier output rolled out of ring buffer"] : []),
      ].join(" | ")
      let body = output ? redactInlinePayloads(output) : "(no new output)"
      if (!output && running) {
        const sent = input ? (background ? "stdin written, " : "command started, ") : ""
        body = `(${sent}no new output yet. To wait, use action="output" with ` +
          `process_id=${JSON.stringify(snapshot.id)}, cursor=${metadata.nextCursor} and wait_ms=${PROCESS_WAIT_MAX_MS}.)`
      } else if (!output && input) {
        if (background) body = "(stdin written; process settled with no additional output)"
        else body = snapshot.canAcceptInput ? "(command completed with no output)" : "(shell closed with no additional output)"
      }
      return {
        title: `${input ? "Input" : "Output"} ${snapshot.id}`,
        output: `${header}\n\n${body}`,
        metadata: { ...metadata, pageChars: output ? body.length : 0 },
      }
    }

    if (!background) {
      const shellID = await PersistentShellRegistry.stop(ctx.sessionID, params.process_id, ctx)
      if (shellID === undefined) throw missing()
      return {
        title: `Stopped shell:${shellID}`,
        output: `Stopped persistent shell shell:${shellID}.`,
        metadata: { stoppedPersistentShellID: shellID },
      }
    }

    const stopped = await BackgroundProcessRegistry.stop({ sessionID: ctx.sessionID, processID: background.id, delivery: ctx.delivery })
    if (!stopped) throw missing()
    const { snapshot } = stopped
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

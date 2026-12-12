import z from "zod"
import { Tool } from "./tool"
import { BackgroundProcessRegistry, type BackgroundProcessSnapshot } from "@/shell/background-registry"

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
    if (entry?.status !== "running") return
    // Include the absolute cursor even when the retained ring is full.
    return JSON.stringify([entry.id, entry.startedAt, entry.bufferStartCursor + entry.buffer.length])
  }
  if (record.action === "list") {
    const items = BackgroundProcessRegistry.list(sessionID)
    if (items.some((item) => item.status === "running")) {
      return JSON.stringify(items.map((item) => [item.id, item.startedAt, item.status, item.outputBytes]))
    }
  }
}

interface ProcessToolMetadata {
  [key: string]: unknown
  count?: number
  processes?: BackgroundProcessSnapshot[]
  snapshot?: BackgroundProcessSnapshot
  nextCursor?: number
  truncated?: boolean
}

const ProcessParams = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("list").describe("List active and recently exited background processes for this session."),
    })
    .strict(),
  z
    .object({
      action: z
        .literal("output")
        .describe("Read incremental stdout/stderr from a background process started with bash(background: true)."),
      process_id: z
        .union([z.string().min(1), z.number().int().positive()])
        .describe("Background process ID (e.g. bg_...) or numeric PID returned by bash(background: true)."),
      cursor: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe("Character offset cursor returned by the previous output call; omit to read from earliest retained output."),
      max_chars: z
        .number()
        .int()
        .min(256)
        .max(65_536)
        .optional()
        .describe("Maximum output characters to return (default 65536)."),
      wait_ms: z
        .number()
        .int()
        .min(0)
        .max(30_000)
        .optional()
        .describe(
          "Optional milliseconds to wait for new output or process exit when currently at EOF (max 30000). Use 15000–30000 for long-running builds, tests, or computations instead of tight 1s polling.",
        ),
    })
    .strict(),
  z
    .object({
      action: z
        .literal("input")
        .describe(
          "Write UTF-8 text to stdin of a running background process started with bash(background: true), optionally closing stdin (eof) and waiting for resulting output.",
        ),
      process_id: z
        .union([z.string().min(1), z.number().int().positive()])
        .describe("Background process ID (e.g. bg_...) or numeric PID returned by bash(background: true)."),
      input: z
        .string()
        .describe("Exact UTF-8 text to write to stdin (include '\\n' when submitting a line to a REPL or CLI prompt)."),
      eof: z
        .boolean()
        .optional()
        .describe("When true, close stdin (EOF) after writing input so commands reading until EOF can finish."),
      wait_ms: z
        .number()
        .int()
        .min(0)
        .max(30_000)
        .optional()
        .describe("Milliseconds to wait for new stdout/stderr or process exit after writing stdin (default 1000, max 30000)."),
      max_chars: z
        .number()
        .int()
        .min(256)
        .max(65_536)
        .optional()
        .describe("Maximum output characters to return (default 65536)."),
    })
    .strict(),
  z
    .object({
      action: z
        .literal("stop")
        .describe("Terminate a running background process tree cleanly via ProcessSupervisor and return its final output."),
      process_id: z
        .union([z.string().min(1), z.number().int().positive()])
        .describe("Background process ID (e.g. bg_...) or numeric PID."),
    })
    .strict(),
])

export const ProcessTool = Tool.define<typeof ProcessParams, ProcessToolMetadata>("process", {
  description:
    "Inspect, stream incremental logs from, write interactive stdin input to, or cleanly stop background shell processes launched with bash(background: true) in the current session.",
  parameters: ProcessParams,
  repeatCallPolicy({ sessionID, toolName, args }) {
    const progressKey = livePollProgress(sessionID, args)
    if (progressKey === undefined) return
    return {
      progressKey,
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
      const lines =
        items.length === 0
          ? ["No background processes recorded in this session."]
          : items.map(
              (item) =>
                `- ${item.id} (pid=${item.pid ?? "unknown"}, status=${item.status}, exit=${item.exitCode ?? "n/a"}, bytes=${item.outputBytes}): ${item.description} [${item.command}]`,
            )
      return {
        title: `Background processes (${items.length})`,
        output: lines.join("\n"),
        metadata: { count: items.length, processes: items },
      }
    }

    if (params.action === "output") {
      const result = await BackgroundProcessRegistry.readOutput({
        sessionID: ctx.sessionID,
        processID: params.process_id,
        cursor: params.cursor,
        maxChars: params.max_chars,
        waitMs: params.wait_ms,
        abort: ctx.abort,
      })
      if (!result) {
        throw new Error(`Background process '${params.process_id}' was not found in session ${ctx.sessionID}.`)
      }
      const elapsedMs = Math.max(0, (result.snapshot.endedAt ?? Date.now()) - result.snapshot.startedAt)
      const header = [
        `process_id: ${result.snapshot.id}`,
        `pid: ${result.snapshot.pid ?? "unknown"}`,
        `status: ${result.snapshot.status}`,
        `exit_code: ${exitLabel(result.snapshot)}`,
        `next_cursor: ${result.nextCursor}`,
        `elapsed_ms: ${elapsedMs}`,
        ...(result.truncated ? ["note: earlier output rolled out of ring buffer"] : []),
      ].join(" | ")
      const emptyNote =
        result.snapshot.status === "running"
          ? "(no new output yet; process is still running — pass wait_ms 15000–30000 to wait efficiently)"
          : "(no new output)"
      return {
        title: `Output ${result.snapshot.id}`,
        output: result.output ? `${header}\n\n${result.output}` : `${header}\n\n${emptyNote}`,
        metadata: {
          snapshot: result.snapshot,
          nextCursor: result.nextCursor,
          truncated: result.truncated,
        },
      }
    }

    if (params.action === "input") {
      const result = await BackgroundProcessRegistry.writeInput({
        sessionID: ctx.sessionID,
        processID: params.process_id,
        data: params.input,
        eof: params.eof,
        waitMs: params.wait_ms ?? 1_000,
        maxChars: params.max_chars,
        abort: ctx.abort,
      })
      if (!result) {
        throw new Error(`Background process '${params.process_id}' was not found in session ${ctx.sessionID}.`)
      }
      const elapsedMs = Math.max(0, (result.snapshot.endedAt ?? Date.now()) - result.snapshot.startedAt)
      const header = [
        `process_id: ${result.snapshot.id}`,
        `pid: ${result.snapshot.pid ?? "unknown"}`,
        `status: ${result.snapshot.status}`,
        `exit_code: ${exitLabel(result.snapshot)}`,
        `stdin_open: ${result.snapshot.canAcceptInput}`,
        `next_cursor: ${result.nextCursor}`,
        `elapsed_ms: ${elapsedMs}`,
      ].join(" | ")
      const note = result.output
        ? result.output
        : result.snapshot.status === "running"
          ? "(stdin written; no new output within wait_ms — call action='output' with wait_ms if more output is expected)"
          : "(stdin written; process settled with no additional output)"
      return {
        title: `Input ${result.snapshot.id}`,
        output: `${header}\n\n${note}`,
        metadata: {
          snapshot: result.snapshot,
          nextCursor: result.nextCursor,
          truncated: result.truncated,
        },
      }
    }

    const stopped = await BackgroundProcessRegistry.stop({
      sessionID: ctx.sessionID,
      processID: params.process_id,
    })
    if (!stopped) {
      throw new Error(`Background process '${params.process_id}' was not found in session ${ctx.sessionID}.`)
    }
    const { snapshot } = stopped
    const exited = snapshot.status === "exited"
    const action = exited ? `Background process ${snapshot.id} already exited` : `Stopped background process ${snapshot.id}`
    return {
      title: exited ? `Already exited ${snapshot.id}` : `Stopped ${snapshot.id}`,
      output: [
        `${action} (pid=${snapshot.pid ?? "unknown"}, status=${snapshot.status}, exit=${exitLabel(snapshot)}).`,
        ...(stopped.output ? ["", "Recent output tail:", stopped.output] : []),
      ].join("\n"),
      metadata: {
        snapshot: stopped.snapshot,
        nextCursor: stopped.nextCursor,
      },
    }
  },
})

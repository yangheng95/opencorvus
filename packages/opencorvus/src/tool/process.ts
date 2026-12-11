import z from "zod"
import { Tool } from "./tool"
import { BackgroundProcessRegistry, type BackgroundProcessSnapshot } from "@/shell/background-registry"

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
    "Inspect, stream incremental logs from, or cleanly stop background shell processes launched with bash(background: true) in the current session.",
  parameters: ProcessParams,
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
        `exit_code: ${result.snapshot.exitCode ?? "running"}`,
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

    const stopped = await BackgroundProcessRegistry.stop({
      sessionID: ctx.sessionID,
      processID: params.process_id,
    })
    if (!stopped) {
      throw new Error(`Background process '${params.process_id}' was not found in session ${ctx.sessionID}.`)
    }
    return {
      title: `Stopped ${stopped.snapshot.id}`,
      output: [
        `Stopped background process ${stopped.snapshot.id} (pid=${stopped.snapshot.pid ?? "unknown"}, status=${stopped.snapshot.status}, exit=${stopped.snapshot.exitCode ?? "n/a"}).`,
        ...(stopped.output ? ["", "Recent output tail:", stopped.output] : []),
      ].join("\n"),
      metadata: {
        snapshot: stopped.snapshot,
        nextCursor: stopped.nextCursor,
      },
    }
  },
})

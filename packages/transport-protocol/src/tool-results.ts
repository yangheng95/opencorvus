import { z } from "zod"
import { mcpToolResultMetadata } from "./mcp-tool-result"
import { shellTermination } from "@opencorvus-ai/util/shell-result"
import { nativeActionIdentity } from "./conversation-tools"

export const ToolFailureClassification = z.enum([
  "tool-input-invalid",
  "tool-execution",
  "llm-activity",
  "processor-contract",
])
export type ToolFailureClassification = z.infer<typeof ToolFailureClassification>

export const ToolFailureCause = z
  .object({
    kind: z.string().min(1),
    name: z.string().min(1),
    message: z.string().min(1),
    originSite: z.string().min(1),
    classification: ToolFailureClassification,
    data: z.record(z.string(), z.unknown()).optional(),
  })
  .meta({ ref: "ToolFailureCause" })
export type ToolFailureCause = z.infer<typeof ToolFailureCause>

/** Classify the execution without changing the stored protocol result or its output. */
export function toolExecutionStatus(
  state:
    | { status: "completed"; metadata?: unknown; output?: unknown }
    | { status: "error"; failure: ToolFailureCause | undefined },
  tool?: string,
): "completed" | "error" | "cancelled" | "skipped" {
  if (state.status === "completed") {
    if (mcpToolResultMetadata(state.metadata)?.is_error) return "error"
    if (tool === "bash") {
      const cause = shellTermination(state.metadata)
      if (cause === "cancelled") return "cancelled"
      if (cause === "timeout") return "error"
    }
    const receipt = nativeActionIdentity(tool, state.metadata, state.output)
    if (!receipt || receipt.ok) return "completed"
    if (
      tool === "browser_act" &&
      (receipt.code === "BROWSER_HUMAN_TAKEOVER" || receipt.code === "BROWSER_REQUEST_CANCELLED")
    )
      return "cancelled"
    if (tool === "computer_act" && receipt.code === "COMPUTER_RUN_REVOKED") return "cancelled"
    return "error"
  }
  if (
    (state.failure?.kind === "repeated-tool-call-warning" &&
      state.failure.name === "RepeatedToolCallSoftWarningError") ||
    (state.failure?.kind === "tool-wave-preempted" &&
      state.failure.name === "ToolWavePreemptedError")
  ) {
    return "skipped"
  }
  return state.failure?.kind === "MessageAbortedError" && state.failure.name === "MessageAbortedError"
    ? "cancelled"
    : "error"
}

function safeRenderFailureData(data: Record<string, unknown>): string {
  const ancestors: object[] = []
  try {
    return (
      JSON.stringify(data, function (_key, value) {
        if (typeof value === "bigint") return `${value.toString()}n`
        if (typeof value !== "object" || value === null) return value
        while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) {
          ancestors.pop()
        }
        if (ancestors.includes(value)) return "[Circular]"
        ancestors.push(value)
        return value
      }) ?? "{}"
    )
  } catch {
    return "[Unserializable]"
  }
}

export function renderToolFailureCause(cause: ToolFailureCause): string {
  const prefix = `${cause.kind}/${cause.name}`
  const data = cause.data ? `; data=${safeRenderFailureData(cause.data)}` : ""
  return `${prefix} at ${cause.originSite}: ${cause.message}${data}`
}

const readWindowFields = {
  offset: z.number().int().min(1),
  lines: z.number().int().min(0),
  totalLines: z.number().int().min(0),
}

/** Producer-owned read facts within Tool metadata. Directory counts refer to entries. */
export const ReadToolResultFacts = z
  .discriminatedUnion("readType", [
    z.object({
      readType: z.literal("text"),
      ...readWindowFields,
      startColumn: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
      endColumn: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    }),
    z.object({ readType: z.literal("directory"), ...readWindowFields }),
    z.object({ readType: z.literal("binary"), lines: z.literal(0), totalLines: z.literal(0) }),
  ])
  .refine(
    (value) =>
      value.readType === "binary" ||
      (value.lines <= value.totalLines && (value.lines === 0 || value.offset + value.lines - 1 <= value.totalLines)),
    "Read window must fit the actual total",
  )
  .refine(
    (value) =>
      value.readType !== "text" ||
      (value.startColumn === undefined && value.endColumn === undefined) ||
      (value.lines > 0 &&
        value.startColumn !== undefined &&
        value.endColumn !== undefined &&
        (value.lines > 1 || value.endColumn >= value.startColumn)),
    "Text columns must describe a populated window with ordered single-line bounds",
  )
export type ReadToolResultFacts = z.infer<typeof ReadToolResultFacts>

export type ReadOutputSection = {
  path: string
  kind: "file" | "directory" | "binary" | "missing"
  body: string
  note?: string
  /** Half-open UTF-16 range of the numbered file body in the original receipt. */
  textRange?: [number, number]
  /** Half-open UTF-16 range of a binary block, including its path and type. */
  binaryRange?: [number, number]
}

/** Decode a whole read receipt or leave it intact. File text is numbered, so
 * only a header at a section boundary can start a new result. File contents
 * never establish the instruction boundary. Offsets refer to the original text. */
export function decodeReadOutput(output: string, metadata: Record<string, unknown>) {
  const start = metadata.instructionStart
  let page = output
  let reminder: string | undefined
  if (start !== undefined) {
    if (typeof start !== "number" || !Number.isSafeInteger(start) || start < 0) return
    const open = "\n\n<system-reminder>\n"
    const close = "\n</system-reminder>"
    if (!output.startsWith(open, start) || !output.endsWith(close)) return
    reminder = output.slice(start + open.length, -close.length)
    page = output.slice(0, start)
  }
  const blocks = page.split(/\n\n(?=<path>)/)
  if (blocks.length !== (metadata.batchCount ?? 1)) return
  const sections: ReadOutputSection[] = []
  let blockStart = 0
  for (const block of blocks) {
    const header = /^<path>(.+)<\/path>\n<type>(file|directory|binary|missing)<\/type>\n/.exec(block)
    if (!header) return
    const [, path, kind] = header
    const blockEnd = blockStart + block.length
    const contentStart = blockStart + header[0].length
    const binaryRange: [number, number] | undefined = kind === "binary" ? [blockStart, blockEnd] : undefined
    blockStart = blockEnd + 2 // Two line feeds separate adjacent blocks.
    const content = block.slice(header[0].length)
    if (kind === "binary" || kind === "missing") {
      sections.push({ path, kind, body: content, ...(binaryRange && { binaryRange }) })
      continue
    }
    if (kind !== "file" && kind !== "directory") return
    const tag = kind === "file" ? "content" : "entries"
    const open = `<${tag}>\n`
    const close = `\n</${tag}>`
    if (!content.startsWith(open) || !content.endsWith(close)) return
    const inner = content.slice(open.length, -close.length)
    const boundary = inner.lastIndexOf("\n\n")
    if (boundary < 0) return
    const note = inner.slice(boundary + 2)
    if (!note.startsWith("(") || !note.endsWith(")") || note.includes("\n")) return
    const section: ReadOutputSection = { path, kind, body: inner.slice(0, boundary), note }
    if (kind === "file") {
      const start = contentStart + open.length
      section.textRange = [start, start + boundary]
    }
    sections.push(section)
  }
  return { sections, reminder }
}

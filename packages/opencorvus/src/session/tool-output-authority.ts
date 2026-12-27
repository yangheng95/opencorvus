import { readFile, stat } from "node:fs/promises"
import type { Message } from "./message"
import { rawToolResultOutput } from "./tool-result-normalization"

export type CompletedToolPart = Message.ToolPart & {
  state: Extract<Message.ToolPart["state"], { status: "completed" }>
}

export function toolOutputRecoveryHint(file: string, options?: { earlierDroppedBytes?: number }) {
  const dropped = options?.earlierDroppedBytes ?? 0
  if (dropped > 0) {
    return `The tool output was truncated (${dropped} bytes exceeded the capture limit and were omitted). Retained output saved to: ${file}\nUse Read with offset/limit (or column for long lines) or search_code to view the required sections.`
  }
  return `The tool output was truncated. Full output saved to: ${file}\nUse Read with offset/limit (or column for long lines) or search_code to view the required sections.`
}

// Generic text previews can contain fragments of JSON. Only a complete
// producer receipt identifies observed children or an embedded output path.
export function readSubagentReport(output: string, metadata?: unknown) {
  try {
    const receipt = JSON.parse(rawToolResultOutput(output, metadata))
    if (typeof receipt?.session_id === "string" &&
        ((receipt.kind === "terminal_success" && typeof receipt.final_message_id === "string") ||
          receipt.kind === "cancelled" || receipt.kind === "discarded" || receipt.kind === "applied" || receipt.kind === "apply_conflict")) {
      return receipt as {
        kind: "terminal_success" | "cancelled" | "discarded" | "applied" | "apply_conflict"
        truncated?: unknown
        full_output_path?: unknown
      }
    }
    if (receipt?.kind !== "subagent_list" && receipt?.kind !== "wait_pending" && receipt?.kind !== "wait_settled") return
    if (!Array.isArray(receipt.subagents)) return
    return receipt as {
      kind: "subagent_list" | "wait_pending" | "wait_settled"
      subagents: { sessionID?: unknown; status?: unknown }[]
      truncated?: unknown
      full_output_path?: unknown
    }
  } catch {
    return
  }
}

export function materializedToolOutputPath(part: {
  id: string
  state: Pick<CompletedToolPart["state"], "metadata">
}): string | undefined {
  const outputPath = part.state.metadata.outputPath
  if (outputPath === undefined) return undefined
  if (part.state.metadata.truncated !== true) {
    throw new Error(`Tool result ${part.id} declares outputPath without metadata.truncated=true.`)
  }
  if (typeof outputPath !== "string" || outputPath.length === 0) {
    throw new Error(`Tool result ${part.id} declares an invalid authoritative outputPath.`)
  }
  return outputPath
}

const MAX_AUTHORITATIVE_TOOL_OUTPUT_BYTES = 16 * 1024 * 1024
const ASSERT_OUTPUT_STAT_CONCURRENCY = 16

export async function authoritativeToolOutput(
  part: CompletedToolPart,
  options?: { maxBytes?: number },
) {
  const outputPath = materializedToolOutputPath(part)
  if (outputPath === undefined) {
    return { source: "message-part-output" as const, output: part.state.output }
  }
  const maxBytes = options?.maxBytes ?? MAX_AUTHORITATIVE_TOOL_OUTPUT_BYTES
  const info = await stat(outputPath)
  if (!info.isFile()) {
    throw new Error(`Tool result ${part.id} outputPath is not a file: ${outputPath}`)
  }
  if (info.size > maxBytes) {
    throw new Error(
      `Tool result ${part.id} authoritative output (${info.size} bytes) exceeds maximum readable limit (${maxBytes} bytes): ${outputPath}`,
    )
  }
  return {
    source: "truncation-file" as const,
    output: await readFile(outputPath, "utf8"),
  }
}

export async function assertToolOutputFiles(messages: readonly Message.WithParts[]) {
  const seen = new Set<string>()
  const targets: Array<{ partID: string; outputPath: string }> = []
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== "tool" || part.state.status !== "completed") continue
      const outputPath = materializedToolOutputPath(part as CompletedToolPart)
      if (outputPath === undefined || seen.has(outputPath)) continue
      seen.add(outputPath)
      targets.push({ partID: part.id, outputPath })
    }
  }
  for (let start = 0; start < targets.length; start += ASSERT_OUTPUT_STAT_CONCURRENCY) {
    const batch = targets.slice(start, start + ASSERT_OUTPUT_STAT_CONCURRENCY)
    await Promise.all(
      batch.map(async ({ partID, outputPath }) => {
        const info = await stat(outputPath)
        if (!info.isFile()) {
          throw new Error(`Tool result ${partID} outputPath is not a file: ${outputPath}`)
        }
      }),
    )
  }
}

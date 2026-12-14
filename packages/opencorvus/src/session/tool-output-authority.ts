import { readFile, stat } from "node:fs/promises"
import type { Message } from "./message"

export type CompletedToolPart = Message.ToolPart & {
  state: Extract<Message.ToolPart["state"], { status: "completed" }>
}

export function toolOutputRecoveryHint(file: string) {
  return `The tool output was truncated. Full output saved to: ${file}\nUse Read with offset/limit to view the required sections.`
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

export const MAX_AUTHORITATIVE_TOOL_OUTPUT_BYTES = 16 * 1024 * 1024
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

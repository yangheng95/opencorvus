import { readFile, stat } from "node:fs/promises"
import type { Message } from "./message"

export type CompletedToolPart = Message.ToolPart & {
  state: Extract<Message.ToolPart["state"], { status: "completed" }>
}

export function materializedToolOutputPath(part: CompletedToolPart): string | undefined {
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

export async function authoritativeToolOutput(part: CompletedToolPart) {
  const outputPath = materializedToolOutputPath(part)
  if (outputPath === undefined) {
    return { source: "message-part-output" as const, output: part.state.output }
  }
  return {
    source: "truncation-file" as const,
    output: await readFile(outputPath, "utf8"),
  }
}

export async function assertToolOutputFiles(messages: readonly Message.WithParts[]) {
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== "tool" || part.state.status !== "completed") continue
      const outputPath = materializedToolOutputPath(part as CompletedToolPart)
      if (outputPath === undefined) continue
      const info = await stat(outputPath)
      if (!info.isFile()) {
        throw new Error(`Tool result ${part.id} outputPath is not a file: ${outputPath}`)
      }
    }
  }
}

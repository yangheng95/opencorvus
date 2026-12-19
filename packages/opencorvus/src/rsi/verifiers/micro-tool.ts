import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import { EvalBank, type VerifierSpec } from "../eval-bank"
import type { Message } from "@/session/message"

function changes(metadata: Record<string, unknown>, root: string) {
  const statuses = new Map([
    ["add", "A"],
    ["update", "M"],
    ["delete", "D"],
  ])
  if (!Array.isArray(metadata.files)) return []
  return metadata.files.map((file) => {
    const name = file.filePath ?? file.filepath
    const status = statuses.get(file.type) ?? (typeof file.exists === "boolean" ? (file.exists ? "M" : "A") : undefined)
    if (typeof name !== "string" || !status) return null
    return status + "\t" + path.relative(root, path.resolve(root, name)).split(path.sep).join("/")
  })
}

export function verifyMicroTool(
  spec: Extract<VerifierSpec, { kind: "micro_tool" }>,
  parts: Message.ToolPart[],
  effects: string[],
  root: string,
) {
  EvalBank.validate(spec)
  const remaining = new Map(parts.filter((p) => p.tool === spec.toolID).map((p) => [p.id, p]))
  const cases = spec.cases.map((c) => {
    const part = Array.from(remaining.values()).find(
      (p) => p.state.status === "completed" && isDeepStrictEqual(p.state.input, c.input),
    )
    if (!part || part.state.status !== "completed") return { category: c.category, pass: false }
    remaining.delete(part.id)
    const metadata = part.state.metadata
    const observed = changes(metadata, root)
    return {
      category: c.category,
      part: part.id,
      observed,
      pass:
        metadata.genomeMicroTool?.id === spec.toolID &&
        metadata.hasResult === true &&
        isDeepStrictEqual(metadata.structuredResult, c.expectedOutput) &&
        isDeepStrictEqual(observed.sort(), [...c.expectedEffects].sort()),
    }
  })
  const paths = (refs: string[]) => new Set(refs.filter(Boolean).map((ref) => ref.slice(ref.indexOf("\t") + 1)))
  const workspaceMatches = isDeepStrictEqual(paths(effects), paths(spec.cases.flatMap((c) => c.expectedEffects)))
  return { pass: workspaceMatches && cases.every((c) => c.pass), cases, workspaceMatches }
}

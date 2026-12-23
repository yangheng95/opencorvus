import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import type { VerifierSpec } from "../eval-bank"
import { RsiDomainError } from "../types"
import { validWorkspaceEffect } from "./workspace"
import type { Message } from "@/session/message"

const statuses = new Map([
  ["add", "A"],
  ["update", "M"],
  ["delete", "D"],
])

function changes(metadata: Record<string, unknown>, root: string) {
  const relative = (file: string) => path.relative(root, path.resolve(root, file)).split(path.sep).join("/")
  const observed: string[] = []
  if (metadata.files === undefined) return observed
  if (!Array.isArray(metadata.files)) return null
  for (const file of metadata.files) {
    const name = file?.filePath ?? file?.filepath
    if (typeof name !== "string") return null
    if (file.type === "move" && typeof file.movePath === "string") {
      observed.push("D\t" + relative(name), "A\t" + relative(file.movePath))
      continue
    }
    const status = typeof file.exists === "boolean" ? (file.exists ? "M" : "A") : statuses.get(file.type)
    if (!status) return null
    observed.push(status + "\t" + relative(name))
  }
  return observed
}

// Git reports one net change per path, even if several cases touched it.
function matchesWorkspace(expected: string[], effects: string[]) {
  const files = new Map<string, { initial: boolean; present: boolean }>()
  for (const effect of expected) {
    const file = effect.slice(2)
    const existed = effect[0] !== "A"
    const previous = files.get(file)
    if (previous && previous.present !== existed) return false
    files.set(file, { initial: previous?.initial ?? existed, present: effect[0] !== "D" })
  }
  const net: string[] = []
  for (const [file, { initial, present }] of files) {
    if (!initial && !present) continue
    const status = initial === present ? "M" : present ? "A" : "D"
    net.push(status + "\t" + file)
  }
  return isDeepStrictEqual(net.sort(), effects.filter(Boolean).sort())
}

export function validateMicroToolSpec(spec: Extract<VerifierSpec, { kind: "micro_tool" }>) {
  const valid =
    Boolean(spec.toolID) &&
    spec.cases.filter((c) => c.category === "normal").length >= 2 &&
    ["boundary", "domain_error", "holdout"].every((k) => spec.cases.some((c) => c.category === k)) &&
    spec.cases.every((c) => c.expectedOutput !== undefined && c.expectedEffects.every(validWorkspaceEffect))
  if (!valid) throw new RsiDomainError("invalid_oracle")
}

export function verifyMicroTool(
  spec: Extract<VerifierSpec, { kind: "micro_tool" }>,
  parts: Message.ToolPart[],
  effects: string[],
  root: string,
) {
  validateMicroToolSpec(spec)
  const invocations = parts.filter((p) => p.tool === spec.toolID && p.state.status === "completed")
  const expectedByPart = new Map<string, string[]>()
  const cases = spec.cases.map((c) => {
    const part = invocations.find((p) => !expectedByPart.has(p.id) && isDeepStrictEqual(p.state.input, c.input))
    if (!part || part.state.status !== "completed") return { category: c.category, pass: false }
    expectedByPart.set(part.id, c.expectedEffects)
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
        isDeepStrictEqual(observed?.slice().sort(), [...c.expectedEffects].sort()),
    }
  })
  const workspaceMatches = matchesWorkspace(
    invocations.flatMap((p) => expectedByPart.get(p.id) ?? []),
    effects,
  )
  return { pass: workspaceMatches && cases.every((c) => c.pass), cases, workspaceMatches }
}

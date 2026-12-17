import { InvalidToolInputError, NoSuchToolError } from "ai"
import type { ToolCallRepairFunction, ToolSet } from "ai"

/** The validator owns the rejected path and allowed values, including nested discriminators. */
export function toolInputIssues(err: unknown): unknown[] | undefined {
  if (!InvalidToolInputError.isInstance(err)) return
  let e: unknown = err
  const seen = new Set<unknown>()
  while (e && typeof e === "object" && !seen.has(e)) {
    seen.add(e)
    if ("issues" in e && Array.isArray(e.issues) && e.issues.length) return e.issues
    e = "cause" in e ? e.cause : undefined
  }
  return undefined
}

function correctedToolName(tools: ToolSet, rawName: string) {
  const trimmed = rawName.trim()
  if (Object.hasOwn(tools, trimmed)) return trimmed
  const folded = trimmed.toLowerCase()
  let match: string | undefined
  for (const name of Object.keys(tools)) {
    if (name.toLowerCase() !== folded) continue
    if (match !== undefined) return
    match = name
  }
  return match
}

export function createToolCallRepair(
  log: { info: (message: string, extra?: Record<string, unknown>) => void },
): ToolCallRepairFunction<ToolSet> {
  return async (failed) => {
    if (!NoSuchToolError.isInstance(failed.error)) return null
    const rawName = failed.toolCall.toolName
    const canonical = correctedToolName(failed.tools, rawName)
    if (canonical === undefined || canonical === rawName) return null
    log.info("repairing tool call", { tool: rawName, repaired: canonical })
    return { ...failed.toolCall, toolName: canonical }
  }
}

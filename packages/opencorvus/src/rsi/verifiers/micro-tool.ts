import { isDeepStrictEqual } from "node:util"
import type { VerifierSpec } from "../eval-bank"
import type { Message } from "@/session/message"
import { EvalBank } from "../eval-bank"

// A case needs a real invocation through the authorized Session tool surface.
export function verifyMicroTool(
  spec: Extract<VerifierSpec, { kind: "micro_tool" }>,
  parts: Message.ToolPart[],
  effects: string[],
) {
  EvalBank.validate(spec)
  const cases = spec.cases.map((c) => {
    const part = parts.find(
      (p) => p.tool === spec.toolID && p.state.status === "completed" && isDeepStrictEqual(p.state.input, c.input),
    )
    if (!part || part.state.status !== "completed") return { category: c.category, pass: false }
    let output: unknown = part.state.output
    if (typeof c.expectedOutput !== "string") {
      try {
        output = JSON.parse(part.state.output)
      } catch {
        return { category: c.category, pass: false }
      }
    }
    return {
      category: c.category,
      part: part.id,
      pass: isDeepStrictEqual(output, c.expectedOutput) && c.expectedEffects.every((ref) => effects.includes(ref)),
    }
  })
  return { pass: cases.every((c) => c.pass), cases }
}

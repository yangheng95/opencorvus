import { extensionExecution } from "@/application/execution"
import { ProviderError } from "@/provider/error"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { dispatchRegisteredLifecycleHook, type RuntimeDeclarativeHookInput } from "./dispatch"
export { activeHookDirectory, dispatchRuntimeDeclarativeHook,
  hasRuntimeDeclarativeHooksForEvent, type RuntimeDeclarativeHookInput } from "./dispatch"

export function dispatchLifecycleHook(input: RuntimeDeclarativeHookInput) {
  return dispatchRegisteredLifecycleHook(input, extensionExecution.get().host)
}

const log = Log.create({ service: "hooks.runtime" })
const MAX_SUBAGENT_STOP_FEEDBACK_CHARS = 4_000

function boundSubagentStopFeedback(entries: readonly string[]): string[] {
  const out: string[] = []
  let remaining = MAX_SUBAGENT_STOP_FEEDBACK_CHARS
  for (const raw of entries) {
    const clean = ProviderError.redactSensitiveProviderText(raw).trim()
    if (!clean) continue
    if (clean.length <= remaining) {
      out.push(clean)
      remaining -= clean.length
    } else if (remaining > 0) {
      out.push(`${sliceUtf16(clean, 0, remaining)}... [truncated]`)
      break
    } else {
      break
    }
  }
  return out
}

/** The child reply or dispatch outcome is already committed when this event runs. */
export async function notifySubagentStop(
  projectDir: string,
  input: Record<string, unknown>,
  text: string,
): Promise<string[]> {
  const output: { text: string; feedback: string[] } = { text, feedback: [] }
  try {
    await dispatchLifecycleHook({ name: "subagent.stop", projectDir, input, output })
    return boundSubagentStopFeedback(output.feedback)
  } catch (error) {
    log.warn("Subagent stop notification failed after settlement", {
      sessionID: input.sessionID, dispatchID: input.dispatchID, error,
    })
    return []
  }
}

import { extensionExecution } from "@/application/execution"
import { Log } from "@/util/log"
import { dispatchRegisteredLifecycleHook, type RuntimeDeclarativeHookInput } from "./dispatch"
export { registerExtensionHostHookDispatcher, activeHookDirectory, dispatchRuntimeDeclarativeHook,
  hasRuntimeDeclarativeHooksForEvent, type RuntimeDeclarativeHookInput } from "./dispatch"

export function dispatchLifecycleHook(input: RuntimeDeclarativeHookInput) {
  return dispatchRegisteredLifecycleHook(input, extensionExecution.get().host)
}

const log = Log.create({ service: "hooks.runtime" })

/** The child reply or dispatch outcome is already committed when this event runs. */
export async function notifySubagentStop(projectDir: string, input: Record<string, unknown>, text: string) {
  try {
    await dispatchLifecycleHook({ name: "subagent.stop", projectDir, input, output: { text } })
  } catch (error) {
    log.warn("Subagent stop notification failed after settlement", {
      sessionID: input.sessionID, dispatchID: input.dispatchID, error,
    })
  }
}

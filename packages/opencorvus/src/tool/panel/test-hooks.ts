import { requestConversationHandoff, handoffState } from "./handoff"
import { SessionWake } from "@/session/wake"

export const PanelToolTestHooks = {
  requestConversationHandoff,
  installMissionWakeExecutor(executor: typeof SessionWake.wakeWithReceipt): Disposable {
    if (handoffState.missionWakeForTest) throw new Error("Panel Mission wake executor is already installed")
    handoffState.missionWakeForTest = executor
    return {
      [Symbol.dispose]() {
        if (handoffState.missionWakeForTest === executor) handoffState.missionWakeForTest = undefined
      },
    }
  },
}

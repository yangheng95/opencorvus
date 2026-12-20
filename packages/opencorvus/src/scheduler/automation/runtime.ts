import { log, runtimeState, POLL_INTERVAL_MS } from "./runtime-state"
import { Instance } from "@/project/instance"
import { type GlobalConversationCreator } from "./contracts"
import { Scheduler } from "../index"
import { poll } from "./poll"

export function init() {
  log.info("automation project hooks initialized", { projectID: Instance.project.id })
}

export function initGlobal(input: { createGlobalConversation: GlobalConversationCreator }) {
  if (
    runtimeState.globalConversationCreator &&
    runtimeState.globalConversationCreator !== input.createGlobalConversation
  ) {
    throw new Error("Global Automation conversation creator is already bound to another implementation.")
  }
  runtimeState.globalConversationCreator = input.createGlobalConversation
  Scheduler.register({
    id: "automation-service.poll",
    interval: POLL_INTERVAL_MS,
    runAtStart: true,
    // Long-lived while active automation runs settle; each execution enforces
    // its own progress bound via createSchedulerExecutionInactivityFence.
    runTimeoutMs: null,
    run: poll,
  })
  log.info("global automation service initialized")
}

export async function runDueNow() {
  await poll()
}

export {
  completeHistory,
  list,
  pendingDelayedWakeSchedule,
  listRuns,
  listFireHistory,
  definitionReceiptInTransaction,
} from "./views"
export {
  create,
  createFromTool,
  update,
  updateFromTool,
  executionModeIssue,
  deletionReceiptInTransaction,
  remove,
  removeFromTool,
} from "./commands"
export { runNow, runNowFromTool } from "./manual"
export { TestHooks } from "./test-hooks"
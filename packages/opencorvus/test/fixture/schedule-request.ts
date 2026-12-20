import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { AutomationService } from "@/scheduler/automation-service"
import { ScheduleToolParameters } from "@/tool/schedule"

export function persistedScheduleRequest(sessionID: string, raw: unknown) {
  return persistedToolInput(sessionID, "schedule", ScheduleToolParameters.parse(raw))
}

export async function persistedToolInput<T extends Record<string, unknown>>(sessionID: string, tool: "schedule" | "wait", input: T) {
  const user = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID,
    role: "user",
    author: "user",
    agent: "primary",
    model: { providerID: "test", modelID: "schedule-recovery" },
    time: { created: Date.now() },
  })
  const assistant = await Session.updateMessage({
    id: Identifier.ascending("message"),
    parentID: user.id,
    sessionID,
    role: "assistant",
    author: "primary",
    agent: "primary",
    providerID: "test",
    modelID: "schedule-recovery",
    path: { cwd: Instance.directory, root: Instance.directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
    time: { created: Date.now() },
  })
  const part = await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID,
    messageID: assistant.id,
    type: "tool",
    callID: Identifier.ascending("call"),
    tool,
    state: { status: "running", input, time: { start: Date.now() } },
  })
  if (part.type !== "tool") throw new Error("Expected a persisted scheduled tool request")
  return { input, part }
}

export async function waitForToolFire(automationID: string, attempt: number) {
  const timeout = AbortSignal.timeout(15_000)
  while (true) {
    timeout.throwIfAborted()
    const fire = AutomationService.listFireHistory(automationID).find((entry) => entry.origin === "manual_tool")
    if (fire && fire.attemptCount >= attempt && fire.state !== "running") return fire
    await Bun.sleep(10)
  }
}

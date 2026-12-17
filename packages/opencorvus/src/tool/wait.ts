import { Tool } from "./tool"
import { Log } from "@/util/log"
import { createDecisionLog } from "@/decision-log"
import { createDelayedSessionWake } from "@/scheduler/delayed-wake-schedule"
import { Instance } from "@/project/instance"
import { WaitToolDescription, WaitToolParameters } from "./wait-contract"
import { completedWaitToolResult, sessionWaitPrompt } from "./wait-result"
import { scheduledToolOccurrenceFromContext } from "@/scheduler/tool-occurrence"
import { createTaskWait, type TaskWaitToolOccurrence } from "@/engine/task-wait"
export { WAIT_MAX_MS, WAIT_MIN_MS, WaitToolDescription, WaitToolParameters } from "./wait-contract"

const log = Log.create({ service: "wait-tool" })

export async function executeWait(input: {
  duration_ms: number
  reason: string
  signal?: AbortSignal
  sessionID: string
  taskID?: string
  logPhase?: string
  surface?: string
  occurrence: TaskWaitToolOccurrence
}) {
  if (input.signal?.aborted) {
    return {
      title: "Wait Not Scheduled",
      output: `wait was not scheduled because the current execution was already aborted. Reason: ${input.reason}`,
      metadata: { requestedMs: input.duration_ms, aborted: true, nonblocking: true, truncated: false },
    }
  }

  let scheduled: { id: string; nextRun: number }
  if (input.taskID) {
    const wait = createTaskWait({
      projectID: Instance.project.id,
      taskID: input.taskID,
      durationMs: input.duration_ms,
      reason: input.reason,
      occurrence: input.occurrence,
    })
    scheduled = { id: wait.id, nextRun: wait.dueAt }
  } else {
    scheduled = await createDelayedSessionWake({
      name: "session wait",
      projectId: Instance.project.id,
      sessionId: input.sessionID,
      durationMs: input.duration_ms,
      surface: input.surface,
      occurrence: input.occurrence,
      prompt: sessionWaitPrompt(input.duration_ms, input.reason),
    })
  }
  const mode = input.taskID ? "task" : "session"
  if (input.taskID) {
    createDecisionLog(input.taskID).append({
      phase: input.logPhase ?? "wait",
      key: `wait_${Date.now()}`,
      value: `scheduled wait ${input.duration_ms}ms occurrence=${scheduled.id}`,
      reason: input.reason,
    })
  }
  log.info("wait scheduled", {
    taskID: input.taskID,
    sessionID: input.sessionID,
    requestedMs: input.duration_ms,
    jobID: scheduled.id,
    nextRun: scheduled.nextRun,
    mode,
  })
  return completedWaitToolResult({
    requestedMs: input.duration_ms,
    reason: input.reason,
    jobID: scheduled.id,
    nextRun: scheduled.nextRun,
    mode,
  })
}

export const WaitTool = Tool.define("wait", {
  description: WaitToolDescription,
  parameters: WaitToolParameters,
  executionMode: "turn_control_exclusive",
  async execute(params, ctx) {
    const executionAuthority = Tool.requireExecutionAuthority(ctx)
    const taskID = executionAuthority.kind === "task" ? executionAuthority.taskID : undefined
    return executeWait({
      duration_ms: params.duration_ms,
      reason: params.reason,
      signal: ctx.abort,
      sessionID: ctx.sessionID,
      taskID,
      logPhase: taskID ? "agent" : undefined,
      surface: typeof ctx.extra?.surface === "string" ? ctx.extra.surface : undefined,
      occurrence: scheduledToolOccurrenceFromContext(ctx, "wait"),
    })
  },
})

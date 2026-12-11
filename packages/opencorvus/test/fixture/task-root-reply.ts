import { Identifier } from "@/id/id"
import { currentOrchestratorControlMessage } from "@/orchestrator/agent"
import { Session } from "@/session"

export async function persistNaturalTaskReply(input: {
  projectPath: string
  orchestratorSessionID: string
  taskID: string
  wakeID: string
  activationID: string
  predecessorID: string
  beforeAssistant?: (controlMessageID: string) => Promise<void>
}) {
  const control = currentOrchestratorControlMessage({ note: input.wakeID }, input.taskID, input.wakeID, input.predecessorID)
  if (!control) throw new Error(`Expected a control Message for ${input.wakeID}`)
  const model = { providerID: "test", modelID: "local-task-reply" }
  await Session.persistMessage({
    info: {
      id: control.messageID,
      sessionID: input.orchestratorSessionID,
      role: "user",
      author: "orchestrator",
      agent: "orchestrator",
      time: { created: Date.now() },
      model,
      extra: control.extra,
    },
    parts: [{
      id: control.partID,
      sessionID: input.orchestratorSessionID,
      messageID: control.messageID,
      type: "text",
      text: control.text,
      kind: "control",
      source: "system",
    }],
  })
  await input.beforeAssistant?.(control.messageID)
  const finalMessageID = Identifier.ascending("message")
  const now = Date.now()
  await Session.persistMessage({
    info: {
      id: finalMessageID,
      sessionID: input.orchestratorSessionID,
      parentID: control.messageID,
      role: "assistant",
      author: "orchestrator",
      agent: "orchestrator",
      time: { created: now, completed: now },
      ...model,
      path: { cwd: input.projectPath, root: input.projectPath },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
      finish: "stop",
      activationID: input.activationID,
    },
    parts: [{
      id: Identifier.ascending("part"),
      sessionID: input.orchestratorSessionID,
      messageID: finalMessageID,
      type: "text",
      text: "The requested Task check is complete.",
    }],
  })
  return { finalMessageID }
}

import { resolveSessionExecutionAuthority } from "../../src/engine/task-session-lineage"
import { Instance } from "../../src/project/instance"

export function conversationAuthority(sessionID: string) {
  return resolveSessionExecutionAuthority({
    sessionID,
    projectID: Instance.project.id,
    expected: { kind: "conversation" },
  })
}

import { type ExecutionTarget } from "./targets"
import { deterministicAutomationID } from "../automation-identity"

export function automationTargetIdentity(target: ExecutionTarget): string {
  if (target.scope === "session") return `session:${target.sessionID}`
  if (target.scope === "project") return `project:${target.projectID}`
  return "global"
}

export function automationTargetSessionID(target: ExecutionTarget, runID: string): string {
  return target.sessionID ?? deterministicAutomationID("ses", runID)
}

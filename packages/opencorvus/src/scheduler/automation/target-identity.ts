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

export function automationDelayRunID(fireID: string) {
  return deterministicAutomationID("atr", fireID, "delay")
}

export function automationWakeIdentity(input: {
  fireID: string
  runID: string
  sessionID: string | null
}) {
  // A delay reserves one run per fire but publishes under the Session target.
  const delayed = input.runID === automationDelayRunID(input.fireID)
  if (delayed && !input.sessionID) throw new Error(`Session delay ${input.runID} has no Session target`)
  const target = delayed ? deterministicAutomationID("atr", input.fireID, `session:${input.sessionID}`) : input.runID
  return {
    messageID: deterministicAutomationID("msg", target),
    textPartID: deterministicAutomationID("prt", target),
  }
}

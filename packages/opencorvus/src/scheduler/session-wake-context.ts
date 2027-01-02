import type { MissionExecutionWakeAdmission } from "@/mission/execution-closure"
import { PanelSurface } from "@/panel/capability-schema"
import type { AutomationRow } from "./automation-projection"

/** A delay continues its original caller. A new job gets the Mission's panel
 * context only after the exact opening was checked against this run or fire. */
export function schedulerWakeContext(
  trigger: Pick<AutomationRow, "kind" | "surface"> | { kind: "event" },
  mission: MissionExecutionWakeAdmission | undefined,
) {
  const fields = {
    preflightBundle: mission?.preflightBundle,
    ownerLifecycle: mission?.ownerLifecycle,
  }
  if (trigger.kind === "delay") {
    return { ...fields, surface: trigger.surface ? PanelSurface.parse(trigger.surface) : undefined }
  }
  return { ...fields, surface: mission ? "panel" as const : undefined }
}

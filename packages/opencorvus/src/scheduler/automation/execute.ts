import { type AutomationRow } from "../automation-projection"
import { acquireExecutionPermit, log } from "./runtime-state"
import { Database, eq } from "@/storage/db"
import { AutomationFireTable } from "../automation.sql"
import { createAutomationLeaseFence, startLeaseRenewTimer } from "./lease"
import { createSchedulerExecutionInactivityFence } from "../execution-inactivity"
import { executeDelay } from "./delay"
import { executeRecurring } from "./recurring"

export async function execute(
  job: AutomationRow,
  owner: string,
  now: number,
  runtimeSignal: AbortSignal,
  capacityRelease?: () => void,
): Promise<string> {
  let reservedCapacityRelease = capacityRelease
  try {
    reservedCapacityRelease ??= await acquireExecutionPermit(runtimeSignal)
    const fire = Database.use((db) =>
      job.pending_fire_id
        ? db.select().from(AutomationFireTable).where(eq(AutomationFireTable.id, job.pending_fire_id)).get()
        : undefined,
    )
    if (!fire || fire.automation_revision_id !== job.revision_id) {
      throw new Error(`Automation ${job.id} execution requires its exact claimed Fire`)
    }
    const fireID = fire.id
    log.info("executing automation", { jobId: job.id, fireID, name: job.name, prompt: job.prompt.slice(0, 100) })

    const leaseFence = createAutomationLeaseFence(job.id, owner, fireID)
    using inactivityFence = await createSchedulerExecutionInactivityFence({
      occurrence: `Automation fire ${fireID}`,
      signals: [leaseFence.signal, runtimeSignal],
      initialPhase: "claimed",
      configurationOwner: "global",
    })

    using _leaseRenewTimer = startLeaseRenewTimer(() => leaseFence.renewOrAbort())

    const context = { job, owner, now, fire, inactivityFence }
    if (job.kind === "delay") return await executeDelay(context)
    return await executeRecurring(context, () => {
      const release = reservedCapacityRelease
      reservedCapacityRelease = undefined
      return release
    })
  } finally {
    reservedCapacityRelease?.()
  }
}

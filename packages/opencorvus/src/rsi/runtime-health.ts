import { daemonLimits } from "./kernel-limits"
import { appendHealth } from "./occurrence"
import { Database, sql } from "@/storage/db"
import { GenomeRepository } from "./genome-repo"
import { RsiOperationStore as Store } from "./operation-store"
import { RsiPublicationAuthority } from "./publication-authority"
import { deployment } from "./operator-policy"
import { EffectiveGenome } from "./effective-genome"
import { GenomeRepositoryCorruptError, GenomeRuntimeFault } from "./types"
import type { SessionGenomePin } from "./tree-cache"

type FaultClass = "boot" | "resolve" | "contract" | "hook"
export { GenomeRuntimeFault }
type HealthClass = FaultClass | "verified" | "provider" | "sandbox" | "cancel" | "task" | "unattributed"
export namespace RsiRuntimeHealth {
  export async function record(input: {
    activationID: string
    scopeKey: string
    occurrenceID: string
    class: HealthClass
    evidenceRef: string
    integrityFault?: boolean
  }) {
    const { scopeKey, activationID, occurrenceID } = input
    const projectID = scopeKey === "global" ? null : scopeKey.slice(8)
    const { outcome, job } = Database.immediateTransaction((db) => {
      const expected = deployment(db, scopeKey)
      const classification = expected?.activationID === activationID ? input.class : "stale"
      const inserted = appendHealth(db, scopeKey, activationID, occurrenceID, classification, input.evidenceRef)
      if (!inserted)
        return {
          outcome: db.get<{ seq: number; class: string }>(
            sql`SELECT seq,class FROM rsi_runtime_health_event WHERE activation_id=${activationID} AND occurrence_id=${occurrenceID} AND scope_key=${scopeKey}`,
          )!,
        }
      if (
        !expected ||
        expected.commitSha === "factory" ||
        !["boot", "resolve", "contract", "hook"].includes(classification)
      )
        return { outcome: inserted }
      // A corrupt Git object cannot supply a trustworthy policy. The kernel
      // treats a proven loss of deployment integrity as an emergency.
      const max = input.integrityFault
        ? 1
        : EffectiveGenome.resolveMetaPolicy({
            projectID,
            ignoreAmbientPin: true,
          }).circuit_breaker_max_failures
      const stats = GenomeRepository.healthStats(db, activationID, max * 2)
      if (stats.failures < max && stats.windowFailures < max) return { outcome: inserted }
      const ids = db
        .all<{
          occurrence_id: string
        }>(
          sql`SELECT occurrence_id FROM rsi_runtime_health_event WHERE activation_id=${activationID} AND class IN ('boot','resolve','contract','hook') ORDER BY seq DESC LIMIT ${max}`,
        )
        .map((x) => x.occurrence_id)
      const attempts = db.all<{ state: string }>(sql`SELECT state FROM rsi_operation
        WHERE scope_key=${scopeKey} AND kind='circuit_break' AND json_extract(request,'$.failedActivationID')=${activationID}
        LIMIT ${daemonLimits.breakerAttempts}`)
      if (
        attempts.length >= daemonLimits.breakerAttempts ||
        attempts.some(({ state }) => !["failed", "conflict"].includes(state))
      )
        return { outcome: inserted }
      const job = Store.enqueue("circuit_break", {
        scope: projectID ? "project" : "global",
        projectID,
        expected,
        idempotencyKey: "breaker:" + activationID + (attempts.length ? ":retry:" + attempts.length : ""),
        failedActivationID: activationID,
        healthOccurrenceIDs: ids,
      })
      return { outcome: inserted, job }
    })
    if (job?.created) await Store.launch(job.op, RsiPublicationAuthority.execute)
    return outcome
  }
  export async function turn(
    pin: SessionGenomePin,
    occurrenceID: string,
    error?: unknown,
    receipt: HealthClass = "verified",
  ) {
    const fault =
      error instanceof GenomeRuntimeFault
        ? error
        : error instanceof GenomeRepositoryCorruptError
          ? new GenomeRuntimeFault(error.scopeKey, "resolve", error.repoPath, occurrenceID)
          : undefined
    for (const [scopeKey, activationID] of [
      ["global", pin.globalActivationID],
      ["project:" + pin.projectID, pin.projectActivationID],
    ] as const) {
      if (!activationID) continue
      await record({
        scopeKey,
        activationID,
        occurrenceID,
        class:
          receipt === "cancel"
            ? "cancel"
            : fault?.scopeKey === scopeKey
              ? fault.code
              : error === undefined
                ? receipt
                : "unattributed",
        integrityFault: error instanceof GenomeRepositoryCorruptError && error.scopeKey === scopeKey,
        evidenceRef: fault?.evidenceRef ?? occurrenceID,
      })
    }
  }
}

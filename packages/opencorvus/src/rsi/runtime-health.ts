import { daemonLimits } from "./kernel-limits"
import { appendHealth } from "./occurrence"
import { Database, sql } from "@/storage/db"
import { GenomeRepository } from "./genome-repo"
import { RsiOperationStore as Store } from "./operation-store"
import { RsiPublicationAuthority } from "./publication-authority"
import { deployment } from "./operator-policy"
import { DEFAULT_META_POLICY } from "./factory-assets"
import { EffectiveGenome } from "./effective-genome"
import { GenomeRepositoryCorruptError, GenomeRuntimeFault, RsiDomainError } from "./types"
import type { SessionGenomePin } from "./tree-cache"

type FaultClass = "boot" | "resolve" | "contract" | "hook"
export { GenomeRuntimeFault }
type HealthClass = FaultClass | "verified" | "provider" | "sandbox" | "cancel" | "task" | "unattributed"
export namespace RsiRuntimeHealth {
  const CONTRACT_FAULT_CODES = new Set([
    "skill_tool_unresolved",
    "hook_target_unresolved",
    "hook_matcher_empty",
    "hook_dependency_conflict",
    "invalid_genome",
    "invalid_meta_policy",
  ])
  function breakerThreshold(projectID: string | null, integrityFault?: boolean): number {
    if (integrityFault) return 1
    try {
      return EffectiveGenome.resolveMetaPolicy({
        projectID,
        ignoreAmbientPin: true,
      }).circuit_breaker_max_failures
    } catch (error) {
      if (
        error instanceof GenomeRuntimeFault ||
        error instanceof GenomeRepositoryCorruptError ||
        (error instanceof RsiDomainError && CONTRACT_FAULT_CODES.has(error.code))
      ) {
        return DEFAULT_META_POLICY.circuit_breaker_max_failures
      }
      throw error
    }
  }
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
      const activationExists = db.get(
        sql`SELECT 1 FROM rsi_activation WHERE id=${activationID} AND scope_key=${scopeKey} LIMIT 1`,
      )
      if (!activationExists) return { outcome: undefined }
      const expected = deployment(db, scopeKey)
      const classification = expected?.activationID === activationID ? input.class : "stale"
      const inserted = appendHealth(db, scopeKey, activationID, occurrenceID, classification, input.evidenceRef)
      const outcome = inserted ?? db.get<{ seq: number; class: string }>(
        sql`SELECT seq,class FROM rsi_runtime_health_event WHERE activation_id=${activationID} AND occurrence_id=${occurrenceID} AND scope_key=${scopeKey}`,
      )!
      // One durable integrity fact may outlive a failed breaker attempt.
      if (!inserted && !input.integrityFault) return { outcome }
      if (
        !expected ||
        expected.commitSha === "factory" ||
        !["boot", "resolve", "contract", "hook"].includes(classification)
      )
        return { outcome }
      // A corrupt Git object or uncompilable Genome cannot supply a trustworthy
      // policy. The kernel applies its emergency threshold so the breaker still fires.
      const max = breakerThreshold(projectID, input.integrityFault)
      const stats = GenomeRepository.healthStats(db, activationID, max * 2)
      if (stats.failures < max && stats.windowFailures < max) return { outcome }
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
        return { outcome }
      const job = Store.enqueue("circuit_break", {
        scope: projectID ? "project" : "global",
        projectID,
        expected,
        idempotencyKey: "breaker:" + activationID + (attempts.length ? ":retry:" + attempts.length : ""),
        failedActivationID: activationID,
        healthOccurrenceIDs: ids,
      })
      return { outcome, job }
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
          : error instanceof RsiDomainError && CONTRACT_FAULT_CODES.has(error.code) && error.context.scopeKey
            ? new GenomeRuntimeFault(error.context.scopeKey, "contract", error.code, error.message)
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

import type { Slot, BatchReceipt, Plan, Attempt } from "./evidence-model"
import {
  auditAutomationBenchBatchPlanSchema,
  rollingBatchChains,
  type BatchPlanSlot,
  auditAutomationBenchBatchSettlement,
} from "./batch-plan"

export function auditExcludedWrongExperimentBatch(input: {
  plan: Plan
  receipt?: BatchReceipt
  attempts: Array<{
    run_id: string
    benchmark: Pick<
      Attempt["benchmark"],
      "batch_run_id" | "batch_plan_sha256" | "batch_index" | "wave_index" | "case_index" | "repetition"
    >
    opencorvus: Pick<Attempt["opencorvus"], "profile" | "model" | "launch_mode">
  }>
  dispositions: Record<string, { status: string; reason: string }>
  model: string
  planSHA256: string
}) {
  const violations: string[] = []
  const cases = Array.isArray(input.plan?.cases) ? input.plan.cases : []
  const expectedSlots = cases.map((item) => `${item.case_index}:base`).sort()
  const wave = Array.isArray(input.plan?.waves?.[0]) ? input.plan.waves[0] : []
  const plannedSlots = wave.map((item) => `${item.case_index}:${item.profile}`).sort()
  const launched = Array.isArray(input.receipt?.wave_1?.launched) ? input.receipt.wave_1.launched : []
  const launchedSlots = launched.map((item) => `${item.case_index}:${item.profile}`).sort()
  const eligible = Array.isArray(input.receipt?.wave_1?.eligible) ? input.receipt.wave_1.eligible : []
  const runIDs = launched.map((item) => String(item.run_id ?? "")).filter(Boolean)
  if (
    input.plan?.schema_version !== 2 ||
    !Number.isInteger(input.plan?.repetition) ||
    input.plan.repetition === 1 ||
    input.plan?.model !== input.model ||
    input.plan?.launch_mode !== "mission" ||
    JSON.stringify(input.plan?.profiles) !== JSON.stringify(["base"]) ||
    input.plan?.trial_concurrency !== 5 ||
    input.plan?.schedule_mode !== "rolling_case_slots_v1" ||
    !Number.isInteger(input.plan?.batch_index) ||
    cases.length !== 5 ||
    new Set(cases.map((item) => item.case_index)).size !== 5 ||
    input.plan?.waves?.length !== 1 ||
    JSON.stringify(plannedSlots) !== JSON.stringify(expectedSlots)
  ) {
    violations.push("wrong_experiment_plan_shape")
  }
  if (
    input.receipt?.status !== "failed" ||
    input.receipt?.batch_run_id !== input.plan?.batch_run_id ||
    input.receipt?.batch_index !== input.plan?.batch_index ||
    input.receipt?.repetition !== input.plan?.repetition ||
    launched.length !== 5 ||
    runIDs.length !== 5 ||
    new Set(runIDs).size !== 5 ||
    eligible.length !== 0 ||
    JSON.stringify(launchedSlots) !== JSON.stringify(expectedSlots)
  ) {
    violations.push("wrong_experiment_receipt_shape")
  }
  for (const item of launched) {
    const runID = String(item.run_id ?? "")
    const attempt = input.attempts.find((candidate) => candidate.run_id === runID)
    const disposition = input.dispositions[runID]
    if (
      !attempt ||
      attempt.benchmark?.batch_run_id !== input.plan?.batch_run_id ||
      attempt.benchmark?.batch_plan_sha256 !== input.planSHA256 ||
      attempt.benchmark?.batch_index !== input.plan?.batch_index ||
      attempt.benchmark?.wave_index !== 1 ||
      attempt.benchmark?.case_index !== item.case_index ||
      attempt.benchmark?.repetition !== input.plan?.repetition ||
      attempt.opencorvus?.profile !== "base" ||
      attempt.opencorvus?.model !== input.model ||
      attempt.opencorvus?.launch_mode !== "mission" ||
      disposition?.status !== "invalid_bug" ||
      disposition.reason !== "wrong_test_set_repetition"
    ) {
      violations.push(`wrong_experiment_run:${runID || "missing"}`)
    }
  }
  return { passed: violations.length === 0, run_ids: [...runIDs].sort(), violations }
}

function automationBenchPlanBoundTerminalIdentity(plan: Plan, attempt: Attempt) {
  const identity = plan?.execution_identity
  return (
    attempt.cohort_identity_audit?.passed === true &&
    typeof identity?.commit === "string" &&
    typeof identity?.benchmark_bundle_sha256 === "string" &&
    typeof identity?.case_set_manifest_sha256 === "string" &&
    attempt.opencorvus?.source?.commit === identity.commit &&
    attempt.opencorvus?.source?.benchmark_bundle_sha256 === identity.benchmark_bundle_sha256 &&
    attempt.benchmark?.case_set_manifest_sha256 === identity.case_set_manifest_sha256
  )
}

export function auditBatchEvidence(input: {
  plan: Plan
  receipt?: BatchReceipt
  waveCompletion?: { status: string; batch_run_id: string; eligible_slots: Slot[]; completed_at: number }
  attempts: Array<Attempt>
  planSHA256: string
}) {
  const reasons: string[] = []
  const receipt = input.receipt
  if (!input.receipt) reasons.push("batch_receipt_missing")
  const planSchemaAudit = auditAutomationBenchBatchPlanSchema(input.plan)
  if (!planSchemaAudit.passed) reasons.push(planSchemaAudit.reason!)
  if (!["completed", "failed"].includes(receipt?.status ?? "") || receipt?.batch_run_id !== input.plan.batch_run_id) {
    reasons.push("batch_receipt_identity")
  }
  const expectedCases = (input.plan.cases ?? [])
    .map((item) => Number(item.case_index))
    .sort((a: number, b: number) => a - b)
  if (
    input.plan.trial_concurrency !== 5 ||
    typeof input.plan.model !== "string" ||
    input.plan.model.length === 0 ||
    input.plan.launch_mode !== "mission" ||
    expectedCases.length !== 5 ||
    new Set(expectedCases).size !== 5
  ) {
    reasons.push("batch_plan_shape")
  }
  const expectedWave1 = (input.plan.waves?.[0] ?? []).map((item) => `${item.case_index}:${item.profile}`).sort()
  const rolling = input.plan.schedule_mode === "rolling_case_slots_v1"
  const waveIndexes = (input.plan.waves ?? []).map((_, index: number) => index + 1)
  if (rolling) {
    try {
      rollingBatchChains(input.plan.waves ?? [])
    } catch {
      reasons.push("rolling_plan_shape")
    }
  }
  const waveCompletionValid =
    input.waveCompletion?.status === "wave_1_complete" &&
    input.waveCompletion?.batch_run_id === input.plan.batch_run_id &&
    JSON.stringify(
      (input.waveCompletion?.eligible_slots ?? []).map((item) => `${item.case_index}:${item.profile}`).sort(),
    ) === JSON.stringify(expectedWave1)
  if (!rolling && (receipt?.status === "completed" || input.waveCompletion) && !waveCompletionValid) {
    reasons.push("wave_1_completion")
  }
  const receiptWave = (index: number) => (index === 1 ? receipt?.wave_1 : index === 2 ? receipt?.wave_2 : undefined)
  const explicitLaunched = waveIndexes.flatMap((waveIndex: number) =>
    (receiptWave(waveIndex)?.launched ?? []).map((item) => ({ ...item, waveIndex })),
  )
  const explicitRunIDs = new Set(explicitLaunched.map((item) => String(item.run_id ?? "")).filter(Boolean))
  const recoveredLaunched =
    rolling && receipt?.status === "failed"
      ? input.attempts
          .filter((record) => record.benchmark?.batch_run_id === input.plan.batch_run_id)
          .flatMap((record) => {
            const waveIndex = Number(record.benchmark?.wave_index)
            const caseIndex = Number(record.benchmark?.case_index)
            const profile = record.opencorvus?.profile
            if (profile !== "base" && profile !== "advanced") {
              reasons.push("plan_bound_profile:" + record.run_id)
              return []
            }
            if (explicitRunIDs.has(String(record.run_id))) return []
            const startedAt = Number(record.started_at)
            const finishedAt = Number(record.finished_at)
            if (!Number.isFinite(startedAt) || !Number.isFinite(finishedAt) || finishedAt < startedAt) return []
            const expectedSlot = (input.plan.waves?.[waveIndex - 1] as BatchPlanSlot[] | undefined)?.some(
              (slot) => slot.case_index === caseIndex && slot.profile === profile,
            )
            const exactBinding =
              automationBenchPlanBoundTerminalIdentity(input.plan, record) &&
              record.benchmark?.batch_plan_sha256 === input.planSHA256 &&
              record.benchmark?.repetition === (planSchemaAudit.repetition ?? 1) &&
              record.opencorvus?.model === input.plan.model &&
              record.opencorvus?.launch_mode === input.plan.launch_mode &&
              expectedSlot
            if (!exactBinding) {
              reasons.push(`plan_bound_attempt:${profile}:${caseIndex}`)
              return []
            }
            return [
              {
                case_index: caseIndex,
                profile,
                run_id: record.run_id,
                exit_code: record.source_run_status === "scored" ? 0 : record.source_run_status === "invalid" ? 2 : 1,
                run_status: record.source_run_status,
                stderr_tail: "",
                recovered_from_immutable_attempt: true,
                waveIndex,
              },
            ]
          })
      : []
  const launched = [...explicitLaunched, ...recoveredLaunched]
  const eligibleClaims = waveIndexes.flatMap((waveIndex: number) =>
    (receiptWave(waveIndex)?.eligible ?? []).map((item) => ({ ...item, waveIndex })),
  )
  const preexisting = new Map<string, BatchPlanSlot & { run_id: string }>(
    ["base", "advanced"].flatMap((profile) =>
      (input.plan.preexisting_eligible?.[profile] ?? []).map(
        (item) => [String(item.run_id), item] as [string, BatchPlanSlot & { run_id: string }],
      ),
    ),
  )
  const intervals: Array<{
    waveIndex: number
    profile: string
    caseIndex: number
    start: number
    end: number
  }> = []
  const launchedRunIDs = new Set<string>()
  const recoveredSealingRunIDs = new Set<string>()
  for (const item of launched) {
    const attempt = input.attempts.find((record) => record.run_id === item.run_id)
    const expectedSlot = (input.plan.waves?.[item.waveIndex - 1] as BatchPlanSlot[] | undefined)?.some(
      (slot) => slot.case_index === item.case_index && slot.profile === item.profile,
    )
    if (!item.run_id && item.run_status === "coordinator_failed" && item.exit_code === -1 && expectedSlot) {
      reasons.push(`launched_trial_unstarted:${item.profile}:${item.case_index}`)
      continue
    }
    if (
      !attempt ||
      !automationBenchPlanBoundTerminalIdentity(input.plan, attempt) ||
      attempt.benchmark?.batch_run_id !== input.plan.batch_run_id ||
      attempt.benchmark?.batch_plan_sha256 !== input.planSHA256 ||
      attempt.benchmark?.wave_index !== item.waveIndex ||
      attempt.benchmark?.case_index !== item.case_index ||
      attempt.benchmark?.repetition !== (planSchemaAudit.repetition ?? 1) ||
      attempt.opencorvus?.profile !== item.profile ||
      attempt.opencorvus?.model !== input.plan.model ||
      attempt.opencorvus?.launch_mode !== input.plan.launch_mode ||
      !expectedSlot ||
      !item.run_id ||
      item.run_status !== attempt.source_run_status ||
      !Number.isSafeInteger(item.exit_code) ||
      !(
        (item.run_status === "scored" && item.exit_code === 0) ||
        (item.run_status === "invalid" && item.exit_code === 2) ||
        (["blocked_preflight", "failed"].includes(String(item.run_status)) && item.exit_code === 1)
      ) ||
      launchedRunIDs.has(String(item.run_id))
    ) {
      reasons.push(`launched_trial:${item.profile}:${item.case_index}`)
      continue
    }
    const startedAt = attempt.started_at
    const finishedAt = attempt.finished_at
    if (
      typeof startedAt !== "number" ||
      typeof finishedAt !== "number" ||
      !Number.isFinite(startedAt) ||
      !Number.isFinite(finishedAt) ||
      finishedAt < startedAt
    ) {
      reasons.push(`launched_interval:${item.profile}:${item.case_index}`)
      continue
    }
    launchedRunIDs.add(String(item.run_id))
    const slotHasEligibleClaim = eligibleClaims.some(
      (claim) => claim.case_index === item.case_index && claim.profile === item.profile,
    )
    if (receipt?.status === "failed" && attempt.raw_leaderboard_eligible === true && !slotHasEligibleClaim) {
      recoveredSealingRunIDs.add(String(item.run_id))
    }
    intervals.push({
      profile: item.profile,
      waveIndex: item.waveIndex,
      caseIndex: item.case_index,
      start: startedAt,
      end: finishedAt,
    })
  }
  for (const waveIndex of waveIndexes) {
    const waveLaunched = launched.filter((item) => item.waveIndex === waveIndex)
    if (waveLaunched.length > 5 || new Set(waveLaunched.map((item) => item.case_index)).size !== waveLaunched.length) {
      reasons.push(`wave_launch_shape:${waveIndex}`)
    }
  }
  const eligibleRunIDs = new Set<string>()
  const sealingRunIDs = new Set<string>(recoveredSealingRunIDs)
  const adoptedRunIDs = new Set<string>()
  for (const item of eligibleClaims) {
    const attempt = input.attempts.find((record) => record.run_id === item.run_id)
    const expectedSlot = input.plan.waves?.[item.waveIndex - 1]?.some(
      (slot) => slot.case_index === item.case_index && slot.profile === item.profile,
    )
    const adopted = preexisting.get(String(item.run_id))
    const currentBatch = attempt?.benchmark?.batch_run_id === input.plan.batch_run_id
    if (
      !attempt ||
      !automationBenchPlanBoundTerminalIdentity(input.plan, attempt) ||
      attempt.benchmark?.case_index !== item.case_index ||
      attempt.opencorvus?.profile !== item.profile ||
      attempt.opencorvus?.model !== input.plan.model ||
      attempt.opencorvus?.launch_mode !== input.plan.launch_mode ||
      !expectedSlot ||
      !item.run_id ||
      eligibleRunIDs.has(String(item.run_id)) ||
      (currentBatch
        ? !launchedRunIDs.has(String(item.run_id)) || attempt.benchmark?.batch_plan_sha256 !== input.planSHA256
        : !adopted ||
          adopted.case_index !== item.case_index ||
          adopted.profile !== item.profile ||
          attempt.leaderboard_eligible !== true)
    ) {
      reasons.push(`eligible_trial_contract:${item.profile}:${item.case_index}`)
      continue
    }
    if (attempt.raw_leaderboard_eligible !== true) {
      reasons.push(`eligible_trial_raw_invalid:${item.profile}:${item.case_index}`)
      continue
    }
    eligibleRunIDs.add(String(item.run_id))
    if (currentBatch) sealingRunIDs.add(String(item.run_id))
    else adoptedRunIDs.add(String(item.run_id))
  }
  for (const waveIndex of rolling ? [0] : waveIndexes) {
    const scoped = rolling ? intervals : intervals.filter((item) => item.waveIndex === waveIndex)
    const events = scoped
      .flatMap((item) => [
        { at: item.start, delta: 1 },
        { at: item.end, delta: -1 },
      ])
      .sort((left, right) => left.at - right.at || left.delta - right.delta)
    let active = 0
    for (const event of events) {
      active += event.delta
      if (active > 5) reasons.push(rolling ? "rolling_concurrency" : `wave_concurrency:${waveIndex}`)
    }
  }
  if (rolling) {
    for (const caseIndex of expectedCases) {
      const chain = intervals
        .filter((item) => item.caseIndex === caseIndex)
        .sort((left, right) => left.waveIndex - right.waveIndex)
      for (let index = 1; index < chain.length; index++) {
        if (chain[index]!.start < chain[index - 1]!.end) reasons.push(`rolling_case_overlap:${caseIndex}`)
      }
    }
  } else {
    const waveCompletedAt = Number(input.waveCompletion?.completed_at)
    if (waveCompletionValid && intervals.some((item) => item.waveIndex === 1 && item.end > waveCompletedAt)) {
      reasons.push("wave_1_barrier_end")
    }
    if (waveCompletionValid && intervals.some((item) => item.waveIndex === 2 && item.start < waveCompletedAt)) {
      reasons.push("wave_2_barrier_start")
    }
  }
  const settlementAudit = auditAutomationBenchBatchSettlement({
    expected: expectedCases.flatMap((caseIndex) =>
      (input.plan.profiles ?? []).map((profile: "base" | "advanced") => ({ case_index: caseIndex, profile })),
    ),
    launched: launched
      .filter((item) => launchedRunIDs.has(String(item.run_id)))
      .map((item) => ({
        case_index: item.case_index,
        profile: item.profile,
        run_id: item.run_id,
        run_status: item.run_status,
      })),
    eligible: eligibleClaims
      .filter((item) => eligibleRunIDs.has(String(item.run_id)))
      .map((item) => ({ case_index: item.case_index, profile: item.profile, run_id: item.run_id })),
  })
  reasons.push(...settlementAudit.violations)
  const settledWithFailures =
    input.receipt && receipt?.status === "failed" && settlementAudit.passed && reasons.length === 0
  if (settledWithFailures) {
    for (const runID of recoveredSealingRunIDs) eligibleRunIDs.add(runID)
  }
  return {
    passed: reasons.length === 0,
    status:
      reasons.length === 0
        ? settledWithFailures
          ? "settled_from_failed_receipt"
          : receipt?.status
        : input.receipt
          ? "invalid"
          : "orphan_plan",
    reasons,
    eligible_run_ids: [...eligibleRunIDs].sort(),
    sealing_run_ids: [...sealingRunIDs].sort(),
    adopted_run_ids: [...adoptedRunIDs].sort(),
  }
}

/**
 * Runs whose own raw evidence is still sealed when a sibling is invalidated
 * after the original batch receipt was written.
 *
 * `auditBatchEvidence` intentionally rejects the old receipt because it claimed
 * the now-invalid sibling as eligible. That does not erase the exact launch and
 * per-run seal of another run in the same receipt. Reuse is safe only when the
 * receipt has no structural, identity, coverage, or concurrency violation. The
 * only permitted audit reasons are post-hoc invalid eligible claims or a typed
 * unstarted slot that the audit derived from an expected receipt row with no
 * run id, `coordinator_failed`, and exit code -1. A run enters this list only
 * if the audit already retained it in `sealing_run_ids`.
 */
export function reusableBatchCandidateRunIDs(audit: {
  passed?: boolean
  reasons?: unknown
  sealing_run_ids?: unknown
}): string[] {
  const sealingRunIDs = Array.isArray(audit.sealing_run_ids)
    ? audit.sealing_run_ids.filter((runID): runID is string => typeof runID === "string").sort()
    : []
  if (audit.passed === true) return sealingRunIDs
  const reasons = Array.isArray(audit.reasons)
    ? audit.reasons.filter((reason): reason is string => typeof reason === "string")
    : []
  if (
    reasons.length === 0 ||
    !reasons.every(
      (reason) =>
        reason === "batch_receipt_missing" ||
        reason.startsWith("eligible_trial_raw_invalid:") ||
        reason.startsWith("launched_trial_unstarted:") ||
        reason.startsWith("batch_slot_unsettled:") ||
        reason === "settled_case_coverage",
    )
  ) {
    return []
  }
  return sealingRunIDs
}

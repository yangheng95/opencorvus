import type { Plan, BenchmarkIdentity, RuntimeIdentity, Attempt } from "./evidence-model"

export type BatchProfileSlot = {
  case_index: number
  profile: "base" | "advanced"
}

export const AUTOMATIONBENCH_SETTLED_BATCH_STATUSES = ["completed", "settled_from_failed_receipt"] as const
export const AUTOMATIONBENCH_TERMINAL_RUN_STATUSES = ["scored", "invalid", "blocked_preflight", "failed"] as const

export function auditAutomationBenchBatchSettlement(input: {
  expected: BatchProfileSlot[]
  launched: Array<BatchProfileSlot & { run_id?: unknown; run_status?: unknown }>
  eligible: Array<BatchProfileSlot & { run_id?: unknown }>
}) {
  const violations: string[] = []
  const terminalLaunched = input.launched.filter((item) => {
    const terminal =
      typeof item.run_id === "string" &&
      item.run_id.length > 0 &&
      typeof item.run_status === "string" &&
      (AUTOMATIONBENCH_TERMINAL_RUN_STATUSES as readonly string[]).includes(item.run_status)
    if (!terminal) violations.push(`batch_slot_unsettled:${item.profile}:${item.case_index}`)
    return terminal
  })
  const key = (item: BatchProfileSlot) => `${item.case_index}:${item.profile}`
  const expected = [...new Set(input.expected.map(key))].sort()
  const settled = [...new Set([...terminalLaunched, ...input.eligible].map(key))].sort()
  if (JSON.stringify(settled) !== JSON.stringify(expected)) violations.push("settled_case_coverage")
  return { passed: violations.length === 0, violations }
}

export function auditAutomationBenchBatchPublication(input: {
  batchRunID: string
  expectedEligibleRunIDs: string[]
  batches: Array<{
    batch_run_id?: unknown
    receipt_present?: unknown
    audit?: { passed?: unknown; status?: unknown }
    eligible_run_ids?: unknown
  }>
}) {
  const matches = input.batches.filter((batch) => batch.batch_run_id === input.batchRunID)
  const published = matches[0]
  const actualEligibleRunIDs = Array.isArray(published?.eligible_run_ids)
    ? published.eligible_run_ids.filter((runID): runID is string => typeof runID === "string").sort()
    : []
  const expectedEligibleRunIDs = [...new Set(input.expectedEligibleRunIDs)].sort()
  const violations = [
    ...(matches.length === 1 && published?.receipt_present === true ? [] : ["batch_publication_missing"]),
    ...(published?.audit?.passed === true && published.audit.status === "completed"
      ? []
      : ["batch_publication_not_completed"]),
    ...(JSON.stringify(actualEligibleRunIDs) === JSON.stringify(expectedEligibleRunIDs)
      ? []
      : ["batch_publication_eligible_mismatch"]),
  ]
  return { passed: violations.length === 0, violations }
}

export type AutomationBenchTrialLease = {
  run_id: string
  pid: number
  case_id: string
  profile: "base" | "advanced"
  started_at: number
  batch_run_id: string
  batch_index: number
  batch_plan_sha256: string
}

export function acquireAutomationBenchTrialLease<Lease extends AutomationBenchTrialLease>(input: {
  active: Lease[]
  candidate: Lease
  maxConcurrent: number
  maxPerBatch: number
}) {
  const sameBatch = input.active.filter(
    (item) =>
      item.batch_run_id === input.candidate.batch_run_id &&
      item.batch_index === input.candidate.batch_index &&
      item.batch_plan_sha256 === input.candidate.batch_plan_sha256,
  )
  const conflictingBatchIdentity = input.active.some(
    (item) =>
      item.batch_run_id === input.candidate.batch_run_id &&
      (item.batch_index !== input.candidate.batch_index ||
        item.batch_plan_sha256 !== input.candidate.batch_plan_sha256),
  )
  const reason = input.active.some((item) => item.case_id === input.candidate.case_id)
    ? "case_already_active"
    : conflictingBatchIdentity
      ? "batch_identity_conflict"
      : sameBatch.length >= input.maxPerBatch
        ? "batch_concurrency_exhausted"
        : input.active.length >= input.maxConcurrent
          ? "global_concurrency_exhausted"
          : null
  return reason
    ? { acquired: false as const, reason, active: input.active }
    : { acquired: true as const, reason: null, active: [...input.active, input.candidate] }
}

export function rollingBatchChains(waves: BatchProfileSlot[][]) {
  if (waves.length < 1 || waves.some((wave) => wave.length !== 5)) {
    throw new Error("Rolling AutomationBench batches require one or more five-slot profile lists")
  }
  return waves[0]!.map((first) => {
    const chain = waves.map((wave) => wave.find((slot) => slot.case_index === first.case_index))
    if (chain.some((slot) => !slot) || new Set(chain.map((slot) => slot!.profile)).size !== chain.length) {
      throw new Error(`Rolling AutomationBench case ${first.case_index} requires one unique slot per profile list`)
    }
    return chain as BatchProfileSlot[]
  })
}

export async function executeRollingBatchChains<T>(input: {
  chains: ReadonlyArray<ReadonlyArray<BatchProfileSlot>>
  shouldRun: (slot: BatchProfileSlot) => boolean
  run: (slot: BatchProfileSlot, waveIndex: number) => Promise<T>
}) {
  return Promise.all(
    input.chains.map(async (chain) => {
      const outcomes: T[] = []
      for (const [offset, slot] of chain.entries()) {
        if (!input.shouldRun(slot)) continue
        outcomes.push(await input.run(slot, offset + 1))
      }
      return outcomes
    }),
  )
}

export function automationBenchCoordinatorBatchIndexes(value: string) {
  const batchIndexes = value.split(",").map((item) => Number(item))
  if (
    batchIndexes.length < 1 ||
    batchIndexes.length > 120 ||
    batchIndexes.some((batchIndex) => !Number.isInteger(batchIndex) || batchIndex < 1) ||
    new Set(batchIndexes).size !== batchIndexes.length ||
    batchIndexes.some((batchIndex, index) => index > 0 && batchIndex <= batchIndexes[index - 1]!)
  ) {
    throw new Error("Batch coordinator requires one to 120 ascending distinct positive batches")
  }
  return batchIndexes
}

export function reconcileAutomationBenchBatchCandidates<
  T extends { run_id: string; benchmark: Pick<BenchmarkIdentity, "case_index"> },
>(input: { profile: "base" | "advanced"; preexisting: T[]; current: T[] }) {
  const candidates = new Map<number, T>()
  for (const record of input.preexisting) {
    const caseIndex = Number(record.benchmark?.case_index)
    const existing = candidates.get(caseIndex)
    if (!Number.isInteger(caseIndex) || !record.run_id || (existing && existing.run_id !== record.run_id)) {
      throw new Error(`Invalid selected preexisting candidate for ${input.profile} case ${caseIndex}`)
    }
    candidates.set(caseIndex, record)
  }
  for (const record of input.current) {
    const caseIndex = Number(record.benchmark?.case_index)
    if (!Number.isInteger(caseIndex) || !record.run_id) continue
    const existing = candidates.get(caseIndex)
    if (existing && input.preexisting.some((candidate) => candidate.run_id === existing.run_id)) continue
    if (existing && existing.run_id !== record.run_id) {
      throw new Error(`Multiple eligible candidates exist for ${input.profile} case ${caseIndex}`)
    }
    candidates.set(caseIndex, record)
  }
  return candidates
}

export function partialAutomationBenchBatchOutcomes<T extends { case_index: number }>(input: {
  waveCount: number
  launchedByWave?: T[][]
}) {
  return Array.from({ length: input.waveCount }, (_, offset) => ({
    launched: [...(input.launchedByWave?.[offset] ?? [])].sort((left, right) => left.case_index - right.case_index),
    eligible: [] as Array<{ case_index: number; profile: "base" | "advanced"; run_id: string }>,
  }))
}

export class AutomationBenchReusableRunConflictError extends Error {
  readonly caseIndex: number
  readonly profile: "base" | "advanced"
  readonly runIDs: string[]

  constructor(input: { caseIndex: number; profile: "base" | "advanced"; runIDs: string[] }) {
    const runIDs = [...new Set(input.runIDs)].sort()
    super(`Multiple reusable ${input.profile} runs exist for case ${input.caseIndex}: ${runIDs.join(", ")}`)
    this.name = "AutomationBenchReusableRunConflictError"
    this.caseIndex = input.caseIndex
    this.profile = input.profile
    this.runIDs = runIDs
  }
}

export function reusableProfileRuns(
  catalog: { leaderboard: Array<Attempt>; candidates: Array<Attempt> },
  profile: "base" | "advanced",
  model: string,
  launchMode: string,
  identity: { commit: string; benchmark_bundle_sha256: string; case_set_manifest_sha256: string },
): Map<number, Attempt> {
  const reusable = new Map<number, Attempt>()
  const matching = (record: Attempt) =>
    record.opencorvus?.profile === profile &&
    record.opencorvus?.model === model &&
    record.opencorvus?.launch_mode === launchMode &&
    record.benchmark?.repetition === 1 &&
    record.opencorvus?.source?.commit === identity.commit &&
    record.opencorvus?.source?.benchmark_bundle_sha256 === identity.benchmark_bundle_sha256 &&
    record.benchmark?.case_set_manifest_sha256 === identity.case_set_manifest_sha256
  for (const record of [...catalog.candidates.filter(matching), ...catalog.leaderboard.filter(matching)]) {
    const caseIndex = Number(record.benchmark?.case_index)
    if (!Number.isInteger(caseIndex) || !record.run_id) continue
    const existing = reusable.get(caseIndex)
    if (existing && existing.run_id !== record.run_id) {
      throw new AutomationBenchReusableRunConflictError({
        caseIndex,
        profile,
        runIDs: [String(existing.run_id), String(record.run_id)],
      })
    }
    reusable.set(caseIndex, record)
  }
  return reusable
}

export function missingCompletedBatchProfileReceipts(input: {
  batches: Array<{
    profiles: string[]
    receipt?: { batch_index?: number }
    audit: { passed?: boolean; status?: string }
  }>
  batchIndexes: number[]
  profiles: string[]
}): Array<{ batch_index: number; profile: "base" | "advanced" }> {
  return input.batchIndexes.flatMap((caseBatchIndex) =>
    input.profiles.flatMap((profile) =>
      input.batches.some(
        (batch) =>
          batch.audit.passed === true &&
          (AUTOMATIONBENCH_SETTLED_BATCH_STATUSES as readonly string[]).includes(String(batch.audit.status)) &&
          batch.receipt?.batch_index === caseBatchIndex &&
          batch.profiles.includes(profile),
      )
        ? []
        : [{ batch_index: caseBatchIndex, profile: profile as BatchProfileSlot["profile"] }],
    ),
  )
}

export type BatchPlanSlot = { case_index: number; profile: string }

export type AutomationBenchBatchPlanIdentity = {
  schema_version: number
  batch_index: number
  model: string
  launch_mode: string
  repetition: number
  trial_concurrency: number
  schedule_mode: string
  profiles: string[]
  case_count: number
}

function strictInteger(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) ? value : Number.NaN
}

type IdentityFields = Omit<AutomationBenchBatchPlanIdentity, "case_count" | "repetition"> &
  Pick<Plan, "cases" | "repetition">

export function automationBenchBatchPlanIdentity(plan: IdentityFields): AutomationBenchBatchPlanIdentity {
  return {
    schema_version: strictInteger(plan?.schema_version),
    batch_index: strictInteger(plan?.batch_index),
    model: typeof plan?.model === "string" ? plan.model : "",
    launch_mode: typeof plan?.launch_mode === "string" ? plan.launch_mode : "",
    repetition: strictInteger(plan?.repetition),
    trial_concurrency: strictInteger(plan?.trial_concurrency),
    schedule_mode: typeof plan?.schedule_mode === "string" ? plan.schedule_mode : "",
    profiles:
      Array.isArray(plan?.profiles) && plan.profiles.every((profile: unknown) => typeof profile === "string")
        ? [...plan.profiles]
        : [],
    case_count: Array.isArray(plan?.cases) ? plan.cases.length : 0,
  }
}

export function automationBenchBatchPlanMatches(plan: IdentityFields, expected: AutomationBenchBatchPlanIdentity) {
  return JSON.stringify(automationBenchBatchPlanIdentity(plan)) === JSON.stringify(expected)
}

export function auditAutomationBenchBatchPlanSchema(plan: { schema_version: unknown; repetition?: unknown }) {
  const schemaVersion = strictInteger(plan?.schema_version)
  const repetition = plan?.repetition === undefined ? null : strictInteger(plan.repetition)
  if (schemaVersion === 1 && repetition === null) {
    return { passed: true, schema_version: 1, repetition: null, legacy: true, reason: null }
  }
  if (schemaVersion === 2 && repetition === 1) {
    return { passed: true, schema_version: 2, repetition: 1, legacy: false, reason: null }
  }
  return {
    passed: false,
    schema_version: Number.isFinite(schemaVersion) ? schemaVersion : null,
    repetition: repetition !== null && Number.isFinite(repetition) ? repetition : null,
    legacy: false,
    reason: "batch_plan_schema",
  }
}

export function automationBenchCaseSetAuthority(input: {
  caseIndex: unknown
  caseCount: number
  sealedSHA256: unknown
  sealedCanonicalSHA256: unknown
  expected: { sha256: string; canonical_sha256: string }
}) {
  const caseIndex = strictInteger(input.caseIndex)
  const violations = [
    ...(Number.isSafeInteger(input.caseCount) && input.caseCount > 0 ? [] : ["case_count_invalid"]),
    ...(caseIndex >= 1 && caseIndex <= input.caseCount ? [] : ["case_index_out_of_manifest"]),
    ...(input.sealedSHA256 === input.expected.sha256 && input.sealedCanonicalSHA256 === input.expected.canonical_sha256
      ? []
      : ["case_set_authority_mismatch"]),
  ]
  return { passed: violations.length === 0, violations }
}

export function auditAutomationBenchTerminalCohortIdentity(input: {
  benchmark: BenchmarkIdentity
  opencorvus: RuntimeIdentity
  selectedCase:
    | Pick<BenchmarkIdentity, "case_index" | "batch_index" | "domain" | "task" | "task_contract_sha256" | "example_id">
    | undefined
  model: string
  manifestSHA256: string
  manifestCanonicalSHA256: string
  datasetIndexSHA256: string
  caseCount: number
  packageTreeSHA256: string
  allowIncompleteOfficialIdentity: boolean
}) {
  const caseSetAuthority = automationBenchCaseSetAuthority({
    caseIndex: input.benchmark.case_index,
    caseCount: input.caseCount,
    sealedSHA256: input.benchmark.case_set_manifest_sha256,
    sealedCanonicalSHA256: input.benchmark.case_set_canonical_sha256,
    expected: { sha256: input.manifestSHA256, canonical_sha256: input.manifestCanonicalSHA256 },
  })
  const selectedCase = input.selectedCase
  const violations = [
    ...(input.opencorvus.model === input.model ? [] : ["cohort_model_mismatch"]),
    ...(input.opencorvus.launch_mode === "mission" ? [] : ["cohort_launch_mode_mismatch"]),
    ...(["base", "advanced"].includes(String(input.opencorvus.profile)) ? [] : ["cohort_profile_mismatch"]),
    ...(input.benchmark.version === "1.0.6" ? [] : ["cohort_benchmark_version_mismatch"]),
    ...(input.benchmark.package_tree_sha256 === input.packageTreeSHA256 ||
    (input.allowIncompleteOfficialIdentity && input.benchmark.package_tree_sha256 === null)
      ? []
      : ["cohort_package_tree_mismatch"]),
    ...(selectedCase &&
    input.benchmark.case_index === selectedCase.case_index &&
    input.benchmark.batch_index === selectedCase.batch_index &&
    input.benchmark.domain === selectedCase.domain &&
    input.benchmark.task === selectedCase.task
      ? []
      : ["cohort_case_identity_mismatch"]),
    ...(selectedCase &&
    ((input.allowIncompleteOfficialIdentity && input.benchmark.task_contract_sha256 == null) ||
      input.benchmark.task_contract_sha256 === selectedCase.task_contract_sha256)
      ? []
      : ["cohort_task_contract_mismatch"]),
    ...(selectedCase &&
    ((input.allowIncompleteOfficialIdentity && input.benchmark.example_id == null) ||
      input.benchmark.example_id === selectedCase.example_id)
      ? []
      : ["cohort_example_identity_mismatch"]),
    ...caseSetAuthority.violations,
    ...(input.benchmark.dataset_index_sha256 === input.datasetIndexSHA256 ? [] : ["cohort_dataset_index_mismatch"]),
  ]
  return { passed: violations.length === 0, violations }
}

export const AUTOMATIONBENCH_BASE_RESTRICTED_SHELL_CASE_COUNT = 50

export const AUTOMATIONBENCH_BASE_RESTRICTED_SHELL_SHA256 =
  "32ed4bd67d0c51d4acc8f86c7fbc1c47b7fc68aa75d5bc0d69728f658e3893b0"

export function automationBenchRestrictedShellSourceFile(input: {
  caseIndex: unknown
  baseCount: number
  extendedCount: number
}) {
  const caseIndex = strictInteger(input.caseIndex)
  if (!Number.isSafeInteger(caseIndex) || caseIndex < 1 || caseIndex > input.extendedCount) return null
  return caseIndex <= input.baseCount ? "restricted-agent-shell-base.sh" : "restricted-agent-shell.sh"
}

export function automationBenchRestrictedShellAuthority(input: {
  caseIndex: unknown
  baseCount: number
  extendedCount: number
  sealedSHA256: unknown
  extendedSHA256: string
}) {
  const sourceFile = automationBenchRestrictedShellSourceFile(input)
  const authority = sourceFile === "restricted-agent-shell-base.sh" ? "base" : sourceFile ? "extended" : null
  const expectedSHA256 =
    authority === "base"
      ? AUTOMATIONBENCH_BASE_RESTRICTED_SHELL_SHA256
      : authority === "extended"
        ? input.extendedSHA256
        : undefined
  const violations = [
    ...(authority ? [] : ["case_index_out_of_manifest"]),
    ...(expectedSHA256 && input.sealedSHA256 === expectedSHA256 ? [] : ["restricted_shell_authority_mismatch"]),
  ]
  return { passed: violations.length === 0, authority, expected_sha256: expectedSHA256 ?? null, violations }
}

// The verified run manifest binds sandbox-isolation-audit.json, including
// wrapper_sha256. Installed bytes are observations, never the expectation.
export function auditInstalledRestrictedShell(input: {
  caseIndex: unknown
  extendedCount: number
  manifestWrapperSHA256: unknown
  installed: { base: string; extended: string }
}) {
  const frozen = input.manifestWrapperSHA256
  const range = {
    caseIndex: input.caseIndex,
    baseCount: AUTOMATIONBENCH_BASE_RESTRICTED_SHELL_CASE_COUNT,
    extendedCount: input.extendedCount,
  }
  const base = automationBenchRestrictedShellSourceFile(range) === "restricted-agent-shell-base.sh"
  const observed = base ? input.installed.base : input.installed.extended
  const audit = automationBenchRestrictedShellAuthority({
    ...range,
    sealedSHA256: observed,
    extendedSHA256: typeof frozen === "string" ? frozen : "",
  })
  if (typeof frozen !== "string" || !/^[0-9a-f]{64}$/.test(frozen) || frozen !== observed)
    return { ...audit, passed: false, violations: ["restricted_shell_executable_integrity_mismatch"] }
  return audit
}

export function activeAutomationBenchBatchRunIDs(
  active: Array<{ batch_run_id?: string }>,
  anchoredPlans: Array<{ batch_run_id?: string } | undefined>,
) {
  return new Set(
    [...active.map((item) => item.batch_run_id), ...anchoredPlans.map((item) => item?.batch_run_id)].filter(
      (batchRunID): batchRunID is string => typeof batchRunID === "string" && batchRunID.length > 0,
    ),
  )
}

export type PlannedAutomationBenchSlotState =
  | { kind: "running" }
  | { kind: "invalidated"; status: string; reason: string }
  | { kind: "queued" }

/** Project one planned slot from the authorities that already own its state. */
export function plannedAutomationBenchSlotState(input: {
  active: boolean
  invalidation?: { status: string; reason: string }
}): PlannedAutomationBenchSlotState {
  if (input.active) return { kind: "running" }
  if (input.invalidation) return { kind: "invalidated", ...input.invalidation }
  return { kind: "queued" }
}

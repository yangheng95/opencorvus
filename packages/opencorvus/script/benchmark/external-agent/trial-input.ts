import { currentLeaseOwner, observeLeaseOwner } from "./lease-owner"
import fs from "node:fs/promises"
import path from "node:path"
import crypto from "node:crypto"
import { BENCHMARK_RUNNER_CLEANUP_TIMEOUT_MS } from "./contract"

export const SCRIPT_DIRECTORY = import.meta.dir
export const AUTOMATIONBENCH_VERSION = "1.0.6"
export const AUTOMATIONBENCH_SOURCE_REVISION = "4a8e1061254004d9dac807054eed33fad7d1ff14"
export const AUTOMATIONBENCH_PACKAGE_TREE_SHA256 = "cc7a63f9444814c7029e325dacbdf1c2e870430d08aaf8d4ecf5c0e44fe829d4"
const DEFAULT_INACTIVITY_MS = 120_000
export const CLEANUP_TIMEOUT_MS = BENCHMARK_RUNNER_CLEANUP_TIMEOUT_MS

export type Profile = "base" | "advanced"

export type Arguments = {
  profile: Profile
  domain: string
  task: string
  model: string
  python: string
  sourceData: string
  output: string
  inactivityMs: number
  caseSet: string
  repetition: number
  batchPlan: string
  batchRunID: string
  batchIndex: number
  waveIndex: number
  priorWaveCompletion?: string
  batchAuthorization: string
  restrictedShell: string
}

export type FrozenCase = {
  domain: string
  task: string
  example_id: string | number
  task_contract_sha256: string
  case_index: number
  batch_index: number
}

export function parseArguments(argv: string[]): Arguments {
  const values = new Map<string, string>()
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]
    const value = argv[index + 1]
    if (!key?.startsWith("--") || value === undefined)
      throw new Error(`Expected --name value arguments, got ${argv.join(" ")}`)
    values.set(key.slice(2), value)
  }
  const profile = values.get("profile")
  if (profile !== "base" && profile !== "advanced") throw new Error("--profile must be base or advanced")
  const python = values.get("python") ?? process.env.AUTOMATION_BENCH_PYTHON
  if (!python)
    throw new Error("--python or AUTOMATION_BENCH_PYTHON must name a Python 3.13 AutomationBench environment")
  const sourceData = values.get("source-data") ?? process.env.OPENCORVUS_BENCH_SOURCE_DATA
  if (!sourceData)
    throw new Error("--source-data or OPENCORVUS_BENCH_SOURCE_DATA must name the existing OpenCorvus data directory")
  const output = values.get("output")
  if (!output) throw new Error("--output is required")
  const model = values.get("model")
  if (!model) throw new Error("--model is required")
  const caseSet = values.get("case-set")
  if (!caseSet) throw new Error("--case-set must name the explicitly selected frozen manifest")
  const inactivityMs = Number(values.get("inactivity-ms") ?? DEFAULT_INACTIVITY_MS)
  if (!Number.isFinite(inactivityMs) || inactivityMs <= 0)
    throw new Error("--inactivity-ms must be a positive finite number")
  const repetition = Number(values.get("repetition") ?? 1)
  if (!Number.isInteger(repetition) || repetition < 1) throw new Error("--repetition must be a positive integer")
  const batchPlan = values.get("batch-plan")
  const batchRunID = values.get("batch-run-id")
  const batchAuthorization = values.get("batch-authorization")
  const restrictedShell = values.get("restricted-shell")
  const batchIndex = Number(values.get("batch-index"))
  const waveIndex = Number(values.get("wave-index"))
  if (
    !batchPlan ||
    !batchRunID ||
    !batchAuthorization ||
    !restrictedShell ||
    !Number.isInteger(batchIndex) ||
    batchIndex < 1 ||
    ![1, 2].includes(waveIndex)
  ) {
    throw new Error(
      "Batch plan/run/authorization, restricted shell, a positive --batch-index, and --wave-index 1|2 are required",
    )
  }
  return {
    profile,
    domain: values.get("domain") ?? "sales",
    task: values.get("task") ?? "sales.multi_hop_lookup",
    model,
    python: path.resolve(python),
    sourceData: path.resolve(sourceData),
    output: path.resolve(output),
    inactivityMs: Math.floor(inactivityMs),
    caseSet: path.resolve(caseSet),
    repetition,
    batchPlan: path.resolve(batchPlan),
    batchRunID,
    batchIndex,
    waveIndex,
    priorWaveCompletion: values.get("prior-wave-completion")
      ? path.resolve(values.get("prior-wave-completion")!)
      : undefined,
    batchAuthorization: path.resolve(batchAuthorization),
    restrictedShell: path.resolve(restrictedShell),
  }
}

export async function loadBatchAuthority(input: Arguments, frozenCase: FrozenCase) {
  const bytes = await fs.readFile(input.batchPlan)
  const planSHA256 = crypto.createHash("sha256").update(bytes).digest("hex")
  const authorization = JSON.parse(await fs.readFile(input.batchAuthorization, "utf8")) as {
    batch_run_id: string
    batch_index: number
    output_root: string
    batch_plan: string
    batch_plan_sha256: string
    coordinator: ReturnType<typeof currentLeaseOwner>
  }
  const plan = JSON.parse(bytes.toString("utf8")) as {
    launch_mode: string
    batch_run_id: string
    batch_index: number
    model: string
    execution_identity: { commit: string; benchmark_bundle_sha256: string; case_set_manifest_sha256: string }
    profiles: string[]
    trial_concurrency: number
    schedule_mode?: string
    cases: FrozenCase[]
    waves: Array<Array<{ case_index: number; profile: Profile }>>
  }
  const authorizedCase = plan.cases?.some(
    (item) =>
      item.case_index === frozenCase.case_index && item.domain === frozenCase.domain && item.task === frozenCase.task,
  )
  const authorizedWave = plan.waves?.[input.waveIndex - 1]
  const authorizedSlot = authorizedWave?.some(
    (item) => item.case_index === frozenCase.case_index && item.profile === input.profile,
  )
  if (
    authorization.batch_run_id !== input.batchRunID ||
    authorization.batch_index !== input.batchIndex ||
    path.resolve(authorization.output_root) !== input.output ||
    path.resolve(authorization.batch_plan) !== input.batchPlan ||
    authorization.batch_plan_sha256 !== planSHA256 ||
    observeLeaseOwner(authorization.coordinator) !== "exact_live" ||
    plan.batch_run_id !== input.batchRunID ||
    plan.batch_index !== input.batchIndex ||
    frozenCase.batch_index !== input.batchIndex ||
    plan.model !== input.model ||
    plan.launch_mode !== "mission" ||
    plan.trial_concurrency !== 5 ||
    plan.cases?.length !== 5 ||
    plan.profiles?.length !== 1 ||
    plan.waves?.length !== plan.profiles.length ||
    plan.waves.some((wave) => wave.length !== 5) ||
    authorizedWave?.length !== 5 ||
    !plan.profiles?.includes(input.profile) ||
    !authorizedCase ||
    !authorizedSlot
  ) {
    throw new Error("Trial is not authorized by the exact frozen batch plan")
  }
  if (input.waveIndex === 2 && plan.schedule_mode !== "rolling_case_slots_v1") {
    if (!input.priorWaveCompletion)
      throw new Error("Second-wave trial requires the sealed first-wave completion receipt")
    const completion = JSON.parse(await fs.readFile(input.priorWaveCompletion, "utf8")) as {
      batch_run_id: string
      batch_index: number
      status: string
      eligible_slots: Array<{ case_index: number; profile: Profile }>
    }
    const expected = JSON.stringify(plan.waves[0]!.map((item) => `${item.case_index}:${item.profile}`).sort())
    if (
      completion.batch_run_id !== input.batchRunID ||
      completion.batch_index !== input.batchIndex ||
      completion.status !== "wave_1_complete" ||
      JSON.stringify(completion.eligible_slots.map((item) => `${item.case_index}:${item.profile}`).sort()) !== expected
    ) {
      throw new Error("Second-wave prior completion receipt is invalid")
    }
  }
  return { sha256: planSHA256, executionIdentity: plan.execution_identity }
}

export async function loadFrozenCase(input: Arguments) {
  const raw = await fs.readFile(input.caseSet)
  const manifest = JSON.parse(raw.toString("utf8")) as {
    distribution_version: string
    source_revision: string
    package_tree_sha256: string
    selection: { count: number; dataset_index_sha256: string }
    cases: FrozenCase[]
  }
  if (
    manifest.distribution_version !== AUTOMATIONBENCH_VERSION ||
    manifest.source_revision !== AUTOMATIONBENCH_SOURCE_REVISION ||
    manifest.package_tree_sha256 !== AUTOMATIONBENCH_PACKAGE_TREE_SHA256 ||
    !Number.isInteger(manifest.selection?.count) ||
    manifest.selection.count < 5 ||
    manifest.selection.count % 5 !== 0 ||
    manifest.cases?.length !== manifest.selection.count ||
    manifest.cases.some(
      (item, index) => item.case_index !== index + 1 || item.batch_index !== Math.floor(index / 5) + 1,
    )
  ) {
    throw new Error("Frozen AutomationBench case-set identity does not match the ordered five-case-batch contract")
  }
  const matches = manifest.cases.filter((item) => item.domain === input.domain && item.task === input.task)
  if (matches.length !== 1)
    throw new Error(`Case ${input.domain}:${input.task} is not uniquely frozen in the round-one set`)
  return {
    case: matches[0]!,
    manifest_sha256: crypto.createHash("sha256").update(raw).digest("hex"),
    manifest_canonical_sha256: crypto.createHash("sha256").update(JSON.stringify(manifest)).digest("hex"),
    dataset_index_sha256: manifest.selection.dataset_index_sha256,
    case_count: manifest.selection.count,
  }
}

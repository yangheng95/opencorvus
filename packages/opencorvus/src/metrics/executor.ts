import { VisualReviewArtifactPayloadSchema } from "@/visual-qa/persist"
import { artifactCatalogAuthority } from "@/artifact-catalog"
import { createHash } from "node:crypto"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { ArtifactReadLocatorListSchema, readExactArtifactsSettled, type ExactArtifactRead } from "@opencorvus-ai/plugin/artifact-catalog"
import type { TaskArtifactRef } from "@opencorvus-ai/plugin/task-artifact"
import {
  AggregatorMetricEvaluatorConfigSchema,
  PrebuiltMetricEvaluatorConfigSchema,
  QueryMetricEvaluatorConfigSchema,
  ShellMetricEvaluatorConfigSchema,
} from "@opencorvus-ai/plugin"
import { isCanonicalProjectRelativePath } from "@opencorvus-ai/plugin/project-path"
import { runTaskCommandWithInactivity } from "@/shell/command-inactivity"
import { Log } from "@/util/log"
import {
  type VisualFeedbackVerificationIssue,
  validateVisualFeedbackVerification,
  type VisualFeedbackVerificationEvidenceReader,
} from "@/acceptance/visual-feedback-verification"
import { requireEngineArtifactByLocator } from "@/engine/engine-artifact-version-facts"
import { readBrowserPreviewEvidenceByRow } from "@/browser-preview/persist"
import { Session } from "@/session"
import { clip01, readResultsForIteration, readSpecsForTask, writeMetricResult } from "./store"
import { canonicalMetricJSON } from "./canonical-json"
import {
  MetricExecutionEvidence,
  type MetricDirection,
  type MetricResult,
  type MetricSpec,
  type MetricSubjectIdentity,
} from "./types"
import {
  type MetricExecutorContext,
  type ExecuteMetricsInput,
  type ExecuteMetricsOutcome,
  type SelectedEvidenceIdentity,
  type EvaluationAttempt,
  orderMetricSpecsForEvaluation,
  runJudge,
  measured,
  unavailableAttempt,
  errorMessage,
} from "./evaluation-core"
export {
  type MetricSubjectWorkspace,
  type MetricSubject,
  type MetricExecutorContext,
  type ExecuteMetricsInput,
  type ExecuteMetricsOutcome,
  validateMetricSpecGraph,
  orderMetricSpecsForEvaluation,
  type JudgeRequest,
  type JudgeRunner,
  MetricJudgeInactivityError,
  MetricJudgeInputError,
  MetricJudgeParseError,
} from "./evaluation-core"

const log = Log.create({ service: "metric-executor" })

export async function executeMetrics(
  input: ExecuteMetricsInput,
  context: MetricExecutorContext,
): Promise<ExecuteMetricsOutcome> {
  context.signal?.throwIfAborted()
  const locators = ArtifactReadLocatorListSchema.parse(input.selected_evidence_locators)
  const selectedBatch = await readExactArtifactsSettled(context.evidenceReader, locators)
  const selectedEvidence = selectedBatch.reads.map(selectedEvidenceIdentity)
  const selectionFailure =
    selectedBatch.diagnostics.length === 0
      ? undefined
      : `Selected evidence could not be read completely: ${selectedBatch.diagnostics
          .map((diagnostic) => `${diagnostic.index}:${errorMessage(diagnostic.error)}`)
          .join("; ")}`
  const results: MetricResult[] = []
  const unavailable: ExecuteMetricsOutcome["unavailable"] = []
  const currentResults = new Map<string, MetricResult>()

  for (const spec of orderMetricSpecsForEvaluation(readSpecsForTask(input.task_id))) {
    context.signal?.throwIfAborted()
    let attempt: EvaluationAttempt
    if (selectionFailure) {
      attempt = unavailableAttempt("selected_evidence_unavailable", selectionFailure, {
        diagnostics: selectedBatch.diagnostics.map((diagnostic) => ({
          index: diagnostic.index,
          locator: diagnostic.locator,
          message: errorMessage(diagnostic.error),
        })),
      })
    } else {
      try {
        attempt = await evaluateSpec(spec, input, context, selectedBatch.reads, currentResults)
      } catch (cause) {
        context.signal?.throwIfAborted()
        const message = errorMessage(cause)
        log.warn("metric evaluator failed", { spec_id: spec.id, name: spec.name, error: message })
        attempt = unavailableAttempt("execution_failed", message, { error: message })
      }
    }
    context.signal?.throwIfAborted()
    const evidenceRef = await publishAttempt({
      taskArtifacts: context.taskArtifacts,
      spec,
      input,
      subject: context.subject.identity,
      selectedEvidence,
      attempt,
    })
    context.signal?.throwIfAborted()
    const identity = {
      metric_spec_id: spec.id,
      task_id: input.task_id,
      iteration: input.iteration,
      delivery_slice_revision_id: input.delivery_slice_revision_id ?? null,
      evidence_ref: evidenceRef,
    }
    const result =
      attempt.status === "measured"
        ? writeMetricResult({
            ...identity,
            raw_value: attempt.raw_value,
            normalized_value: normalize(attempt.raw_value, spec),
            met_target: meetsThreshold(attempt.raw_value, spec.target, spec.direction),
            met_floor: meetsThreshold(attempt.raw_value, spec.floor, spec.direction),
            evidence_fresh: true,
          })
        : writeMetricResult({
            ...identity,
            raw_value: null,
            normalized_value: null,
            met_target: null,
            met_floor: null,
            evidence_fresh: false,
          })
    if (attempt.status === "unavailable") {
      unavailable.push({ spec_id: spec.id, reason_code: attempt.reason_code, evidence_ref: evidenceRef })
    }
    currentResults.set(spec.id, result)
    results.push(result)
  }
  return { results, unavailable }
}

function selectedEvidenceIdentity(read: ExactArtifactRead): SelectedEvidenceIdentity {
  return {
    locator: read.locator,
    media_type: read.media_type,
    bytes: read.bytes.byteLength,
    sha256: read.sha256,
  }
}

async function publishAttempt(input: {
  taskArtifacts: MetricExecutorContext["taskArtifacts"]
  spec: MetricSpec
  input: ExecuteMetricsInput
  subject: MetricSubjectIdentity
  selectedEvidence: SelectedEvidenceIdentity[]
  attempt: EvaluationAttempt
}): Promise<TaskArtifactRef> {
  const { resources = [], ...semanticAttempt } = input.attempt
  const evidence = MetricExecutionEvidence.parse({
    schema_version: 2,
    metric_spec_id: input.spec.id,
    task_id: input.input.task_id,
    iteration: input.input.iteration,
    evaluator_kind: input.spec.evaluator_kind,
    subject: input.subject,
    selected_evidence: input.selectedEvidence,
    ...semanticAttempt,
  })
  const stage = await input.taskArtifacts.stage({ trees: ["metric-evidence"] })
  const directory = createHash("sha256").update(input.spec.id).digest("hex")
  const filename = `${directory}/attempt.json`
  await mkdir(path.join(stage.treeDirectories["metric-evidence"]!, directory))
  await writeFile(path.join(stage.treeDirectories["metric-evidence"]!, filename), canonicalMetricJSON(evidence), {
    flag: "wx",
  })
  for (const resource of resources) {
    await writeFile(path.join(stage.treeDirectories["metric-evidence"]!, directory, resource.name), resource.bytes, {
      flag: "wx",
    })
  }
  const publication = await input.taskArtifacts.publish(stage, {
    snapshot_kind: "catalog",
    files: [
      { tree: "metric-evidence", path: filename, media_type: "application/json" },
      ...resources
        .map((resource) => ({
          tree: "metric-evidence" as const,
          path: `${directory}/${resource.name}`,
          media_type: resource.media_type,
        }))
        .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0)),
    ],
  })
  const attemptRef = publication.artifacts.find((artifact) => artifact.path === filename)
  if (!attemptRef) throw new Error(`Metric evidence publication omitted ${filename}`)
  return attemptRef
}

async function evaluateSpec(
  spec: MetricSpec,
  input: ExecuteMetricsInput,
  context: MetricExecutorContext,
  selectedEvidence: readonly ExactArtifactRead[],
  currentResults: ReadonlyMap<string, MetricResult>,
): Promise<EvaluationAttempt> {
  switch (spec.evaluator_kind) {
    case "shell":
      return runShell(spec, context, input.task_id)
    case "judge":
      return runJudge(spec, context, selectedEvidence)
    case "prebuilt":
      return runPrebuilt(spec, input)
    case "query":
      return runQuery(spec, input, currentResults)
    case "aggregator":
      return runAggregator(spec, input, currentResults)
  }
}

export function normalize(rawValue: number, spec: MetricSpec): number {
  if (!Number.isFinite(rawValue)) throw new Error(`Metric ${spec.id} produced a non-finite value`)
  const { target, floor, direction } = spec
  if (direction === "higher_better") {
    if (target <= floor) return rawValue >= target ? 1 : 0
    if (rawValue >= target) return 1
    if (rawValue <= floor) return 0
    const delta = target - floor
    if (!Number.isFinite(delta)) {
      return clip01((rawValue * 0.5 - floor * 0.5) / (target * 0.5 - floor * 0.5))
    }
    return clip01((rawValue - floor) / delta)
  }
  if (floor <= target) return rawValue <= target ? 1 : 0
  if (rawValue <= target) return 1
  if (rawValue >= floor) return 0
  const delta = floor - target
  if (!Number.isFinite(delta)) {
    return clip01((floor * 0.5 - rawValue * 0.5) / (floor * 0.5 - target * 0.5))
  }
  return clip01((floor - rawValue) / delta)
}

function meetsThreshold(rawValue: number, threshold: number, direction: MetricDirection): boolean {
  return direction === "higher_better" ? rawValue >= threshold : rawValue <= threshold
}

async function runShell(spec: MetricSpec, context: MetricExecutorContext, taskID: string): Promise<EvaluationAttempt> {
  const parsed = ShellMetricEvaluatorConfigSchema.safeParse(spec.evaluator_config)
  if (!parsed.success) return unavailableAttempt("configuration_invalid", z.prettifyError(parsed.error), {})
  const config = parsed.data
  const frozen = { scorer_revision: config.scorer_revision, workspace_digest: config.workspace_digest }
  // A shell scorer observes the subject's workspace and nothing else: no
  // evaluator directory stands in when the subject has none.
  if (config.cwd !== undefined && !isCanonicalProjectRelativePath(config.cwd)) {
    return unavailableAttempt(
      "configuration_invalid",
      `Shell scorer cwd must be a canonical path inside the measured subject workspace, or omitted for its root; received ${JSON.stringify(config.cwd)}`,
      { ...frozen, cwd: config.cwd },
    )
  }
  const workspace = await context.subject.workspace()
  context.signal?.throwIfAborted()
  if (workspace.status === "unavailable") return unavailableAttempt("input_unavailable", workspace.message, frozen)
  const cwd = config.cwd ? path.join(workspace.directory, ...config.cwd.split("/")) : workspace.directory
  const result = await runTaskCommandWithInactivity(
    { taskID, cwd },
    {
      signal: context.signal,
      executable: config.executable,
      args: config.args,
      env: process.env,
      inactivityTimeoutMs: config.inactivity_timeout_ms,
    },
  )
  const execution = {
    scorer_revision: config.scorer_revision,
    workspace_digest: config.workspace_digest,
    executable: config.executable,
    args: config.args,
    cwd,
    inactivity_timeout_ms: config.inactivity_timeout_ms,
    exit_code: result.exitCode ?? null,
    stdout: outputResourceIdentity("stdout.bin", result.stdoutBytes),
    stderr: outputResourceIdentity("stderr.bin", result.stderrBytes),
    failure: result.failure ?? null,
  }
  if (result.failure?.kind === "inactivity") {
    return unavailableAttempt(
      "inactivity_timeout",
      `Shell scorer produced no stdout/stderr activity for ${config.inactivity_timeout_ms}ms`,
      execution,
      shellOutputResources(result),
    )
  }
  if (result.failure || result.exitCode === undefined) {
    return unavailableAttempt(
      "execution_failed",
      result.failure?.message ?? "Shell scorer returned no exit code",
      execution,
      shellOutputResources(result),
    )
  }
  if (config.parse !== "exit_code" && result.exitCode !== 0) {
    return unavailableAttempt(
      "execution_failed",
      `Shell scorer exited with code ${result.exitCode}`,
      execution,
      shellOutputResources(result),
    )
  }
  if (config.parse === "exit_code") {
    const expected = config.expected_exit_code ?? 0
    return measured(result.exitCode === expected ? 1 : 0, execution, shellOutputResources(result))
  }
  if (config.parse === "stdout_number") {
    const token = result.stdout.trim()
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(token))
      return unavailableAttempt(
        "parse_failed",
        "Shell scorer stdout must contain one decimal or scientific-notation number",
        execution,
        shellOutputResources(result),
      )
    const value = Number(token)
    return Number.isFinite(value)
      ? measured(value, execution, shellOutputResources(result))
      : unavailableAttempt(
          "parse_failed",
          "Shell scorer stdout value is not finite",
          execution,
          shellOutputResources(result),
        )
  }
  let expression: RegExp
  try {
    expression = new RegExp(config.pattern!)
  } catch (cause) {
    return unavailableAttempt("configuration_invalid", errorMessage(cause), execution, shellOutputResources(result))
  }
  const match = result.stdout.match(expression)
  if (!match?.[1]) {
    return unavailableAttempt(
      "parse_failed",
      "Shell scorer stdout does not contain capture group 1",
      execution,
      shellOutputResources(result),
    )
  }
  const value = Number(match[1])
  return Number.isFinite(value)
    ? measured(value, execution, shellOutputResources(result))
    : unavailableAttempt(
        "parse_failed",
        "Shell scorer captured value is not finite",
        execution,
        shellOutputResources(result),
      )
}

async function runPrebuilt(spec: MetricSpec, input: ExecuteMetricsInput): Promise<EvaluationAttempt> {
  const config = PrebuiltMetricEvaluatorConfigSchema.safeParse(spec.evaluator_config)
  if (!config.success) return unavailableAttempt("configuration_invalid", z.prettifyError(config.error), {})
  const locators = input.visual_review_artifact_locators
  if (!locators?.length) {
    return unavailableAttempt("input_unavailable", "Visual review Artifact locator is required", {
      scorer_revision: config.data.scorer_revision,
    })
  }
  const issues: VisualFeedbackVerificationIssue[] = []
  const summaries: string[] = []
  const projectRoot = artifactCatalogAuthority(input.task_id).projectDirectory
  for (const locator of locators) {
    try {
      const row = requireEngineArtifactByLocator({ taskID: input.task_id, locator })
      if (row.kind !== "visual_review") return unavailableAttempt("input_unavailable",
        `Expected visual_review, received ${row.kind}`, { scorer_revision: config.data.scorer_revision, locators, issue_codes: ["identity_mismatch"] })
      const validation = await validateVisualFeedbackVerification({
        artifact: { id: row.id, taskID: row.task_id, payload: VisualReviewArtifactPayloadSchema.parse(row.payload), timeCreated: row.time_created },
        expectedTaskID: input.task_id,
        projectRoot,
        reader: visualFeedbackVerificationEvidenceReader,
      })
      summaries.push(...validation.summaries)
      issues.push(...validation.issues)
    } catch (cause) {
      return unavailableAttempt("input_unavailable", cause instanceof Error ? cause.message : String(cause),
        { scorer_revision: config.data.scorer_revision, locators, issue_codes: ["evidence_unreadable"] })
    }
  }
  // The metric stays 0/1 — changing what scores what is a separate decision —
  // but the evidence now carries which gate family rejected, so a reader can
  // tell an unreadable capture apart from a genuinely blank render.
  return measured(issues.length > 0 ? 0 : 1, {
    scorer_revision: config.data.scorer_revision,
    locators,
    summaries,
    issues,
    issue_codes: [...new Set(issues.map((entry) => entry.code))].sort(),
  })
}

async function runQuery(
  spec: MetricSpec,
  input: ExecuteMetricsInput,
  currentResults: ReadonlyMap<string, MetricResult>,
): Promise<EvaluationAttempt> {
  const config = QueryMetricEvaluatorConfigSchema.safeParse(spec.evaluator_config)
  if (!config.success) return unavailableAttempt("configuration_invalid", z.prettifyError(config.error), {})
  if (config.data.query === "constant_value") {
    return measured(config.data.value, {
      scorer_revision: config.data.scorer_revision,
      query: config.data.query,
      value: config.data.value,
    })
  }

  const iteration = input.iteration + config.data.iteration_offset
  if (iteration < 0) {
    return unavailableAttempt("input_unavailable", "Query metric result iteration is negative", {
      scorer_revision: config.data.scorer_revision,
      query: config.data.query,
      iteration,
    })
  }
  const row =
    config.data.iteration_offset === 0
      ? currentResults.get(config.data.metric_spec_id)
      : latestMetricResult(input.task_id, iteration, config.data.metric_spec_id)
  if (!row?.evidence_fresh) {
    return unavailableAttempt("input_unavailable", "Query metric result input is unavailable", {
      scorer_revision: config.data.scorer_revision,
      query: config.data.query,
      metric_spec_id: config.data.metric_spec_id,
      iteration,
      input_evidence: row?.evidence_ref ?? null,
    })
  }
  const raw = row[config.data.result_column]
  return Number.isFinite(raw)
    ? measured(raw, {
        scorer_revision: config.data.scorer_revision,
        query: config.data.query,
        metric_spec_id: config.data.metric_spec_id,
        iteration,
        result_column: config.data.result_column,
        input_evidence: row.evidence_ref,
      })
    : unavailableAttempt("parse_failed", `Query metric result column ${config.data.result_column} is not numeric`, {
        scorer_revision: config.data.scorer_revision,
        query: config.data.query,
        metric_spec_id: config.data.metric_spec_id,
        iteration,
      })
}

function latestMetricResult(taskID: string, iteration: number, metricSpecID: string): MetricResult | undefined {
  let latest: MetricResult | undefined
  for (const row of readResultsForIteration(taskID, iteration)) {
    if (row.metric_spec_id !== metricSpecID) continue
    if (
      !latest ||
      row.computed_at > latest.computed_at ||
      (row.computed_at === latest.computed_at && row.id > latest.id)
    ) {
      latest = row
    }
  }
  return latest
}

async function runAggregator(
  spec: MetricSpec,
  input: ExecuteMetricsInput,
  currentResults: ReadonlyMap<string, MetricResult>,
): Promise<EvaluationAttempt> {
  const config = AggregatorMetricEvaluatorConfigSchema.safeParse(spec.evaluator_config)
  if (!config.success) return unavailableAttempt("configuration_invalid", z.prettifyError(config.error), {})
  const iteration = input.iteration + config.data.iteration_offset
  if (iteration < 0)
    return unavailableAttempt("input_unavailable", "Aggregator iteration is negative", {
      scorer_revision: config.data.scorer_revision,
      iteration,
    })
  const wanted = new Set(config.data.of)
  const rows =
    config.data.iteration_offset === 0
      ? [...currentResults.values()].filter((row) => wanted.has(row.metric_spec_id))
      : readResultsForIteration(input.task_id, iteration).filter((row) => wanted.has(row.metric_spec_id))
  const latest = new Map<string, MetricResult>()
  for (const row of rows) {
    const current = latest.get(row.metric_spec_id)
    if (
      !current ||
      row.computed_at > current.computed_at ||
      (row.computed_at === current.computed_at && row.id > current.id)
    ) {
      latest.set(row.metric_spec_id, row)
    }
  }
  const unavailableInputs = config.data.of.filter((id) => latest.get(id)?.evidence_fresh !== true)
  if (unavailableInputs.length > 0) {
    return unavailableAttempt("input_unavailable", "Aggregator inputs are unavailable", {
      scorer_revision: config.data.scorer_revision,
      iteration,
      unavailable_metric_spec_ids: unavailableInputs,
      input_evidence: rows.map((row) => row.evidence_ref),
    })
  }
  const values = config.data.of.map(
    (id) => (latest.get(id) as Extract<MetricResult, { evidence_fresh: true }>).normalized_value,
  )
  const raw =
    config.data.op === "mean"
      ? values.reduce((sum, value) => sum + value, 0) / values.length
      : config.data.op === "min"
        ? Math.min(...values)
        : config.data.op === "max"
          ? Math.max(...values)
          : values.reduce((sum, value) => sum + value, 0)
  return measured(raw, {
    scorer_revision: config.data.scorer_revision,
    iteration,
    operation: config.data.op,
    input_evidence: config.data.of.map((id) => latest.get(id)!.evidence_ref),
  })
}

function outputResourceIdentity(name: string, bytes: Uint8Array) {
  return { name, bytes: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex") }
}

function shellOutputResources(result: { stdoutBytes: Uint8Array; stderrBytes: Uint8Array }) {
  return [
    { name: "stderr.bin", media_type: "application/octet-stream", bytes: result.stderrBytes },
    { name: "stdout.bin", media_type: "application/octet-stream", bytes: result.stdoutBytes },
  ]
}

// The evidence verdict declares what it reads; this is where those reads are
// bound to the real Session, Engine Artifact catalog, and evidence directory.
const visualFeedbackVerificationEvidenceReader: VisualFeedbackVerificationEvidenceReader<
  ReturnType<typeof requireEngineArtifactByLocator>
> = {
  engineArtifactByLocator: (readInput) => requireEngineArtifactByLocator(readInput),
  sessionMessages: (sessionID) => Session.messages({ sessionID }),
  browserPreviewEvidence: (readInput) => readBrowserPreviewEvidenceByRow(readInput),
}

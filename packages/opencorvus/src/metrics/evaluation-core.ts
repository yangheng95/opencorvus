import z from "zod"
import type { ArtifactReadLocator, EngineArtifactHost, ExactArtifactRead } from "@opencorvus-ai/plugin/artifact-catalog"
import type { TaskArtifactHost, TaskArtifactRef } from "@opencorvus-ai/plugin/task-artifact"
import {
  AggregatorMetricEvaluatorConfigSchema,
  JudgeMetricEvaluatorConfigSchema,
  QueryMetricEvaluatorConfigSchema,
} from "@opencorvus-ai/plugin"
import type { MetricResult, MetricSpec, MetricSubjectIdentity, MetricUnavailableReasonCode } from "./types"

/** An immutable copy of the measured workspace, or why none exists. */
export type MetricSubjectWorkspace =
  | Readonly<{ status: "available"; directory: string }>
  | Readonly<{ status: "unavailable"; message: string }>

/** What every attempt measures. Shell scorers run inside its workspace. */
export interface MetricSubject {
  identity: MetricSubjectIdentity
  workspace(): Promise<MetricSubjectWorkspace>
}

export interface MetricExecutorContext {
  signal?: AbortSignal
  /** Exact Artifact reader for the evaluator Task. */
  evidenceReader: Pick<EngineArtifactHost, "read">
  /** Immutable evidence publisher owned by the evaluator Task. */
  taskArtifacts: Pick<TaskArtifactHost, "stage" | "publish">
  /** Streaming LLM (Large Language Model) judge implementation. */
  judge?: JudgeRunner
  subject: MetricSubject
}

export interface ExecuteMetricsInput {
  task_id: string
  iteration: number
  delivery_slice_revision_id?: string | null
  selected_evidence_locators: ArtifactReadLocator[]
  visual_review_artifact_locators?: Array<Extract<ArtifactReadLocator, { source: "engine_artifact" }>>
}

export interface ExecuteMetricsOutcome {
  results: MetricResult[]
  unavailable: Array<{ spec_id: string; reason_code: MetricUnavailableReasonCode; evidence_ref: TaskArtifactRef }>
}

export type SelectedEvidenceIdentity = {
  locator: ArtifactReadLocator
  media_type: string
  bytes: number
  sha256: string
}

export type EvaluationAttempt =
  | {
      status: "measured"
      raw_value: number
      execution: unknown
      resources?: Array<{ name: string; media_type: string; bytes: Uint8Array }>
    }
  | {
      status: "unavailable"
      reason_code: MetricUnavailableReasonCode
      message: string
      execution: unknown
      resources?: Array<{ name: string; media_type: string; bytes: Uint8Array }>
    }

function currentIterationDependencies(spec: MetricSpec): string[] {
  if (spec.evaluator_kind === "query") {
    const config = QueryMetricEvaluatorConfigSchema.safeParse(spec.evaluator_config)
    if (config.success && config.data.query === "metric_result_value" && config.data.iteration_offset === 0) {
      return [config.data.metric_spec_id]
    }
  }
  if (spec.evaluator_kind === "aggregator") {
    const config = AggregatorMetricEvaluatorConfigSchema.safeParse(spec.evaluator_config)
    if (config.success && config.data.iteration_offset === 0) return config.data.of
  }
  return []
}

/**
 * Strict freeze-time validation for a baseline scorer graph: rejects unknown
 * current-iteration scorer references and dependency cycles before insertion.
 */
export function validateMetricSpecGraph(specs: readonly MetricSpec[]): MetricSpec[] {
  const byID = new Map(specs.map((spec) => [spec.id, spec]))
  const dependencies = new Map(specs.map((spec) => [spec.id, currentIterationDependencies(spec)]))
  for (const [id, refs] of dependencies)
    for (const ref of refs) if (!byID.has(ref)) throw new Error(`Metric ${id} references unknown scorer ${ref}`)
  const remaining = new Set(byID.keys())
  const completed = new Set<string>()
  const ordered: MetricSpec[] = []

  while (remaining.size > 0) {
    const ready = [...remaining]
      .filter((id) => dependencies.get(id)!.every((dependencyID) => completed.has(dependencyID)))
      .sort()
    if (!ready.length) throw new Error(`Cyclic metric dependencies: ${[...remaining].sort().join(", ")}`)
    for (const id of ready) {
      ordered.push(byID.get(id)!)
      remaining.delete(id)
      completed.add(id)
    }
  }

  return ordered
}

/**
 * Evaluation-time ordering: honors every acyclic dependency and breaks any
 * pre-existing legacy missing-reference or cyclic row deterministically so
 * executeMetrics still records explicit unavailable evidence for each spec.
 */
export function orderMetricSpecsForEvaluation(specs: readonly MetricSpec[]): MetricSpec[] {
  const byID = new Map(specs.map((spec) => [spec.id, spec]))
  const remaining = new Set(byID.keys())
  const completed = new Set<string>()
  const ordered: MetricSpec[] = []

  while (remaining.size > 0) {
    const ready = [...remaining]
      .filter((id) =>
        currentIterationDependencies(byID.get(id)!).every(
          (dependencyID) => !byID.has(dependencyID) || completed.has(dependencyID),
        ),
      )
      .sort()
    const next = ready.length > 0 ? ready : [...remaining].sort()
    for (const id of next) {
      ordered.push(byID.get(id)!)
      remaining.delete(id)
      completed.add(id)
    }
  }

  return ordered
}

export interface JudgeRequest {
  signal?: AbortSignal
  spec: MetricSpec
  criteria: string
  rubric: Array<{ score: number; label: string; anchor: string; passes: boolean }>
  selectedEvidence: Array<{
    locator: ArtifactReadLocator
    mediaType: string
    bytes: Uint8Array
    sha256: string
  }>
}

type JudgeStreamEvent = { type: "rationale_delta"; text: string } | { type: "result"; score: number }

export type JudgeRunner = (request: JudgeRequest) => AsyncIterable<JudgeStreamEvent>

export class MetricJudgeInactivityError extends Error {
  override readonly name = "MetricJudgeInactivityError"
}

export class MetricJudgeInputError extends Error {
  override readonly name = "MetricJudgeInputError"
}

export class MetricJudgeParseError extends Error {
  override readonly name = "MetricJudgeParseError"
}

export async function runJudge(
  spec: MetricSpec,
  context: MetricExecutorContext,
  selectedEvidence: readonly ExactArtifactRead[],
): Promise<EvaluationAttempt> {
  const parsed = JudgeMetricEvaluatorConfigSchema.safeParse(spec.evaluator_config)
  if (!parsed.success) return unavailableAttempt("configuration_invalid", z.prettifyError(parsed.error), {})
  if (!context.judge) {
    return unavailableAttempt("provider_unavailable", "No streaming judge provider is configured", {
      scorer_revision: parsed.data.scorer_revision,
      provider_id: parsed.data.provider_id,
      model_id: parsed.data.model_id,
    })
  }
  if (selectedEvidence.length === 0) {
    return unavailableAttempt("input_unavailable", "Judge scorer requires explicit selected evidence", {
      scorer_revision: parsed.data.scorer_revision,
      provider_id: parsed.data.provider_id,
      model_id: parsed.data.model_id,
    })
  }
  let rationale = ""
  let score: number | undefined
  try {
    for await (const event of context.judge({
      signal: context.signal,
      spec,
      criteria: parsed.data.criteria,
      rubric: parsed.data.rubric,
      selectedEvidence: selectedEvidence.map((evidence) => ({
        locator: evidence.locator,
        mediaType: evidence.media_type,
        bytes: evidence.bytes,
        sha256: evidence.sha256,
      })),
    })) {
      if (event.type === "rationale_delta") {
        rationale += event.text
        continue
      }
      if (score !== undefined) {
        return unavailableAttempt("parse_failed", "Streaming judge emitted multiple final scores", {
          scorer_revision: parsed.data.scorer_revision,
          provider_id: parsed.data.provider_id,
          model_id: parsed.data.model_id,
          rationale,
        })
      }
      score = event.score
    }
  } catch (cause) {
    context.signal?.throwIfAborted()
    const reasonCode =
      cause instanceof MetricJudgeInactivityError
        ? "inactivity_timeout"
        : cause instanceof MetricJudgeInputError
          ? "input_unavailable"
          : cause instanceof MetricJudgeParseError
            ? "parse_failed"
            : "provider_unavailable"
    return unavailableAttempt(reasonCode, errorMessage(cause), {
      scorer_revision: parsed.data.scorer_revision,
      provider_id: parsed.data.provider_id,
      model_id: parsed.data.model_id,
      rationale,
    })
  }
  if (score === undefined || !Number.isFinite(score)) {
    return unavailableAttempt("parse_failed", "Streaming judge emitted no finite final score", {
      scorer_revision: parsed.data.scorer_revision,
      provider_id: parsed.data.provider_id,
      model_id: parsed.data.model_id,
      rationale,
    })
  }
  const rubricScores = parsed.data.rubric.map((level) => level.score)
  if (score < Math.min(...rubricScores) || score > Math.max(...rubricScores) || rationale.length === 0) {
    return unavailableAttempt("parse_failed", "Streaming judge response violates the frozen rubric", {
      scorer_revision: parsed.data.scorer_revision,
      provider_id: parsed.data.provider_id,
      model_id: parsed.data.model_id,
      rationale,
      score,
    })
  }
  return measured(score, {
    scorer_revision: parsed.data.scorer_revision,
    provider_id: parsed.data.provider_id,
    model_id: parsed.data.model_id,
    rationale,
    score,
  })
}

export function measured(
  rawValue: number,
  execution: unknown,
  resources?: Array<{ name: string; media_type: string; bytes: Uint8Array }>,
): EvaluationAttempt {
  if (!Number.isFinite(rawValue)) return unavailableAttempt("parse_failed", "Scorer value is not finite", execution)
  return { status: "measured", raw_value: rawValue, execution, resources }
}

export function unavailableAttempt(
  reasonCode: MetricUnavailableReasonCode,
  message: string,
  execution: unknown,
  resources?: Array<{ name: string; media_type: string; bytes: Uint8Array }>,
): EvaluationAttempt {
  return { status: "unavailable", reason_code: reasonCode, message, execution, resources }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

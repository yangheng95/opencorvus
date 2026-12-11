import { createHash } from "node:crypto"
import {
  MetricEvaluationOutcomeSchema,
  MetricEvaluationRequestSchema,
  MetricRecordedObservationSchema,
  TaskRunEvidenceBundleSchema,
  canonicalTaskRunEvidenceJSON,
  type MetricEvaluationHost,
  type MetricScorerSpec,
  type TaskArtifactRef,
} from "@opencorvus-ai/plugin"
import { readTaskArtifact } from "@/artifact-catalog"
import { readTaskAssistantProducerToolRequest } from "@/engine/producer-turn"
import { executeMetrics, type MetricSubject, type MetricSubjectWorkspace } from "@/metrics/executor"
import { canonicalMetricJSON } from "@/metrics/canonical-json"
import { readSpecsForTask, registerBaselineSpec, readRecordedMetricResult, readMetricResultsForTask, assertMetricResultIDs } from "@/metrics/store"
import { MetricExecutionEvidence, type MetricResult } from "@/metrics/types"
import {
  TaskArtifactGitCommitUnavailableError,
  readTaskArtifactSnapshotManifest,
  type TaskArtifactStoreExecution,
} from "@/task-artifact/store"
import type { TaskToolExecutionScope } from "./task-tool-execution-scope"
import { createMetricJudgeRunner } from "./metric-judge-runner"

function evaluatorConfig(scorer: MetricScorerSpec, physicalIDs: ReadonlyMap<string, string>): Record<string, unknown> {
  if (scorer.evaluator_kind !== "aggregator") return scorer.evaluator_config
  return {
    ...scorer.evaluator_config,
    of: scorer.evaluator_config.of.map((logicalID) => {
      const physicalID = physicalIDs.get(logicalID)
      if (!physicalID) throw new Error(`Aggregator scorer ${scorer.scorer_id} references unknown scorer ${logicalID}`)
      return physicalID
    }),
  }
}

function semanticSpec(taskID: string, scorer: MetricScorerSpec, physicalIDs: ReadonlyMap<string, string>) {
  return {
    task_id: taskID,
    scope: scorer.scope,
    goal_id: scorer.goal_id,
    name: scorer.scorer_id,
    description: scorer.description,
    unit: scorer.unit,
    direction: scorer.direction,
    target: scorer.target,
    floor: scorer.floor,
    weight: scorer.weight,
    observation_class: scorer.observation_class,
    evaluator_kind: scorer.evaluator_kind,
    evaluator_config: evaluatorConfig(scorer, physicalIDs),
    source: "baseline" as const,
    created_by: "architect" as const,
  }
}

function ensureFrozenScorers(taskID: string, scorers: readonly MetricScorerSpec[]): Map<string, string> {
  const existing = readSpecsForTask(taskID)
  const physicalIDs = new Map(existing.map((spec) => [spec.name, spec.id]))
  if (existing.length === 0) {
    for (const scorer of [
      ...scorers.filter((candidate) => candidate.evaluator_kind !== "aggregator"),
      ...scorers.filter((candidate) => candidate.evaluator_kind === "aggregator"),
    ]) {
      const registered = registerBaselineSpec(semanticSpec(taskID, scorer, physicalIDs))
      physicalIDs.set(scorer.scorer_id, registered.id)
    }
    return physicalIDs
  }

  const existingByName = new Map(existing.map((spec) => [spec.name, spec]))
  if (existing.length !== scorers.length) {
    throw new Error(`Metric scorer set for Task ${taskID} differs from its frozen campaign scorer set`)
  }
  for (const scorer of scorers) {
    const persisted = existingByName.get(scorer.scorer_id)
    if (!persisted) throw new Error(`Metric scorer ${scorer.scorer_id} is absent from Task ${taskID}`)
    const { id: _id, frozen_at: _frozenAt, ...persistedSemantic } = persisted
    if (canonicalMetricJSON(persistedSemantic) !== canonicalMetricJSON(semanticSpec(taskID, scorer, physicalIDs))) {
      throw new Error(`Metric scorer ${scorer.scorer_id} conflicts with the frozen Task scorer definition`)
    }
  }
  return physicalIDs
}

type MetricTaskArtifacts = Pick<TaskArtifactStoreExecution, "stage" | "publish" | "read" | "materializeGitCommit">

/**
 * Bind the subject to its canonical collector bundle in this Task. Only a
 * terminal Git result of the root repository is an immutable workspace; the
 * copy is made once, on first use, and removed when the invocation closes.
 */
async function readMetricSubject(taskArtifacts: MetricTaskArtifacts, resource: TaskArtifactRef): Promise<MetricSubject> {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(await taskArtifacts.read(resource))
  const bundle = TaskRunEvidenceBundleSchema.parse(JSON.parse(text))
  const { canonical_sha256: canonicalSHA256, ...semantic } = bundle
  if (
    canonicalTaskRunEvidenceJSON(bundle) !== text ||
    createHash("sha256").update(canonicalTaskRunEvidenceJSON(semantic)).digest("hex") !== canonicalSHA256
  ) {
    throw new Error(
      `Metric subject ${resource.tree}/${resource.path} must be one canonical Task run evidence bundle; its bytes or canonical_sha256 are not canonical`,
    )
  }
  const checkpoint = bundle.workspace_checkpoint.result
  const identity = {
    resource,
    trial_task_id: bundle.task.id,
    canonical_sha256: canonicalSHA256,
    result:
      checkpoint.kind === "terminal_git"
        ? { kind: checkpoint.kind, commit: checkpoint.commit, tree: checkpoint.tree }
        : { kind: checkpoint.kind, tree_sha256: checkpoint.tree_sha256, time_observed: checkpoint.time_observed },
  }
  const materialize = async (): Promise<MetricSubjectWorkspace> => {
    if (checkpoint.kind === "live_observation") {
      return {
        status: "unavailable",
        message: `Subject Trial ${bundle.task.id} has no committed Git checkpoint; its live observation at ${checkpoint.time_observed} is not an immutable workspace`,
      }
    }
    const nested = checkpoint.repositories.filter((repository) => repository.path !== ".")
    if (nested.length > 0) {
      return {
        status: "unavailable",
        message: `Subject Trial ${bundle.task.id} result includes nested repositories ${nested.map((repository) => repository.path).join(", ")}; only a single root repository can be materialized`,
      }
    }
    try {
      const copy = await taskArtifacts.materializeGitCommit({ commit: checkpoint.commit, tree: checkpoint.tree })
      return { status: "available", directory: copy.directory }
    } catch (cause) {
      if (cause instanceof TaskArtifactGitCommitUnavailableError) return { status: "unavailable", message: cause.message }
      throw cause
    }
  }
  let workspace: Promise<MetricSubjectWorkspace> | undefined
  return {
    identity,
    workspace: () => (workspace ??= materialize()),
  }
}

export function createMetricEvaluationHost(
  scope: TaskToolExecutionScope,
  taskArtifacts: MetricTaskArtifacts,
): MetricEvaluationHost {
  const projectRecorded = async (row: MetricResult) => {
    const source = await readTaskArtifactSnapshotManifest({
      projectID: scope.projectID, projectDirectory: scope.projectDirectory, taskID: scope.taskID,
      snapshot: row.evidence_ref.snapshot,
    })
    const attempt = MetricExecutionEvidence.parse(JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(await taskArtifacts.read(row.evidence_ref)),
    ))
    const spec = readSpecsForTask(scope.taskID).find((item) => item.id === row.metric_spec_id)
    if (!spec || attempt.task_id !== row.task_id || attempt.metric_spec_id !== row.metric_spec_id ||
        attempt.iteration !== row.iteration || attempt.evaluator_kind !== spec.evaluator_kind ||
        row.evidence_fresh !== (attempt.status === "measured") ||
        row.raw_value !== (attempt.status === "measured" ? attempt.raw_value : null)) {
      throw new Error("Recorded metric result and its immutable attempt have inconsistent identities or values")
    }
    return MetricRecordedObservationSchema.parse({
      metric_result_id: row.id,
      task_id: row.task_id, producer: source.manifest.producer, iteration: row.iteration, scorer_id: spec.name,
      tool_request: source.manifest.producer.owner_kind === "core" ? null : readTaskAssistantProducerToolRequest({
        taskID: row.task_id,
        sessionID: source.manifest.producer.session_id,
        messageID: source.manifest.producer.message_id,
        toolCallID: source.manifest.producer.tool_call_id,
      }),
      scorer_revision: spec.evaluator_config.scorer_revision,
      subject: attempt.subject.resource, trial_task_id: attempt.subject.trial_task_id,
      evidence_ref: row.evidence_ref,
      outcome: attempt.status === "measured"
        ? { status: "measured", value: row.raw_value }
        : { status: "unavailable", reason_code: attempt.reason_code },
    })
  }
  return Object.freeze({
    recorded: async (input) => projectRecorded(readRecordedMetricResult(scope.taskID, input.evidence_ref)),
    async recordedSnapshot() {
      const rows = readMetricResultsForTask(scope.taskID)
      const observations = await Promise.all(rows.map(projectRecorded))
      assertMetricResultIDs(scope.taskID, rows.map((row) => row.id))
      return { task_id: scope.taskID, observations }
    },
    async assertRecordedSnapshot(input) {
      if (input.task_id !== scope.taskID) throw new Error("Native metric snapshot must belong to the current Task")
      assertMetricResultIDs(scope.taskID, input.result_ids)
    },
    async evaluate(rawInput) {
      const input = MetricEvaluationRequestSchema.parse(rawInput)
      const subject = await readMetricSubject(taskArtifacts, input.subject)
      const physicalIDs = ensureFrozenScorers(scope.taskID, input.scorers)
      const logicalIDs = new Map([...physicalIDs].map(([logical, physical]) => [physical, logical]))
      const outcome = await executeMetrics(
        {
          task_id: scope.taskID,
          iteration: input.iteration,
          delivery_slice_revision_id: input.delivery_slice_revision_id,
          selected_evidence_locators: input.selected_evidence_locators,
          visual_feedback_verification_artifact_locators: input.visual_feedback_verification_artifact_locators,
        },
        {
          subject,
          taskArtifacts,
          evidenceReader: {
            read: (read) =>
              readTaskArtifact({
                authority: {
                  projectID: scope.projectID,
                  projectDirectory: scope.projectDirectory,
                  taskID: scope.taskID,
                },
                read,
              }),
          },
          judge: createMetricJudgeRunner(scope),
        },
      )
      return MetricEvaluationOutcomeSchema.parse({
        results: outcome.results.map((result) => ({
          scorer_id: logicalIDs.get(result.metric_spec_id)!,
          metric_spec_id: result.metric_spec_id,
          raw_value: result.raw_value,
          normalized_value: result.normalized_value,
          met_target: result.met_target,
          met_floor: result.met_floor,
          evidence_ref: result.evidence_ref,
          evidence_fresh: result.evidence_fresh,
        })),
        unavailable: outcome.unavailable.map((item) => ({
          scorer_id: logicalIDs.get(item.spec_id)!,
          reason_code: item.reason_code,
          evidence_ref: item.evidence_ref,
        })),
      })
    },
  })
}

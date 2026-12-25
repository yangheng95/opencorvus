import type { TraceEvent, InteractionEvidence, TranscriptMessage } from "./evidence-model"
import type { BenchmarkEvent } from "./event-record"
import { EXTERNAL_BENCHMARK_SCHEMA_VERSION } from "./operation"
import { auditDispatchedSkillCoverage } from "./skill-evidence"

export function paperEvidenceChecks(input: {
  manifestVerified: boolean
  providerLedgerVerified: boolean
  profileVerified: boolean
  isolationVerified: boolean
  benchmarkIdentityVerified: boolean
  rawEvidenceVerified: boolean
}) {
  const failed = Object.entries(input)
    .filter(([, passed]) => !passed)
    .map(([name]) => name)
  return { passed: failed.length === 0, failed }
}

/** Keep treatment adherence observable without conditioning the official score on model behaviour. */
export function automationBenchRunValidity(input: {
  taskOutcomePassed: boolean
  profilePassed: boolean
  isolationPassed: boolean
  promptCompositionPassed: boolean
  skillProjectionPassed: boolean
  skillCoveragePassed: boolean
  skillRuntimeAdherencePassed: boolean
}) {
  return {
    valid:
      input.taskOutcomePassed &&
      input.profilePassed &&
      input.isolationPassed &&
      input.promptCompositionPassed &&
      input.skillProjectionPassed &&
      input.skillCoveragePassed,
    runtime_adherence_passed: input.skillRuntimeAdherencePassed,
  }
}

/** Compact receipt for the last successful public observation of a failed attempt. */
export async function failureObservationReceipt(input: {
  runID: string
  runKey: string
  taskID?: string
  missionID?: string
  missionSessionID?: string
  taskIDs?: string[]
  capturedAt: number
  projection?: {
    skill_name?: string
    mounted_agents: string[]
    unmountable_agents: Array<{ agent_id: string }>
  }
  observation?: {
    transcript: TranscriptMessage[]
    missionTranscript?: TranscriptMessage[]
    tasks?: Array<{ task_id: string; transcript: TranscriptMessage[] }>
    trace: TraceEvent[]
    interactions: InteractionEvidence[]
    benchmarkEvents: BenchmarkEvent[]
  }
}) {
  if (!input.observation) {
    return {
      schema_version: EXTERNAL_BENCHMARK_SCHEMA_VERSION,
      run_id: input.runID,
      run_key: input.runKey,
      task_id: input.taskID ?? null,
      mission_id: input.missionID ?? null,
      mission_session_id: input.missionSessionID ?? null,
      task_ids: [...(input.taskIDs ?? [])].sort(),
      status: "unavailable" as const,
      reason: input.missionID || input.taskID ? "no_successful_observation" : "mission_not_created",
      captured_at: null,
      message_count: 0,
      mission_message_count: 0,
      task_message_count: 0,
      trace_event_count: 0,
      interaction_count: 0,
      benchmark_event_count: 0,
      skill_runtime_coverage: null,
    }
  }
  return {
    schema_version: EXTERNAL_BENCHMARK_SCHEMA_VERSION,
    run_id: input.runID,
    run_key: input.runKey,
    task_id: input.taskID ?? null,
    mission_id: input.missionID ?? null,
    mission_session_id: input.missionSessionID ?? null,
    task_ids: [...(input.taskIDs ?? input.observation.tasks?.map((task) => task.task_id) ?? [])].sort(),
    status: "captured" as const,
    reason: "last_successful_public_observation",
    captured_at: input.capturedAt,
    message_count: (input.observation.missionTranscript?.length ?? 0) + input.observation.transcript.length,
    mission_message_count: input.observation.missionTranscript?.length ?? 0,
    task_message_count: input.observation.transcript.length,
    trace_event_count: input.observation.trace.length,
    interaction_count: input.observation.interactions.length,
    benchmark_event_count: input.observation.benchmarkEvents.length,
    skill_runtime_coverage: input.projection
      ? await auditDispatchedSkillCoverage({
          projection: input.projection,
          transcript: input.observation.transcript,
        })
      : null,
  }
}

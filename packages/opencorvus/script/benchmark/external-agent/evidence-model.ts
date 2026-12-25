import type z from "zod"
import type { MissionRecord } from "../../../src/mission/projection"
import type { MissionStatusSnapshot } from "../../../src/status/task-status-snapshot"
import type { TaskBoard } from "../../../src/engine/model-task"
import type { TaskObservationAnchor } from "../../../src/engine/task-observation-schema"

export type Board = z.infer<typeof TaskBoard> & { observation?: TaskObservationAnchor }
export type Execution = {
  taskID: string
  stopBoundaries: { eventID: string; settledAt: number }[]
  occurrences: Array<{
    sessionID: string
    inputMessageID: string
    agent?: string
    preparedAt?: number
    latest?: unknown
    events: Array<{ emittedAt?: number; status: { type: string; reason?: string } }>
  }>
}
export type ActivityBoard = {
  task: { id: string; status: string; cancellation?: unknown }
  executionProjection: Execution
  goals: Array<{
    goalID: string
    revision: number
    deliverySliceRevisionID?: unknown
    activity?: unknown
    reviewAssociations?: unknown
    acceptance?: unknown
    contribution?: unknown
  }>
  requirements?: unknown
  artifacts: Array<{
    id: string
    taskID: string
    kind: string
    locator: { catalog_revision: number }
    payload?: unknown
  }>
}
export type Mission = z.infer<typeof MissionRecord>
export type Status = MissionStatusSnapshot
export type SessionReceipt = {
  id: string
  projectID: string
  kind: string
  metadata?: { mission?: { id: string; productPillar: string; visibleExpertSquadIDs: string[] } }
}
export type TraceEvent = {
  kind: string
  payload?: unknown
  taskID?: string
  sessionID?: string
  ts?: number
  agentName?: string
}
export type InteractionEvidence = { interactionID?: string; id: string; task_id?: string; status?: string }
export type TranscriptMessage = {
  info?: {
    id?: string
    sessionID?: string
    role?: string
    agent?: string
    sessionAgentID?: string
    parentID?: string
    orderKey?: string
    finish?: string
    error?: unknown
    time?: { created?: number; updated?: number; completed?: number }
    cost?: number
    billing?: { status: string }
    tokens?: {
      input?: number
      output?: number
      reasoning?: number
      total?: number
      cache?: { read?: number; write?: number }
    }
  }
  parts?: Array<{
    id?: string
    callID?: string
    type: string
    tool?: string
    text?: string
    time?: { start?: number; end?: number }
    state?: {
      status?: string
      input?: { command?: string; name?: string; skill?: string; script?: string }
      output?: unknown
      time?: { start?: number; end?: number }
    }
  }>
}
export type Snapshot = {
  provider_preflight?: { sessionID: string; assistantMessageID: string; inputMessageID: string; requestID: string }
  mission_id?: string
  mission_session_id?: string
  task_ids?: string[]
  missing_tables?: string[]
  rows?: {
    session?: Array<{ id: string; kind: string; metadata: unknown; parent_id?: string | null; project_id: string }>
    engine_task?: Array<{
      id: string
      metadata: unknown
      source: string
      product_pillar: string
      session_id: string
      project_id: string
    }>
    message?: Array<{
      id: string
      session_id: string
      role: string
      parent_id?: string
      time_completed?: number
      error_name?: string
      finish?: string
    }>
    benchmark_transcript_surface?: Array<{ surface: string; owner_id: string; message_id: string }>
    protocol_inbox?: Array<{ id: string; actor: string; actor_id: string }>
    protocol_delivery_receipt?: Array<{ inbox_id: string; receipt: unknown }>
    provider_usage_event?: Array<{ id: string; purpose: string; session_id?: string | null; occurred_at: number }>
  }
}
export type RowMetadata = {
  kind?: string
  actor?: string
  message_id?: string
  mission?: { id: string; session_id: string; productPillar: string }
}
export type SkillCoverage = {
  passed?: boolean
  dispatched_agents?: unknown
  uncovered_agents?: unknown
  dispatched_owner_sessions?: unknown
  violations?: unknown
}
export type SkillReceipt = { name?: string; projection?: { passed?: boolean }; dispatched_coverage?: SkillCoverage }
export type Slot = {
  case_index: number
  profile: "base" | "advanced"
  run_id: string
  run_status: string
  exit_code: number
  stderr_tail?: string
}
export type BatchReceipt = z.infer<typeof import("./batch-artifact").BatchReceiptSchema>
export type Plan = {
  schema_version: number
  batch_run_id: string
  batch_index: number
  model: string
  launch_mode: string
  repetition?: number
  trial_concurrency: number
  schedule_mode: string
  profiles: ("base" | "advanced")[]
  cases: Array<{ case_index: number }>
  waves: Array<Array<Pick<Slot, "case_index" | "profile">>>
  preexisting_eligible?: Record<string, Slot[]>
  execution_identity?: { commit: string; benchmark_bundle_sha256: string; case_set_manifest_sha256: string }
}
export type BenchmarkIdentity = {
  diagnostic_metrics?: { partial_credit: number; task_completed_correctly: number }
  assertion_results?: unknown
  scorer_state_schema?: unknown
  transient_assertion_state?: unknown
  end_state_sha256?: string
  initial_world_sha256?: string
  final_world_sha256?: string
  name: string
  version: string
  domain?: string
  task: string
  case_index?: number
  batch_index?: number
  repetition?: number
  wave_index?: number
  batch_run_id?: string
  batch_plan_sha256?: string
  example_id?: string | number
  task_contract_sha256?: string
  case_set_manifest_sha256?: string
  case_set_canonical_sha256?: string
  dataset_index_sha256?: string
  package_tree_sha256?: string
  metrics?: { partial_credit: number; task_completed_correctly: number } | null
  tool_attempts?: number
  tool_succeeded?: number
  tool_failed?: number
  tool_calls?: number
  harness_request_sha256?: string
}
export type TokenBreakdown = {
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  total: number
  costUSD: number
  pricedCalls: number
  unpricedCalls: number
  assistantMessages: number
}

export type RuntimeIdentity = {
  lifecycle_status?: string
  profile: "base" | "advanced"
  model: string
  launch_mode?: string
  source?: { commit?: string; benchmark_bundle_sha256?: string; worktree_clean?: boolean; dirty_paths?: string[] }
  mission_id?: string | null
  mission_session_id?: string | null
  task_id?: string | null
  task_ids?: string[]
  workflow_bindings?: unknown
  selected_workflow_ids?: unknown
  interactions?: InteractionEvidence[]
  trace_scope?: unknown
  trace_events?: number
  prompt_composition_audit?: unknown
  mission_outcome_audit?: { scored_terminal?: boolean }
  terminal_quiescence_audit?: { passed?: boolean }
  skill?: SkillReceipt
  tokens?: Partial<TokenBreakdown & { modelCalls: number }> | null
  modelCalls?: number
  profile_audit?: { passed?: boolean }
  isolation_audit?: { passed?: boolean }
}
export type Terminal = {
  run: {
    id?: string
    key?: string
    started_at: number
    finished_at?: number
    failed_at?: number
    duration_ms?: number
    status: string
    stage?: string
  }
  benchmark: BenchmarkIdentity
  opencorvus: RuntimeIdentity
  error?: { name?: string; message?: string }
}
export type Attempt = {
  run_id: string
  run_key?: string
  source_run_status: string
  started_at: number
  finished_at: number | null
  benchmark: BenchmarkIdentity
  opencorvus: RuntimeIdentity
  cohort_identity_audit?: { passed: boolean }
  raw_leaderboard_eligible?: boolean
  leaderboard_eligible?: boolean
  evidence_directory: string
  reason?: string | null
  batch_candidate_eligible?: boolean
  evidence_status: string
  duration_ms: number | null
  failure?: unknown
  evidence_manifest?: unknown
  provider_ledger_audit?: unknown
  permanent_invalidation?: { invalid: boolean }
  raw_evidence_audit?: { trace_scope_audit?: { mode: string }; passed?: boolean; reason?: string; required?: boolean }
  cost_evidence?: {
    passed: boolean
    provider_connectivity_calls: number | null
    benchmark_attempts: number | null
    benchmark_failed: number | null
  }
}
export type Batch = {
  batch_run_id: string
  profiles: string[]
  receipt?: BatchReceipt
  audit: { passed: boolean; status: string }
}

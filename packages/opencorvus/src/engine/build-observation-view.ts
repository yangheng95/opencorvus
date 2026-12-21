import { EngineArtifactTable } from "./engine.sql"
import {
  BuildFileObservation as SnapshotBuildFileObservation,
  type BuildFileObservation as SnapshotBuildFileObservationData,
} from "@/snapshot/types"
import {
  ArtifactReadLocatorSchema,
  type ArtifactReadLocator,
  type EngineArtifactLocator,
} from "@opencorvus-ai/plugin/artifact-catalog"

export type BuildHostObservationRow = {
  id: string
  locator: EngineArtifactLocator
  task_id: string
  session_id: string | null
  final_message_id: string | null
  execution_mode: "current_project" | "managed_worktree"
  commit_ref: string | null
  published_commit_ref: string | null
  primary_base_commit_ref: string | null
  primary_terminal_commit_ref: string | null
  diff_base_ref: string | null
  diff_head_ref: string | null
  diffs: SnapshotBuildFileObservationData[]
  changed_files: string[]
  observed_artifact_locators: ArtifactReadLocator[]
  source_artifact_locators: ArtifactReadLocator[]
  time_created: number
  time_updated: number
}

export function viewBuildHostObservationArtifact(
  row: typeof EngineArtifactTable.$inferSelect,
): BuildHostObservationRow {
  const payload = (row.payload ?? {}) as {
    task_id?: string
    session_id?: string | null
    final_message_id?: string | null
    execution_mode?: unknown
    contribution_commit_ref?: unknown
    published_commit_ref?: unknown
    primary_base_commit_ref?: unknown
    primary_terminal_commit_ref?: unknown
    diff_base_ref?: unknown
    diff_head_ref?: unknown
    diffs?: unknown
    observed_artifact_locators?: unknown
    source_artifact_locators?: unknown
  }
  const diffs = SnapshotBuildFileObservation.array().parse(payload.diffs ?? [])
  const changedFiles = diffs.map((diff) => diff.file)
  return {
    id: row.id,
    locator: {
      source: "engine_artifact",
      artifact_id: row.id,
      catalog_revision: row.catalog_revision,
      expected_sha256: row.payload_sha256,
    },
    task_id: payload.task_id ?? row.task_id,
    session_id: payload.session_id ?? null,
    final_message_id: payload.final_message_id ?? null,
    execution_mode: payload.execution_mode === "managed_worktree" ? "managed_worktree" : "current_project",
    commit_ref:
      typeof payload.contribution_commit_ref === "string" && payload.contribution_commit_ref.trim()
        ? payload.contribution_commit_ref
        : null,
    published_commit_ref: typeof payload.published_commit_ref === "string" ? payload.published_commit_ref : null,
    primary_base_commit_ref:
      typeof payload.primary_base_commit_ref === "string" ? payload.primary_base_commit_ref : null,
    primary_terminal_commit_ref:
      typeof payload.primary_terminal_commit_ref === "string" ? payload.primary_terminal_commit_ref : null,
    diff_base_ref: typeof payload.diff_base_ref === "string" ? payload.diff_base_ref : null,
    diff_head_ref: typeof payload.diff_head_ref === "string" ? payload.diff_head_ref : null,
    diffs,
    changed_files: changedFiles,
    observed_artifact_locators: ArtifactReadLocatorSchema.array().parse(payload.observed_artifact_locators ?? []),
    source_artifact_locators: ArtifactReadLocatorSchema.array().parse(payload.source_artifact_locators ?? []),
    time_created: row.time_created,
    time_updated: row.time_updated,
  }
}

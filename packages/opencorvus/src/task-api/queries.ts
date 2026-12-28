import { Database } from "@/storage/db"
import { parseAcceptanceSpecs, renderSpecsAsText } from "@/acceptance/types"
import { ProtocolStore } from "@/protocol/store"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { Session } from "@/session"
import { NotFoundError } from "@/storage/db"
import { compileBoard } from "@/workbench/board"
import { compileBrief } from "@/workbench/brief"
import { TaskBrief, type TaskActivityStatus } from "@/engine/model"
import type { GlobalTaskCursor, GlobalTaskListFilter } from "@/engine/model-task"
import { taskRootIngressDebugProjection } from "@/engine/task-root-ingress-delivery"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { taskIDForSession } from "@/engine/task-session-lineage"
import {
  DEFAULT_GLOBAL_TASK_LIMIT,
  listGlobalTasks,
  listProjectTasks,
  listTaskRows,
  summarizeGlobalTasks,
  summarizeProjectTasks,
  listCurrentGoals,
  listInteractions,
  listSnapshots,
  viewInteraction,
  viewSnapshot,
  viewTask,
  viewTaskListTask,
  type TaskListRow,
  type TaskRow,
} from "@/engine/store"
import { listOwnedPromptSessionsForTask } from "@/engine/runtime"
import {
  artifactCatalogAuthority,
  createTaskArtifactSearchBatch,
  readTaskArtifact,
  readTaskArtifactCatalog,
} from "@/artifact-catalog"
import {
  ArtifactReadInputSchema,
  type ArtifactReadInput,
  type ArtifactSearchRequest,
} from "@opencorvus-ai/plugin/artifact-catalog"
import {
  listCrossTaskArtifactImportMappings,
  requireMissionArtifactSourceAuthority,
  requireMissionTaskLineageAuthority,
  type CrossTaskArtifactImporter,
} from "@/engine/cross-task-artifact-import"

async function requireSessionTraceTaskInCurrentProject(sessionID: string): Promise<string> {
  const current = Instance.current()
  if (current) await Session.getInProject({ sessionID, projectID: current.project.id })
  else await Session.get(sessionID)

  const taskID = taskIDForSession(sessionID)
  if (!taskID) throw new NotFoundError({ message: `Session ${sessionID} is not bound to a task trace` })
  requireTaskInCurrentProject(taskID)
  return taskID
}

function taskItems(rows: TaskListRow[]) {
  return rows.map((item) => {
    const task = item.task
    const pendingInteractions = listInteractions(task.id).filter((entry) => entry.status === "pending")
    return {
      task: viewTaskListTask(task, { directory: item.directory }),
      project: item.project,
      owned_prompt_sessions: listOwnedPromptSessionsForTask(task.id),
      pending_interactions: pendingInteractions.length,
      pending_interaction_items: pendingInteractions.map(viewInteraction),
      updated_at: task.time_updated,
    }
  })
}

export function getCrossTaskArtifactImportMappings(taskID: string) {
  requireTaskInCurrentProject(taskID)
  return listCrossTaskArtifactImportMappings(taskID)
}

export async function getTask(taskID: string) {
  // Read-only — poll loop handles state advancement asynchronously.
  const task = requireTaskInCurrentProject(taskID)
  const item = listTaskRows([task])[0]
  return viewTask(task, { directory: item?.directory })
}

export async function getProgress(taskID: string) {
  // Do NOT call syncTask here — it triggers synchronous evaluation inside the GET request,
  // which blocks for minutes and causes request timeouts. The poll loop drives state advancement.
  return Database.readSnapshot(() => {
    const task = requireTaskInCurrentProject(taskID)
    const item = listTaskRows([task])[0]
    const board = compileBoard({ taskID })
    return {
      task: viewTask(task, { directory: item?.directory }),
      goals: board.goals,
      pendingInteractions: listInteractions(taskID)
        .filter((item) => item.status === "pending")
        .map(viewInteraction),
      snapshots: listSnapshots(taskID).map(viewSnapshot),
      ownedPromptSessions: listOwnedPromptSessionsForTask(taskID),
    }
  })
}

export async function getBrief(input: { taskID: string }) {
  const brief = Database.readSnapshot(() => {
    const task = requireTaskInCurrentProject(input.taskID)
    return compileBrief(task, listCurrentGoals(task.id))
  })
  return TaskBrief.parse({
    content: brief.content,
    goals: brief.goals.map((goal) => ({
      description: goal.objective,
      criteria: renderSpecsAsText(
        parseAcceptanceSpecs(goal.acceptance_specs, `engine_goal(${goal.id}).acceptance_specs`),
      ),
    })),
  })
}

/**
 * The Board projection of a Task.
 *
 * Reading does not advance Task execution; it can fill the existing Brief
 * projection cache. This used to accept a `sync` option that every caller could pass
 * and no implementation ever read — a public promise of freshness-on-demand
 * that did nothing. The parameter is gone rather than silently ignored.
 */
export async function getBoard(taskID: string) {
  return Database.readSnapshot(() => {
    requireTaskInCurrentProject(taskID)
    return compileBoard({ taskID })
  })
}

export async function getTaskRootIngressDebug(taskID: string) {
  requireTaskInCurrentProject(taskID)
  try {
    return { status: "available" as const, entries: taskRootIngressDebugProjection(taskID) }
  } catch (error) {
    return {
      status: "unavailable" as const,
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    }
  }
}

export async function readArtifactCatalog(taskID: string) {
  requireTaskInCurrentProject(taskID)
  return readTaskArtifactCatalog(artifactCatalogAuthority(taskID))
}

export function createArtifactCatalogSearchBatch() {
  const query = createTaskArtifactSearchBatch()
  return async (taskID: string, search: ArtifactSearchRequest) => {
    requireTaskInCurrentProject(taskID)
    return query({ authority: artifactCatalogAuthority(taskID), search })
  }
}

export function requireMissionArtifactSource(
  taskID: string,
  importer: Pick<CrossTaskArtifactImporter, "missionID" | "sessionID">,
): void {
  requireMissionArtifactSourceAuthority({
    sourceTaskID: taskID,
    projectID: Instance.project.id,
    importer,
  })
}

export function requireMissionArtifactInspectionSource(
  taskID: string,
  importer: Pick<CrossTaskArtifactImporter, "missionID" | "sessionID">,
): void {
  requireMissionTaskLineageAuthority({ sourceTaskID: taskID, projectID: Instance.project.id, importer })
}

export async function readMissionTaskArtifact(input: {
  taskID: string
  importer: Pick<CrossTaskArtifactImporter, "missionID" | "sessionID">
  read: ArtifactReadInput
}) {
  requireMissionArtifactInspectionSource(input.taskID, input.importer)
  return readTaskArtifact({
    authority: artifactCatalogAuthority(input.taskID),
    read: ArtifactReadInputSchema.parse(input.read),
  })
}

export async function getProjectBoard(opts?: { limit?: number; query?: string; status?: TaskActivityStatus }) {
  return Database.readSnapshot(() => {
    const project = Project.get(Instance.project.id) ?? Instance.project
    const rows = listProjectTasks(Instance.project.id, opts)
    const tasks = taskItems(listTaskRows(rows))

    return {
      project: {
        id: project.id,
        name: project.name,
        worktree: project.worktree,
      },
      summary: summarizeProjectTasks(Instance.project.id, opts),
      tasks,
    }
  })
}

export function getGlobalTaskBoardPage(opts: GlobalTaskListFilter = {}) {
  return Database.readSnapshot(() => {
    const limit = opts.limit ?? DEFAULT_GLOBAL_TASK_LIMIT
    // The store counts eligible rows across batches. Only project the returned page.
    const rows = listGlobalTasks({ ...opts, limit: limit + 1 })
    const last = rows.length > limit ? rows[limit - 1]?.task : undefined
    const nextCursor: GlobalTaskCursor | null = last ? { cursor: last.time_updated, cursorTaskID: last.id } : null
    return {
      summary: summarizeGlobalTasks(opts),
      tasks: taskItems(rows.slice(0, limit)),
      nextCursor,
    }
  })
}

export async function getGlobalTaskBoard(opts?: GlobalTaskListFilter) {
  const { summary, tasks } = getGlobalTaskBoardPage(opts)
  return { summary, tasks }
}

/** Surface the per-session AgentTrace event stream so the overlay's debug
 *  panel can render llm_request / agent_turn bodies inline next to the
 *  session card. Read-only; reads JSONL straight from disk and parses each
 *  line. Returns `events: []` (200, not 404) when the trace file is absent,
 *  because "agent ran but trace was disabled / pre-trace session" is a
 *  legitimate state the UI distinguishes from "session not found". */
export async function getSessionTrace(sessionID: string): Promise<{
  ok: true
  events: import("@/trace").AgentTrace.TraceEvent[]
  traceDir: string
  enabled: boolean
}> {
  const taskID = await requireSessionTraceTaskInCurrentProject(sessionID)
  const { AgentTrace } = await import("@/trace")
  return {
    ok: true,
    events: AgentTrace.readSessionEvents(sessionID, taskID),
    traceDir: AgentTrace.getTaskTraceDir(taskID),
    enabled: AgentTrace.isEnabled(),
  }
}

/** Aggregate all sessions belonging to a task into one chronological event
 *  stream. Task trace reads the `_task-<id>.jsonl` rollup directly; the
 *  writer appends every task-tagged model request and visible message there.
 *
 *  Also surfaces the resolved trace directory + the enabled flag so the
 *  overlay's empty state can call out path-mismatch and disabled-tracing
 *  failure modes by name (the two failure modes that look identical from
 *  the client's perspective: events:[]). Without this, an operator running
 *  overlay against project root while the agents wrote traces under a
 *  benchmark temp dir gets a "no trace yet" message that hides the real
 *  problem (different Instance.directory). */
export async function getTaskTrace(taskID: string): Promise<{
  ok: true
  events: import("@/trace").AgentTrace.TraceEvent[]
  traceDir: string
  enabled: boolean
}> {
  requireTaskInCurrentProject(taskID)
  const { AgentTrace } = await import("@/trace")
  return {
    ok: true,
    events: AgentTrace.readTaskEvents(taskID),
    traceDir: AgentTrace.getTaskTraceDir(taskID),
    enabled: AgentTrace.isEnabled(),
  }
}

export async function listProtocolEvents(taskID: string) {
  // Read-only — protocol_event is the persisted task event source.
  requireTaskInCurrentProject(taskID)
  return ProtocolStore.listTaskEvents(taskID)
}

export async function listTaskInteractions(taskID: string) {
  // Read-only — poll loop handles state advancement asynchronously.
  requireTaskInCurrentProject(taskID)
  return listInteractions(taskID).map(viewInteraction)
}

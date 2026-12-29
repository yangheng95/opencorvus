import { EngineTaskTable } from "./engine.sql"
import { SessionTable, type SessionKind } from "@/session/session.sql"
import { assertSessionNotDeleted, sessionNotDeletedSql } from "@/session/retention-read"
import { sessionAncestorIDsSql } from "@/session/tree-sql"
import { Database, NotFoundError, and, eq, inArray, sql } from "@/storage/db"
import path from "node:path"
import { resolveTaskProcessExecution } from "./task-process-execution"

function readSessionRow(sessionID: string) {
  return Database.use((db) =>
    db
      .select({
        kind: SessionTable.kind,
        parent_id: SessionTable.parent_id,
        project_id: SessionTable.project_id,
      })
      .from(SessionTable)
      .where(eq(SessionTable.id, sessionID))
      .get(),
  )
}

type SessionNode = Readonly<{ id: string; projectID: string; parentID?: string | null; directory: string }>

function sessionPath(initial: string, execution?: { projectID: string; pendingSession?: SessionNode }) {
  const pending = execution?.pendingSession
  const start = pending ? pending.parentID : initial
  const rows = start ? Database.use(db => db.select({
    id: SessionTable.id,
    parentID: SessionTable.parent_id,
    projectID: SessionTable.project_id,
    directory: SessionTable.directory,
  }).from(SessionTable).where(and(
    sql`${SessionTable.id} IN (${sessionAncestorIDsSql(start)})`,
    execution ? sessionNotDeletedSql(SessionTable.id) : undefined,
  )).all()) : []
  const nodes = new Map<string, SessionNode>(rows.map(row => [row.id, row]))
  if (pending) nodes.set(pending.id, pending)
  const leaf = nodes.get(initial)
  const projectID = execution?.projectID ?? leaf?.projectID
  const visited = new Set<string>()
  for (let id: string | null | undefined = initial; id;) {
    if (visited.has(id)) throw new Error(`Session lineage contains a cycle at ${id}`)
    visited.add(id)
    const node = nodes.get(id)
    if (!node) {
      if (execution) throw new NotFoundError({ message: `Session not found: ${id}` })
      if (id === initial) return undefined
      throw new Error(`Session lineage is missing durable Session ${id}`)
    }
    if (node.projectID !== projectID) {
      throw new Error(`Session ${id} belongs to project ${node.projectID}, expected ${projectID}`)
    }
    id = node.parentID
  }
  if (leaf && projectID) return { leaf, projectID, sessionIDs: [...visited] }
}

export type SessionLineageIdentity = Readonly<{
  sessionID: string
  projectID: string
  rootSessionID: string
  sessionIDs: readonly string[]
}>

/**
 * Resolve the canonical durable Session ancestry for event admission. The
 * returned IDs are ordered from the event Session to its root. A missing leaf
 * means the event belongs to a different project database; a broken or
 * cross-project chain is corruption and fails explicitly.
 */
export function sessionLineageIdentity(sessionID: string): SessionLineageIdentity | undefined {
  const initial = sessionID.trim()
  if (!initial) return undefined
  const chain = sessionPath(initial)
  if (!chain) return undefined
  const { projectID, sessionIDs } = chain
  return Object.freeze({
    sessionID: initial,
    projectID,
    rootSessionID: sessionIDs[sessionIDs.length - 1]!,
    sessionIDs: Object.freeze(sessionIDs),
  })
}

/** Session interaction projections exclude the existing Task/Board owner. */
export function isStandaloneInteractionSession(sessionID: string, projectID: string): boolean {
  return Database.readSnapshot(() => {
    const lineage = sessionLineageIdentity(sessionID)
    return Boolean(lineage && lineage.projectID === projectID && taskIDForLineage(lineage) === undefined)
  })
}

export function sessionRole(sessionID: string): SessionKind | undefined {
  return sessionID ? readSessionRow(sessionID)?.kind : undefined
}

export function sessionParentID(sessionID: string): string | undefined {
  return sessionID ? readSessionRow(sessionID)?.parent_id ?? undefined : undefined
}

export function taskSession(taskID: string): string | undefined {
  const row = Database.use((db) =>
    db
      .select({ sessionID: EngineTaskTable.session_id })
      .from(EngineTaskTable)
      .where(eq(EngineTaskTable.id, taskID))
      .get(),
  )
  return row?.sessionID ?? undefined
}

export function taskIDForLineage(lineage: SessionLineageIdentity | undefined): string | undefined {
  if (!lineage) return undefined
  const matches = Database.use((db) =>
    db
      .select({ id: EngineTaskTable.id, sessionID: EngineTaskTable.session_id })
      .from(EngineTaskTable)
      .where(
        and(eq(EngineTaskTable.project_id, lineage.projectID), inArray(EngineTaskTable.session_id, lineage.sessionIDs)),
      )
      .all(),
  )
  if (matches.length < 2) return matches[0]?.id
  const bySession = Map.groupBy(matches, (row) => row.sessionID)
  for (const id of lineage.sessionIDs) {
    const owners = bySession.get(id)
    if (!owners) continue
    if (owners.length > 1) throw new Error(`Session ${lineage.sessionID} has multiple Task owners at ancestor ${id}`)
    return owners[0]!.id
  }
}

export function taskIDForSession(sessionID: string): string | undefined {
  return Database.readSnapshot(() => taskIDForLineage(sessionLineageIdentity(sessionID)))
}

export function sessionBelongsToTask(sessionID: string, taskID: string): boolean {
  return Database.runOutsideContext(() => taskIDForSession(sessionID) === taskID)
}

export type ExpectedSessionOwner = Readonly<{ kind: "conversation" }> | Readonly<{ kind: "task"; taskID: string }>

export function runtimeExecutionOwner(identity: { taskID: string } | undefined): ExpectedSessionOwner {
  return identity ? { kind: "task", taskID: identity.taskID } : { kind: "conversation" }
}

export type SessionExecutionAuthority =
  | Readonly<{ kind: "conversation"; sessionID: string; projectID: string; directory: string }>
  | Readonly<{ kind: "task"; sessionID: string; projectID: string; taskID: string; directory: string }>

/** Resolve a model-effect owner from durable Session lineage and the explicit occurrence contract. */
export async function resolveSessionExecutionAuthority(input: {
  sessionID: string
  projectID: string
  expected: ExpectedSessionOwner
  /** Fresh worker Session prepared in memory but not yet visible. Its parent
   * lineage remains durable and is validated by the same traversal. */
  pendingSession?: Readonly<{ id: string; projectID: string; parentID?: string; directory: string }>
}): Promise<SessionExecutionAuthority> {
  if (input.pendingSession && input.pendingSession.id !== input.sessionID) {
    throw new Error(
      `Pending Session authority ${input.pendingSession.id} does not match execution Session ${input.sessionID}`,
    )
  }
  const { executionDirectory, taskOwners } = Database.readSnapshot(db => {
    if (input.pendingSession) assertSessionNotDeleted(input.sessionID)
    const chain = sessionPath(input.sessionID, input)
    if (!chain) throw new Error(`Session ${input.sessionID} has no execution directory`)
    // Two owners suffice to reject a non-unique execution authority.
    const taskOwners = db.select({ id: EngineTaskTable.id }).from(EngineTaskTable)
      .where(inArray(EngineTaskTable.session_id, chain.sessionIDs)).limit(2).all()
    return { executionDirectory: path.resolve(chain.leaf.directory), taskOwners }
  })

  if (input.expected.kind === "conversation") {
    if (taskOwners.length > 0) {
      throw new Error(`Session ${input.sessionID} has durable Task ownership but no explicit runtime Task authority`)
    }
    return Object.freeze({
      kind: "conversation",
      sessionID: input.sessionID,
      projectID: input.projectID,
      directory: executionDirectory,
    })
  }

  if (taskOwners.length !== 1 || taskOwners[0]!.id !== input.expected.taskID) {
    throw new Error(
      `Session ${input.sessionID} Task ownership does not equal explicit runtime Task ${input.expected.taskID}`,
    )
  }
  const execution = await resolveTaskProcessExecution({ taskID: input.expected.taskID, cwd: executionDirectory })
  return Object.freeze({
    kind: "task",
    sessionID: input.sessionID,
    projectID: input.projectID,
    taskID: input.expected.taskID,
    directory: execution.kind === "task_native" ? execution.cwd : execution.capsule.cwd,
  })
}

/** Resolve the authoritative current title when `sessionID` is a Task root session. */
export function taskRootTitleForSession(sessionID: string): string | undefined {
  return Database.use((db) =>
    db
      .select({ title: EngineTaskTable.title })
      .from(EngineTaskTable)
      .where(eq(EngineTaskTable.session_id, sessionID))
      .get()?.title,
  )
}

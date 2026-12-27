import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { and, Database, eq } from "@/storage/db"
import { Worktree } from "@/worktree"
import { ProjectTable } from "@/project/project.sql"
import { assertProjectDurableAdmissionOpen } from "@/project/deletion-registry"
import { currentRuntimeProcessOccurrence, type RuntimeProcessOccurrenceObserver } from "@/runtime/process-occurrence"
import { assertWorkspaceOwnership, WorkspaceLifecycleIdentityConflictError } from "./physical-ownership"
import { WorkspaceLifecycleAdmissionTable, WorkspaceTable } from "./workspace.sql"

export const WorkspaceLifecycleAdmissionConflictError = NamedError.create(
  "WorkspaceLifecycleAdmissionConflictError",
  z.object({ projectID: z.string(), workspaceID: z.string(), occurrenceID: z.string(), message: z.string() }),
)

export type CreateAdmission = {
  occurrenceID: string
  projectID: string
  projectGeneration: string
  workspaceID: string
  ownerOccurrenceID: string
  ownerPID: number
  ownerProcessInstanceID: string
}

export function assertCreateAdmission(db: Database.TxOrDb, admission: CreateAdmission): void {
  const row = db
    .select()
    .from(WorkspaceLifecycleAdmissionTable)
    .where(eq(WorkspaceLifecycleAdmissionTable.occurrence_id, admission.occurrenceID))
    .get()
  if (
    !row ||
    row.project_id !== admission.projectID ||
    row.project_generation !== admission.projectGeneration ||
    row.workspace_id !== admission.workspaceID ||
    row.lifecycle !== "creating" ||
    row.authority !== "public" ||
    row.owner_occurrence_id !== admission.ownerOccurrenceID ||
    row.owner_pid !== admission.ownerPID ||
    row.owner_process_instance_id !== admission.ownerProcessInstanceID
  ) {
    throw new WorkspaceLifecycleAdmissionConflictError({
      projectID: admission.projectID,
      workspaceID: admission.workspaceID,
      occurrenceID: admission.occurrenceID,
      message: `Workspace creation admission changed: ${admission.occurrenceID}`,
    })
  }
}

export function assertProjectLifecycleAdmissionsClear(db: Database.TxOrDb, projectID: string): void {
  const row = db
    .select({
      occurrenceID: WorkspaceLifecycleAdmissionTable.occurrence_id,
      workspaceID: WorkspaceLifecycleAdmissionTable.workspace_id,
    })
    .from(WorkspaceLifecycleAdmissionTable)
    .where(
      and(
        eq(WorkspaceLifecycleAdmissionTable.project_id, projectID),
        eq(WorkspaceLifecycleAdmissionTable.authority, "public"),
      ),
    )
    .get()
  if (row) {
    throw new WorkspaceLifecycleAdmissionConflictError({
      projectID,
      workspaceID: "pending",
      occurrenceID: row.occurrenceID,
      message: `Project ${projectID} has admitted public Workspace lifecycle work`,
    })
  }
}

export function acquireCreateAdmission(input: {
  projectID: string
  projectGeneration: string
  workspaceID: string
  occurrenceID: string
  plan?: Worktree.NamedPlan
  observeProcessOccurrence?: RuntimeProcessOccurrenceObserver
}): CreateAdmission {
  const owner = currentRuntimeProcessOccurrence()
  return Database.immediateTransaction((db) => {
    const project = db
      .select({ generation: ProjectTable.generation })
      .from(ProjectTable)
      .where(eq(ProjectTable.id, input.projectID))
      .get()
    if (project?.generation !== input.projectGeneration) {
      throw new WorkspaceLifecycleAdmissionConflictError({
        projectID: input.projectID,
        workspaceID: input.workspaceID,
        occurrenceID: input.occurrenceID,
        message: `Workspace creation Project generation changed: ${input.projectID}`,
      })
    }
    if (!assertProjectDurableAdmissionOpen(db, input.projectID)) {
      throw new WorkspaceLifecycleAdmissionConflictError({
        projectID: input.projectID,
        workspaceID: input.workspaceID,
        occurrenceID: input.occurrenceID,
        message: `Project maintenance admission is closed for Workspace creation`,
      })
    }
    const existingWorkspace = db
      .select({ projectID: WorkspaceTable.project_id })
      .from(WorkspaceTable)
      .where(eq(WorkspaceTable.id, input.workspaceID))
      .get()
    if (existingWorkspace && existingWorkspace.projectID !== input.projectID) {
      throw new WorkspaceLifecycleIdentityConflictError({
        projectID: input.projectID,
        workspaceID: input.workspaceID,
        message: `Workspace ID already belongs to another Project (${existingWorkspace.projectID}): ${input.workspaceID}`,
      })
    }
    if (input.plan) {
      assertWorkspaceOwnership(
        {
          projectID: input.projectID,
          workspaceID: input.workspaceID,
          directory: input.plan.info.directory,
          branch: input.plan.info.branch,
        },
        db,
      )
    }
    const existing = db
      .select()
      .from(WorkspaceLifecycleAdmissionTable)
      .where(eq(WorkspaceLifecycleAdmissionTable.occurrence_id, input.occurrenceID))
      .get()
    if (existing) {
      if (
        existing.project_id !== input.projectID ||
        existing.project_generation !== input.projectGeneration ||
        existing.workspace_id !== input.workspaceID ||
        existing.lifecycle !== "creating" ||
        existing.authority !== "public"
      ) {
        throw new WorkspaceLifecycleAdmissionConflictError({
          projectID: input.projectID,
          workspaceID: input.workspaceID,
          occurrenceID: input.occurrenceID,
          message: `Workspace creation admission has another immutable identity: ${input.occurrenceID}`,
        })
      }
      const sameOwner =
        existing.owner_occurrence_id === owner.occurrenceID &&
        existing.owner_pid === owner.pid &&
        existing.owner_process_instance_id === owner.processInstanceID
      if (!sameOwner) {
        const observed = input.observeProcessOccurrence?.({
          pid: existing.owner_pid,
          processInstanceID: existing.owner_process_instance_id,
          occurrenceID: existing.owner_occurrence_id,
        })
        if (observed !== "dead_or_reused") {
          throw new WorkspaceLifecycleAdmissionConflictError({
            projectID: input.projectID,
            workspaceID: input.workspaceID,
            occurrenceID: input.occurrenceID,
            message: `Workspace creation admission is owned by another live or unknown backend`,
          })
        }
        db.update(WorkspaceLifecycleAdmissionTable)
          .set({
            owner_occurrence_id: owner.occurrenceID,
            owner_pid: owner.pid,
            owner_process_instance_id: owner.processInstanceID,
            time_created: Date.now(),
          })
          .where(eq(WorkspaceLifecycleAdmissionTable.occurrence_id, input.occurrenceID))
          .run()
      }
    } else {
      const conflicting = db
        .select({
          occurrenceID: WorkspaceLifecycleAdmissionTable.occurrence_id,
          projectID: WorkspaceLifecycleAdmissionTable.project_id,
        })
        .from(WorkspaceLifecycleAdmissionTable)
        .where(eq(WorkspaceLifecycleAdmissionTable.workspace_id, input.workspaceID))
        .get()
      if (conflicting) {
        if (conflicting.projectID !== input.projectID) {
          throw new WorkspaceLifecycleIdentityConflictError({
            projectID: input.projectID,
            workspaceID: input.workspaceID,
            message: `Workspace identity is already admitted by another Project (${conflicting.projectID}): ${input.workspaceID}`,
          })
        }
        throw new WorkspaceLifecycleAdmissionConflictError({
          projectID: input.projectID,
          workspaceID: input.workspaceID,
          occurrenceID: input.occurrenceID,
          message: `Workspace identity is already admitted by ${conflicting.occurrenceID}`,
        })
      }
      db.insert(WorkspaceLifecycleAdmissionTable)
        .values({
          occurrence_id: input.occurrenceID,
          project_id: input.projectID,
          project_generation: input.projectGeneration,
          workspace_id: input.workspaceID,
          lifecycle: "creating",
          authority: "public",
          owner_occurrence_id: owner.occurrenceID,
          owner_pid: owner.pid,
          owner_process_instance_id: owner.processInstanceID,
          time_created: Date.now(),
        })
        .run()
    }
    return {
      occurrenceID: input.occurrenceID,
      projectID: input.projectID,
      projectGeneration: input.projectGeneration,
      workspaceID: input.workspaceID,
      ownerOccurrenceID: owner.occurrenceID,
      ownerPID: owner.pid,
      ownerProcessInstanceID: owner.processInstanceID,
    }
  })
}

export function settleCreateAdmission(admission: CreateAdmission): void {
  Database.immediateTransaction((db) => {
    assertCreateAdmission(db, admission)
    db.delete(WorkspaceLifecycleAdmissionTable)
      .where(eq(WorkspaceLifecycleAdmissionTable.occurrence_id, admission.occurrenceID))
      .run()
  })
}

export function listCreateAdmissions(): Array<typeof WorkspaceLifecycleAdmissionTable.$inferSelect> {
  return Database.use((db) =>
    db
      .select()
      .from(WorkspaceLifecycleAdmissionTable)
      .where(eq(WorkspaceLifecycleAdmissionTable.lifecycle, "creating"))
      .all(),
  )
}

export function getCreateAdmission(
  occurrenceID: string,
): typeof WorkspaceLifecycleAdmissionTable.$inferSelect | undefined {
  return Database.use((db) =>
    db
      .select()
      .from(WorkspaceLifecycleAdmissionTable)
      .where(eq(WorkspaceLifecycleAdmissionTable.occurrence_id, occurrenceID))
      .get(),
  )
}

export function settleConflictingCreateAdmission(input: {
  occurrenceID: string
  projectID: string
  workspaceID: string
  observeProcessOccurrence?: RuntimeProcessOccurrenceObserver
}): void {
  const owner = currentRuntimeProcessOccurrence()
  Database.immediateTransaction((db) => {
    const row = db
      .select()
      .from(WorkspaceLifecycleAdmissionTable)
      .where(eq(WorkspaceLifecycleAdmissionTable.occurrence_id, input.occurrenceID))
      .get()
    if (!row) return
    if (row.project_id !== input.projectID || row.workspace_id !== input.workspaceID || row.lifecycle !== "creating") {
      return
    }
    const sameOwner =
      row.owner_occurrence_id === owner.occurrenceID &&
      row.owner_pid === owner.pid &&
      row.owner_process_instance_id === owner.processInstanceID
    if (!sameOwner) {
      const observed = input.observeProcessOccurrence?.({
        pid: row.owner_pid,
        processInstanceID: row.owner_process_instance_id,
        occurrenceID: row.owner_occurrence_id,
      })
      if (observed !== "dead_or_reused") return
    }
    db.delete(WorkspaceLifecycleAdmissionTable)
      .where(eq(WorkspaceLifecycleAdmissionTable.occurrence_id, input.occurrenceID))
      .run()
  })
}

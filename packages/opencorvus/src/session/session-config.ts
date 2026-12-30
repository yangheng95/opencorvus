import { configEffects, sessionExecution } from "@/application/execution"
import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import z from "zod"
import { Config } from "../config/config"
import { Identifier } from "../id/id"
import { Database, NotFoundError, eq, and, isNull } from "../storage/db"
import { SessionTable } from "./session.sql"
import { sessionNotDeletedSql } from "./retention-read"
import { Project } from "../project/project"
import { SessionEvents } from "./events"
import { Instance } from "../project/instance"
import { fn } from "@opencorvus-ai/util/fn"
import { FileDiff as SnapshotFileDiff } from "@/snapshot/types"
import { NamedError } from "@opencorvus-ai/util/error"
import { withKeyedLock } from "@/util/lock"
import {
  TaskPromptProfileImmutableError,
  requireTaskPackageRevisionBinding,
  requireTaskResolvedPackageRevision,
  taskRootOwnsPackageRevisionBinding,
} from "@/engine/task-package-revision-binding"
import { SessionPromptOwner } from "./prompt/owner"
import { assertSessionDeletionAdmissionInTransaction } from "./deletion-cleanup"
import * as SessionOwnership from "./ownership-reader"
import { Info, fromRow } from "./session-tree"
import { publicSessionMetadata } from "./session-model"

export const Event = {
  Created: BusEvent.define(
    "session.created",
    z.object({
      info: Info,
    }),
  ),
  Updated: BusEvent.define(
    "session.updated",
    z.object({
      info: Info,
      titleChanged: z.literal(true).optional(),
      archiveUpdated: z.literal(true).optional(),
    }),
    undefined,
    () => ({ rebuildable: true }),
  ),
  Deleted: BusEvent.define(
    "session.deleted",
    z.object({
      info: Info,
    }),
  ),
  Diff: BusEvent.define(
    "session.diff",
    z.object({
      sessionID: z.string(),
      diff: SnapshotFileDiff.array(),
    }),
  ),
  ConfigChanged: BusEvent.define(
    "config.changed",
    z.object({
      sessionID: z.string(),
    }),
  ),
  Error: SessionEvents.Error,
}

export function normalizeMetadataOverlay(metadata: Info["metadata"]) {
  metadata = publicSessionMetadata(metadata)
  if (metadata?.configOverlay === undefined) return metadata
  return { ...metadata, configOverlay: Config.applyOverlayPatch({}, Config.Overlay.parse(metadata.configOverlay)) }
}

export const readLiveInTransaction = SessionOwnership.readLiveInTransaction

/**
 * A session config overlay (model / prompt / temperature) is owned by the
 * ROOT session only (task root or standalone root) — R5.1 item 2. Child
 * execution sessions run normally but never own a config overlay; they
 * inherit the task-root overlay at resolution time (R5.1 item 5). The
 * settings UI must target the root session, so both GET and PATCH of the
 * session config reject a child session here (single guard, rule 8).
 */
export const SecurityTransitionConflict = NamedError.create(
  "SessionSecurityTransitionConflict",
  z.object({ message: z.string(), sessionID: z.string() }),
)

export const ChildSessionConfigError = NamedError.create(
  "ChildSessionConfigError",
  z.object({
    sessionID: z.string(),
    parentID: z.string(),
    message: z.string(),
  }),
)

import { ArchivedSessionMutationError } from "./archive-target"

export function assertConfigurableRoot(session: Info): void {
  if (session.parentID) {
    throw new ChildSessionConfigError({
      sessionID: session.id,
      parentID: session.parentID,
      message:
        `Session ${session.id} is a child session (parent ${session.parentID}); ` +
        `it does not own a config overlay. Target its root session for model/prompt settings.`,
    })
  }
}

/**
 * Merge `patch` into `session.metadata`, preserving keys not listed in patch.
 * Atomic at row-level (single UPDATE under transaction). Caller-side merges
 * race with concurrent writers; collapse all metadata writes for one session
 * through the same code path to avoid lost updates.
 */
export const MetadataPatchInput = z.object({
  sessionID: Identifier.schema("session"),
  patch: z.record(z.string(), z.unknown()),
})

export function mergeMetadataInTransaction(
  db: Database.TxOrDb,
  input: z.output<typeof MetadataPatchInput> | { sessionID: string; patch: (current: Info) => Record<string, unknown> },
): Info {
  Database.requireActiveTransaction("Session.mergeMetadataInTransaction")
  assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
  const row = db.select().from(SessionTable).where(eq(SessionTable.id, input.sessionID)).get()
  if (!row) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
  const patch = typeof input.patch === "function" ? input.patch(fromRow(row)) : input.patch
  const next = { ...row.metadata, ...normalizeMetadataOverlay(patch) }
  const updated = db
    .update(SessionTable)
    .set({ metadata: next })
    .where(eq(SessionTable.id, input.sessionID))
    .returning()
    .get()!
  const info = fromRow(updated)
  Bus.publishOwnedInTransaction(Event.Updated, { info })
  return info
}

export const mergeMetadata = fn(MetadataPatchInput, async (input) =>
  Database.immediateTransaction((db) => mergeMetadataInTransaction(db, input)),
)

const MergeConfigOverlayInput = z.object({
  sessionID: Identifier.schema("session"),
  patch: z.lazy(() => Config.Overlay),
})

const configOverlayLocks = new Map<string, Promise<unknown>>()

type ValidateOverlay = (base: Config.Info, effective: Config.Info, overlay: Config.Overlay) => Promise<void>

type PreparedConfigOverlayMerge = {
  readonly effective: Config.Info
  readonly base: Config.Info
  readonly overlay: Config.Overlay
  commitInTransaction(db: Database.TxOrDb): Info
}

/**
 * Validate an overlay merge and hand back its synchronous commit, so a
 * caller can bind the overlay write into ITS OWN transaction — the
 * task-message acceptance commits the overlay together with the Message,
 * ingress, attachments and reopen epoch. The commit re-checks the stored
 * overlay inside the transaction, so a prepared merge that lost a race
 * fails the caller's whole transaction instead of committing a stale view.
 */
function assertMutableConfigOverlaySession(session: Info, rejectArchived?: boolean): void {
  if (!rejectArchived || session.time.archived === undefined) return
  throw new ArchivedSessionMutationError({
    sessionID: session.id,
    archivedAt: session.time.archived,
    message: `Session ${session.id} is archived and cannot be modified until restored`,
  })
}

export async function prepareConfigOverlayMergeInProject(input: {
  sessionID: string
  projectID: string
  patch: Config.Overlay | ((current: Readonly<Config.Overlay>) => Config.Overlay)
  validate?: ValidateOverlay
  rejectArchived?: boolean
}): Promise<PreparedConfigOverlayMerge> {
      const initialSession = Database.use((db) => readLiveInTransaction(db, input))
      assertConfigurableRoot(initialSession)
      assertMutableConfigOverlaySession(initialSession, input.rejectArchived)
      const current = Config.parseStoredOverlay(initialSession.metadata?.configOverlay)
      const owningProject = Project.get(input.projectID)
      if (!owningProject) throw new NotFoundError({ message: `Project not found: ${input.projectID}` })
      const capabilityProjectDirectory = owningProject.worktree
      const baseConfig = await Instance.provideProjectIdentity({
        directory: capabilityProjectDirectory,
        fn: () => Config.get(),
      })
      const patch = typeof input.patch === "function" ? input.patch(current) : input.patch
      let preview = Config.previewOverlayUpdate(baseConfig, current, patch)
      const { modelOnlyVariantClearCandidates } = await import("@/config/model-references")
      const clearCandidates = modelOnlyVariantClearCandidates(patch, current as never)
      const clearCandidateKeys = new Set(clearCandidates.map((segments) => segments.join(".")))
      const unsupportedVariantPaths: string[][] = []
      if (
        clearCandidates.length > 0 &&
        !(await configEffects
          .get()
          .validateModels(preview.effective, "configOverlay", "project", clearCandidateKeys, unsupportedVariantPaths))
      ) {
        const clearedPatch = structuredClone(patch) as Record<string, unknown>
        for (const variantPath of unsupportedVariantPaths) {
          let cursor: Record<string, unknown> = clearedPatch
          for (const segment of variantPath.slice(0, -1)) {
            const next = cursor[segment]
            if (!next || typeof next !== "object" || Array.isArray(next)) {
              cursor[segment] = {}
            }
            cursor = cursor[segment] as Record<string, unknown>
          }
          cursor[variantPath[variantPath.length - 1]!] = null
        }
        preview = Config.previewOverlayUpdate(baseConfig, current, clearedPatch as typeof patch)
      }
      const { nextOverlay, effective } = preview
      if (input.validate) await input.validate(baseConfig, effective, nextOverlay)
      const currentProfileID = current.prompt_profile?.active ?? baseConfig.prompt_profile.active
      const nextProfileID = effective.prompt_profile.active
      const engineSql = await import("@/engine/engine.sql")
      const initialTask = Database.use((db) =>
        db
          .select({ id: engineSql.EngineTaskTable.id })
          .from(engineSql.EngineTaskTable)
          .where(
            and(
              eq(engineSql.EngineTaskTable.session_id, input.sessionID),
              eq(engineSql.EngineTaskTable.project_id, input.projectID),
            ),
          )
          .get(),
      )
      const assertPinnedTaskProfile = (taskID: string, db?: Database.TxOrDb) => {
        const pinnedPackageRevision = requireTaskPackageRevisionBinding(taskID, db)
        if (nextProfileID === pinnedPackageRevision.id) return
        throw new TaskPromptProfileImmutableError({
          message: `Task ${taskID} is permanently bound to expert squad ${pinnedPackageRevision.id}`,
          taskID,
          pinnedPackageRevision,
          requestedProfileID: nextProfileID,
        })
      }
      if (initialTask) assertPinnedTaskProfile(initialTask.id)
      if (patch.skill_mounts !== undefined || currentProfileID !== nextProfileID) {
        await sessionExecution.get().validateMounts({
          projectDirectory: capabilityProjectDirectory,
          config: effective,
          packageRevision: initialTask ? requireTaskResolvedPackageRevision(initialTask.id) : undefined,
        })
      }
      // Process liveness is sampled outside the writer lock. Recheck both
      // generation and current input inside the same transaction as the patch.
      const security = Config.hasSecurityOverlay(patch)
      const observed = security ? SessionPromptOwner.observeCurrent(input.sessionID) : undefined
      return {
        effective,
        base: baseConfig,
        overlay: nextOverlay,
        commitInTransaction(db: Database.TxOrDb): Info {
        assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
        const row = db
          .select()
          .from(SessionTable)
          .where(and(eq(SessionTable.id, input.sessionID), eq(SessionTable.project_id, input.projectID)))
          .get()
        if (!row) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
        const session = fromRow(row)
        assertConfigurableRoot(session)
        assertMutableConfigOverlaySession(session, input.rejectArchived)
        if (security) {
          const execution = SessionPromptOwner.activeExecutionForObservedOwnerInTransaction(db, session.id, observed)
          if (!execution.stable || execution.active) {
            throw new SecurityTransitionConflict({
              sessionID: session.id,
              message: "Session security cannot change during execution or ownership transfer",
            })
          }
        }
        const transactionStored = Config.parseStoredOverlay(session.metadata?.configOverlay)
        if (JSON.stringify(transactionStored) !== JSON.stringify(current)) {
          throw new Error(`Session config overlay changed while validating ${input.sessionID}.`)
        }
        const task = db
          .select({ id: engineSql.EngineTaskTable.id })
          .from(engineSql.EngineTaskTable)
          .where(
            and(
              eq(engineSql.EngineTaskTable.session_id, input.sessionID),
              eq(engineSql.EngineTaskTable.project_id, input.projectID),
            ),
          )
          .get()
        if (task) {
          assertPinnedTaskProfile(task.id, db)
        }
        const committedOverlay = task
          ? Config.Overlay.parse({
              ...nextOverlay,
              prompt_profile: { active: nextProfileID },
            })
          : nextOverlay
        const metadata = {
          ...((row.metadata ?? {}) as Record<string, unknown>),
          configOverlay: committedOverlay,
        }
        const updated = db
          .update(SessionTable)
          .set({ metadata, time_updated: Date.now() })
          .where(and(eq(SessionTable.id, input.sessionID), eq(SessionTable.project_id, input.projectID)))
          .returning()
          .get()!
        const info = fromRow(updated)
        Bus.publishOwnedInTransaction(Event.Updated, { info })
        Bus.publishOwnedInTransaction(Event.ConfigChanged, { sessionID: input.sessionID })
        return info
        },
      }
}

const ProjectOverlayInput = MergeConfigOverlayInput.extend({
  projectID: z.string().min(1),
  rejectArchived: z.boolean().optional(),
})

export async function mergeConfigOverlayInProject(raw: z.input<typeof ProjectOverlayInput>, validate?: ValidateOverlay) {
  const input = ProjectOverlayInput.parse(raw)
  const lockKey = `${input.projectID}:${input.sessionID}`
  return withKeyedLock(configOverlayLocks, lockKey, async () => {
    const prepared = await prepareConfigOverlayMergeInProject({ ...input, validate })
    const session = Database.immediateTransaction((db) => prepared.commitInTransaction(db))
    return { session, effective: prepared.effective }
  })
}

/** Repair an unfrozen root under the same session owner used by overlay edits. */
export async function replaceRootPromptProfile(
  sessionID: string,
  from: string,
  to: string,
  options?: { clearSkillMounts?: boolean },
) {
  const identity = { sessionID, projectID: Instance.project.id }
  return withKeyedLock(configOverlayLocks, `${identity.projectID}:${sessionID}`, async () => {
    if (taskRootOwnsPackageRevisionBinding(identity)) return false
    let changed = false
    const prepared = await prepareConfigOverlayMergeInProject({
      ...identity,
      patch: (current) => {
        const hasProfile = current.prompt_profile?.active === from
        const hasMounts =
          options?.clearSkillMounts === true &&
          Boolean(current.skill_mounts && Object.hasOwn(current.skill_mounts, from))
        changed = hasProfile || hasMounts
        if (!changed) return {}
        return {
          ...(hasProfile ? { prompt_profile: { active: to } } : {}),
          ...(hasMounts ? { skill_mounts: { [from]: null } } : {}),
        }
      },
    })
    if (!changed) return false
    return Database.immediateTransaction((db) => {
      if (taskRootOwnsPackageRevisionBinding(identity)) return false
      prepared.commitInTransaction(db)
      return true
    })
  })
}

export const mergeConfigOverlay = fn(MergeConfigOverlayInput, async (input) => {
  const { session } = await mergeConfigOverlayInProject({ ...input, projectID: Instance.project.id })
  return session
})

export function listLiveRootSessionSkillMounts(projectID = Instance.project.id): Array<{
  sessionID: string
  projectID: string
  skillMounts: NonNullable<Config.Overlay["skill_mounts"]>
}> {
  return Database.use((db) => {
    const rows = db
      .select({ id: SessionTable.id, project_id: SessionTable.project_id, metadata: SessionTable.metadata })
      .from(SessionTable)
      .where(
        and(
          eq(SessionTable.project_id, projectID),
          isNull(SessionTable.parent_id),
          sessionNotDeletedSql(SessionTable.id),
        ),
      )
      .all()
    const result: Array<{
      sessionID: string
      projectID: string
      skillMounts: NonNullable<Config.Overlay["skill_mounts"]>
    }> = []
    for (const row of rows) {
      const overlay = Config.parseStoredOverlay(row.metadata?.configOverlay)
      if (!overlay.skill_mounts || Object.keys(overlay.skill_mounts).length === 0) continue
      result.push({
        sessionID: row.id,
        projectID: row.project_id,
        skillMounts: overlay.skill_mounts,
      })
    }
    return result
  })
}

/**
 * Atomically reconcile a live root session's `configOverlay.skill_mounts` under
 * the same per-session overlay lock used by user edits. Used by recoverable
 * Skill removal to prune obsolete bindings and roll back cleanly on failure
 * without disturbing historical messages or execution records.
 */
export async function reconcileSessionSkillMountsInProject(input: {
  sessionID: string
  projectID: string
  computePatch: (current: Config.Overlay) => Config.Overlay | undefined
}): Promise<boolean> {
  const lockKey = `${input.projectID}:${input.sessionID}`
  return withKeyedLock(configOverlayLocks, lockKey, async () =>
    Database.immediateTransaction((db) => {
      const row = db
        .select()
        .from(SessionTable)
        .where(
          and(
            eq(SessionTable.id, input.sessionID),
            eq(SessionTable.project_id, input.projectID),
            isNull(SessionTable.parent_id),
            sessionNotDeletedSql(SessionTable.id),
          ),
        )
        .get()
      if (!row) return false
      const current = Config.parseStoredOverlay(row.metadata?.configOverlay)
      const patch = input.computePatch(current)
      if (!patch || Object.keys(patch).length === 0) return false
      const nextOverlay = Config.applyOverlayPatch(current, Config.Overlay.parse(patch))
      if (JSON.stringify(nextOverlay) === JSON.stringify(current)) return false
      const metadata = {
        ...((row.metadata ?? {}) as Record<string, unknown>),
        configOverlay: nextOverlay,
      }
      const updated = db
        .update(SessionTable)
        .set({ metadata, time_updated: Date.now() })
        .where(and(eq(SessionTable.id, input.sessionID), eq(SessionTable.project_id, input.projectID)))
        .returning()
        .get()!
      const info = fromRow(updated)
      Bus.publishOwnedInTransaction(Event.Updated, { info })
      Bus.publishOwnedInTransaction(Event.ConfigChanged, { sessionID: input.sessionID })
      return true
    }),
  )
}

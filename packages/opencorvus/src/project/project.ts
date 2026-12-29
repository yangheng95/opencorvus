import * as registration from "./registration-authority"
import { acquireRegistrationAdmissions, capturePhysicalRegistrationAuthority } from "./registration-authority"
import { projectLifecycle } from "@/application/execution"
import { ProjectInstanceContext, ProjectReplayContext } from "./instance-context"
import { isWellFormedUnicode, LONE_SURROGATE_MESSAGE } from "@/util/unicode-schema"
import z from "zod"
import { Filesystem } from "../util/filesystem"
import path from "path"
import { lstat } from "node:fs/promises"
import { decodeText } from "@opencorvus-ai/util/text-decoding"
import { randomUUID } from "crypto"
import { and, Database, eq, NotFoundError } from "../storage/db"
import { ProjectMaintenanceFenceTable, ProjectTable, registeredProject } from "./project.sql"
import { Flag } from "@/flag/flag"
import { fn } from "@opencorvus-ai/util/fn"
import { iife } from "@/util/iife"
import { GlobalBus } from "@/bus/global"
import { hostGit as git } from "../util/git"
import { Glob } from "../util/glob"
import { whichAsync } from "@/util/which"
import { assertProjectDeletionCleanupAdmissionOpen } from "./deletion-cleanup-admission"
import { ProjectDirectoryAdmission } from "./directory-admission"
import { SkillReadDiagnostics } from "@/skill/read-diagnostics"
import { log } from "./project-contracts"
import { assertDirectoryIntegrity, findExactWorktreeRow, discoverGitDirectory, identify, resolveNonGitDirectoryIdentity, sameDirectoryList, isMissingPathError, comparePath } from "./project-identity"
import { findByRegisteredSandbox, assertRegistryAdmissionOpen, assertRegisteredDirectoryAvailable, launchDirectory, explicitLaunchProjectDirectory, immediateDirectories, projectName, hasOpenCorvusMarker } from "./project-registry"
import * as ProjectRegistry from "./project-registry"
import * as ProjectContracts from "./project-contracts"
import * as ProjectIdentity from "./project-identity"
import * as projectSandboxes from "./project-sandboxes"
import { ProjectRuntimePaths } from "./runtime-paths"

export namespace Project {
  export const DurableAdmissionClosedError = ProjectRegistry.DurableAdmissionClosedError
  export const assertDurableAdmissionOpen = ProjectRegistry.assertDurableAdmissionOpen
  export const assertDirectoryOwnerAdmissionOpen = ProjectRegistry.assertDirectoryOwnerAdmissionOpen
  export const DirectoryIntegrityError = ProjectContracts.DirectoryIntegrityError
  export const DirectoryOccurrenceChangedError = ProjectContracts.DirectoryOccurrenceChangedError
  export const GitDiscoveryError = ProjectContracts.GitDiscoveryError
  export const RegisteredDirectoryConflictError = ProjectContracts.RegisteredDirectoryConflictError
  export const DuplicateWorktreeIdentityError = ProjectContracts.DuplicateWorktreeIdentityError
  export const directoryProjectID = ProjectIdentity.directoryProjectID
  export const inspectWorkspaceDirectory = ProjectIdentity.inspectWorkspaceDirectory
  export const worktreeBoundary = ProjectIdentity.worktreeBoundary
  export const samePath = ProjectIdentity.samePath
  export const sameFilesystemLocation = ProjectIdentity.sameFilesystemLocation
  export const localGitDirectory = ProjectIdentity.localGitDirectory
  export const WorktreeIdentityConflictError = ProjectIdentity.WorktreeIdentityConflictError
  export type WorktreeIdentityConflictError = ProjectIdentity.WorktreeIdentityConflictError
  export const isGitRepo = ProjectIdentity.isGitRepo
  export const Info = ProjectContracts.Info
  export type Info = ProjectContracts.Info
  export const InitGitResult = ProjectContracts.InitGitResult
  export const DiscoveredProject = ProjectContracts.DiscoveredProject
  export type DiscoveredProject = ProjectContracts.DiscoveredProject
  export const Discovery = ProjectContracts.Discovery
  export type Discovery = ProjectContracts.Discovery
  export const Event = ProjectContracts.Event
  export const fromRow = ProjectContracts.fromRow
  export const replayOwner = ProjectRegistry.replayOwner
  export const isReplay = ProjectRegistry.isReplay
  export const list = ProjectRegistry.list
  export const registeredDirectories = ProjectRegistry.registeredDirectories
  export const findByRegisteredDirectory = ProjectRegistry.findByRegisteredDirectory
  export const occurrence = ProjectRegistry.occurrence
  export const get = ProjectRegistry.get
  export const sandboxes = ProjectRegistry.sandboxes

  type DiscoveryCommitHook = (input: {
    projectID: string
    directory: string
    proposedSandbox?: string
  }) => void | Promise<void>
  let beforeDiscoveryCommit: DiscoveryCommitHook | undefined
  let afterDiscoveryAdmission: DiscoveryCommitHook | undefined

  export namespace TestHooks {
    export function installBeforeDiscoveryCommit(hook: DiscoveryCommitHook) {
      const previous = beforeDiscoveryCommit
      beforeDiscoveryCommit = hook
      return {
        [Symbol.dispose]() {
          if (beforeDiscoveryCommit === hook) beforeDiscoveryCommit = previous
        },
      }
    }

    export function installAfterDiscoveryAdmission(hook: DiscoveryCommitHook) {
      const previous = afterDiscoveryAdmission
      afterDiscoveryAdmission = hook
      return {
        [Symbol.dispose]() {
          if (afterDiscoveryAdmission === hook) afterDiscoveryAdmission = previous
        },
      }
    }
  }

  export const ownershipProjection = registration.ownershipProjection

  export async function fromDirectory(
    directory: string,
    options: {
      blockedProjectIDs?: ReadonlySet<string>
      replayRunID?: string
      persistRegistration?: boolean
      commitInTransaction?: (
        db: Database.TxOrDb,
        project: { id: string; generation: string; worktree: string; timeCreated: number },
      ) => void
    } = {},
  ) {
    await assertDirectoryIntegrity(directory)
    log.info("fromDirectory", { directory })
    const discoveredOccurrence = await ProjectDirectoryAdmission.observeDirectory(directory)

    const discoverIdentity = () =>
      iife(async () => {
        const dotgit = path.join(directory, ".git")
        const repository = await discoverGitDirectory(directory)
        const registered = findByRegisteredSandbox(directory)
        if (registered) {
          if (
            repository &&
            !samePath(repository.worktree, registered.project.worktree) &&
            !(await sameFilesystemLocation(repository.worktree, registered.project.worktree))
          ) {
            const independentID = await SkillReadDiagnostics.phase("project.identity.resolve", () =>
              identify(repository.common, repository.worktree),
            )
            const projectIDs = [...new Set([independentID, registered.project.id])].sort()
            throw new RegisteredDirectoryConflictError({
              directory: path.resolve(directory),
              projectIDs,
              message: `Directory ${path.resolve(directory)} is an independent Git repository (${independentID}), but is still registered as a sandbox of Project ${registered.project.id}`,
            })
          }
          await findExactWorktreeRow(registered.project.worktree)
          return {
            id: registered.project.id,
            sandbox: registered.directory,
            worktree: registered.project.worktree,
          }
        }

        // Note (W2-V32): a previous version auto-ran `git init` here when the
        // directory was a non-git subfolder of an existing parent repo (the old
        // `(await initRepo(directory))` branch). That silently materialized a
        // sub-repo as a side effect of *any* request reaching Project.fromDirectory
        // — which violated rule 7 (no fallback) and made the darwin 500-storm
        // possible (cwd-fallback sites would init repos in unintended locations).
        // We now leave non-git subfolders as non-git: callers that need a
        // working tree throw WorktreeNotGitError and the overlay drives an
        // explicit user-confirmed init via POST /project/current/init-git.
        if (repository) {
          const { sandbox, worktree, common } = repository
          const id = await SkillReadDiagnostics.phase("project.identity.resolve", () => identify(common, worktree))
          const existing = await findExactWorktreeRow(worktree)
          if (existing && existing.id === id) {
            const canonicalSandbox =
              samePath(sandbox, existing.worktree) || (await sameFilesystemLocation(sandbox, existing.worktree))
                ? existing.worktree
                : sandbox
            return {
              id,
              sandbox: canonicalSandbox,
              worktree: existing.worktree,
            }
          }

          return {
            id,
            sandbox,
            worktree,
          }
        }

        const resolved = await resolveNonGitDirectoryIdentity({ directory, dotgit })
        const existing = await findExactWorktreeRow(resolved.worktree)
        if (existing && existing.id === resolved.id) {
          return {
            id: resolved.id,
            sandbox: existing.worktree,
            worktree: existing.worktree,
          }
        }
        return resolved
      })
    const data = await SkillReadDiagnostics.phase("project.identity.initial", async () => {
      const registered = list().find((project) => samePath(project.worktree, directory))
      if (!registered) return discoverIdentity()
      // A durable worktree supplies only the candidate whose admission is
      // acquired below. Keep physical duplicate detection before any marker
      // write; the complete current Git identity is still read under admission.
      const current = await findExactWorktreeRow(directory)
      if (!current || current.id !== registered.id) {
        throw new DirectoryOccurrenceChangedError({
          directory,
          message: `Registered Project ownership changed before directory admission: ${directory}`,
        })
      }
      return { id: current.id, sandbox: directory, worktree: directory }
    })
    if (options.persistRegistration === false && !findByRegisteredDirectory(directory)) {
      if (options.blockedProjectIDs?.has(data.id)) {
        throw new DurableAdmissionClosedError({
          projectID: data.id,
          message: `Project ${data.id} discovery was admitted while deletion was in progress`,
        })
      }
      await assertProjectDeletionCleanupAdmissionOpen(data.id)
      Database.use((db) => assertRegistryAdmissionOpen(db, data.id))
      const existingRow = Database.use((db) => db.select().from(ProjectTable).where(eq(ProjectTable.id, data.id)).get())
      if (!existingRow) {
        const resolvedAt = Date.now()
        const ephemeral: Info = {
          id: data.id,
          worktree: data.worktree,
          sandboxes: [],
          time: { created: resolvedAt, updated: resolvedAt },
        }
        return { project: ephemeral, sandbox: data.sandbox, generation: randomUUID(), persisted: false }
      }
    }
    // An abandoned reset owns a child namespace that would otherwise close
    // registration of the whole Project. Its domain settles exact dead owners
    // from durable evidence before this new registration is admitted.
    await projectLifecycle.get().recoverResets({ projectID: data.id, directory })
    const proposedSandbox =
      data.sandbox !== data.worktree && !(await sameFilesystemLocation(data.sandbox, data.worktree))
        ? data.sandbox
        : undefined
    // This hook models a peer registry writer between the initial discovery
    // and admission. It is deliberately outside the non-reentrant lock; the
    // lock-internal hook below exists for tests that must hold exact admission.
    await beforeDiscoveryCommit?.({ projectID: data.id, directory, proposedSandbox })
    const physicalRegistration = await SkillReadDiagnostics.phase("project.registry.capture", () =>
      capturePhysicalRegistrationAuthority(data.id, [data.worktree, ...(proposedSandbox ? [proposedSandbox] : [])]),
    )

    const inheritedAdmission = ProjectDirectoryAdmission.current()
    if (
      inheritedAdmission &&
      inheritedAdmission.kind === "registration" &&
      inheritedAdmission.directoryKey === (await ProjectDirectoryAdmission.key(directory))
    ) {
      const admittedOccurrence = await ProjectDirectoryAdmission.observeDirectory(directory)
      if (
        !inheritedAdmission.occurrence ||
        !ProjectDirectoryAdmission.sameOccurrence(discoveredOccurrence, inheritedAdmission.occurrence) ||
        !ProjectDirectoryAdmission.sameOccurrence(inheritedAdmission.occurrence, admittedOccurrence)
      ) {
        throw new DirectoryOccurrenceChangedError({
          directory,
          message: `Project directory occurrence changed during inherited durable admission: ${directory}`,
        })
      }
      await physicalRegistration.revalidate()
      await assertDirectoryIntegrity(directory)
      const admittedIdentity = await discoverIdentity()
      if (
        admittedIdentity.id !== data.id ||
        !samePath(admittedIdentity.sandbox, data.sandbox) ||
        !samePath(admittedIdentity.worktree, data.worktree)
      ) {
        throw new DirectoryOccurrenceChangedError({
          directory,
          message: `Project directory identity changed during inherited durable admission: ${directory}`,
        })
      }
      return Database.immediateTransaction((db) => {
        ProjectDirectoryAdmission.assertOwned(db, inheritedAdmission)
        assertRegistryAdmissionOpen(db, data.id)
        const row = db.select().from(ProjectTable).where(eq(ProjectTable.id, data.id)).get()
        if (!row || !samePath(row.worktree, data.worktree)) {
          throw new WorktreeIdentityConflictError({
            projectID: data.id,
            existingWorktree: row?.worktree ?? "",
            nextWorktree: data.worktree,
          })
        }
        if (proposedSandbox && !row.sandboxes.some((sandbox) => samePath(sandbox, proposedSandbox))) {
          throw new Error(`Project sandbox was not published under inherited admission: ${proposedSandbox}`)
        }
        const result = fromRow(row)
        options.commitInTransaction?.(db, {
          id: result.id,
          generation: row.generation,
          worktree: result.worktree,
          timeCreated: result.time.created,
        })
        return { project: result, sandbox: data.sandbox, generation: row.generation, persisted: true }
      })
    }

    const registrationDirectories = [directory, data.worktree, ...(proposedSandbox ? [proposedSandbox] : [])]
    return ProjectDirectoryAdmission.runRegistration(registrationDirectories, async () => {
      const registrations = await SkillReadDiagnostics.phase("project.registry.acquire", () =>
        acquireRegistrationAdmissions(registrationDirectories),
      )
      let settled = false
      try {
        await SkillReadDiagnostics.phase("project.registry.revalidate", () => physicalRegistration.revalidate())
        // Identity discovery may perform git IO before admission, but every fact
        // that authorizes the durable row is revalidated after this backend owns
        // the same cross-process lock as abandoned-directory reclamation.
        await assertDirectoryIntegrity(directory)
        const [admittedOccurrence, admittedIdentity] = await Promise.all([
          ProjectDirectoryAdmission.observeDirectory(directory),
          SkillReadDiagnostics.phase("project.identity.admitted", discoverIdentity),
        ])
        if (
          !ProjectDirectoryAdmission.sameOccurrence(discoveredOccurrence, admittedOccurrence) ||
          admittedIdentity.id !== data.id ||
          !samePath(admittedIdentity.sandbox, data.sandbox) ||
          !samePath(admittedIdentity.worktree, data.worktree)
        ) {
          throw new DirectoryOccurrenceChangedError({
            directory,
            message: `Project directory occurrence or Git identity changed while discovery waited for admission: ${directory}`,
          })
        }
        const row = Database.use((db) => db.select().from(ProjectTable).where(eq(ProjectTable.id, data.id)).get())
        if (
          row &&
          !samePath(row.worktree, data.worktree) &&
          !(await sameFilesystemLocation(row.worktree, data.worktree))
        ) {
          throw new WorktreeIdentityConflictError({
            projectID: data.id,
            existingWorktree: row.worktree,
            nextWorktree: data.worktree,
          })
        }
        // Durable sandbox membership is ownership, not a reachability cache.
        // Resolve only the candidate introduced by this request outside the DB
        // transaction. The transaction re-reads the current authority and unions
        // this candidate into that latest row; it never writes a stale snapshot.
        if (options.blockedProjectIDs?.has(data.id)) {
          throw new DurableAdmissionClosedError({
            projectID: data.id,
            message: `Project ${data.id} discovery was admitted while deletion was in progress`,
          })
        }
        await assertProjectDeletionCleanupAdmissionOpen(data.id)
        Database.use((db) => assertRegistryAdmissionOpen(db, data.id))
        await afterDiscoveryAdmission?.({ projectID: data.id, directory, proposedSandbox })

        let committed!: { result: Info; changed: boolean; generation: string; persisted: boolean }
        ProjectDirectoryAdmission.settleMany(registrations, (db) => {
          assertRegistryAdmissionOpen(db, data.id)
          const currentRow = db.select().from(ProjectTable).where(eq(ProjectTable.id, data.id)).get()
          if (options.persistRegistration === false && !currentRow) {
            const resolvedAt = Date.now()
            const ephemeral: Info = {
              id: data.id,
              worktree: data.worktree,
              sandboxes: [],
              time: { created: resolvedAt, updated: resolvedAt },
            }
            committed = { result: ephemeral, changed: false, generation: randomUUID(), persisted: false }
            return
          }
          if(currentRow?.replay_run_id && ProjectReplayContext.current()?.runID!==currentRow.replay_run_id)
            throw new Error("A replay project requires its owning execution")
          if (currentRow && options.replayRunID && currentRow.replay_run_id !== options.replayRunID) {
            throw new Error("A replay requires its own isolated project generation")
          }
          const resolvedAt = Date.now()
          const current: Info = currentRow
            ? fromRow(currentRow)
            : {
                id: data.id,
                worktree: data.worktree,
                sandboxes: [],
                time: { created: resolvedAt, updated: resolvedAt },
              }
          const sandboxes = [...current.sandboxes]
          if (proposedSandbox && !sandboxes.some(sandbox => samePath(sandbox, proposedSandbox))) sandboxes.push(proposedSandbox)
          const needsRegistration =
            !currentRow || current.worktree !== data.worktree || !sameDirectoryList(current.sandboxes, sandboxes)
          const changed = options.persistRegistration === false ? false : needsRegistration
          const generation = currentRow?.generation ?? randomUUID()
          const result: Info = {
            ...current,
            worktree: data.worktree,
            sandboxes,
            time: { ...current.time, updated: changed ? resolvedAt : current.time.updated },
          }
          if (!changed) {
            options.commitInTransaction?.(db, {
              id: result.id,
              generation,
              worktree: result.worktree,
              timeCreated: result.time.created,
            })
            committed = { result, changed, generation, persisted: Boolean(currentRow) && !needsRegistration }
            return
          }

          const projects = db
            .select()
            .from(ProjectTable)
            .where(registeredProject)
            .all()
            .map((candidate) => fromRow(candidate))
          for (const directory of [result.worktree, ...result.sandboxes]) {
            assertRegisteredDirectoryAvailable(result.id, directory, projects)
          }
          if (currentRow) {
            db.update(ProjectTable)
              .set({ worktree: result.worktree, time_updated: result.time.updated, sandboxes: result.sandboxes })
              .where(eq(ProjectTable.id, result.id))
              .run()
          } else {
            db.insert(ProjectTable)
              .values({
                id: result.id,
                generation,
                worktree: result.worktree,
                replay_run_id: options.replayRunID,
                name: result.name,
                icon_url: result.icon?.url,
                icon_color: result.icon?.color,
                time_created: result.time.created,
                time_updated: result.time.updated,
                time_pinned: result.time.pinned,
                time_initialized: result.time.initialized,
                sandboxes: result.sandboxes,
                commands: result.commands,
              })
              .run()
          }
          options.commitInTransaction?.(db, {
            id: result.id,
            generation,
            worktree: result.worktree,
            timeCreated: result.time.created,
          })
          committed = { result, changed, generation, persisted: true }
        })
        settled = true
        const result = committed.result
        if (options.replayRunID) {
          return { project: result, sandbox: data.sandbox, generation: committed.generation, persisted: committed.persisted }
        }
        if (committed.persisted && Flag.OPENCORVUS_EXPERIMENTAL_ICON_DISCOVERY) {
          void discoverIcon(result, committed.generation).catch(error =>
            log.warn("Project icon discovery failed", { projectID: result.id, error: String(error) }))
        }
        if (!committed.changed) {
          return { project: result, sandbox: data.sandbox, generation: committed.generation, persisted: committed.persisted }
        }
        GlobalBus.emit("event", {
          payload: {
            type: Event.Updated.type,
            properties: result,
          },
        })
        return { project: result, sandbox: data.sandbox, generation: committed.generation, persisted: committed.persisted }
      } finally {
        if (!settled) ProjectDirectoryAdmission.settleMany(registrations, () => undefined)
      }
    })
  }

  function writeAttributes(id: string, patch: Partial<Pick<ProjectContracts.Row,
    "time_initialized" | "time_pinned" | "name" | "icon_url" | "icon_color" | "commands" | "time_updated">>,
    generation?: string, worktree?: string, expectedIconURL?: string | null) {
    const instance = ProjectInstanceContext.tryUse()
    const expected = generation ?? (instance?.project.id === id ? instance.projectGeneration : undefined)
    return Database.immediateTransaction(db => {
      const row = db.select().from(ProjectTable).where(and(eq(ProjectTable.id, id), registeredProject)).get()
      if (!row) throw new NotFoundError({ message: `Project not found: ${id}` })
      assertRegistryAdmissionOpen(db, id)
      if ((expected && row.generation !== expected) || (worktree && row.worktree !== worktree)) {
        throw new DirectoryOccurrenceChangedError({
          directory: worktree ?? row.worktree, message: `Project ${id} occurrence changed before attribute update`,
        })
      }
      if (expectedIconURL !== undefined && row.icon_url !== expectedIconURL) return fromRow(row)
      const updated = db.update(ProjectTable).set({ ...patch, time_updated: patch.time_updated ?? row.time_updated })
        .where(and(eq(ProjectTable.id, id), eq(ProjectTable.generation, row.generation), registeredProject)).returning().get()
      if (!updated) throw new NotFoundError({ message: `Project not found: ${id}` })
      const data = fromRow(updated)
      Database.effect(() => {
        GlobalBus.emit("event", {
          directory: data.worktree,
          payload: { type: Event.Updated.type, properties: data },
        })
      })
      return data
    })
  }

  export async function discover(input: Info) {
    const observed = occurrence(input.id)
    if (!observed) throw new NotFoundError({ message: `Project not found: ${input.id}` })
    return discoverIcon(input, observed.generation)
  }

  async function discoverIcon(input: Info, generation: string) {
    if (!isGitRepo(input.worktree)) return
    const expectedIconURL = input.icon?.url ?? null
    if (expectedIconURL) return
    const matches = await Glob.scan("**/favicon.{ico,png,svg,jpg,jpeg,webp}", {
      cwd: input.worktree,
      absolute: true,
      include: "file",
    })
    const shortest = matches.sort((a, b) => a.length - b.length)[0]
    if (!shortest) return
    const buffer = await Filesystem.readBytes(shortest)
    const base64 = buffer.toString("base64")
    const mime = Filesystem.mimeType(shortest) || "image/png"
    const url = `data:${mime};base64,${base64}`
    writeAttributes(input.id, { icon_url: url, time_updated: Date.now() }, generation, input.worktree, expectedIconURL)
  }

  export async function completeInitialization(id: string) {
    const { project, projectGeneration, worktree } = ProjectInstanceContext.use()
    if (project.id !== id) throw new Error("Project initialization belongs to another project")
    const instructions = path.join(worktree, "AGENTS.md")
    try {
      if (!(await lstat(instructions)).isFile()) throw new Error("Expected a regular file")
      const content = decodeText(await Filesystem.readBytes(instructions), undefined, { fatal: true })
      if (!content.trim() || content.includes("\0")) throw new Error("Expected non-empty text")
    } catch (cause) {
      throw new Error(`Project initialization requires a readable, non-empty AGENTS.md at ${instructions}`, { cause })
    }
    return writeAttributes(id, { time_initialized: Date.now() }, projectGeneration, project.worktree)
  }

  export function relocate(
    input: {
      projectID: string
      operationID: string
      expectedGeneration: string
      expectedWorktree: string
      worktree: string
      name: string
      sandboxes: string[]
      directoryAdmission: ProjectDirectoryAdmission.Token
    },
    db: Database.TxOrDb,
  ) {
    assertPromotionFenceOwned(db, input, "promotion_commit")
    ProjectDirectoryAdmission.assertOwned(db, input.directoryAdmission)
    if (input.directoryAdmission.directoryKey !== ProjectDirectoryAdmission.keySync(input.worktree)) {
      throw new Error(`Project relocation directory admission does not own ${input.worktree}`)
    }
    const projects = db
      .select()
      .from(ProjectTable)
      .where(registeredProject)
      .all()
      .map((candidate) => fromRow(candidate))
    for (const directory of [input.worktree, ...input.sandboxes]) {
      assertRegisteredDirectoryAvailable(input.projectID, directory, projects)
    }
    const row = db
      .update(ProjectTable)
      .set({
        worktree: input.worktree,
        name: input.name,
        sandboxes: input.sandboxes,
        time_updated: Date.now(),
      })
      .where(
        and(
          eq(ProjectTable.id, input.projectID),
          eq(ProjectTable.generation, input.expectedGeneration),
          eq(ProjectTable.worktree, input.expectedWorktree),
        ),
      )
      .returning()
      .get()
    if (!row)
      throw new Error(`Project relocation fence rejected ${input.projectID}: generation or expected worktree changed`)
    return fromRow(row)
  }

  export function restoreRelocation(
    input: {
      projectID: string
      operationID: string
      expectedGeneration: string
      expectedWorktree: string
      worktree: string
      name: string | null
      sandboxes: string[]
      timeUpdated: number
      directoryAdmission: ProjectDirectoryAdmission.Token
    },
    db: Database.TxOrDb,
  ) {
    assertPromotionFenceOwned(db, input, "promotion_commit")
    ProjectDirectoryAdmission.assertOwned(db, input.directoryAdmission)
    if (input.directoryAdmission.directoryKey !== ProjectDirectoryAdmission.keySync(input.worktree)) {
      throw new Error(`Project relocation restore admission does not own ${input.worktree}`)
    }
    const projects = db
      .select()
      .from(ProjectTable)
      .where(registeredProject)
      .all()
      .map((candidate) => fromRow(candidate))
    for (const directory of [input.worktree, ...input.sandboxes]) {
      assertRegisteredDirectoryAvailable(input.projectID, directory, projects)
    }
    const row = db
      .update(ProjectTable)
      .set({
        worktree: input.worktree,
        name: input.name,
        sandboxes: input.sandboxes,
        time_updated: input.timeUpdated,
      })
      .where(
        and(
          eq(ProjectTable.id, input.projectID),
          eq(ProjectTable.generation, input.expectedGeneration),
          eq(ProjectTable.worktree, input.expectedWorktree),
        ),
      )
      .returning()
      .get()
    if (!row)
      throw new Error(`Project rollback fence rejected ${input.projectID}: generation or expected worktree changed`)
    return fromRow(row)
  }

  function assertPromotionFenceOwned(
    db: Database.TxOrDb,
    input: { projectID: string; operationID: string; expectedGeneration: string },
    kind: "promotion" | "promotion_commit" = "promotion",
  ): void {
    const fence = db
      .select()
      .from(ProjectMaintenanceFenceTable)
      .where(eq(ProjectMaintenanceFenceTable.project_id, input.projectID))
      .get()
    if (
      fence?.kind === kind &&
      fence.operation_id === input.operationID &&
      fence.project_generation === input.expectedGeneration
    )
      return
    throw new Error(`Project promotion fence rejected ${input.projectID}: occurrence ownership changed`)
  }

  export function beginPromotionCommit(
    input: { projectID: string; operationID: string; expectedGeneration: string },
    db: Database.TxOrDb,
  ): void {
    assertPromotionFenceOwned(db, input)
    db.update(ProjectMaintenanceFenceTable)
      .set({ kind: "promotion_commit" })
      .where(
        and(
          eq(ProjectMaintenanceFenceTable.project_id, input.projectID),
          eq(ProjectMaintenanceFenceTable.operation_id, input.operationID),
        ),
      )
      .run()
  }

  export function finishPromotionCommit(
    input: { projectID: string; operationID: string; expectedGeneration: string },
    db: Database.TxOrDb,
  ): void {
    assertPromotionFenceOwned(db, input, "promotion_commit")
    db.update(ProjectMaintenanceFenceTable)
      .set({ kind: "promotion" })
      .where(
        and(
          eq(ProjectMaintenanceFenceTable.project_id, input.projectID),
          eq(ProjectMaintenanceFenceTable.operation_id, input.operationID),
        ),
      )
      .run()
  }

  export async function discoverFromLaunchDirectory(): Promise<Discovery> {
    const root = launchDirectory()
    let candidates: string[]
    let defaultDirectory = explicitLaunchProjectDirectory()
    try {
      candidates = [root, ...(await immediateDirectories(root))]
    } catch (error) {
      if (!isMissingPathError(error)) throw error
      // The launch path is optional discovery input, not the owner of the
      // registered inventory. A removed directory has no usable default.
      candidates = []
      defaultDirectory = ""
    }
    const projects = new Map<string, DiscoveredProject>()

    const add = (project: DiscoveredProject) => {
      const key = comparePath(project.directory)
      if (!projects.has(key)) projects.set(key, project)
    }

    const registered = list()
    for (const project of registered) {
      add({
        id: project.id,
        directory: project.worktree,
        name: project.name ?? projectName(project.worktree),
        marker: path.join(project.worktree, ".opencorvus"),
      })
      for (const sandbox of project.sandboxes) {
        if (ProjectRuntimePaths.isManagedWorktreePath(project.worktree, sandbox)) continue
        add({
          id: project.id,
          directory: sandbox,
          name: project.name ?? projectName(sandbox),
          marker: path.join(sandbox, ".opencorvus"),
        })
      }
    }

    for (const directory of candidates) {
      // A managed checkout can itself be the launch root or a marked child.
      // Keep its launch and registry identities independent of the picker.
      if (registered.some(project => ProjectRuntimePaths.isManagedWorktreePath(project.worktree, directory))) continue
      if (!(await hasOpenCorvusMarker(directory))) continue
      add({
        directory,
        name: projectName(directory),
        marker: path.join(directory, ".opencorvus"),
      })
    }
    return Discovery.parse({ root, defaultDirectory, projects: [...projects.values()] })
  }

  export async function initGit(directory: string, options?: Parameters<typeof fromDirectory>[1]) {
    if (isGitRepo(directory)) {
      const current = await fromDirectory(directory, options)
      return InitGitResult.parse({
        created: false,
        project: current.project,
      })
    }
    if (!(await whichAsync("git"))) {
      throw new Error("git is not installed")
    }
    const result = await git(["init"], { cwd: directory })
    if (result.exitCode !== 0) {
      const detail = result.stderr.toString().trim() || result.text().trim() || "git init failed"
      throw new Error(detail)
    }
    if (!(await Filesystem.exists(path.join(directory, ".git")))) {
      throw new Error("git init completed without creating .git")
    }
    const next = await fromDirectory(directory, options)
    // Cache refresh is the caller's responsibility. Doing it here would
    // dual-source with task-api/prepareProject and server/routes/project,
    // and — critically — when this path runs INSIDE Instance.provide's
    // bootstrap iife (instance.ts:51), Instance.refresh() awaits the very
    // same in-flight iife it was called from → self-deadlock. The
    // bootstrap path re-reads via Project.fromDirectory at instance.ts:52
    // immediately after this returns; both other callers already invoke
    // Instance.refresh() right after this returns. Rule 8: single source.
    return InitGitResult.parse({
      created: true,
      project: next.project,
    })
  }

  export const NameSchema = z
    .string()
    .min(1)
    .regex(/\S/, "Project name must not be empty or whitespace-only")
    .refine(isWellFormedUnicode, LONE_SURROGATE_MESSAGE)
    .trim()

  const UpdateIconSchema = ProjectContracts.Icon.meta({
    anyOf: [{ required: ["url"] }, { required: ["color"] }],
  })

  const UpdateCommandsSchema = ProjectContracts.Commands.meta({
    required: ["start"],
  })

  const UpdatePatchShape = {
    name: NameSchema.optional(),
    icon: UpdateIconSchema.optional(),
    commands: UpdateCommandsSchema.optional(),
  }

  function validateUpdatePatch(
    input: { name?: string; icon?: z.infer<typeof ProjectContracts.Icon>; commands?: z.infer<typeof ProjectContracts.Commands> },
    ctx: z.RefinementCtx,
  ) {
    if (input.icon !== undefined && input.icon.url === undefined && input.icon.color === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["icon"],
        message: "Project icon update must specify url or color",
      })
    }
    if (input.commands !== undefined && input.commands.start === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["commands"],
        message: "Project commands update must specify start",
      })
    }
    const hasMutableField =
      input.name !== undefined ||
      input.icon?.url !== undefined ||
      input.icon?.color !== undefined ||
      input.commands?.start !== undefined
    if (!hasMutableField) {
      ctx.addIssue({
        code: "custom",
        path: [],
        message: "At least one updatable project field (name, icon, or commands) is required",
      })
    }
  }

  export const UpdateBody = z
    .object(UpdatePatchShape)
    .strict()
    .superRefine(validateUpdatePatch)
    .meta({
      anyOf: [{ required: ["name"] }, { required: ["icon"] }, { required: ["commands"] }],
    })

  export const update = fn(
    z
      .object({
        projectID: z.string(),
        ...UpdatePatchShape,
      })
      .strict()
      .superRefine(validateUpdatePatch),
    async (input) => writeAttributes(input.projectID, {
      name: input.name, icon_url: input.icon?.url, icon_color: input.icon?.color,
      commands: input.commands, time_updated: Date.now(),
    }),
  )

  export const setPinned = fn(
    z.object({
      projectID: z.string(),
      pinned: z.boolean(),
    }),
    async (input) => {
      const instance = ProjectInstanceContext.tryUse()
      const expected = instance?.project.id === input.projectID ? instance.projectGeneration : undefined
      return Database.immediateTransaction((db) => {
        const row = db
          .select()
          .from(ProjectTable)
          .where(and(eq(ProjectTable.id, input.projectID), registeredProject))
          .get()
        if (!row) throw new NotFoundError({ message: `Project not found: ${input.projectID}` })
        assertRegistryAdmissionOpen(db, input.projectID)
        if (expected && row.generation !== expected) {
          throw new DirectoryOccurrenceChangedError({
            directory: row.worktree,
            message: `Project ${input.projectID} occurrence changed before attribute update`,
          })
        }
        const currentlyPinned = row.time_pinned !== null
        if (currentlyPinned === input.pinned) return fromRow(row)
        const updated = db
          .update(ProjectTable)
          .set({ time_pinned: input.pinned ? Date.now() : null, time_updated: row.time_updated })
          .where(and(eq(ProjectTable.id, input.projectID), eq(ProjectTable.generation, row.generation), registeredProject))
          .returning()
          .get()
        if (!updated) throw new NotFoundError({ message: `Project not found: ${input.projectID}` })
        const data = fromRow(updated)
        Database.effect(() => {
          GlobalBus.emit("event", {
            directory: data.worktree,
            payload: { type: Event.Updated.type, properties: data },
          })
        })
        return data
      })
    },
  )

  export const addSandbox = projectSandboxes.addSandbox
  export const registerExecutionDirectory = projectSandboxes.registerExecutionDirectory
  export const removeSandbox = projectSandboxes.removeSandbox
  export const removeExactSandboxesWithAdmission = projectSandboxes.removeExactSandboxesWithAdmission
  export const exactSandboxAuthority = projectSandboxes.exactSandboxAuthority
}

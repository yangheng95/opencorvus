import { projectLifecycle } from "@/application/execution"
import { ProjectReplayContext } from "./instance-context"
import z from "zod"
import { Filesystem } from "../util/filesystem"
import path from "path"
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
import { type Row, log } from "./project-contracts"
import { assertDirectoryIntegrity, findExactWorktreeRow, discoverGitDirectory, identify, resolveNonGitDirectoryIdentity, sameDirectoryList, isMissingPathError, comparePath } from "./project-identity"
import { findByRegisteredSandbox, assertRegistryAdmissionOpen, assertRegisteredDirectoryAvailable, launchDirectory, explicitLaunchProjectDirectory, immediateDirectories, projectName, hasOpenCorvusMarker, addSandboxRow, removeExactSandboxRows, emitSandboxRelease } from "./project-registry"
import * as ProjectRegistry from "./project-registry"
import * as ProjectContracts from "./project-contracts"
import * as ProjectIdentity from "./project-identity"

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

  async function acquireRegistrationAdmissions(directories: readonly string[]) {
    const canonical = await Promise.all(
      directories.map(async (directory) => ({ directory, key: await ProjectDirectoryAdmission.key(directory) })),
    )
    const ordered = [...new Map(canonical.map((entry) => [entry.key, entry])).values()]
      .sort((left, right) => left.key.length - right.key.length || left.key.localeCompare(right.key))
      .filter(
        (entry, index, entries) =>
          !entries.slice(0, index).some((ancestor) => Filesystem.contains(ancestor.key, entry.key)),
      )
    const operationID = randomUUID()
    const tokens: ProjectDirectoryAdmission.Token[] = []
    try {
      for (const entry of ordered) {
        const registration = await ProjectDirectoryAdmission.acquire({
          directory: entry.directory,
          operationID,
          kind: "registration",
        })
        if (registration.outcome === "owned") {
          throw new Error("Project registration unexpectedly resolved as owned")
        }
        tokens.push(registration.token)
      }
      return tokens
    } catch (error) {
      if (tokens.length > 0) ProjectDirectoryAdmission.settleMany(tokens, () => undefined)
      throw error
    }
  }

  export function ownershipProjection(rows: readonly Row[]) {
    return rows
      .map(({ id, generation, worktree, sandboxes, time_updated }) => ({
        id,
        generation,
        worktree,
        sandboxes,
        time_updated,
      }))
      .sort((left, right) => left.id.localeCompare(right.id))
  }

  async function capturePhysicalRegistrationAuthority(projectID: string, directories: readonly string[]) {
    const rows = Database.runOutsideContext(() => Database.use((db) => db.select().from(ProjectTable).where(registeredProject).all()))
    const candidates = await Promise.all(
      directories.map(async (directory) => ({ directory, key: await ProjectDirectoryAdmission.key(directory) })),
    )
    const resolveRegistered = (currentRows: readonly Row[]) =>
      Promise.all(
        currentRows.flatMap((row) =>
          [row.worktree, ...row.sandboxes].map(async (directory) => ({
            projectID: row.id,
            directory,
            key: await ProjectDirectoryAdmission.key(directory),
          })),
        ),
      )
    const registered = await resolveRegistered(rows)
    const conflictsWith = (
      currentCandidates: readonly { directory: string; key: string }[],
      currentRegistered: readonly { projectID: string; directory: string; key: string }[],
    ) =>
      [
        ...new Set(
          currentRegistered
            .filter(
              (entry) =>
                entry.projectID !== projectID && currentCandidates.some((candidate) => candidate.key === entry.key),
            )
            .map((entry) => entry.projectID),
        ),
      ].sort()
    const assertNoPhysicalOwner = (
      currentCandidates: readonly { directory: string; key: string }[],
      currentRegistered: readonly { projectID: string; directory: string; key: string }[],
    ) => {
      const conflictingProjectIDs = conflictsWith(currentCandidates, currentRegistered)
      if (conflictingProjectIDs.length === 0) return
      throw new RegisteredDirectoryConflictError({
        directory: path.resolve(currentCandidates[0]?.directory ?? ""),
        projectIDs: [projectID, ...conflictingProjectIDs].sort(),
        message: `Cannot register a physical directory already owned by Project${conflictingProjectIDs.length === 1 ? "" : "s"} ${conflictingProjectIDs.join(", ")}`,
      })
    }
    assertNoPhysicalOwner(candidates, registered)
    return {
      async revalidate() {
        const currentCandidates = await Promise.all(
          candidates.map(async ({ directory }) => ({
            directory,
            key: await ProjectDirectoryAdmission.key(directory),
          })),
        )
        if (JSON.stringify(currentCandidates) !== JSON.stringify(candidates)) {
          throw new DirectoryOccurrenceChangedError({
            directory: path.resolve(directories[0] ?? ""),
            message: "Project physical directory ownership changed while registration waited for admission",
          })
        }
        // The candidate's durable admission is now held. Re-read the current
        // registry and resolve only the ownership relation that can affect this
        // candidate. Disjoint Project commits are irrelevant, while a peer
        // that won the queue through another alias is rejected before commit.
        const currentRows = Database.runOutsideContext(() => Database.use((db) => db.select().from(ProjectTable).where(registeredProject).all()))
        assertNoPhysicalOwner(currentCandidates, await resolveRegistered(currentRows))
      },
    }
  }

  export async function fromDirectory(
    directory: string,
    options: {
      blockedProjectIDs?: ReadonlySet<string>
      replayRunID?: string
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
        const registered = findByRegisteredSandbox(directory)
        if (registered) {
          await findExactWorktreeRow(registered.project.worktree)
          return {
            id: registered.project.id,
            sandbox: registered.directory,
            worktree: registered.project.worktree,
          }
        }
        const dotgit = path.join(directory, ".git")
        const repository = await discoverGitDirectory(directory)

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

          return {
            id,
            sandbox,
            worktree,
          }
        }

        return resolveNonGitDirectoryIdentity({ directory, dotgit })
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
        return { project: result, sandbox: data.sandbox, generation: row.generation }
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

        let committed!: { result: Info; changed: boolean; generation: string }
        ProjectDirectoryAdmission.settleMany(registrations, (db) => {
          assertRegistryAdmissionOpen(db, data.id)
          const currentRow = db.select().from(ProjectTable).where(eq(ProjectTable.id, data.id)).get()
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
          const changed =
            !currentRow || current.worktree !== data.worktree || !sameDirectoryList(current.sandboxes, sandboxes)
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
            committed = { result, changed, generation }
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
          committed = { result, changed, generation }
        })
        settled = true
        const result = committed.result
        if (options.replayRunID) return { project: result, sandbox: data.sandbox, generation: committed.generation }
        if (Flag.OPENCORVUS_EXPERIMENTAL_ICON_DISCOVERY) discover(result)
        if (!committed.changed) return { project: result, sandbox: data.sandbox, generation: committed.generation }
        GlobalBus.emit("event", {
          payload: {
            type: Event.Updated.type,
            properties: result,
          },
        })
        return { project: result, sandbox: data.sandbox, generation: committed.generation }
      } finally {
        if (!settled) ProjectDirectoryAdmission.settleMany(registrations, () => undefined)
      }
    })
  }

  export async function discover(input: Info) {
    if (!isGitRepo(input.worktree)) return
    if (input.icon?.override) return
    if (input.icon?.url) return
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
    await update({
      projectID: input.id,
      icon: {
        url,
      },
    })
    return
  }

  export function setInitialized(id: string) {
    Database.use((db) =>
      db
        .update(ProjectTable)
        .set({
          time_initialized: Date.now(),
        })
        .where(eq(ProjectTable.id, id))
        .run(),
    )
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

    for (const project of list()) {
      add({
        id: project.id,
        directory: project.worktree,
        name: project.name ?? projectName(project.worktree),
        marker: path.join(project.worktree, ".opencorvus"),
      })
      for (const sandbox of project.sandboxes) {
        add({
          id: project.id,
          directory: sandbox,
          name: project.name ?? projectName(sandbox),
          marker: path.join(sandbox, ".opencorvus"),
        })
      }
    }

    for (const directory of candidates) {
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

  export const update = fn(
    z.object({
      projectID: z.string(),
      name: z.string().optional(),
      icon: Info.shape.icon.optional(),
      commands: Info.shape.commands.optional(),
    }),
    async (input) => {
      const result = Database.use((db) =>
        db
          .update(ProjectTable)
          .set({
            name: input.name,
            icon_url: input.icon?.url,
            icon_color: input.icon?.color,
            commands: input.commands,
            time_updated: Date.now(),
          })
          .where(eq(ProjectTable.id, input.projectID))
          .returning()
          .get(),
      )
      if (!result) throw new Error(`Project not found: ${input.projectID}`)
      const data = fromRow(result)
      GlobalBus.emit("event", {
        payload: {
          type: Event.Updated.type,
          properties: data,
        },
      })
      return data
    },
  )

  export const setPinned = fn(
    z.object({
      projectID: z.string(),
      pinned: z.boolean(),
    }),
    async (input) => {
      const result = Database.use((db) =>
        db
          .update(ProjectTable)
          .set({
            time_pinned: input.pinned ? Date.now() : null,
            // Pinning is presentation state, not project activity.
            time_updated: ProjectTable.time_updated,
          })
          .where(eq(ProjectTable.id, input.projectID))
          .returning()
          .get(),
      )
      if (!result) throw new NotFoundError({ message: `Project not found: ${input.projectID}` })
      const data = fromRow(result)
      GlobalBus.emit("event", {
        payload: {
          type: Event.Updated.type,
          properties: data,
        },
      })
      return data
    },
  )

  export async function addSandbox(id: string, directory: string) {
    const target = Filesystem.resolve(directory)
    return addSandboxWithValidation(id, target)
  }

  async function addSandboxWithValidation(id: string, target: string, validate?: () => void | Promise<void>) {
    const discoveredOccurrence = await ProjectDirectoryAdmission.observeDirectory(target)
    const physicalRegistration = await capturePhysicalRegistrationAuthority(id, [target])
    const inherited = ProjectDirectoryAdmission.current()
    if (inherited && inherited.directoryKey === discoveredOccurrence.directoryKey) {
      await physicalRegistration.revalidate()
      const admittedOccurrence = await ProjectDirectoryAdmission.observeDirectory(target)
      if (!ProjectDirectoryAdmission.sameOccurrence(discoveredOccurrence, admittedOccurrence)) {
        throw new DirectoryOccurrenceChangedError({
          directory: target,
          message: `Project sandbox occurrence changed during inherited durable admission: ${target}`,
        })
      }
      await validate?.()
      let result!: Info
      Database.immediateTransaction((db) => {
        ProjectDirectoryAdmission.assertOwned(db, inherited)
        result = addSandboxRow(db, id, target)
      })
      GlobalBus.emit("event", {
        payload: { type: Event.Updated.type, properties: result },
      })
      return result
    }
    return ProjectDirectoryAdmission.run(async () => {
      const registrations = await acquireRegistrationAdmissions([target])
      let settled = false
      try {
        await physicalRegistration.revalidate()
        const admittedOccurrence = await ProjectDirectoryAdmission.observeDirectory(target)
        if (!ProjectDirectoryAdmission.sameOccurrence(discoveredOccurrence, admittedOccurrence)) {
          throw new DirectoryOccurrenceChangedError({
            directory: target,
            message: `Project sandbox occurrence changed while registration waited for admission: ${target}`,
          })
        }
        await validate?.()
        let result!: Info
        ProjectDirectoryAdmission.settleMany(registrations, (db) => {
          result = addSandboxRow(db, id, target)
        })
        settled = true
        GlobalBus.emit("event", {
          payload: {
            type: Event.Updated.type,
            properties: result,
          },
        })
        return result
      } finally {
        if (!settled) ProjectDirectoryAdmission.settleMany(registrations, () => undefined)
      }
    })
  }

  /**
   * Bind a Task execution repository to an existing durable project namespace.
   * Registration is explicit and exclusive: Project discovery may then project
   * this directory as the project's sandbox without re-identifying a nested
   * standalone clone as a second storage project.
   */
  export async function registerExecutionDirectory(
    projectID: string,
    directory: string,
    admission?: ProjectDirectoryAdmission.Token,
  ) {
    const target = Filesystem.resolve(directory)
    const ownerExists = Database.use((db) =>
      db.select({ id: ProjectTable.id }).from(ProjectTable).where(eq(ProjectTable.id, projectID)).get(),
    )
    if (!ownerExists) throw new Error(`Project not found: ${projectID}`)
    const registered = findByRegisteredDirectory(target)
    if (registered) {
      if (registered.project.id !== projectID) {
        throw new Error(
          `Task execution directory ${target} belongs to project ${registered.project.id}, expected ${projectID}`,
        )
      }
      if (admission) {
        ProjectDirectoryAdmission.assertOwnedNow(admission)
        if (!(await ProjectDirectoryAdmission.ownsCurrentOccurrence(admission, target))) {
          throw new DirectoryOccurrenceChangedError({
            directory: target,
            message: `Task execution directory occurrence changed during durable admission: ${target}`,
          })
        }
      }
      return target
    }
    if (admission) {
      if (!isGitRepo(target)) throw new Error(`Task execution directory is not a git repository: ${target}`)
      if (!(await ProjectDirectoryAdmission.ownsCurrentOccurrence(admission, target))) {
        throw new DirectoryOccurrenceChangedError({
          directory: target,
          message: `Task execution directory occurrence changed before durable registration: ${target}`,
        })
      }
      const physicalRegistration = await capturePhysicalRegistrationAuthority(projectID, [target])
      await physicalRegistration.revalidate()
      const admittedOccurrence = await ProjectDirectoryAdmission.observeDirectory(target)
      if (
        !admission.occurrence ||
        !ProjectDirectoryAdmission.sameOccurrence(admission.occurrence, admittedOccurrence)
      ) {
        throw new DirectoryOccurrenceChangedError({
          directory: target,
          message: `Task execution directory occurrence changed during durable admission: ${target}`,
        })
      }
      let result!: Info
      Database.immediateTransaction((db) => {
        ProjectDirectoryAdmission.assertOwned(db, admission)
        result = addSandboxRow(db, projectID, target)
      })
      GlobalBus.emit("event", {
        payload: { type: Event.Updated.type, properties: result },
      })
      return target
    }
    await addSandboxWithValidation(projectID, target, () => {
      if (!isGitRepo(target)) throw new Error(`Task execution directory is not a git repository: ${target}`)
    })
    return target
  }

  export async function removeSandbox(id: string, directory: string) {
    const target = Filesystem.windowsPath(path.resolve(directory))
    const result = Database.transaction((db) => {
      assertRegistryAdmissionOpen(db, id)
      const row = db.select().from(ProjectTable).where(eq(ProjectTable.id, id)).get()
      if (!row) throw new Error(`Project not found: ${id}`)
      const sandboxes = row.sandboxes.filter((s) => !samePath(path.resolve(s), target))
      return db
        .update(ProjectTable)
        .set({ sandboxes, time_updated: Date.now() })
        .where(eq(ProjectTable.id, id))
        .returning()
        .get()
    })
    if (!result) throw new Error(`Project not found: ${id}`)
    const data = fromRow(result)
    GlobalBus.emit("event", {
      payload: {
        type: Event.Updated.type,
        properties: data,
      },
    })
    return data
  }

  export function removeExactSandboxesWithAdmission(input: {
    id: string
    directories: readonly string[]
    expected: { sandboxes: readonly string[]; timeUpdated: number }
    admission: ProjectDirectoryAdmission.Token
    assertFilesystemSettlement?: () => void
  }): Info {
    let result!: Info
    ProjectDirectoryAdmission.settle(input.admission, (db) => {
      input.assertFilesystemSettlement?.()
      result = removeExactSandboxRows(db, input.id, input.directories, input.expected)
    })
    return emitSandboxRelease(result)
  }

  export function exactSandboxAuthority(id: string): { sandboxes: string[]; timeUpdated: number } | undefined {
    const row = Database.use((db) =>
      db
        .select({ sandboxes: ProjectTable.sandboxes, timeUpdated: ProjectTable.time_updated })
        .from(ProjectTable)
        .where(eq(ProjectTable.id, id))
        .get(),
    )
    if (!row) return undefined
    return { sandboxes: [...row.sandboxes], timeUpdated: row.timeUpdated }
  }
}

import { isRecord } from "@opencorvus-ai/util/is-record"
import { activeModelReferences, detachOverlayModels, modelVariantPath, providerOverlayPaths } from "@/config/model-references"
import path from "path"
import { acquireProcessLock } from "@/util/process-lock"
import fs from "fs/promises"
import z from "zod"
import { Auth } from "@/auth"
import { ProviderAuth } from "./auth"
import { Config } from "@/config/config"
import { updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { assertGlobalConfigFile } from "@/config/global"
import { loadSourceSnapshot, readSourceSnapshot } from "@/config/generation"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import { withKeyedLock } from "@/util/lock"
import { Instance } from "@/project/instance"
import { NamedError } from "@opencorvus-ai/util/error"
import { Database, and, eq, inArray, sql } from "@/storage/db"
import { registeredDirectories } from "@/project/project-registry"
import { samePath } from "@/project/project-identity"
import { SessionTable } from "@/session/session.sql"
import { ProjectTable } from "@/project/project.sql"
import {
  AutomationDefinitionTombstoneTable,
  AutomationProjectTargetTable,
  AutomationTable,
} from "@/scheduler/automation.sql"
import { sessionNotDeletedSql } from "@/session/retention-predicate"

export const ProviderInUseByAutomationError = NamedError.create(
  "ProviderInUseByAutomationError",
  z
    .object({
      providerID: z.string(),
      scope: z.enum(["project", "global"]),
      automationIDs: z.array(z.string()),
      message: z.string(),
    })
    .strict(),
)

const removalLocks = new Map<string, Promise<unknown>>()
function ownerPath() {
  return path.join(Global.Path.data, "provider-removal-owner")
}

export const ProviderRemovalReceipt = z
  .object({
    providerID: z.string(),
    scope: z.enum(["project", "global"]),
    status: z.enum(["committed", "committed_with_residue"]),
    config: z.literal("committed"),
    removedReferences: z.array(z.array(z.string())),
    credential: z.enum(["removed", "absent", "residue"]),
    residue: z
      .array(
        z.object({
          owner: z.literal("credential"),
          message: z.string(),
        }),
      )
      .default([]),
  })
  .meta({ ref: "ProviderRemovalReceipt" })

export type ProviderRemovalReceipt = z.infer<typeof ProviderRemovalReceipt>

function sourceOwnsProvider(current: Config.Source, providerID: string, dependencies: readonly string[][]): boolean {
  return (
    Boolean(current.provider && Object.hasOwn(current.provider, providerID)) ||
    dependencies.length > 0 ||
    (current.disabled_providers ?? []).includes(providerID) ||
    (current.enabled_providers ?? []).includes(providerID)
  )
}

async function anotherScopeStillUsesProvider(providerID: string, excludedDirectory?: string): Promise<"shared" | "unresolved" | "unused"> {
  function usesProvider(config: Config.Source) {
    return Boolean(config.provider && Object.hasOwn(config.provider, providerID)) ||
      activeModelReferences(config).some((ref) => ref.providerID === providerID)
  }
  // The credential is shared. Only a complete inventory can authorize destruction.
  try {
    if (usesProvider(await Config.getGlobal())) return "shared"
    for (const directory of registeredDirectories()) {
      if (!directory) return "unresolved"
      if (excludedDirectory && samePath(directory, excludedDirectory)) continue
      if (usesProvider(await Config.snapshotForProject(directory))) return "shared"
    }
    const referenced = Database.use((db) => {
      const sessionUses = db
        .select({ metadata: SessionTable.metadata })
        .from(SessionTable)
        .where(sessionNotDeletedSql(SessionTable.id))
        .all()
        .some(({ metadata }) => providerOverlayPaths(metadata?.configOverlay, providerID).length > 0)
      if (sessionUses) return true
      // Also include live non-tombstoned automation definitions bound to this provider.
      const automationUses = db
        .select({ id: AutomationTable.id })
        .from(AutomationTable)
        .where(
          and(
            eq(AutomationTable.model_provider_id, providerID),
            sql`${AutomationTable.revision} = (
              SELECT MAX(a2.revision) FROM automation a2 WHERE a2.definition_id = ${AutomationTable.definition_id}
            )`,
            sql`NOT EXISTS (
              SELECT 1 FROM ${AutomationDefinitionTombstoneTable} t
              WHERE t.definition_id = ${AutomationTable.definition_id}
                AND t.revision > ${AutomationTable.revision}
            )`,
          ),
        )
        .limit(1)
        .get()
      return Boolean(automationUses)
    })
    return referenced ? "shared" : "unused"
  } catch {
    return "unresolved"
  }
}

async function clearRemovedGlobalProviderSessionOverlays(providerID: string): Promise<string[][]> {
  // Preserve session overrides in projects that still independently declare this provider.
  const independentDirectories: string[] = []
  for (const directory of registeredDirectories()) {
    if (!directory) continue
    try {
      const projectConfig = await Config.snapshotForProject(directory)
      if (projectConfig.provider && Object.hasOwn(projectConfig.provider, providerID)) {
        independentDirectories.push(directory)
      }
    } catch {
      // Conservative: if a project config cannot be inspected, preserve its overlays.
      independentDirectories.push(directory)
    }
  }
  const detached: string[][] = []
  Database.immediateTransaction((db) => {
    const rows = db
      .select({ id: SessionTable.id, directory: SessionTable.directory, metadata: SessionTable.metadata })
      .from(SessionTable)
      .where(sessionNotDeletedSql(SessionTable.id))
      .all()
    const now = Date.now()
    for (const row of rows) {
      if (independentDirectories.some((dir) => samePath(dir, row.directory))) continue
      const metadata = row.metadata
      if (!metadata || !isRecord(metadata.configOverlay)) continue
      const paths = detachOverlayModels(metadata.configOverlay, providerID)
      if (!paths.length) continue
      if (Object.keys(metadata.configOverlay).length === 0) delete metadata.configOverlay
      db.update(SessionTable)
        .set({ metadata, time_updated: now })
        .where(eq(SessionTable.id, row.id))
        .run()
      for (const path of paths) detached.push(["session", row.id, "configOverlay", ...path])
    }
  })
  return detached
}

function clearRemovedProviderSessionOverlays(projectID: string, directory: string, providerID: string): string[][] {
  const detached: string[][] = []
  Database.immediateTransaction((db) => {
    const rows = db
      .select({ id: SessionTable.id, directory: SessionTable.directory, metadata: SessionTable.metadata })
      .from(SessionTable)
      .where(and(eq(SessionTable.project_id, projectID), sessionNotDeletedSql(SessionTable.id)))
      .all()
    const now = Date.now()
    for (const row of rows) {
      if (!samePath(directory, row.directory)) continue
      const metadata = row.metadata
      if (!metadata || !isRecord(metadata.configOverlay)) continue
      // Drizzle decoded this row inside the write transaction.
      const paths = detachOverlayModels(metadata.configOverlay, providerID)
      if (!paths.length) continue
      if (Object.keys(metadata.configOverlay).length === 0) delete metadata.configOverlay
      db.update(SessionTable)
        .set({ metadata, time_updated: now })
        .where(eq(SessionTable.id, row.id))
        .run()
      for (const path of paths) detached.push(["session", row.id, "configOverlay", ...path])
    }
  })
  return detached
}

export function removalPatch(current: Config.Source, providerID: string) {
  const patch: Config.ProjectMergePatch = {}
  if (current.provider && Object.hasOwn(current.provider, providerID)) {
    patch.provider = { [providerID]: null }
  }
  if ((current.disabled_providers ?? []).includes(providerID)) {
    const disabled = (current.disabled_providers ?? []).filter((id) => id !== providerID)
    patch.disabled_providers = disabled.length > 0 ? disabled : null
  }
  if (current.enabled_providers) patch.enabled_providers = current.enabled_providers.filter((id) => id !== providerID)
  const dependencies = activeModelReferences(current).filter((ref) => ref.providerID === providerID)
  const detachedPaths: string[][] = []
  for (const ref of dependencies) {
    let node = patch
    for (const key of ref.path.slice(0, -1)) {
      if (!Object.hasOwn(node, key)) node[key] = Object.create(null)
      node = node[key] as Config.ProjectMergePatch
    }
    node.model = null
    detachedPaths.push(ref.path)
    if (ref.variant !== undefined) {
      node.variant = null
      detachedPaths.push(modelVariantPath(ref.path))
    }
  }
  return { patch, dependencies: detachedPaths }
}

async function blockingActiveAutomationsForProviderRemoval(input: {
  providerID: string
  scope: "project" | "global"
  currentProjectID?: string
}): Promise<string[]> {
  const candidates = Database.use((db) => {
    const active = db
      .select({
        id: AutomationTable.id,
        definitionID: AutomationTable.definition_id,
        scope: AutomationTable.scope,
        projectID: AutomationTable.project_id,
        sessionID: AutomationTable.session_id,
      })
      .from(AutomationTable)
      .where(
        and(
          eq(AutomationTable.model_provider_id, input.providerID),
          eq(AutomationTable.status, "active"),
          sql`${AutomationTable.revision} = (
            SELECT MAX(a2.revision) FROM automation a2 WHERE a2.definition_id = ${AutomationTable.definition_id}
          )`,
          sql`NOT EXISTS (
            SELECT 1 FROM ${AutomationDefinitionTombstoneTable} t
            WHERE t.definition_id = ${AutomationTable.definition_id}
              AND t.revision > ${AutomationTable.revision}
          )`,
        ),
      )
      .all()
    if (!active.length) return []
    const revisionIDs = active.map((row) => row.id)
    const projectTargets = db
      .select({
        revisionID: AutomationProjectTargetTable.automation_revision_id,
        projectID: AutomationProjectTargetTable.project_id,
      })
      .from(AutomationProjectTargetTable)
      .where(inArray(AutomationProjectTargetTable.automation_revision_id, revisionIDs))
      .all()
    const sessionIDs = active.map((row) => row.sessionID).filter((id): id is string => Boolean(id))
    const sessionProjects = new Map(
      sessionIDs.length
        ? db
            .select({ id: SessionTable.id, projectID: SessionTable.project_id })
            .from(SessionTable)
            .where(inArray(SessionTable.id, sessionIDs))
            .all()
            .map((row) => [row.id, row.projectID] as const)
        : [],
    )
    const projectIDs = new Set<string>()
    for (const target of projectTargets) projectIDs.add(target.projectID)
    for (const row of active) {
      if (row.projectID) projectIDs.add(row.projectID)
      const sessionProjectID = row.sessionID ? sessionProjects.get(row.sessionID) : undefined
      if (sessionProjectID) projectIDs.add(sessionProjectID)
    }
    const worktrees = new Map(
      projectIDs.size
        ? db
            .select({ id: ProjectTable.id, worktree: ProjectTable.worktree })
            .from(ProjectTable)
            .where(inArray(ProjectTable.id, [...projectIDs]))
            .all()
            .map((row) => [row.id, row.worktree] as const)
        : [],
    )
    return active.map((row) => {
      const ids =
        row.scope === "project"
          ? projectTargets.filter((target) => target.revisionID === row.id).map((target) => target.projectID)
          : row.scope === "session"
            ? [row.projectID ?? (row.sessionID ? sessionProjects.get(row.sessionID) : undefined)].filter(
                (id): id is string => Boolean(id),
              )
            : []
      return {
        definitionID: row.definitionID,
        scope: row.scope,
        projects: ids.map((id) => ({ id, worktree: worktrees.get(id) })),
      }
    })
  })
  if (!candidates.length) return []

  if (input.scope === "global") {
    const projectOverrides = new Map<string, boolean>()
    const projectIndependentlyDeclaresProvider = async (worktree?: string) => {
      if (!worktree) return false
      if (projectOverrides.has(worktree)) return projectOverrides.get(worktree)!
      try {
        const cfg = await Config.snapshotForProject(worktree)
        const declared = Boolean(cfg.provider && Object.hasOwn(cfg.provider, input.providerID))
        projectOverrides.set(worktree, declared)
        return declared
      } catch {
        projectOverrides.set(worktree, false)
        return false
      }
    }
    const blocked: string[] = []
    for (const candidate of candidates) {
      if (candidate.scope === "global" || candidate.projects.length === 0) {
        blocked.push(candidate.definitionID)
        continue
      }
      let allIndependent = true
      for (const project of candidate.projects) {
        if (!(await projectIndependentlyDeclaresProvider(project.worktree))) {
          allIndependent = false
          break
        }
      }
      if (!allIndependent) blocked.push(candidate.definitionID)
    }
    return blocked
  }

  if (!input.currentProjectID) return []
  let globalDeclaresProvider = false
  try {
    const globalConfig = await Config.getGlobal()
    globalDeclaresProvider = Boolean(globalConfig.provider && Object.hasOwn(globalConfig.provider, input.providerID))
  } catch {
    globalDeclaresProvider = false
  }
  if (globalDeclaresProvider) return []
  return candidates
    .filter((candidate) => candidate.projects.some((project) => project.id === input.currentProjectID))
    .map((candidate) => candidate.definitionID)
}

export async function removeProvider(input: {
  providerID: string
  scope: "project" | "global"
}): Promise<ProviderRemovalReceipt> {
  const validatedKey = Auth.RemovalProviderKeySchema.safeParse(input.providerID)
  if (!validatedKey.success) {
    throw new Auth.InvalidProviderKeyError({
      providerID: input.providerID,
      message: `Invalid providerID ${JSON.stringify(input.providerID)}: ${validatedKey.error.issues[0]?.message ?? "invalid"}`,
    })
  }
  const lockPath = ownerPath()
  await fs.mkdir(path.dirname(lockPath), { recursive: true })
  await Filesystem.writeAtomicIfAbsent(lockPath, "provider removal owner\n", 0o600)
  return withKeyedLock(removalLocks, lockPath, async () => {
    const release = await acquireProcessLock(lockPath, { realpath: false })
    try {
      const currentProjectID = input.scope === "project" ? Instance.current()?.project.id : undefined
      const blockingAutomations = await blockingActiveAutomationsForProviderRemoval({
        providerID: input.providerID,
        scope: input.scope,
        currentProjectID,
      })
      if (blockingAutomations.length > 0) {
        throw new ProviderInUseByAutomationError({
          providerID: input.providerID,
          scope: input.scope,
          automationIDs: blockingAutomations,
          message: `Cannot remove provider "${input.providerID}" from ${input.scope} scope while active scheduled automation(s) bind it: ${blockingAutomations.join(", ")}. Pause, update, or delete those automations first.`,
        })
      }
      let removedReferences: string[][] = []
      let ownedInScope = false
      const resolve = (current: Config.Source) => {
        const { patch, dependencies } = removalPatch(current, input.providerID)
        removedReferences = dependencies
        ownedInScope = sourceOwnsProvider(current, input.providerID, dependencies)
        return patch
      }
      if (input.scope === "global") {
        const globalFile = await assertGlobalConfigFile()
        const snapshot = await loadSourceSnapshot(await readSourceSnapshot(globalFile), { persistMigrations: false })
        const initial = removalPatch(snapshot.config, input.providerID)
        if (sourceOwnsProvider(snapshot.config, input.providerID, initial.dependencies)) {
          await updateGlobalConfigPatchAtomic((_effective, currentWritable) => resolve(currentWritable))
        }
      } else {
        Config.assertProjectConfigWritable()
        const currentProject = await Config.getProject()
        const initial = removalPatch(currentProject, input.providerID)
        if (sourceOwnsProvider(currentProject, input.providerID, initial.dependencies)) {
          await Config.updateProjectPatchAtomic(resolve)
        }
      }

      if (currentProjectID) {
        removedReferences.push(...clearRemovedProviderSessionOverlays(currentProjectID, Instance.directory, input.providerID))
      } else if (input.scope === "global") {
        removedReferences.push(...(await clearRemovedGlobalProviderSessionOverlays(input.providerID)))
      }
      const canDisconnect = input.scope === "global" || Boolean(currentProjectID && (ownedInScope || removedReferences.length))
      const dependency = await anotherScopeStillUsesProvider(input.providerID, currentProjectID ? Instance.directory : undefined)
      if (!canDisconnect || dependency !== "unused") {
        // Inspect the stored auth entry so the receipt never reports "absent"
        // while also claiming a credential was intentionally retained.
        const unresolved = dependency === "unresolved"
        let hasStoredCredential: boolean
        try {
          hasStoredCredential = Boolean((await Auth.inspect(input.providerID))?.info)
        } catch {
          return ProviderRemovalReceipt.parse({
            ...input,
            status: "committed_with_residue",
            config: "committed",
            removedReferences,
            credential: "residue",
            residue: [{ owner: "credential", message: "Stored credential inspection failed" }],
          })
        }
        const retainedUnresolvedCredential = unresolved && hasStoredCredential
        const retainedUnownedCredential = !canDisconnect && dependency === "unused" && hasStoredCredential
        const retainedSharedCredential = dependency === "shared" && hasStoredCredential
        const residue: Array<{ owner: "credential"; message: string }> = retainedUnresolvedCredential
          ? [
              {
                owner: "credential",
                message: "Credential retained because dependency inspection could not be completed",
              },
            ]
          : retainedSharedCredential
            ? [
                {
                  owner: "credential",
                  message: "Credential retained because another scope shares this provider",
                },
              ]
            : retainedUnownedCredential
              ? [
                  {
                    owner: "credential",
                    message: "Global credential retained because this project does not own the shared provider credential",
                  },
                ]
              : []
        return ProviderRemovalReceipt.parse({
          providerID: input.providerID,
          scope: input.scope,
          status: retainedUnresolvedCredential ? "committed_with_residue" : "committed",
          config: "committed",
          removedReferences,
          credential: hasStoredCredential ? "residue" : "absent",
          residue,
        })
      }

      try {
        const credential = await ProviderAuth.disconnect(input.providerID, input.scope)
        return ProviderRemovalReceipt.parse({
          providerID: input.providerID,
          scope: input.scope,
          status: "committed",
          config: "committed",
          removedReferences,
          credential,
          residue: [],
        })
      } catch (error) {
        return ProviderRemovalReceipt.parse({
          providerID: input.providerID,
          scope: input.scope,
          status: "committed_with_residue",
          config: "committed",
          removedReferences,
          credential: "residue",
          residue: [
            {
              owner: "credential",
              message: error instanceof Error ? error.message : String(error),
            },
          ],
        })
      }
    } finally {
      await release()
    }
  })
}

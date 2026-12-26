import { isRecord } from "@opencorvus-ai/util/is-record"
import { activeModelReferences, detachOverlayModels, providerOverlayPaths } from "@/config/model-references"
import path from "path"
import { acquireProcessLock } from "@/util/process-lock"
import fs from "fs/promises"
import z from "zod"
import { ProviderAuth } from "./auth"
import { Config } from "@/config/config"
import { updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import { withKeyedLock } from "@/util/lock"
import { Instance } from "@/project/instance"
import { Database, eq } from "@/storage/db"
import { ProjectTable, registeredProject } from "@/project/project.sql"
import { SessionTable } from "@/session/session.sql"

const removalLocks = new Map<string, Promise<unknown>>()
const ownerPath = path.join(Global.Path.data, "provider-removal-owner")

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

async function anotherScopeStillUsesProvider(providerID: string, excludedProjectID?: string): Promise<boolean> {
  function usesProvider(config: Config.Source) {
    return Boolean(config.provider && Object.hasOwn(config.provider, providerID)) ||
      activeModelReferences(config).some((ref) => ref.providerID === providerID)
  }
  // The credential is shared. Only a complete inventory can authorize destruction.
  try {
    if (usesProvider(await Config.getGlobal())) return true
    const projects = Database.use((db) => db
      .select({ id: ProjectTable.id, worktree: ProjectTable.worktree })
      .from(ProjectTable)
      .where(registeredProject)
      .all())
    for (const project of projects) {
      if (project.id === excludedProjectID) continue
      if (!project.worktree || usesProvider(await Config.snapshotForProject(project.worktree))) return true
      const referenced = Database.use((db) => db
        .select({ metadata: SessionTable.metadata })
        .from(SessionTable)
        .where(eq(SessionTable.project_id, project.id))
        .all()
        .some(({ metadata }) => providerOverlayPaths(metadata?.configOverlay, providerID).length > 0))
      if (referenced) return true
    }
    return false
  } catch {
    return true
  }
}

function clearRemovedProviderSessionOverlays(projectID: string, providerID: string): string[][] {
  const detached: string[][] = []
  Database.immediateTransaction((db) => {
    const rows = db
      .select({ id: SessionTable.id, metadata: SessionTable.metadata })
      .from(SessionTable)
      .where(eq(SessionTable.project_id, projectID))
      .all()
    const now = Date.now()
    for (const row of rows) {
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
  const patch: Config.ProjectMergePatch = {
    provider: { [providerID]: null },
  }
  const disabled = (current.disabled_providers ?? []).filter((id) => id !== providerID)
  patch.disabled_providers = disabled.length > 0 ? disabled : null
  if (current.enabled_providers) patch.enabled_providers = current.enabled_providers.filter((id) => id !== providerID)
  const dependencies = activeModelReferences(current).filter((ref) => ref.providerID === providerID)
  for (const { path } of dependencies) {
    let node = patch
    for (const key of path.slice(0, -1)) {
      if (!Object.hasOwn(node, key)) node[key] = Object.create(null)
      node = node[key] as Config.ProjectMergePatch
    }
    node.model = null
  }
  return { patch, dependencies: dependencies.map((ref) => ref.path) }
}

export async function removeProvider(input: {
  providerID: string
  scope: "project" | "global"
}): Promise<ProviderRemovalReceipt> {
  await fs.mkdir(path.dirname(ownerPath), { recursive: true })
  await Filesystem.writeAtomicIfAbsent(ownerPath, "provider removal owner\n", 0o600)
  return withKeyedLock(removalLocks, ownerPath, async () => {
    const release = await acquireProcessLock(ownerPath, { realpath: false })
    try {
      let removedReferences: string[][] = []
      let ownedInScope = false
      const resolve = (current: Config.Source) => {
        const { patch, dependencies } = removalPatch(current, input.providerID)
        removedReferences = dependencies
        ownedInScope = sourceOwnsProvider(current, input.providerID, dependencies)
        return patch
      }
      if (input.scope === "global") await updateGlobalConfigPatchAtomic(resolve)
      else await Config.updateProjectPatchAtomic(resolve)

      const currentProjectID = input.scope === "project" ? Instance.current()?.project.id : undefined
      if (currentProjectID) {
        removedReferences.push(...clearRemovedProviderSessionOverlays(currentProjectID, input.providerID))
      }
      const canDisconnect = input.scope === "global" || Boolean(currentProjectID && (ownedInScope || removedReferences.length))
      const shouldDisconnectCredential = canDisconnect &&
        !(await anotherScopeStillUsesProvider(input.providerID, currentProjectID))

      if (!shouldDisconnectCredential) {
        return ProviderRemovalReceipt.parse({
          providerID: input.providerID,
          scope: input.scope,
          status: "committed",
          config: "committed",
          removedReferences,
          credential: "absent",
          residue: [],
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

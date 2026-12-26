import { isRecord } from "@opencorvus-ai/util/is-record"
import { activeModelReferences, detachOverlayModels, providerOverlayPaths } from "@/config/model-references"
import path from "path"
import { acquireProcessLock } from "@/util/process-lock"
import fs from "fs/promises"
import z from "zod"
import { Auth } from "@/auth"
import { ProviderAuth } from "./auth"
import { Config } from "@/config/config"
import { updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import { withKeyedLock } from "@/util/lock"
import { Instance } from "@/project/instance"
import { Database, eq } from "@/storage/db"
import { registeredDirectories } from "@/project/project-registry"
import { samePath } from "@/project/project-identity"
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
    const referenced = Database.use((db) => db
      .select({ metadata: SessionTable.metadata })
      .from(SessionTable)
      .all()
      .some(({ metadata }) => providerOverlayPaths(metadata?.configOverlay, providerID).length > 0))
    return referenced ? "shared" : "unused"
  } catch {
    return "unresolved"
  }
}

function clearRemovedProviderSessionOverlays(projectID: string, directory: string, providerID: string): string[][] {
  const detached: string[][] = []
  Database.immediateTransaction((db) => {
    const rows = db
      .select({ id: SessionTable.id, directory: SessionTable.directory, metadata: SessionTable.metadata })
      .from(SessionTable)
      .where(eq(SessionTable.project_id, projectID))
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
        removedReferences.push(...clearRemovedProviderSessionOverlays(currentProjectID, Instance.directory, input.providerID))
      }
      const canDisconnect = input.scope === "global" || Boolean(currentProjectID && (ownedInScope || removedReferences.length))
      const dependency = await anotherScopeStillUsesProvider(input.providerID, currentProjectID ? Instance.directory : undefined)
      if (!canDisconnect || dependency !== "unused") {
        // Keep the wire enum for clients. The receipt explains intentional retention
        // separately from an incomplete inventory requiring another inspection.
        const unresolved = dependency === "unresolved"
        const storedCredential =
          dependency === "unused" ? await Auth.inspect(input.providerID).catch(() => undefined) : undefined
        const retainedUnownedCredential = !canDisconnect && dependency === "unused" && Boolean(storedCredential?.info)
        return ProviderRemovalReceipt.parse({
          providerID: input.providerID,
          scope: input.scope,
          status: unresolved ? "committed_with_residue" : "committed",
          config: "committed",
          removedReferences,
          credential: unresolved ? "residue" : "absent",
          residue:
            dependency !== "unused"
              ? [
                  {
                    owner: "credential",
                    message: unresolved
                      ? "Credential retained because dependency inspection could not be completed"
                      : "Credential retained because another scope shares this provider",
                  },
                ]
              : retainedUnownedCredential
                ? [
                    {
                      owner: "credential",
                      message: "Global credential retained because this project does not own the shared provider credential",
                    },
                  ]
                : [],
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

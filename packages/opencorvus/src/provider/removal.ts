import { isRecord } from "@opencorvus-ai/util/is-record"
import { activeModelReferences, detachOverlayModels, modelVariantPath, providerOverlayPaths } from "@/config/model-references"
import path from "path"
import { acquireProcessLock } from "@/util/process-lock"
import fs from "fs/promises"
import z from "zod"
import { Auth } from "@/auth"
import { ProviderAuth } from "./auth"
import { Provider } from "./provider"
import { parseModelReference } from "./model-ref"
import {
  ProviderInUseByAutomationError,
  activeAutomationModelBindings,
  blockingActiveAutomationsForProvider,
  formatProviderInUseByAutomationMessage,
  type BlockingAutomationBinding,
} from "@/config/automation-model-dependencies"
import { samePath } from "@/project/project-identity"
import { mergeWithNullDelete } from "@/config/parse"
import { resolveGlobalCandidate, resolveProjectCandidate } from "@/config/read"
import { Config } from "@/config/config"
import { updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { assertGlobalConfigFile } from "@/config/global"
import { loadSourceSnapshot, readSourceSnapshot } from "@/config/generation"
import { Global } from "@/global"
import { withKeyedLock } from "@/util/lock"
import { Instance } from "@/project/instance"
import { Database, and, eq } from "@/storage/db"
import { registeredDirectories } from "@/project/project-registry"
import { SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-predicate"

export { ProviderInUseByAutomationError }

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
      (config.enabled_providers ?? []).includes(providerID) ||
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
      return activeAutomationModelBindings(providerID).length > 0
    })
    return referenced ? "shared" : "unused"
  } catch {
    return "unresolved"
  }
}

export async function clearRemovedGlobalProviderSessionOverlays(providerID: string): Promise<string[][]> {
  // Preserve session overrides in projects only for models that the project still independently declares.
  const independentModelsByDirectory = new Map<string, Set<string> | "all">()
  for (const directory of registeredDirectories()) {
    if (!directory) continue
    try {
      const projectConfig = await Config.snapshotForProject(directory)
      const localProvider = projectConfig.provider && Object.hasOwn(projectConfig.provider, providerID)
        ? projectConfig.provider[providerID]
        : undefined
      if (localProvider) {
        const localModels = localProvider.models && isRecord(localProvider.models)
          ? new Set(Object.keys(localProvider.models))
          : new Set<string>()
        independentModelsByDirectory.set(directory, localModels)
      }
    } catch {
      // Conservative: if a project config cannot be inspected, preserve its overlays.
      independentModelsByDirectory.set(directory, "all")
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
      let preservedModels: Set<string> | "all" | undefined
      for (const [dir, models] of independentModelsByDirectory.entries()) {
        if (samePath(dir, row.directory)) {
          preservedModels = models
          break
        }
      }
      if (preservedModels === "all") continue
      const metadata = row.metadata
      if (!metadata || !isRecord(metadata.configOverlay)) continue
      let paths: string[][]
      if (!preservedModels || preservedModels.size === 0) {
        paths = detachOverlayModels(metadata.configOverlay, providerID)
      } else {
        const overlay = metadata.configOverlay
        paths = []
        const prefix = `${providerID}/`
        const shouldDetach = (val: unknown) =>
          typeof val === "string" && val.startsWith(prefix) && !preservedModels.has(val.slice(prefix.length))
        if (shouldDetach(overlay.model)) {
          delete overlay.model
          delete overlay.variant
          paths.push(["model"])
        }
        if (isRecord(overlay.agent)) {
          for (const [agentID, node] of Object.entries(overlay.agent)) {
            if (isRecord(node) && shouldDetach(node.model)) {
              delete node.model
              delete node.variant
              paths.push(["agent", agentID, "model"])
            }
          }
        }
      }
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

export function clearRemovedProviderSessionOverlays(projectID: string, directory: string, providerID: string): string[][] {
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
  if (typeof current.small_model === "string" && current.small_model.trim()) {
    if (parseModelReference(current.small_model).providerID === providerID) {
      patch.small_model = null
      detachedPaths.push(["small_model"])
    }
  }
  return { patch, dependencies: detachedPaths }
}

async function blockingActiveAutomationsForProviderRemoval(input: {
  providerID: string
  scope: "project" | "global"
  currentProjectID?: string
  candidate: Config.Source
}): Promise<BlockingAutomationBinding[]> {
  return blockingActiveAutomationsForProvider({
    providerID: input.providerID,
    scope: input.scope,
    currentProjectID: input.currentProjectID,
    currentDirectory: input.scope === "project" ? Instance.directory : undefined,
    async catalogFor(directory: string | null) {
      if (directory === null) {
        return Provider.validationCatalog(await resolveGlobalCandidate(input.candidate), "global")
      }
      return Instance.provideProjectIdentity({
        directory,
        persistRegistration: false,
        fn: async () => {
          const config =
            input.scope === "global"
              ? await Config.snapshotForProject(directory, input.candidate)
              : await resolveProjectCandidate(input.candidate)
          return Provider.validationCatalog(config, "project")
        },
      })
    },
  })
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
  // With realpath disabled, the process lock needs only its parent directory.
  return withKeyedLock(removalLocks, lockPath, async () => {
    const release = await acquireProcessLock(lockPath, { realpath: false })
    try {
      const currentProjectID = input.scope === "project" ? Instance.current()?.project.id : undefined
      let removedReferences: string[][] = []
      let ownedInScope = false
      const resolve = async (current: Config.Source) => {
        const { patch, dependencies } = removalPatch(current, input.providerID)
        const blockingAutomations = await blockingActiveAutomationsForProviderRemoval({
          ...input,
          currentProjectID,
          candidate: mergeWithNullDelete(current, patch),
        })
        if (blockingAutomations.length > 0) {
          throw new ProviderInUseByAutomationError({
            providerID: input.providerID,
            scope: input.scope,
            automationIDs: blockingAutomations.map((item) => item.definitionID),
            message: formatProviderInUseByAutomationMessage({
              operation: "remove",
              providerID: input.providerID,
              scope: input.scope,
              bindings: blockingAutomations,
            }),
          })
        }
        removedReferences = dependencies
        ownedInScope = sourceOwnsProvider(current, input.providerID, dependencies)
        return patch
      }

      // Preflight before entering a file writer (which may migrate the file).
      // Recheck against the writer's locked source before committing the patch.
      if (input.scope === "global") {
        const globalFile = await assertGlobalConfigFile()
        const snapshot = await loadSourceSnapshot(await readSourceSnapshot(globalFile), { persistMigrations: false })
        await resolve(snapshot.config)
        if (ownedInScope) await updateGlobalConfigPatchAtomic((_effective, currentWritable) => resolve(currentWritable))
      } else {
        Config.assertProjectConfigWritable()
        await resolve(await Config.getProject())
        if (ownedInScope) await Config.updateProjectPatchAtomic(resolve)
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

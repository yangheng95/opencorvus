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
import { ProviderProtocolError } from "./protocol-resolver"
import { resolveModelVariant } from "@/config/model-reference-validation"
import { mergeWithNullDelete } from "@/config/parse"
import { resolveGlobalCandidate, resolveProjectCandidate } from "@/config/read"
import { Config } from "@/config/config"
import { updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { assertGlobalConfigFile } from "@/config/global"
import { loadSourceSnapshot, readSourceSnapshot, runInReadOnlyConfigValidation } from "@/config/generation"
import { Global } from "@/global"
import { withKeyedLock } from "@/util/lock"
import { Instance } from "@/project/instance"
import { NamedError } from "@opencorvus-ai/util/error"
import { Database, and, eq, sql } from "@/storage/db"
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
}): Promise<string[]> {
  // Read the latest revision and its execution directories in a single snapshot.
  const bindings = Database.use((db) =>
    db
      .select({
        definitionID: AutomationTable.definition_id,
        scope: AutomationTable.scope,
        modelID: AutomationTable.model_id,
        reasoningEffort: AutomationTable.reasoning_effort,
        projectID: AutomationProjectTargetTable.project_id,
        worktree: ProjectTable.worktree,
        sessionProjectID: SessionTable.project_id,
        sessionDirectory: SessionTable.directory,
      })
      .from(AutomationTable)
      .leftJoin(AutomationProjectTargetTable, eq(AutomationProjectTargetTable.automation_revision_id, AutomationTable.id))
      .leftJoin(ProjectTable, eq(ProjectTable.id, AutomationProjectTargetTable.project_id))
      .leftJoin(SessionTable, eq(SessionTable.id, AutomationTable.session_id))
      .where(
        and(
          eq(AutomationTable.model_provider_id, input.providerID),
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
      .all(),
  )

  // Patch only the writable layer. Each target retains its own configuration
  // precedence and plugin context when projecting the candidate catalog.
  async function catalogFor(directory: string | null) {
    if (directory === null) {
      return Provider.validationCatalog(await resolveGlobalCandidate(input.candidate), "global")
    }
    return Instance.provideProjectIdentity({
      directory,
      persistRegistration: false,
      fn: async () => {
        const config = input.scope === "global"
          ? await Config.snapshotForProject(directory, input.candidate)
          : await resolveProjectCandidate(input.candidate)
        return Provider.validationCatalog(config, "project")
      },
    })
  }

  const catalogs = new Map<string | null, Awaited<ReturnType<typeof catalogFor>>>()
  const blocked = new Set<string>()
  for (const binding of bindings) {
    const projectID = binding.scope === "session" ? binding.sessionProjectID : binding.projectID
    const directory = binding.scope === "session" ? binding.sessionDirectory : binding.worktree
    if (input.scope === "project") {
      if (projectID !== input.currentProjectID || (directory && !samePath(directory, Instance.directory))) continue
    }
    if (!binding.modelID || (binding.scope !== "global" && !directory)) {
      blocked.add(binding.definitionID)
      continue
    }
    let catalog = catalogs.get(directory)
    if (!catalog) {
      catalog = await runInReadOnlyConfigValidation(() => catalogFor(directory))
      catalogs.set(directory, catalog)
    }
    try {
      const model = Provider.getModelFromCatalog(catalog, input.providerID, binding.modelID)
      if (binding.reasoningEffort !== null && !resolveModelVariant(model, binding.reasoningEffort)) {
        blocked.add(binding.definitionID)
      }
    } catch (error) {
      if (!(error instanceof Provider.ModelNotFoundError || error instanceof ProviderProtocolError)) throw error
      blocked.add(binding.definitionID)
    }
  }
  return [...blocked].sort()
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
            automationIDs: blockingAutomations,
            message: `Cannot remove provider "${input.providerID}" from ${input.scope} scope while active scheduled automation(s) bind it: ${blockingAutomations.join(", ")}. Pause, update, or delete those automations first.`,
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

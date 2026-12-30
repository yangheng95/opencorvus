import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Provider } from "@/provider/provider"
import { ProviderProtocolError } from "@/provider/protocol-resolver"
import { resolveModelVariant } from "@/config/model-reference-validation"
import { runInReadOnlyConfigValidation } from "@/config/generation"
import type { Config } from "@/config/config"
import { Database, and, eq, sql } from "@/storage/db"
import { samePath } from "@/project/project-identity"
import { SessionTable } from "@/session/session.sql"
import { ProjectTable } from "@/project/project.sql"
import {
  AutomationDefinitionTombstoneTable,
  AutomationProjectTargetTable,
  AutomationTable,
} from "@/scheduler/automation.sql"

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

export interface ActiveAutomationModelBinding {
  definitionID: string
  status: "active" | "paused"
  scope: "session" | "project" | "global" | null
  providerID: string
  modelID: string | null
  reasoningEffort: string | null
  projectID: string | null
  worktree: string | null
  sessionProjectID: string | null
  sessionDirectory: string | null
}

export interface BlockingAutomationBinding {
  definitionID: string
  status: "active" | "paused"
}

export function formatProviderInUseByAutomationMessage(input: {
  operation: "remove" | "config_unavailable" | "disconnect"
  providerID: string
  scope: "project" | "global"
  bindings: ReadonlyArray<BlockingAutomationBinding>
}): string {
  const statusByID = new Map<string, "active" | "paused">()
  for (const binding of input.bindings) {
    if (!statusByID.has(binding.definitionID)) statusByID.set(binding.definitionID, binding.status)
  }
  const automationIDs = [...statusByID.keys()].sort()
  const statuses = new Set(statusByID.values())
  const hasActive = statuses.has("active")
  const hasPaused = statuses.has("paused")
  const qualifier =
    hasActive && hasPaused
      ? "active and paused scheduled automation(s)"
      : hasPaused && !hasActive
        ? "paused scheduled automation(s)"
        : "active scheduled automation(s)"
  const action =
    input.operation === "remove"
      ? `Cannot remove provider "${input.providerID}" from ${input.scope} scope while ${qualifier} bind it`
      : input.operation === "config_unavailable"
        ? `Cannot make provider "${input.providerID}" unavailable in ${input.scope} scope while ${qualifier} bind it`
        : `Cannot disconnect credentials for provider "${input.providerID}" while ${qualifier} depend on it`
  return `${action}: ${automationIDs.join(", ")}. Update their model binding or delete those automations first.`
}

/**
 * Query latest-revision non-tombstoned Scheduled Automations that bind an
 * explicit model provider, optionally scoped to one provider ID.
 */
export function activeAutomationModelBindings(providerID?: string): ActiveAutomationModelBinding[] {
  return Database.use((db) =>
    db
      .select({
        definitionID: AutomationTable.definition_id,
        status: AutomationTable.status,
        scope: AutomationTable.scope,
        providerID: AutomationTable.model_provider_id,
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
          providerID !== undefined
            ? eq(AutomationTable.model_provider_id, providerID)
            : sql`${AutomationTable.model_provider_id} IS NOT NULL`,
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
  ).filter((row): row is ActiveAutomationModelBinding => typeof row.providerID === "string" && row.providerID.length > 0)
}

function bindingResolvableInCatalog(
  catalog: Awaited<ReturnType<typeof Provider.validationCatalog>>,
  binding: Pick<ActiveAutomationModelBinding, "providerID" | "modelID" | "reasoningEffort">,
): boolean {
  if (!binding.modelID) return false
  try {
    const model = Provider.getModelFromCatalog(catalog, binding.providerID, binding.modelID)
    if (binding.reasoningEffort !== null && !resolveModelVariant(model, binding.reasoningEffort)) {
      return false
    }
    return true
  } catch (error) {
    if (!(error instanceof Provider.ModelNotFoundError || error instanceof ProviderProtocolError)) throw error
    return false
  }
}

/**
 * Shared single-source check used by dedicated provider removal (`provider/removal.ts`)
 * to collect non-tombstoned Scheduled Automations whose bound model would become
 * unresolvable under the candidate config.
 */
export async function blockingActiveAutomationsForProvider(input: {
  providerID: string
  scope: "project" | "global"
  currentProjectID?: string
  currentDirectory?: string
  catalogFor: (directory: string | null) => Promise<Awaited<ReturnType<typeof Provider.validationCatalog>>>
}): Promise<BlockingAutomationBinding[]> {
  const bindings = activeAutomationModelBindings(input.providerID)
  if (bindings.length === 0) return []

  const catalogs = new Map<string | null, Awaited<ReturnType<typeof Provider.validationCatalog>>>()
  const blocked = new Map<string, "active" | "paused">()
  for (const binding of bindings) {
    const projectID = binding.scope === "session" ? binding.sessionProjectID : binding.projectID
    const directory = binding.scope === "session" ? binding.sessionDirectory : binding.worktree
    if (input.scope === "project") {
      if (projectID !== input.currentProjectID || (directory && input.currentDirectory && !samePath(directory, input.currentDirectory))) {
        continue
      }
    }
    if (!binding.modelID || (binding.scope !== "global" && !directory)) {
      blocked.set(binding.definitionID, binding.status)
      continue
    }
    let catalog = catalogs.get(directory)
    if (!catalog) {
      catalog = await runInReadOnlyConfigValidation(() => input.catalogFor(directory))
      catalogs.set(directory, catalog)
    }
    if (!bindingResolvableInCatalog(catalog, binding)) {
      blocked.set(binding.definitionID, binding.status)
    }
  }
  return [...blocked.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([definitionID, status]) => ({ definitionID, status }))
}

/**
 * Enforce the exact same active Scheduled Automation dependency invariant across
 * `PATCH /global/config` and `PATCH /config` as dedicated provider removal:
 * if a configuration transition makes a previously resolvable automation model
 * (via provider deletion, model removal, `disabled_providers`, `enabled_providers`,
 * or variant removal) unavailable, reject with `ProviderInUseByAutomationError` (HTTP 409).
 */
export async function assertAutomationsSupportedByConfigTransition(input: {
  scope: "project" | "global"
  errorScope?: "project" | "global"
  previousConfig: Config.Info
  candidateConfig: Config.Info
  projectDirectory?: string
}): Promise<void> {
  const allBindings = activeAutomationModelBindings()
  if (allBindings.length === 0) return

  const matching = allBindings.filter((binding) => {
    const directory = binding.scope === "session" ? binding.sessionDirectory : binding.worktree
    if (input.scope === "global") {
      return binding.scope === "global"
    }
    if (!input.projectDirectory || !directory) return false
    return samePath(directory, input.projectDirectory)
  })
  if (matching.length === 0) return

  const catalogScope = input.scope === "global" ? "global" : "project"
  const [beforeCatalog, afterCatalog] = await runInReadOnlyConfigValidation(() =>
    Promise.all([
      Provider.validationCatalog(input.previousConfig, catalogScope),
      Provider.validationCatalog(input.candidateConfig, catalogScope),
    ]),
  )

  const blockedByProvider = new Map<string, Map<string, "active" | "paused">>()
  for (const binding of matching) {
    if (!bindingResolvableInCatalog(beforeCatalog, binding)) continue
    if (bindingResolvableInCatalog(afterCatalog, binding)) continue
    let map = blockedByProvider.get(binding.providerID)
    if (!map) {
      map = new Map<string, "active" | "paused">()
      blockedByProvider.set(binding.providerID, map)
    }
    map.set(binding.definitionID, binding.status)
  }
  if (blockedByProvider.size === 0) return

  const [providerID, blockedMap] = [...blockedByProvider.entries()].sort(([a], [b]) => a.localeCompare(b))[0]!
  const blockingBindings: BlockingAutomationBinding[] = [...blockedMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([definitionID, status]) => ({ definitionID, status }))
  const automationIDs = blockingBindings.map((item) => item.definitionID)
  const reportedScope = input.errorScope ?? input.scope
  throw new ProviderInUseByAutomationError({
    providerID,
    scope: reportedScope,
    automationIDs,
    message: formatProviderInUseByAutomationMessage({
      operation: "config_unavailable",
      providerID,
      scope: reportedScope,
      bindings: blockingBindings,
    }),
  })
}

/**
 * Enforce the exact same active Scheduled Automation dependency invariant when
 * disconnecting saved credentials via `DELETE /auth/:providerID`: if removing
 * the stored credential would make any currently resolvable automation model
 * unavailable, reject with `ProviderInUseByAutomationError` (HTTP 409).
 */
export async function assertAuthDisconnectAllowedByAutomations(providerID: string): Promise<void> {
  const bindings = activeAutomationModelBindings(providerID)
  if (bindings.length === 0) return

  const { Config } = await import("@/config/config")
  const { Instance } = await import("@/project/instance")
  const blocked = new Map<string, "active" | "paused">()
  const pairCache = new Map<
    string,
    {
      before: Awaited<ReturnType<typeof Provider.validationCatalog>>
      after: Awaited<ReturnType<typeof Provider.validationCatalog>>
    }
  >()

  async function catalogsFor(scope: "global" | "project", directory: string | null) {
    const key = scope === "global" ? "global" : `project:${directory ?? ""}`
    const cached = pairCache.get(key)
    if (cached) return cached
    const pair = await runInReadOnlyConfigValidation(async () => {
      if (scope === "global" || !directory) {
        const cfg = await Config.getGlobal()
        const [before, after] = await Promise.all([
          Provider.validationCatalog(cfg, "global"),
          Provider.validationCatalog(cfg, "global", { excludeAuthProviderID: providerID }),
        ])
        return { before, after }
      }
      return Instance.provide({
        directory,
        fn: async () => {
          const cfg = await Config.get()
          const [before, after] = await Promise.all([
            Provider.validationCatalog(cfg, "project"),
            Provider.validationCatalog(cfg, "project", { excludeAuthProviderID: providerID }),
          ])
          return { before, after }
        },
      })
    })
    pairCache.set(key, pair)
    return pair
  }

  for (const binding of bindings) {
    const directory = binding.scope === "session" ? binding.sessionDirectory : binding.worktree
    const scope = binding.scope === "global" ? "global" : "project"
    const { before, after } = await catalogsFor(scope, directory)
    if (!bindingResolvableInCatalog(before, binding)) continue
    if (!bindingResolvableInCatalog(after, binding)) {
      blocked.set(binding.definitionID, binding.status)
    }
  }
  if (blocked.size === 0) return
  const blockingBindings: BlockingAutomationBinding[] = [...blocked.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([definitionID, status]) => ({ definitionID, status }))
  const automationIDs = blockingBindings.map((item) => item.definitionID)
  throw new ProviderInUseByAutomationError({
    providerID,
    scope: "global",
    automationIDs,
    message: formatProviderInUseByAutomationMessage({
      operation: "disconnect",
      providerID,
      scope: "global",
      bindings: blockingBindings,
    }),
  })
}

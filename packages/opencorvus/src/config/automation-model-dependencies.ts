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
  scope: "session" | "project" | "global" | null
  providerID: string
  modelID: string | null
  reasoningEffort: string | null
  projectID: string | null
  worktree: string | null
  sessionProjectID: string | null
  sessionDirectory: string | null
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
}): Promise<string[]> {
  const bindings = activeAutomationModelBindings(input.providerID)
  if (bindings.length === 0) return []

  const catalogs = new Map<string | null, Awaited<ReturnType<typeof Provider.validationCatalog>>>()
  const blocked = new Set<string>()
  for (const binding of bindings) {
    const projectID = binding.scope === "session" ? binding.sessionProjectID : binding.projectID
    const directory = binding.scope === "session" ? binding.sessionDirectory : binding.worktree
    if (input.scope === "project") {
      if (projectID !== input.currentProjectID || (directory && input.currentDirectory && !samePath(directory, input.currentDirectory))) {
        continue
      }
    }
    if (!binding.modelID || (binding.scope !== "global" && !directory)) {
      blocked.add(binding.definitionID)
      continue
    }
    let catalog = catalogs.get(directory)
    if (!catalog) {
      catalog = await runInReadOnlyConfigValidation(() => input.catalogFor(directory))
      catalogs.set(directory, catalog)
    }
    if (!bindingResolvableInCatalog(catalog, binding)) {
      blocked.add(binding.definitionID)
    }
  }
  return [...blocked].sort()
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

  const blockedByProvider = new Map<string, Set<string>>()
  for (const binding of matching) {
    if (!bindingResolvableInCatalog(beforeCatalog, binding)) continue
    if (bindingResolvableInCatalog(afterCatalog, binding)) continue
    let set = blockedByProvider.get(binding.providerID)
    if (!set) {
      set = new Set<string>()
      blockedByProvider.set(binding.providerID, set)
    }
    set.add(binding.definitionID)
  }
  if (blockedByProvider.size === 0) return

  const [providerID, ids] = [...blockedByProvider.entries()].sort(([a], [b]) => a.localeCompare(b))[0]!
  const automationIDs = [...ids].sort()
  const reportedScope = input.errorScope ?? input.scope
  throw new ProviderInUseByAutomationError({
    providerID,
    scope: reportedScope,
    automationIDs,
    message: `Cannot make provider "${providerID}" unavailable in ${reportedScope} scope while active scheduled automation(s) bind it: ${automationIDs.join(", ")}. Pause, update, or delete those automations first.`,
  })
}

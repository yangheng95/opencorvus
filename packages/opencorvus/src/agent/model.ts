/**
 * Model resolution for fixed identities and projected workers, without fallbacks.
 *
 * Fixed Primary/Helper/Host identities use `agent.<id>.model`, then the
 * top-level project model. Projected workers use their exact
 * `expert_squads.<squad-id>.agents.<agent-id>.runtime.model`, then their
 * `runtime_templates.<base-role>.model` seed, then the project model.
 *
 * If neither is set, this function throws `MissingModelConfigError`. We do not
 * fall back to any implicit source (session user-message selection, env vars,
 * provider registry order, recent-model state file). The previous
 * "Provider.defaultModel() reads model.json.recent[0]" chain was a mutable
 * global whose value changed when the operator clicked a model in the overlay
 * UI — that directly caused goal retries to silently switch provider/model
 * between runs (one configured provider/model to another),
 * collapsing prompt cache across retries because Anthropic/GLM caches are
 * physically isolated.
 *
 * opencorvus.jsonc is the single source of truth. If the operator wants to
 * change the model, they edit the config file directly or through the Overlay
 * read/write settings surface. Everything else — env variables, recent-model
 * state, session user-message propagation — is a fallback and forbidden.
 */
import { EffectiveConfig } from "@/config/effective"
import { MissingModelConfigError } from "@/config/model-resolution-error"
import { Provider } from "@/provider/provider"
import { runtimeOverrideLayers, type RuntimeOverrideConfig } from "@/agent/runtime-override"
import { isUniversalBuildAgentID } from "@/agent/universal-build"

type ModelRef = {
  providerID: string
  modelID: string
}

type ProjectedIdentity = Parameters<typeof runtimeOverrideLayers>[1]
type ModelOptions = { taskID?: string; sessionID?: string; explicitModel?: ModelRef | null }
type ModelLayers = Awaited<ReturnType<typeof EffectiveConfig.layers>>

export async function configuredAgentVariant(name: string, layers: ModelLayers): Promise<string | undefined> {
  const selected = layers.overlay?.agent?.[name]?.variant ?? layers.overlay?.variant
  if (selected) return selected
  const base = await layers.base()
  return base.agent?.[name]?.variant ?? base.variant
}

export function configuredProjectedWorkerVariant(
  config: RuntimeOverrideConfig & { variant?: string },
  identity: ProjectedIdentity,
): string | undefined {
  const overrides = runtimeOverrideLayers(config, identity)
  return overrides.projectedAgent?.variant ?? overrides.template?.variant ?? config.variant
}

export function configuredProjectedWorkerModelRef(
  config: RuntimeOverrideConfig & { model?: string },
  identity: ProjectedIdentity,
): ModelRef | undefined {
  const overrides = runtimeOverrideLayers(config, identity)
  const configured = overrides.projectedAgent?.model ?? overrides.template?.model ?? config.model
  return configured ? Provider.parseModel(configured) : undefined
}

/**
 * THE single model resolver (spec §11.1/§13.1, R5.1 item 3/4/5). Monotone
 * precedence — every other model-derivation path in the codebase funnels
 * here; a new parallel derivation is a rule 8 violation:
 *
 *   1. explicitModel             — per-request, user-specified for THIS call
 *                                  only (the ONLY input outside the resolver).
 *   2. explicit taskID root overlay
 *   3. explicit sessionID overlay (resolved to its root session)
 *   4. ambient SessionContext overlay (resolved to its root session)
 *   5. project base              — agent.<name>.model, then top-level model
 *   6. MissingModelConfigError   — NO history-derived / DEFAULT_MODEL fallback.
 *
 * The session overlay is sourced through the single `EffectiveConfig.layers`
 * chokepoint (R5.1 item 3) so model and prompt/temperature reuse the exact
 * same overlay. Explicit `taskID` / `sessionID` take precedence over the
 * ambient context (R5.1 item 3); ambient and an explicit task root are NOT a
 * conflict — only contradictory same-call explicit `taskID` vs `sessionID`
 * inputs throw. A `taskID` whose engine task has a null `session_id` is a
 * hard error, never a silent project-base fallback (R5.1 item 4).
 */
export async function resolveAgentModelRef(
  name: string,
  opts?: ModelOptions | { layers: ModelLayers; explicitModel?: ModelRef },
): Promise<ModelRef> {
  const explicit = opts?.explicitModel
  if (explicit) return { providerID: explicit.providerID, modelID: explicit.modelID }
  return fixedModelRef(name, opts && "layers" in opts ? opts.layers : await EffectiveConfig.layers(opts))
}

async function fixedModelRef(name: string, layers: ModelLayers): Promise<ModelRef> {
  const selected = layers.overlay?.agent?.[name]?.model ?? layers.overlay?.model
  if (selected) return Provider.parseModel(selected)
  const base = await layers.base()
  const configured = base.agent?.[name]?.model ?? base.model
  if (configured) return Provider.parseModel(configured)
  throw new MissingModelConfigError({
    agent: name,
    message:
      `No model configured for agent "${name}". ` +
      `Set \`agent.${name}.model\` or top-level \`model\` in opencorvus.jsonc.`,
  })
}

/** As resolveAgentModelRef, but returns the loaded Provider.Model. */
export async function resolveAgentModel(
  name: string,
  opts?: ModelOptions,
): Promise<Provider.Model> {
  const layers = await EffectiveConfig.layers(opts)
  const ref = opts?.explicitModel ?? await fixedModelRef(name, layers)
  return Provider.getModel(ref.providerID, ref.modelID, { config: await layers.effective() })
}

function requireProjectedModel(config: RuntimeOverrideConfig & { model?: string }, identity: ProjectedIdentity): ModelRef {
  const configured = configuredProjectedWorkerModelRef(config, identity)
  if (configured) return configured
  throw new MissingModelConfigError({
    agent: identity.agentID,
    message:
      isUniversalBuildAgentID(identity.agentID)
        ? `No model configured for platform capability "${identity.agentID}". Set \`runtime_templates.${identity.baseRole}.model\` or top-level \`model\` in opencorvus.jsonc.`
        : `No model configured for projected agent "${identity.expertSquadID}/${identity.agentID}". Set \`expert_squads.${identity.expertSquadID}.agents.${identity.agentID}.runtime.model\`, \`runtime_templates.${identity.baseRole}.model\`, or top-level \`model\` in opencorvus.jsonc.`,
  })
}

export async function resolveProjectedWorkerModelRef(
  identity: ProjectedIdentity,
  opts?: ModelOptions | { config: RuntimeOverrideConfig & { model?: string }; explicitModel?: ModelRef },
): Promise<ModelRef> {
  const explicit = opts?.explicitModel
  if (explicit) return { providerID: explicit.providerID, modelID: explicit.modelID }
  return requireProjectedModel(opts && "config" in opts ? opts.config : await EffectiveConfig.effective(opts), identity)
}

export async function resolveProjectedWorkerModel(identity: ProjectedIdentity, opts?: ModelOptions): Promise<Provider.Model> {
  const config = await EffectiveConfig.effective(opts)
  const ref = opts?.explicitModel ?? requireProjectedModel(config, identity)
  return Provider.getModel(ref.providerID, ref.modelID, { config })
}

/**
 * Resolve a model ref from one already-materialized effective config snapshot.
 * This is the canonical pure primitive for consumers that must bind model and
 * adjacent settings to the same fenced snapshot.
 */
export function configuredDefaultModelRef(config: { model?: string }): ModelRef {
  if (config.model) return Provider.parseModel(config.model)
  throw new MissingModelConfigError({
    message:
      "No `model` configured (session overlay or opencorvus.jsonc). " +
      "The project must declare a default model — fallbacks are not allowed.",
  })
}

/**
 * Load the effective config for one scope, then resolve its canonical default
 * model without going through an agent.
 *
 * Provider's old parallel defaultModel() is removed; callers that already own
 * an effective snapshot use `configuredDefaultModelRef`, while other callers
 * use this scoped loader.
 */
export async function resolveConfiguredModelRef(opts?: { taskID?: string; sessionID?: string }): Promise<ModelRef> {
  return configuredDefaultModelRef(await EffectiveConfig.effective(opts))
}

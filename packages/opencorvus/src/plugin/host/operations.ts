import { reconcilePlugins, sameSpecifiers, state, activeProfilesByDirectory } from "./state-and-services"
import { PluginHookLifetime, publishHookOutput } from "./hook-lifetime"
import type { Hooks, PluginHookContext } from "@opencorvus-ai/plugin"
import type { ProviderInfo } from "@/provider/model-schema"
import type { Message } from "@/session/message"
import type { PromptInput } from "@/session/prompt/schema"
import { type ExtensionHostInstance, type RuntimeProfile, resolveRuntimeProfile } from "@/runtime/extension-host"
import { ProjectInstanceContext } from "../../project/instance-context"
import type { HarnessPort } from "@/runtime/harness-protocol"
import { dispatchRegisteredLifecycleHook, hasRuntimeDeclarativeHooksForEvent } from "@/hooks/dispatch"
import type { PhysicalProviderHooks } from "../physical-provider-hooks"
import type { HookEntry } from "./contracts"
import { pluginFailure } from "./resources"
import { Config } from "../../config/config"
import { loadSelection } from "./selection"
import { canonicalDigestSource, compareCanonicalStrings } from "@/util/canonical-digest"
import { Installation } from "@/installation"
import { globalProviderHooks } from "./internal-providers"

export async function services() {
  return (await state()).current.services
}

export async function withServices<T>(
  use: (registry: Awaited<ReturnType<typeof services>>, context: PluginHookContext) => Promise<T>,
) {
  const { current } = await state()
  return current.lifetime.run("service request", context => use(current.services, context))
}

type HookName = Exclude<keyof Hooks, "auth" | "event" | "service" | "provider" | "config">
type HookArgs<Name extends HookName> = Parameters<Required<Hooks>[Name]>

// The host prepares commands before assigning part identities and passes native
// message and provider records to chat hooks. Keep these stages precisely typed.
type HookInput<Name extends HookName> = Name extends "chat.params" | "chat.headers"
  ? Omit<HookArgs<Name>[0], "provider" | "message"> & { provider: ProviderInfo; message: Message.User }
  : HookArgs<Name>[0]
type HookOutput<Name extends HookName> = Name extends "command.execute.before"
  ? Pick<PromptInput, "parts">
  : Name extends "chat.message"
    ? { message: Message.User; parts: Message.Part[] }
    : HookArgs<Name>[1]

export async function trigger<Name extends HookName>(
  name: Name,
  input: HookInput<Name>,
  output: HookOutput<Name>,
): Promise<HookOutput<Name>> {
  const current = await state()
  return current.host.triggerHook(String(name), input, output)
}

export async function extensionHost(): Promise<ExtensionHostInstance> {
  return (await state()).host
}

/**
 * Return the authoritative `RuntimeProfile` mounted on the current Project
 * Instance's active `ExtensionHost` when initialized, falling back to
 * `resolveRuntimeProfile()` outside an initialized Instance context.
 */
export function activeRuntimeProfile(): RuntimeProfile {
  const ctx = ProjectInstanceContext.tryUse()
  if (ctx) {
    const mounted = activeProfilesByDirectory.get(ctx.directory)
    if (mounted) return mounted
  }
  return resolveRuntimeProfile()
}

/**
 * Open a session `HarnessPort` through the active Instance's `ExtensionHost`
 * service registry (`builtin:harness-protocol`). Fails explicitly when the
 * active runtime profile disables `agentLoop`.
 */
export async function openHarnessPort(sessionID: string): Promise<HarnessPort> {
  const host = await extensionHost()
  const service = host.getService<{ open: (sessionID: string) => Promise<HarnessPort> }>("builtin:harness-protocol")
  if (!service) {
    throw new Error(
      `Harness protocol service 'builtin:harness-protocol' is unavailable in runtime profile '${host.profile.id}'.`,
    )
  }
  return service.open(sessionID)
}

/**
 * Resolve dynamic executable Tool definitions registered by active
 * ExtensionHost tool providers in the current Project Instance.
 */
export async function extensionTools<ToolDef = unknown>(): Promise<readonly ToolDef[]> {
  if (!ProjectInstanceContext.tryUse()) return []
  const current = await state()
  return current.host.resolveDynamicTools<ToolDef>()
}

/** Preserve the caller-owned output mutated by the registered lifecycle handlers. */
export async function dispatchLifecycleHook<Output extends Record<string, unknown> = Record<string, unknown>>(input: {
  name: string
  projectDir?: string
  input: Record<string, unknown>
  output: Output
}): Promise<Output> {
  await dispatchRegisteredLifecycleHook(input, extensionHost)
  return input.output
}

export async function hasToolExecuteBeforeHooks(toolName: string): Promise<boolean> {
  const current = await state()
  if (current.host.hasHook("tool.execute.before", { excludeExtensionIDs: ["builtin:declarative-hooks"] })) {
    return true
  }
  if (!current.host.profile.features.declarativeHooks) return false
  return hasRuntimeDeclarativeHooksForEvent({ event: "PreToolUse", toolName })
}

export async function triggerPhysicalProvider<
  Name extends keyof Required<PhysicalProviderHooks>,
  Input = Parameters<Required<PhysicalProviderHooks>[Name]>[0],
  Output = Parameters<Required<PhysicalProviderHooks>[Name]>[1],
>(name: Name, input: Input, output: Output): Promise<Output> {
  const generation = (await state()).current
  return applyPhysicalProviderHooks(name, input, output, generation.hooks, generation.lifetime)
}

export async function applyPhysicalProviderHooks<
  Name extends keyof Required<PhysicalProviderHooks>,
  Input = Parameters<Required<PhysicalProviderHooks>[Name]>[0],
  Output = Parameters<Required<PhysicalProviderHooks>[Name]>[1],
>(
  name: Name,
  input: Input,
  output: Output,
  entries: HookEntry[],
  lifetime = new PluginHookLifetime(),
): Promise<Output> {
  let staged = output
  for (const entry of entries) {
    if (entry.owner !== "internal") continue
    const fn = entry.hook[name]
    if (!fn) continue
    try {
      const invoke = fn as (input: Input, output: Output, context: PluginHookContext) => unknown
      staged = await lifetime.transform(`${name} (${entry.specifier})`, input, staged, invoke)
    } catch (cause) {
      throw pluginFailure(`physical Provider hook ${String(name)}`, entry.specifier, cause)
    }
  }
  return publishHookOutput(output, staged)
}

/** Explicit selection belongs to the supplied candidate, including an empty selection. */
export async function list(specifiers?: readonly string[]) {
  const selected = specifiers === undefined ? undefined : [...specifiers]
  if (selected) {
    const config = await Config.get()
    if (!sameSpecifiers(selected, config.plugin ?? [])) {
      return (await loadSelection(selected)).hooks.map(entry => entry.hook)
    }
    await reconcilePlugins(config)
  }
  const { current } = await state()
  return current.hooks.map((entry) => entry.hook)
}

/** Exact identity of the loaded hook surface for occurrence materialization. */
export async function revision(): Promise<string> {
  const { current } = await state()
  return canonicalDigestSource("plugin-materialization-revision-v2", {
    opencorvus_version: Installation.VERSION,
    configured_specifiers: current.specifiers,
    loaded_hooks: current.hooks.map((entry) => ({
      owner: entry.owner,
      specifier: entry.specifier,
      service_id: entry.serviceID ?? null,
      hook_names: Reflect.ownKeys(entry.hook)
        .filter((key): key is string => typeof key === "string")
        .sort(compareCanonicalStrings),
      revision: entry.revision,
    })),
  }).sha256
}

/**
 * Project-independent built-in hook projection for the global Provider
 * control plane. Every returned hook owns authentication and any coupled
 * model projection; installed plugins remain owned by a concrete project
 * configuration and Instance.
 */
export async function listGlobalProviderHooks() {
  return globalProviderHooks()
}

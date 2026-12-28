import { extensionExecution, sessionExecution } from "@/application/execution"
import { Config } from "@/config/config"
import type { PluginHookContext, PluginServiceRegistration } from "@opencorvus-ai/plugin"
import { PluginHookError, PluginHookLifetime, publishHookOutput } from "./hook-lifetime"
import {
  PluginServiceRegistrationSchema, type PluginServiceInfo,
  PluginServiceRegistrationError, PluginServiceDuplicateIDError, type HookEntry,
} from "./contracts"
import { loadSelection } from "./selection"
import { ExtensionHost, type ExtensionHookHandler } from "@/runtime/extension-host"
import type { RuntimeHooks } from "./contracts"
import { pluginFailure } from "./resources"
import { GLOBAL_TOOL_IDS } from "@/tool/tool-id-catalog"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { SessionEventLog } from "@/session/event-log"
import { Instance } from "../../project/instance"
import {
  deliverDeclarativeHook,
  registerExtensionHostHookDispatcher,
  activeHookDirectory,
} from "@/hooks/dispatch"
import { DeclarativeHooks } from "@/hooks"

export async function prepareGeneration(config: Config.Info, parent?: AbortSignal) {
  const specifiers = config.plugin ?? []
  const selectedSpecifiers = Object.freeze([...specifiers])
  const lifetime = new PluginHookLifetime(parent)
  const { hooks, profile } = await loadSelection(selectedSpecifiers, lifetime)
  const host = ExtensionHost.create({ profile, lifetime })
  try {
    for (const [index, entry] of hooks.entries()) {
      await host.register({
        id: `${entry.owner}:${index}:${entry.specifier}`,
        kind: entry.owner === "internal" ? "auth-plugin" : "js-plugin",
        register(ctx) {
          for (const key of Object.keys(entry.hook) as Array<keyof RuntimeHooks>) {
            if (key === "auth" || key === "event" || key === "service" || key === "provider" || key === "config") {
              continue
            }
            const fn = entry.hook[key]
            if (typeof fn !== "function") continue
            ctx.registerHook(String(key), async (eventName, input, output, context) => {
              try {
                const invoke = fn as (input: unknown, output: unknown, context?: PluginHookContext) => unknown
                await invoke(input, output, context)
              } catch (cause) {
                throw pluginFailure(`hook ${eventName}`, entry.specifier, cause)
              }
            })
          }
        },
      })
    }
    let staged = config
    for (const entry of hooks) {
      const configure = entry.hook.config
      if (!configure) continue
      try {
        staged = await lifetime.transform(`config (${entry.specifier})`, undefined, staged,
          (_, draft, context) => configure.call(entry.hook, draft, context))
      } catch (cause) {
        throw pluginFailure("config hook", entry.specifier, cause)
      }
    }
    const services = await registerServices({ hooks, host, lifetime })
    if (lifetime.signal.aborted) throw new PluginHookError("PLUGIN_HOOK_CANCELLED", "initialization")
    publishHookOutput(config, staged)
    return { specifiers: selectedSpecifiers, hooks, host, services, lifetime, retire: host.dispose }
  } catch (error) {
    await host.dispose()
    throw error
  }
}

type Generation = Awaited<ReturnType<typeof prepareGeneration>>

// Keep shells, tools and the one directory lifecycle dispatcher mounted across selections.
export async function loadState(config: Config.Info) {
  const lifetime = new PluginHookLifetime()
  let current = await prepareGeneration(config, lifetime.signal)
  const host = ExtensionHost.create({ profile: current.host.profile, plugins: () => current, lifetime })
  if (host.profile.features.coreTools) {
    await host.register({
      id: "builtin:tool-registry",
      kind: "tool-group",
      register(ctx) {
        ctx.registerToolProvider(
          "builtin:tool-registry",
          Object.freeze({
            id: "builtin:tool-registry",
            listToolIDs: () => GLOBAL_TOOL_IDS,
          }),
        )
      },
    })
    await host.register({
      id: "builtin:shell-runtime",
      kind: "subsystem",
      register(ctx) {
        const closeShells = PersistentShellRegistry.bindDisposeAll("extension-host disposed")
        const closeBackground = BackgroundProcessRegistry.bindDisposeAll("extension-host disposed")
        ctx.registerService(
          "builtin:shell-runtime",
          Object.freeze({
            backgroundProcesses: BackgroundProcessRegistry,
            persistentShells: PersistentShellRegistry,
          }),
        )
        ctx.onDispose(async () => {
          await retireShellRuntime({ persistentShells: closeShells, backgroundProcesses: closeBackground })
        })
      },
    })
    const [{ VisionToolkitExtension }, RsiGenomeMicroToolExtension] = await Promise.all([
      import("@/vision-toolkit/extension"),
      extensionExecution.get().microTools(),
    ])
    await host.register(VisionToolkitExtension)
    await host.register(RsiGenomeMicroToolExtension)
  }
  if (host.profile.features.agentLoop) {
    await host.register({
      id: "builtin:harness-protocol",
      kind: "subsystem",
      register(ctx) {
        ctx.registerService(
          "builtin:harness-protocol",
          Object.freeze({
            open: async (sessionID: string) => {
              const SessionHarnessDriver = await sessionExecution.get().harness()
              return SessionHarnessDriver.open(sessionID)
            },
          }),
        )
      },
    })
  }
  if (host.profile.features.mcp) {
    await host.register({
      id: "builtin:mcp-connector",
      kind: "mcp-connector",
      register(ctx) {
        ctx.registerService(
          "builtin:mcp-connector",
          Object.freeze({
            status: async () => (await import("@/mcp/project-catalog")).status(),
            observedCatalogSnapshot: async () => (await import("@/mcp/project-catalog")).observedCatalogSnapshot(),
          }),
        )
      },
    })
  }
  if (host.profile.features.skills) {
    await host.register({
      id: "builtin:skill-source",
      kind: "skill-source",
      register(ctx) {
        ctx.registerService(
          "builtin:skill-source",
          Object.freeze({
            all: async () => (await import("@/skill")).Skill.all(),
            get: async (name: string) => (await import("@/skill")).Skill.get(name),
          }),
        )
      },
    })
  }
  if (host.profile.features.browserUse) {
    const { BrowserUseExtension } = await import("@/browser-use/extension")
    await host.register(BrowserUseExtension)
  }
  if (host.profile.features.computerUse) {
    const { ComputerUseExtension } = await import("@/computer-use/extension")
    await host.register(ComputerUseExtension)
  }
  if (host.profile.features.eventLog) {
    await host.register({
      id: "builtin:event-log",
      kind: "subsystem",
      register(ctx) {
        ctx.registerService("builtin:event-log", SessionEventLog)
      },
    })
  }
  if (host.profile.features.declarativeHooks) {
    await host.register({
      id: "builtin:declarative-hooks",
      kind: "declarative-hooks",
      register(ctx) {
        const directory = Instance.directory
        const dispatch: ExtensionHookHandler = (name, input, output) =>
          deliverDeclarativeHook({ name, projectDir: directory, input, output })
        for (const name of DeclarativeHooks.PLUGIN_EVENT_NAMES) ctx.registerHook(name, dispatch)
      },
    })
  }

  const directory = Instance.directory
  const unregisterLifecycle = registerExtensionHostHookDispatcher(directory, async ({ name, input, output }) => {
    const deliver = () => host.triggerHook(name, input, output)
    if (activeHookDirectory() === directory) await deliver()
    else await Instance.tryProvideActive({ directory, fn: deliver })
  })

  return {
    host,
    unregisterLifecycle,
    directory,
    signal: lifetime.signal,
    get current() { return current },
    async replace(next: Generation) {
      if (host.disposed) {
        await next.retire()
        throw new PluginHookError("PLUGIN_HOOK_CANCELLED", "replacement")
      }
      const previous = current
      current = next
      await previous.retire()
    },
  }
}

export async function retireShellRuntime(owners: Record<string, () => Promise<unknown>>) {
  const entries = Object.entries(owners)
  const settled = await Promise.allSettled(entries.map(([, close]) => Promise.resolve().then(close)))
  const failures = settled.flatMap((result, index) =>
    result.status === "rejected" ? [new Error(`Failed to retire ${entries[index]![0]}`, { cause: result.reason })] : [],
  )
  if (failures.length) throw new AggregateError(failures, "Shell runtime retirement failed")
}

function registrationList(result: PluginServiceRegistration | PluginServiceRegistration[] | void) {
  if (!result) return []
  return (Array.isArray(result) ? result : [result]).map((registration) =>
    PluginServiceRegistrationSchema.parse(registration),
  )
}

function manifestServiceOwner(entry: { specifier: string; serviceID?: string }) {
  return entry.serviceID ? `${entry.specifier}\u0000${entry.serviceID}` : undefined
}

async function registerServices(current: {
  hooks: HookEntry[]
  host: ReturnType<typeof ExtensionHost.create>
  lifetime: PluginHookLifetime
}) {
  const services = new Map<string, PluginServiceInfo>()
  const manifestOwners = new Map<string, { specifier: string; serviceID: string }>()
  const fulfilledManifestOwners = new Set<string>()
  for (const entry of current.hooks) {
    const owner = manifestServiceOwner(entry)
    if (owner && entry.serviceID) {
      manifestOwners.set(owner, { specifier: entry.specifier, serviceID: entry.serviceID })
    }
  }
  for (const entry of current.hooks) {
    const service = entry.hook.service
    if (!service) continue
    let registrations: PluginServiceRegistration[]
    try {
      registrations = registrationList(await current.lifetime.run(
        `service (${entry.specifier})`, context => service.call(entry.hook, context),
      ))
    } catch (cause) {
      if (cause instanceof PluginHookError) throw cause
      const message = cause instanceof Error ? cause.message : String(cause)
      throw new PluginServiceRegistrationError(
        { message, serviceID: entry.serviceID, specifier: entry.specifier },
        { cause },
      )
    }
    if (entry.serviceID) {
      const mismatch = registrations.find((registration) => registration.id !== entry.serviceID)
      if (mismatch) {
        throw new PluginServiceRegistrationError({
          message: `Manifest plugin declared service ${entry.serviceID} but registered ${mismatch.id}`,
          serviceID: entry.serviceID,
          specifier: entry.specifier,
        })
      }
      const owner = manifestServiceOwner(entry)
      if (registrations.length > 0 && owner) fulfilledManifestOwners.add(owner)
    }
    for (const registration of registrations) {
      const existing = services.get(registration.id)
      if (existing) {
        const error = new PluginServiceDuplicateIDError({
          message: `Plugin service ${registration.id} is registered by both ${existing.specifier} and ${entry.specifier}`,
          serviceID: registration.id,
          firstSpecifier: existing.specifier,
          secondSpecifier: entry.specifier,
        })
        throw error
      }
      services.set(registration.id, { ...registration, specifier: entry.specifier })
    }
  }
  for (const [owner, manifest] of manifestOwners) {
    if (fulfilledManifestOwners.has(owner)) continue
    throw new PluginServiceRegistrationError({
      message: `Manifest plugin did not register declared service ${manifest.serviceID}`,
      serviceID: manifest.serviceID,
      specifier: manifest.specifier,
    })
  }
  if (services.size > 0 && !current.host.hasExtension("builtin:plugin-services")) {
    await current.host.register({
      id: "builtin:plugin-services",
      kind: "subsystem",
      register(ctx) {
        for (const [serviceID, serviceInfo] of services) {
          ctx.registerService(serviceID, serviceInfo)
        }
      },
    })
  }
  return services
}

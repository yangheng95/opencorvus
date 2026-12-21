import { extensionExecution, sessionExecution } from "@/application/execution"
import { Config } from "@/config/config"
import { type PluginServiceRegistration } from "@opencorvus-ai/plugin"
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
import { Instance, reenterActiveInstance } from "../../project/instance"
import {
  dispatchRuntimeDeclarativeHook,
  registerExtensionHostHookDispatcher,
  activeHookDirectory,
} from "@/hooks/dispatch"
import { DeclarativeHooks } from "@/hooks"

export async function prepareGeneration(config: Config.Info) {
  const specifiers = config.plugin ?? []
  const selectedSpecifiers = Object.freeze([...specifiers])
  const { hooks, profile } = await loadSelection(selectedSpecifiers)
  const host = ExtensionHost.create({ profile })
  for (let index = 0; index < hooks.length; index++) {
    const entry = hooks[index]!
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
          ctx.registerHook(String(key), async (eventName, hookInput, hookOutput) => {
            try {
              await (fn as (input: unknown, output: unknown) => unknown)(hookInput, hookOutput)
            } catch (cause) {
              throw pluginFailure(`hook ${eventName}`, entry.specifier, cause)
            }
          })
        }
      },
    })
  }
  try {
    for (const entry of hooks) {
      if (!entry.hook.config) continue
      try {
        await entry.hook.config(config)
      } catch (cause) {
        throw pluginFailure("config hook", entry.specifier, cause)
      }
    }
    const services = await registerServices({ hooks, host })
    const pending = new Set<Promise<unknown>>()
    async function run<T>(fn: () => Promise<T>): Promise<T> {
      const operation = Promise.resolve().then(fn)
      pending.add(operation)
      try {
        return await operation
      } finally {
        pending.delete(operation)
      }
    }
    async function retire() {
      while (pending.size) await Promise.allSettled([...pending])
      await host.dispose()
    }
    return { specifiers: selectedSpecifiers, hooks, host, services, run, retire }
  } catch (error) {
    await host.dispose()
    throw error
  }
}

type Generation = Awaited<ReturnType<typeof prepareGeneration>>

// Keep shells, tools and the one directory lifecycle dispatcher mounted across selections.
export async function loadState(config: Config.Info) {
  let current = await prepareGeneration(config)
  const host = ExtensionHost.create({ profile: current.host.profile, plugins: () => current })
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
        const dispatch: ExtensionHookHandler = async (name, input, output) => {
          await dispatchRuntimeDeclarativeHook({ name, projectDir: directory, input, output })
        }
        for (const name of DeclarativeHooks.PLUGIN_EVENT_NAMES) ctx.registerHook(name, dispatch)
      },
    })
  }

  const directory = Instance.directory
  const unregisterLifecycle = registerExtensionHostHookDispatcher(directory, async ({ name, input, output }) => {
    const deliver = () => host.triggerHook(name, input, output)
    if (activeHookDirectory() === directory) await deliver()
    else await reenterActiveInstance({ directory, fn: deliver })
  })

  return {
    host,
    unregisterLifecycle,
    directory,
    get current() { return current },
    async replace(next: Generation) {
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

async function registerServices(current: { hooks: HookEntry[]; host: ReturnType<typeof ExtensionHost.create> }) {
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
    if (!entry.hook.service) continue
    let registrations: PluginServiceRegistration[]
    try {
      registrations = registrationList(await entry.hook.service())
    } catch (cause) {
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

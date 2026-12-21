import { extensionExecution, sessionExecution } from "@/application/execution"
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

// Only the live Instance owns services and the directory's lifecycle dispatcher.
export async function loadState(specifiers: readonly string[]) {
  const selectedSpecifiers = Object.freeze([...specifiers])
  const { hooks, profile, pluginInput } = await loadSelection(selectedSpecifiers)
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
    specifiers: selectedSpecifiers,
    hooks,
    host,
    unregisterLifecycle,
    input: pluginInput(),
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

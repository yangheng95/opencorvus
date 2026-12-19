import { Config } from "@/config/config"
import { Flag } from "@/flag/flag"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Filesystem } from "@/util/filesystem"
import { Log } from "@/util/log"
import { DeclarativeHooks, type DeclarativeHookDispatchInput, type HookDispatchResult } from "./index"

type DeclarativeHookEventName = (typeof DeclarativeHooks.ALL_DECLARATIVE_HOOK_EVENTS)[number]

export type RuntimeDeclarativeHookInput = Omit<
  DeclarativeHookDispatchInput,
  "inlineHooks" | "projectInlineHooks" | "trustedProjects" | "trustProjectHooks"
>

type ExtensionHostLifecycleDispatcher = (input: RuntimeDeclarativeHookInput) => Promise<void>

const extensionHostDispatchers = new Map<string, ExtensionHostLifecycleDispatcher>()

function normalizeProjectKey(dir: string): string {
  return Filesystem.normalizeForCompare(Filesystem.resolve(dir))
}

/**
 * Bind an active Instance's ExtensionHost to the unified lifecycle hook bus so
 * every lifecycle hook (`session.start/stop/end`, `permission.request`,
 * `notification`, `tool.execute.failure`, `subagent.stop`) flows through
 * ExtensionHost without introducing circular module imports.
 */
export function registerExtensionHostHookDispatcher(
  projectDir: string,
  dispatcher: ExtensionHostLifecycleDispatcher,
): () => void {
  const key = normalizeProjectKey(projectDir)
  extensionHostDispatchers.set(key, dispatcher)
  return () => {
    if (extensionHostDispatchers.get(key) === dispatcher) {
      extensionHostDispatchers.delete(key)
    }
  }
}

/** A stop or end event can outlive its Instance. */
export function activeHookDirectory() {
  try {
    return ProjectInstanceContext.use().directory
  } catch {
    return undefined
  }
}

/** Keep the global trust list separate from project-owned declarations. */
function hookSources(projectDir?: string) {
  return Config.withConfigGenerationRead(async () => {
    const globalConfig = await Config.getGlobal().catch(() => undefined)
    const active = !Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG && activeHookDirectory()
    const project = projectDir && active && normalizeProjectKey(active) === normalizeProjectKey(projectDir)
      ? await Config.state().catch(() => undefined)
      : undefined
    return {
      inlineHooks: globalConfig?.hooks,
      projectInlineHooks: project?.projectSource.hooks,
      trustedProjects: globalConfig?.trusted_hook_projects ?? [],
    }
  })
}

export async function dispatchRuntimeDeclarativeHook(input: RuntimeDeclarativeHookInput): Promise<HookDispatchResult> {
  return DeclarativeHooks.dispatchPluginLifecycle({ ...input, ...await hookSources(input.projectDir) })
}

export async function hasRuntimeDeclarativeHooksForEvent(input: {
  event: DeclarativeHookEventName
  toolName?: string
  projectDir?: string
}): Promise<boolean> {
  const targetDir = input.projectDir || activeHookDirectory()
  const sources = await hookSources(targetDir)
  const loaded = await DeclarativeHooks.loadHooksForDirectory(targetDir, input.event, sources.inlineHooks, sources)
  return loaded.entries.some(({ entry }) => DeclarativeHooks.matchesTool(entry.matcher, input.toolName))
}

/** Route every live instance through its host, including profiles with only JavaScript hooks. */
export async function dispatchLifecycleHook(input: RuntimeDeclarativeHookInput): Promise<void> {
  const active = activeHookDirectory()
  const projectDir = input.projectDir || active
  if (projectDir) {
    const key = normalizeProjectKey(projectDir)
    // Session creation can be the first lifecycle event, before any plugin lookup.
    if (!extensionHostDispatchers.has(key) && active && key === normalizeProjectKey(active)) {
      const { Plugin } = await import("@/plugin")
      await Plugin.extensionHost()
    }
    const dispatch = extensionHostDispatchers.get(key)
    if (dispatch) return dispatch({ ...input, projectDir })
  }
  // Detached cleanup (e.g. session.end) must not recreate a disposed project.
  await dispatchRuntimeDeclarativeHook({ ...input, projectDir })
}

const log = Log.create({ service: "hooks.runtime" })

/** The child reply or dispatch outcome is already committed when this event runs. */
export async function notifySubagentStop(projectDir: string, input: Record<string, unknown>, text: string) {
  try {
    await dispatchLifecycleHook({ name: "subagent.stop", projectDir, input, output: { text } })
  } catch (error) {
    log.warn("Subagent stop notification failed after settlement", {
      sessionID: input.sessionID, dispatchID: input.dispatchID, error,
    })
  }
}

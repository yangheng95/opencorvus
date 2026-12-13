import { Config } from "@/config/config"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Filesystem } from "@/util/filesystem"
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

/**
 * Single runtime dispatch boundary for declarative lifecycle hooks.
 * Resolves user-global hooks and the global-only `trusted_hook_projects`
 * allowlist separately from repository-local project hooks so untrusted
 * repositories cannot self-authorize or execute project hooks.
 */
export async function dispatchRuntimeDeclarativeHook(input: RuntimeDeclarativeHookInput): Promise<HookDispatchResult> {
  const globalConfig = await Config.getGlobal().catch(() => undefined)
  let projectInlineHooks: Record<string, unknown> | undefined
  if (input.projectDir) {
    try {
      const active = ProjectInstanceContext.use()
      if (normalizeProjectKey(active.directory) === normalizeProjectKey(input.projectDir)) {
        projectInlineHooks = (await Config.getProject().catch(() => undefined))?.hooks
      }
    } catch {
      projectInlineHooks = undefined
    }
  }
  return DeclarativeHooks.dispatchPluginLifecycle({
    ...input,
    inlineHooks: globalConfig?.hooks,
    projectInlineHooks,
    trustedProjects: globalConfig?.trusted_hook_projects ?? [],
  })
}

export async function hasRuntimeDeclarativeHooksForEvent(input: {
  event: DeclarativeHookEventName
  toolName?: string
  projectDir?: string
}): Promise<boolean> {
  const globalConfig = await Config.getGlobal().catch(() => undefined)
  let targetDir = input.projectDir
  let projectInlineHooks: Record<string, unknown> | undefined
  if (!targetDir) {
    try {
      targetDir = ProjectInstanceContext.use().directory
    } catch {
      targetDir = undefined
    }
  }
  if (targetDir) {
    try {
      const active = ProjectInstanceContext.use()
      if (normalizeProjectKey(active.directory) === normalizeProjectKey(targetDir)) {
        projectInlineHooks = (await Config.getProject().catch(() => undefined))?.hooks
      }
    } catch {
      projectInlineHooks = undefined
    }
  }
  const loaded = await DeclarativeHooks.loadHooksForDirectory(targetDir, input.event, globalConfig?.hooks, {
    projectInlineHooks,
    trustedProjects: globalConfig?.trusted_hook_projects ?? [],
  })
  return loaded.entries.some(({ entry }) => DeclarativeHooks.matchesTool(entry.matcher, input.toolName))
}

/**
 * Unified lifecycle hook entry point. Routes through the active project's
 * ExtensionHost (invoking JS Plugins + DeclarativeHooks in one bus) when bound,
 * and falls back cleanly to standalone declarative dispatch outside an active
 * Instance (e.g., post-disposal `session.end` or cross-project worker stop).
 */
export async function dispatchLifecycleHook(input: RuntimeDeclarativeHookInput): Promise<void> {
  let targetDir = input.projectDir
  if (!targetDir) {
    try {
      targetDir = ProjectInstanceContext.use().directory
    } catch {
      targetDir = undefined
    }
  }
  if (targetDir) {
    const dispatcher = extensionHostDispatchers.get(normalizeProjectKey(targetDir))
    if (dispatcher) {
      await dispatcher({ ...input, projectDir: targetDir })
      return
    }
  }
  await dispatchRuntimeDeclarativeHook({ ...input, projectDir: targetDir })
}

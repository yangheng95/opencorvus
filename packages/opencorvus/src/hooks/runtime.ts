import { Config } from "@/config/config"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Filesystem } from "@/util/filesystem"
import { DeclarativeHooks, type DeclarativeHookDispatchInput, type HookDispatchResult } from "./index"

export type RuntimeDeclarativeHookInput = Omit<
  DeclarativeHookDispatchInput,
  "inlineHooks" | "projectInlineHooks" | "trustedProjects" | "trustProjectHooks"
>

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
      if (
        Filesystem.normalizeForCompare(Filesystem.resolve(active.directory)) ===
        Filesystem.normalizeForCompare(Filesystem.resolve(input.projectDir))
      ) {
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

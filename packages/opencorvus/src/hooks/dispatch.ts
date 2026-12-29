import { Config } from "@/config/config"
import { Flag } from "@/flag/flag"
import { ProjectInstanceContext } from "@/project/instance-context"
import { ProviderError } from "@/provider/error"
import { Filesystem } from "@/util/filesystem"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { DeclarativeHooks, type DeclarativeHookDispatchInput, type HookDispatchResult } from "./index"

type DeclarativeHookEventName = (typeof DeclarativeHooks.ALL_DECLARATIVE_HOOK_EVENTS)[number]

export type RuntimeDeclarativeHookInput = Omit<
  DeclarativeHookDispatchInput,
  "inlineHooks" | "projectInlineHooks" | "trustedProjects" | "trustProjectHooks" | "sourceFailures" | "projectSourceFailures"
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
    const sourceFailures: string[] = []
    const projectSourceFailures: string[] = []
    const failed = (source: string) => (error: unknown) => {
      sourceFailures.push(source)
      Log.Default.warn("hook source unavailable", { source, reason: error instanceof Error ? error.name : "invalid" })
      return undefined
    }
    const globalState = await Config.getGlobalState().catch(failed("global config"))
    if (globalState?.hookSourceFailures.length) sourceFailures.push(...globalState.hookSourceFailures)
    const active = !Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG && activeHookDirectory()
    const project = projectDir && active && normalizeProjectKey(active) === normalizeProjectKey(projectDir)
      ? await Config.state().catch(failed("project config"))
      : undefined
    if (project?.hookSourceFailures.length) sourceFailures.push(...project.hookSourceFailures)
    if (project?.projectHookSourceFailures.length) projectSourceFailures.push(...project.projectHookSourceFailures)
    return {
      sourceFailures: [...new Set(sourceFailures)],
      projectSourceFailures: [...new Set(projectSourceFailures)],
      inlineHooks: globalState?.config.hooks,
      projectInlineHooks: project?.projectSource.hooks,
      trustedProjects: globalState?.config.trusted_hook_projects ?? [],
    }
  })
}

export async function dispatchRuntimeDeclarativeHook(input: RuntimeDeclarativeHookInput): Promise<HookDispatchResult> {
  return DeclarativeHooks.dispatchPluginLifecycle({ ...input, ...await hookSources(input.projectDir) })
}

const MAX_LIFECYCLE_FEEDBACK_LOG_CHARS = 1_000

/** The host and detached cleanup both have a void lifecycle contract. */
export async function deliverDeclarativeHook(input: RuntimeDeclarativeHookInput): Promise<void> {
  const { feedback, skippedUntrustedSources } = await dispatchRuntimeDeclarativeHook(input)
  if (skippedUntrustedSources?.length) {
    Log.Default.warn("declarative hook sources skipped by project trust policy", {
      event: input.name,
      projectDir: input.projectDir,
      skippedUntrustedSources: [...new Set(skippedUntrustedSources)],
    })
  }
  const hasOutputCollector =
    input.output !== null &&
    typeof input.output === "object" &&
    !Array.isArray(input.output) &&
    (Array.isArray((input.output as Record<string, unknown>).feedback) ||
      Array.isArray((input.output as Record<string, unknown>).context) ||
      typeof (input.output as Record<string, unknown>).output === "string")
  if (feedback.length > 0 && !hasOutputCollector) {
    Log.Default.info("declarative hook lifecycle feedback recorded", {
      event: input.name,
      projectDir: input.projectDir,
      feedback: feedback.map((item) =>
        sliceUtf16(ProviderError.redactSensitiveProviderText(item), 0, MAX_LIFECYCLE_FEEDBACK_LOG_CHARS),
      ),
    })
  }
}

export async function hasRuntimeDeclarativeHooksForEvent(input: {
  event: DeclarativeHookEventName
  toolName?: string
  projectDir?: string
}): Promise<boolean> {
  const targetDir = input.projectDir || activeHookDirectory()
  const sources = await hookSources(targetDir)
  const loaded = await DeclarativeHooks.loadHooksForDirectory(targetDir, input.event, sources.inlineHooks, sources)
  return loaded.sourceFailures.length > 0 || loaded.entries.some(({ entry }) => DeclarativeHooks.matchesTool(entry.matcher, input.toolName))
}

/** Route every live instance through its host, including profiles with only JavaScript hooks. */
export async function dispatchRegisteredLifecycleHook(input: RuntimeDeclarativeHookInput, initialize: () => Promise<unknown>): Promise<void> {
  const active = activeHookDirectory()
  const projectDir = input.projectDir || active
  if (projectDir) {
    const key = normalizeProjectKey(projectDir)
    // Session creation can be the first lifecycle event, before any plugin lookup.
    if (!extensionHostDispatchers.has(key) && active && key === normalizeProjectKey(active)) {
      await initialize()
    }
    const dispatch = extensionHostDispatchers.get(key)
    if (dispatch) return dispatch({ ...input, projectDir })
  }
  // Detached cleanup (e.g. session.end) must not recreate a disposed project.
  return deliverDeclarativeHook({ ...input, projectDir })
}

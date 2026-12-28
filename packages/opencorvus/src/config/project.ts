import { SkillReadDiagnostics } from "@/skill/read-diagnostics"
import path from "path"
import os from "os"
import { mergeDeep, unique } from "remeda"
import { Global } from "../global"
import { Flag } from "../flag/flag"
import { Auth } from "../auth"
import { isDeepStrictEqual } from "node:util"
import { createInstanceState } from "../project/instance-state"
import { ProjectInstanceContext } from "../project/instance-context"
import { Env } from "@/env"
import { fetchWellKnownManifest } from "@/auth/wellknown"
import { ConfigPaths } from "./paths"
import { Filesystem } from "@/util/filesystem"
import { Lock } from "@/util/lock"
import {
  type LoadStateOptions, TestHooks, mergeConfigConcatArrays, log, managedSecurity, recordConfigLayer,
} from "./core"
import { type ConfigLoadOptions, Info, type Source, managedConfigDir } from "./schema"
import {
  type ResourceDirectoryRevision,
  type SourceRevision,
  readResourceDirectoryRevision,
  readSourceSnapshot,
  loadSourceSnapshot,
  resourceRevisionsAreCurrent,
  sourceRevisionsAreCurrent,
} from "./generation"
import { parseSourceLayer, load, parseEffectiveConfig } from "./parse"
import {
  loadPackagedPlugins,
  loadPlugin,
  installDependencies,
  loadCommandInventory,
  deduplicatePlugins,
  type CommandLoadDiagnostic,
} from "./plugins"
import { assertGlobalConfigFile } from "./global"
import { setupDefaultTerminalProfiles } from "@/system-terminal/default-profiles"

export type LoadedState = Awaited<ReturnType<typeof loadStateOnce>>

function sameConfigPath(left: string, right: string): boolean {
  return Filesystem.normalizeForCompare(Filesystem.resolve(left)) === Filesystem.normalizeForCompare(Filesystem.resolve(right))
}

async function loadStateOnce(options: LoadStateOptions = {}) {
  const loadOptions: ConfigLoadOptions = {
    persistMigrations: options.readOnly !== true,
    projectOwnedSource: "non-project",
  }
  const directory = options.directory ?? ProjectInstanceContext.use().directory
  const worktree = options.worktree ?? ProjectInstanceContext.use().worktree
  const discovery = ConfigPaths.discovery()
  const canonicalProjectFile = discovery.project
    ? await ConfigPaths.assertCanonicalProject(directory, worktree)
    : undefined
  const { generation: authGeneration, credentials: auth } = await Auth.snapshot()
  const sourceRevisions = new Map<string, SourceRevision>()
  const resourceRevisions = new Map<string, ResourceDirectoryRevision>()
  const hookSourceFailures = new Set<string>()
  const projectHookSourceFailures = new Set<string>()
  const commandDiagnostics: Record<string, CommandLoadDiagnostic> = Object.create(null)
  const recordHookFailure = (projectOwned: boolean, sourceLabel?: string) => (source: string) => {
    if (projectOwned) projectHookSourceFailures.add("project:config.hooks")
    else hookSourceFailures.add(sourceLabel ?? source)
  }
  const trackResourceDirectory = async (dir: string, pattern: string) => {
    const revision = await readResourceDirectoryRevision(dir, pattern)
    resourceRevisions.set(`${revision.dir}\0${revision.pattern}`, revision)
  }
  const loadStateFile = async (filepath: string, fileOptions?: ConfigLoadOptions) => {
    if (
      options.globalFileOverride &&
      sameConfigPath(filepath, options.globalFileOverride.filepath)
    ) {
      return parseSourceLayer(options.globalFileOverride.config, filepath, fileOptions?.base)
    }
    if (
      options.projectFileOverride &&
      sameConfigPath(filepath, options.projectFileOverride.filepath)
    ) {
      return parseSourceLayer(options.projectFileOverride.config, filepath, fileOptions?.base)
    }
    const snapshot = await readSourceSnapshot(filepath)
    const path = ConfigPaths.source(snapshot.revision.origin)
    await TestHooks.afterSourceSnapshotRead?.({ path })
    const { config, revision } = await loadSourceSnapshot(snapshot, fileOptions)
    sourceRevisions.set(path, revision)
    await TestHooks.afterSourceSnapshotParsed?.({ path })
    return config
  }

  if (canonicalProjectFile) {
    const { revision } = await readSourceSnapshot(canonicalProjectFile)
    sourceRevisions.set(ConfigPaths.source(revision.origin), revision)
  }

  // Config loading order (low -> high precedence): https://opencorvus.ai/docs/config#precedence-order
  // 1) Remote .well-known/opencorvus (org defaults)
  // 2) Global config (<runtime-root>/config/opencorvus.jsonc)
  // 3) Custom config (OPENCORVUS_CONFIG)
  // 4) Project config (.opencorvus/opencorvus.jsonc)
  // 5) Other local config directory resources (.opencorvus/*)
  // 6) Inline config (OPENCORVUS_CONFIG_CONTENT)
  // Managed config directory is enterprise-only and always overrides everything above.
  let result: Info = Info.parse({})
  let projectSource: Source = {}
  for (const [key, value] of Object.entries(auth)) {
    if (value.type === "wellknown") {
      const { manifest, url } = await fetchWellKnownManifest(key, AbortSignal.timeout(10_000))
      const remoteConfig = manifest.config ?? {}
      result = mergeConfigConcatArrays(
        result,
        await load(
          JSON.stringify(remoteConfig),
          {
            dir: path.dirname(url),
            source: url,
            bindings: Env.configurationBinding(value.key, value.token),
          },
          { ...loadOptions, base: result, onInvalidHookEntry: recordHookFailure(false, url) },
        ),
        "remote",
      )
      log.debug("loaded remote config from well-known", { url: key })
    }
  }

  for (const plugin of await loadPackagedPlugins()) {
    result.plugin = [...(result.plugin ?? []), plugin]
  }

  // Global user config overrides remote config.
  const globalFile = await assertGlobalConfigFile()
  result = mergeConfigConcatArrays(
    result,
    await loadStateFile(globalFile, { ...loadOptions, base: result, onInvalidHookEntry: recordHookFailure(false, "config.hooks") }),
    "global",
  )

  // Custom config path overrides global config.
  if (Flag.OPENCORVUS_CONFIG) {
    result = mergeConfigConcatArrays(
      result,
      await loadStateFile(Flag.OPENCORVUS_CONFIG, { ...loadOptions, base: result, onInvalidHookEntry: recordHookFailure(false) }),
      "custom",
    )
    log.debug("loaded custom config", { path: Flag.OPENCORVUS_CONFIG })
  }

  result.agent = result.agent || {}
  result.plugin = result.plugin || []
  result.experimental = {
    auto_question: true,
    ...(result.experimental ?? {}),
  }

  const directories = await ConfigPaths.directories(directory, worktree, discovery)

  // .opencorvus directory config overrides (project and global) config sources.
  if (discovery.extra) {
    log.debug("loading config from OPENCORVUS_CONFIG_DIR", { path: discovery.extra })
  }

  type DependencyOutcome = { ok: true } | { ok: false; error: unknown }
  const deps: Promise<DependencyOutcome>[] = []

  for (const dir of unique(directories)) {
    const isProjectResourceDir = path.basename(Filesystem.resolve(dir)) === ".opencorvus"
    const isExactProjectConfigDir =
      canonicalProjectFile !== undefined &&
      sameConfigPath(dir, path.dirname(canonicalProjectFile))
    // The global file was already merged before the custom-file layer.
    // Keep its directory for resources without promoting its values again.
    const isGlobalConfigDir = sameConfigPath(dir, Global.Path.config)
    const isNonProjectConfigDir =
      (discovery.extra !== undefined && sameConfigPath(dir, discovery.extra)) || isGlobalConfigDir
    const loadsConfig = isExactProjectConfigDir || (isNonProjectConfigDir && !isGlobalConfigDir)
    if (loadsConfig) {
      const filepath = await ConfigPaths.assertCanonicalDirectory(dir)
      const projectOwnedSource = isExactProjectConfigDir ? "project" : "non-project"
      log.debug(`loading config from ${filepath}`)
      const layer = await loadStateFile(filepath, {
        ...loadOptions,
        projectOwnedSource,
        base: result,
        onInvalidHookEntry: recordHookFailure(isExactProjectConfigDir),
      })
      if (isExactProjectConfigDir) projectSource = layer
      result = mergeConfigConcatArrays(result, layer, isExactProjectConfigDir ? "project" : "extra")
      // to satisfy the type checker
      result.agent ??= {}
      result.plugin ??= []
    }

    // The plugin manifest install (`@opencorvus-ai/plugin` written as
    // `package.json` + node_modules) MUST stay inside opencorvus-owned
    // directories: the global config root, the project's `.opencorvus/`,
    // or an explicit `OPENCORVUS_CONFIG_DIR`. Writing it into a directory
    // walked-to from the active project directory (e.g. the project root itself,
    // when a `.opencorvus/` sibling sits one level up) would drop an
    // untracked `package.json` into the user's primary worktree — which
    // then collides with build-agent commits at `git merge --ff-only`
    // time. Those collisions were the root cause of the 2026-04-29
    // gemini-task scaffold merge failure.
    await trackResourceDirectory(dir, "{plugin,plugins}/**/*.{ts,js,json,jsonc}")
    const localPlugins = await loadPlugin(dir)
    if (!options.readOnly && (isProjectResourceDir || isNonProjectConfigDir) && localPlugins.length > 0) {
      // Readiness is meaningful only while holding the directory generation
      // owner. Always join it; the owned reader decides whether this caller
      // installs or observes the generation another backend just published.
      const operation = installDependencies(dir)
      deps.push(
        operation.then<DependencyOutcome, DependencyOutcome>(
          () => ({ ok: true }),
          (error) => ({ ok: false, error }),
        ),
      )
    }

    await trackResourceDirectory(dir, "{command,commands}/**/*.md")
    const loadedCommands = await loadCommandInventory(dir)
    for (const name of Object.keys(loadedCommands.commands)) {
      delete commandDiagnostics[name]
    }
    for (const [name, diagnostic] of Object.entries(loadedCommands.diagnostics)) {
      commandDiagnostics[name] = diagnostic
      if (result.command && Object.hasOwn(result.command, name)) {
        delete result.command[name]
      }
    }
    result.command = mergeDeep(result.command ?? {}, loadedCommands.commands)
    result.plugin.push(...localPlugins)
    if (localPlugins.length || Object.keys(loadedCommands.commands).length) {
      recordConfigLayer(result, result, {
        command: loadedCommands.commands,
        ...(localPlugins.length ? { plugin: localPlugins } : {}),
      }, isGlobalConfigDir ? "global" : isNonProjectConfigDir ? "extra" : "project")
    }
  }

  // Track absence too, so a running host can add or remove the inline layer.
  const inline = await readSourceSnapshot({ source: "OPENCORVUS_CONFIG_CONTENT", dir: directory })
  const layer = await loadSourceSnapshot(inline, {
    ...loadOptions,
    base: result,
    onInvalidHookEntry: recordHookFailure(false, "OPENCORVUS_CONFIG_CONTENT:hooks"),
  })
  sourceRevisions.set(ConfigPaths.source(layer.revision.origin), layer.revision)
  if (inline.text) {
    result = mergeConfigConcatArrays(result, layer.config, "inline")
    for (const name of Object.keys(layer.config.command ?? {})) delete commandDiagnostics[name]
  }

  // Load managed config files last (highest priority) - enterprise admin-controlled
  // Kept separate from directories array to avoid write operations when installing plugins
  // which would fail on system directories requiring elevated permissions
  // This way it only loads config file and not skills/plugins/commands
  const managedLoadOptions = {
    ...loadOptions,
    persistMigrations: false,
    base: result,
    onInvalidHookEntry: recordHookFailure(false),
  }
  const currentManagedDir = managedConfigDir()
  const managedFile = await ConfigPaths.assertCanonicalDirectory(currentManagedDir)
  const managed = await loadStateFile(managedFile, managedLoadOptions)
  result = mergeConfigConcatArrays(result, managed, "managed")
  for (const name of Object.keys(managed.command ?? {})) delete commandDiagnostics[name]

  if (!result.username) result.username = os.userInfo().username
  if (!result.terminal) {
    const defaultTerminal = setupDefaultTerminalProfiles()
    if (defaultTerminal) result.terminal = defaultTerminal
  }
  // Apply flag overrides for compaction settings
  if (Flag.OPENCORVUS_DISABLE_AUTOCOMPACT) {
    result.compaction = { ...result.compaction, auto: false }
    recordConfigLayer(result, result, { compaction: { auto: false } }, "flag")
  }

  result.plugin = deduplicatePlugins(result.plugin ?? [])
  result = recordConfigLayer(parseEffectiveConfig(result, managedFile), result, {}, "default")
  managedSecurity.set(result, {
    security_preset: managed.security_preset,
    permission_mode: managed.permission_mode,
    sandbox: managed.sandbox,
  })

  // Credential settlement needs the file's definitions even when this runtime ignores the project layer.
  if (options.inspectProjectSource && !canonicalProjectFile) {
    const filepath = await ConfigPaths.assertCanonicalProject(directory, worktree)
    projectSource = await loadStateFile(filepath, { ...loadOptions, projectOwnedSource: "project", base: result })
  }

  // NOTE: first-load auto-write of resolved config to the project directory
  // was removed (spec §6-2, rule 7/8). It wrote `result.model ??= DEFAULT_MODEL`
  // AND a frozen copy of the global-merged config into the project file, so
  // the project file permanently shadowed global config — the root cause of
  // "model 反复覆盖". Config now resolves in-memory only; a project config
  // file exists ONLY when explicitly created. With no model configured
  // anywhere, resolveAgentModel throws MissingModelConfigError (strict,
  // explicit — no DEFAULT_MODEL fallback).

  return {
    config: result,
    projectSource,
    hookSourceFailures: [...hookSourceFailures],
    projectHookSourceFailures: [...projectHookSourceFailures],
    commandDiagnostics,
    directory,
    worktree,
    discovery,
    managedDir: currentManagedDir,
    deps,
    authGeneration,
    sourceRevisions: [...sourceRevisions.values()],
    resourceRevisions: [...resourceRevisions.values()],
  }
}

export async function projectSourcesAreCurrent(state: LoadedState): Promise<boolean> {
  await assertGlobalConfigFile()
  if (state.discovery.project) {
    await ConfigPaths.assertCanonicalProject(state.directory, state.worktree)
  }
  if (state.discovery.extra) {
    await ConfigPaths.assertCanonicalDirectory(state.discovery.extra)
  }
  await ConfigPaths.assertCanonicalDirectory(state.managedDir)
  return (
    isDeepStrictEqual(state.authGeneration, await Auth.generations()) &&
    isDeepStrictEqual(state.discovery, ConfigPaths.discovery()) &&
    state.managedDir === managedConfigDir() &&
    (await sourceRevisionsAreCurrent(state.sourceRevisions)) &&
    (await resourceRevisionsAreCurrent(state.resourceRevisions))
  )
}

export async function loadState(options: LoadStateOptions = {}): Promise<LoadedState> {
  while (true) {
    const loaded = await SkillReadDiagnostics.phase("config.load", () => loadStateOnce(options))
    if (await SkillReadDiagnostics.phase("config.verify", () => projectSourcesAreCurrent(loaded))) return loaded
  }
}

export const stateSource = createInstanceState(
  () => SkillReadDiagnostics.initialize("config", () => loadState()),
  undefined,
  "config",
)

export async function resetProjectState(): Promise<void> {
  await using _owner = await Lock.write("config-peer-state-lifecycle")
  await stateSource.reset()
}

export async function resetAllProjectStates(): Promise<void> {
  await using _owner = await Lock.write("config-peer-state-lifecycle")
  await stateSource.resetAll()
}

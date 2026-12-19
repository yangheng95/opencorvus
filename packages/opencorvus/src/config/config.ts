import { Log } from "../util/log"
import { SkillReadDiagnostics } from "@/skill/read-diagnostics"
import { PackageInstallReceipt } from "@/bun/install-receipt"
import { CROSS_PROCESS_LOCK_RETRY, withProcessLock, withSharedJsonFactLock } from "@/util/process-lock"
import path from "path"
import { pathToFileURL } from "url"
import os from "os"
import z from "zod"
import { ModelsDev } from "../provider/models"
import { mergeDeep, pipe, unique } from "remeda"
import { Global } from "../global"
import fs from "fs/promises"
import { lazy } from "@opencorvus-ai/util/lazy"
import { NamedError } from "@opencorvus-ai/util/error"
import { DurablePublicationStore } from "@opencorvus-ai/util/durable-publication"
import { isBunExecutable } from "@opencorvus-ai/util/node-runtime"
import { isConversationMcpRef } from "@opencorvus-ai/util/conversation-mcp-ref"
import { CapabilityRules } from "@/capability/rules"
import { Flag } from "../flag/flag"
import { Auth } from "../auth"
import { parseEnvJson } from "./parse-env-json"
import { type ParseError as JsoncParseError, applyEdits, modify, parse as parseJsonc } from "jsonc-parser"
import { createHash } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import { isDeepStrictEqual } from "node:util"
import { createInstanceState } from "../project/instance-state"
import { Sandbox } from "../sandbox"
import { ProjectInstanceContext } from "../project/instance-context"
import { BunProc } from "@/bun"
import { Installation } from "@/installation"
import { ConfigMarkdown } from "./markdown"
import { constants, existsSync } from "fs"
import { GlobalBus, GlobalDisposed } from "@/bus/global"
import { BusEvent } from "@/bus/bus-event"
import { Glob } from "../util/glob"
import { PackageRegistry } from "@/bun/registry"
import { proxied } from "@/util/proxied"
import { ConfigPaths } from "./paths"
import { ConfigCandidateValidationError } from "./candidate-error"
import { Filesystem } from "@/util/filesystem"
import { ChannelCatalog, buildChannelSchema } from "@/channel/catalog"
import { Lock } from "@/util/lock"
import { AgentRoleContract } from "@/agent/role-contract"
import { PromptProfileConfigSchema, PromptProfileOverlaySchema } from "@/agent/prompt-profile"
import { isModelReference } from "@/provider/model-ref"
import { BROWSER_USE_TOOL_IDS, BrowserUseConfigSchema } from "@/browser-use/protocol"
import { COMPUTER_USE_TOOL_IDS, ComputerUseConfigSchema } from "@/computer-use/protocol"
import { McpConfigSchema } from "./mcp-schema"
import { SkillMountOverlaySchema, SkillMountProjectConfigSchema } from "@/skill/mount-config"
import {
  ExpertSquadRuntimeOverridesSchema,
  ExpertSquadRuntimeOverlaysSchema,
  RuntimeTemplateOverridesSchema,
  RuntimeTemplateOverlaysSchema,
} from "@/agent/runtime-override"

export namespace Config {
  /** The one dependency a config tree is installed for. */
  const PLUGIN_DEPENDENCY = "@opencorvus-ai/plugin"

  /** The version spec this channel installs and reads back. One spelling, so
   *  the receipt key and the manifest entry cannot drift apart. */
  const installTargetVersion = () => (Installation.isLocal() ? "*" : Installation.VERSION)

  export const ModelId = z
    .string()
    .refine(isModelReference, {
      message: 'Model must be in the format "provider/model".',
    })
    .meta({ $ref: "https://models.dev/model-schema.json#/$defs/Model" })
  export const DEFAULT_MODEL = "openai/gpt-5.5"
  const log = Log.create({ service: "config" })
  type LoadStateOptions = {
    readOnly?: boolean
    inspectProjectSource?: boolean
    directory?: string
    worktree?: string
    projectFileOverride?: {
      filepath: string
      config: Source
    }
    globalFileOverride?: {
      filepath: string
      config: Source
    }
  }

  type ConfigLoadOptions = {
    persistMigrations?: boolean
    projectOwnedSource?: "project" | "non-project"
    base?: Info
  }

  export namespace TestHooks {
    export let beforeGlobalPersist: (() => Promise<void>) | undefined
    export let afterSourceSnapshotRead: ((input: { path: string }) => Promise<void>) | undefined
    export let afterSourceSnapshotParsed: ((input: { path: string }) => Promise<void>) | undefined
    export let afterProjectConfigAdmission: ((input: { directory: string }) => Promise<void>) | undefined
    export let beforeProjectRuntimeSettlement:
      | ((input: { directory: string; config: Info }) => Promise<void>)
      | undefined
    export let beforePeerRuntimeSettlement: ((input: { directory: string; config: Info }) => Promise<void>) | undefined
    export let beforePeerRuntimePreparation: ((input: { directory: string; config: Info }) => Promise<void>) | undefined
    export let beforeGlobalRuntimeSettlement:
      | ((input: { transitions: readonly RuntimeTransition[] }) => Promise<void>)
      | undefined
  }

  const CONFIG_SCHEMA_URL = "https://opencorvus.ai/config.json"

  export type LegacyConversationCapabilitiesMigration = {
    agents: ("chat" | "work")[]
  }

  /** One-time cutover transform for legacy `{ skill_refs, mcp_server_refs }` arrays. */
  export function migrateLegacyConversationCapabilitiesConfig(input: unknown): {
    config: unknown
    migration?: LegacyConversationCapabilitiesMigration
  } {
    if (!input || typeof input !== "object" || Array.isArray(input)) return { config: input }
    const source = input as Record<string, unknown>
    const rawCaps = source.primary_assistant_capabilities
    if (!rawCaps || typeof rawCaps !== "object" || Array.isArray(rawCaps)) return { config: input }
    const caps = rawCaps as Record<string, unknown>
    const migratedAgents: ("chat" | "work")[] = []
    const nextCaps: Record<string, unknown> = { ...caps }
    for (const agentID of conversationAgents) {
      const entry = caps[agentID]
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue
      const record = entry as Record<string, unknown>
      const hasLegacySkills = Object.hasOwn(record, "skill_refs")
      const hasLegacyMcp = Object.hasOwn(record, "mcp_server_refs")
      if (!hasLegacySkills && !hasLegacyMcp) continue
      migratedAgents.push(agentID)
      const nextEntry: Record<string, unknown> = { ...record }
      if (hasLegacySkills) {
        const refs = Array.isArray(record.skill_refs) ? record.skill_refs : []
        if (!Object.hasOwn(nextEntry, "skills")) {
          nextEntry.skills = {
            policy: "explicit",
            ...(refs.length > 0 ? { enabled: refs } : {}),
          }
        }
        delete nextEntry.skill_refs
      }
      if (hasLegacyMcp) {
        const refs = Array.isArray(record.mcp_server_refs) ? record.mcp_server_refs : []
        if (!Object.hasOwn(nextEntry, "mcp_servers")) {
          nextEntry.mcp_servers = {
            policy: "explicit",
            ...(refs.length > 0 ? { enabled: refs } : {}),
          }
        }
        delete nextEntry.mcp_server_refs
      }
      nextCaps[agentID] = nextEntry
    }
    if (migratedAgents.length === 0) return { config: input }
    return {
      config: {
        ...source,
        primary_assistant_capabilities: nextCaps,
      },
      migration: { agents: migratedAgents },
    }
  }

  const NonProjectOwnedConfigBoundary = z
    .object({
      skill_mounts: z.never().optional(),
      primary_assistant_capabilities: z.never().optional(),
      local_environment: z.never().optional(),
    })
    .passthrough()

  const ProjectWritableConfigBoundary = z
    .object({
      execution_capacity: z.never().optional(),
      trusted_hook_projects: z.never().optional(),
    })
    .passthrough()

  function assertProjectOwnedConfigSource(data: unknown, source: string, loadOptions?: ConfigLoadOptions) {
    const parsed =
      loadOptions?.projectOwnedSource === "project"
        ? ProjectWritableConfigBoundary.safeParse(data)
        : NonProjectOwnedConfigBoundary.safeParse(data)
    if (parsed.success) return
    throw new InvalidError({ path: source, issues: parsed.error.issues })
  }

  // Managed settings directory for enterprise deployments (highest priority, admin-controlled)
  // These settings override all user and project settings
  function systemManagedConfigDir(): string {
    switch (process.platform) {
      case "darwin":
        return "/Library/Application Support/opencorvus"
      case "win32":
        return path.join(process.env.ProgramData || "C:\\ProgramData", "opencorvus")
      default:
        return "/etc/opencorvus"
    }
  }

  export function managedConfigDir() {
    return process.env.OPENCORVUS_TEST_MANAGED_CONFIG_DIR || systemManagedConfigDir()
  }

  const managedDir = managedConfigDir()

  const SecurityPresetSchema = z.enum(["read-only", "auto", "full-access"])
  const PermissionMode = z.enum(["full_access", "workspace_auto", "ask"])
  const SandboxMode = z.enum(["read-only", "workspace-write", "full-access"])
  export type SecurityPreset = z.infer<typeof SecurityPresetSchema>
  // Preserve declared administrative limits alongside each cached project snapshot.
  // They must never become writable, serializable configuration fields.
  const managedSecurity = new WeakMap<Info, Pick<Source, "security_preset" | "permission_mode" | "sandbox">>()

  export function resolveSecurityPreset(preset: SecurityPreset): Readonly<{
    permission_mode: "full_access" | "workspace_auto" | "ask"
    sandbox: Readonly<{
      mode: "read-only" | "workspace-write" | "full-access"
      allow_network: boolean
    }>
  }> {
    switch (preset) {
      case "read-only":
        return { permission_mode: "ask", sandbox: { mode: "read-only", allow_network: false } }
      case "auto":
        return { permission_mode: "workspace_auto", sandbox: { mode: "workspace-write", allow_network: false } }
      case "full-access":
        return { permission_mode: "full_access", sandbox: { mode: "full-access", allow_network: true } }
    }
  }

  function applySecurityPresetOverlay(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
    const preset = source.security_preset
    if (preset !== "read-only" && preset !== "auto" && preset !== "full-access") return target
    const resolved = resolveSecurityPreset(preset)
    const next = { ...target }
    if (source.permission_mode === undefined) {
      next.permission_mode = resolved.permission_mode
    }
    const sourceSandbox = isRecord(source.sandbox) ? source.sandbox : undefined
    const targetSandbox = isRecord(next.sandbox) ? { ...next.sandbox } : undefined
    if (targetSandbox) {
      if (sourceSandbox?.mode === undefined) delete targetSandbox.mode
      if (sourceSandbox?.allow_network === undefined) delete targetSandbox.allow_network
      if (Object.keys(targetSandbox).length === 0) {
        delete next.sandbox
      } else {
        next.sandbox = targetSandbox
      }
    }
    return next
  }

  function mergeConfigConcatArrays(target: Info, source: Source): Info {
    const merged = applySecurityPresetOverlay(
      mergeDeep(target, source) as Record<string, unknown>,
      isRecord(source) ? (source as Record<string, unknown>) : {},
    ) as Info
    if (target.plugin && source.plugin) {
      merged.plugin = Array.from(new Set([...target.plugin, ...source.plugin]))
    }
    if (target.instructions && source.instructions) {
      merged.instructions = Array.from(new Set([...target.instructions, ...source.instructions]))
    }
    if (target.skills?.paths && source.skills?.paths) {
      merged.skills = merged.skills || {}
      merged.skills.paths = Array.from(new Set([...target.skills.paths, ...source.skills.paths]))
    }
    if (target.skills?.urls && source.skills?.urls) {
      merged.skills = merged.skills || {}
      merged.skills.urls = Array.from(new Set([...target.skills.urls, ...source.skills.urls]))
    }
    return merged as Info
  }

  type SourceRevision = Readonly<{
    origin: string | { source: "OPENCORVUS_CONFIG_CONTENT"; dir: string }
    digest: string
    expandedDigest?: string
  }>

  type SourceSnapshot = Readonly<{
    revision: SourceRevision
    text?: string
  }>

  type LoadedState = Awaited<ReturnType<typeof loadStateOnce>>

  const MISSING_SOURCE_DIGEST = createHash("sha256").update("opencorvus.config-source.missing.v1\0").digest("hex")
  const GLOBAL_PROJECT_GENERATION_LOCK = "config-global-project-generation"
  type ConfigGenerationToken = {
    active: boolean
    pending: Set<Promise<unknown>>
  }

  const configGenerationOwner = new AsyncLocalStorage<ConfigGenerationToken | undefined>()

  export class ConfigGenerationReentrantMutationError extends Error {
    constructor() {
      super("A Config mutation cannot start inside another Config generation settlement")
      this.name = "ConfigGenerationReentrantMutationError"
    }
  }

  async function runWithinConfigGeneration<T>(token: ConfigGenerationToken, fn: () => Promise<T>): Promise<T> {
    const operation = Promise.resolve().then(fn)
    token.pending.add(operation)
    try {
      return await operation
    } finally {
      token.pending.delete(operation)
    }
  }

  /** Admit configuration-dependent initialization before publishing its shared promise. */
  export async function withConfigGenerationRead<T>(fn: () => Promise<T>): Promise<T> {
    const token = configGenerationOwner.getStore()
    if (token?.active) return runWithinConfigGeneration(token, fn)
    await using _owner = await Lock.read(GLOBAL_PROJECT_GENERATION_LOCK)
    const owned: ConfigGenerationToken = { active: true, pending: new Set() }
    try {
      return await configGenerationOwner.run(owned, fn)
    } finally {
      while (owned.pending.size > 0) await Promise.allSettled([...owned.pending])
      owned.active = false
    }
  }

  async function withConfigGenerationWrite<T>(fn: () => Promise<T>): Promise<T> {
    const inherited = configGenerationOwner.getStore()
    if (inherited?.active) throw new ConfigGenerationReentrantMutationError()
    await using _owner = await Lock.write(GLOBAL_PROJECT_GENERATION_LOCK)
    const token: ConfigGenerationToken = { active: true, pending: new Set() }
    try {
      return await configGenerationOwner.run(token, fn)
    } finally {
      while (token.pending.size > 0) await Promise.allSettled([...token.pending])
      token.active = false
    }
  }

  function sourceDigest(text: string | undefined): string {
    if (text === undefined) return MISSING_SOURCE_DIGEST
    return createHash("sha256").update("opencorvus.config-source.bytes.v1\0").update(text).digest("hex")
  }

  async function readSourceSnapshot(input: SourceRevision["origin"]): Promise<SourceSnapshot> {
    const origin = typeof input === "string" ? Filesystem.resolve(input) : input
    const text = typeof origin === "string" ? await readFile(origin) : Flag[origin.source]
    return { revision: { origin, digest: sourceDigest(text) }, text }
  }

  async function loadSourceSnapshot({ text, revision }: SourceSnapshot, options?: ConfigLoadOptions) {
    const { origin } = revision
    if (!text || (typeof origin === "string" && !text.trim())) return { config: {}, revision }
    const expanded = await ConfigPaths.substitute(text, origin)
    const data = ConfigPaths.parseExpanded(expanded.text, ConfigPaths.source(origin))
    const config = await loadParsed(data, origin, options)
    return {
      config,
      revision: expanded.referenced ? { ...revision, expandedDigest: sourceDigest(expanded.text) } : revision,
    }
  }

  async function sourceRevisionsAreCurrent(revisions: readonly SourceRevision[]): Promise<boolean> {
    const current = await Promise.all(revisions.map(async (expected) => {
      const { text, revision } = await readSourceSnapshot(expected.origin)
      if (revision.digest !== expected.digest) return false
      if (expected.expandedDigest === undefined) return true
      if (text === undefined) return false
      const expanded = await ConfigPaths.substitute(text, expected.origin)
      return sourceDigest(expanded.text) === expected.expandedDigest
    }))
    return current.every(Boolean)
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
    const auth = await Auth.all()
    const sourceRevisions = new Map<string, SourceRevision>()
    const loadStateFile = async (filepath: string, fileOptions?: ConfigLoadOptions) => {
      if (
        options.globalFileOverride &&
        Filesystem.resolve(filepath) === Filesystem.resolve(options.globalFileOverride.filepath)
      ) {
        return parseSourceLayer(options.globalFileOverride.config, filepath, fileOptions?.base)
      }
      if (
        options.projectFileOverride &&
        Filesystem.resolve(filepath) === Filesystem.resolve(options.projectFileOverride.filepath)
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
        process.env[value.key] = value.token
        log.debug("fetching remote config", { url: `${key}/.well-known/opencorvus` })
        const response = await fetch(`${key}/.well-known/opencorvus`, {
          signal: AbortSignal.timeout(10_000),
        })
        if (!response.ok) {
          await response.body?.cancel?.().catch(() => undefined)
          throw new Error(`failed to fetch remote config from ${key}: ${response.status}`)
        }
        const wellknown = (await response.json()) as any
        const remoteConfig = wellknown.config ?? {}
        result = mergeConfigConcatArrays(
          result,
          await load(
            JSON.stringify(remoteConfig),
            {
              dir: path.dirname(`${key}/.well-known/opencorvus`),
              source: `${key}/.well-known/opencorvus`,
            },
            { ...loadOptions, base: result },
          ),
        )
        log.debug("loaded remote config from well-known", { url: key })
      }
    }

    for (const plugin of await loadPackagedPlugins()) {
      result.plugin = [...(result.plugin ?? []), plugin]
    }

    // Global user config overrides remote config.
    const globalFile = await assertGlobalConfigFile()
    result = mergeConfigConcatArrays(result, await loadStateFile(globalFile, { ...loadOptions, base: result }))

    // Custom config path overrides global config.
    if (Flag.OPENCORVUS_CONFIG) {
      result = mergeConfigConcatArrays(
        result,
        await loadStateFile(Flag.OPENCORVUS_CONFIG, { ...loadOptions, base: result }),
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
      const isProjectResourceDir = dir.endsWith(".opencorvus")
      const isExactProjectConfigDir =
        canonicalProjectFile !== undefined &&
        Filesystem.resolve(dir) === Filesystem.resolve(path.dirname(canonicalProjectFile))
      const isNonProjectConfigDir = dir === discovery.extra || dir === Global.Path.config
      // The global file was already merged before the custom-file layer.
      // Keep its directory for resources without promoting its values again.
      const isGlobalConfigDir =
        Filesystem.normalizeForCompare(Filesystem.resolve(dir)) ===
        Filesystem.normalizeForCompare(Filesystem.resolve(Global.Path.config))
      const loadsConfig = isExactProjectConfigDir || (isNonProjectConfigDir && !isGlobalConfigDir)
      if (loadsConfig) {
        const filepath = await ConfigPaths.assertCanonicalDirectory(dir)
        const projectOwnedSource = isExactProjectConfigDir ? "project" : "non-project"
        log.debug(`loading config from ${filepath}`)
        const layer = await loadStateFile(filepath, { ...loadOptions, projectOwnedSource, base: result })
        if (isExactProjectConfigDir) projectSource = layer
        result = mergeConfigConcatArrays(result, layer)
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

      result.command = mergeDeep(result.command ?? {}, await loadCommand(dir))
      result.plugin.push(...localPlugins)
    }

    // Track absence too, so a running host can add or remove the inline layer.
    const inline = await readSourceSnapshot({ source: "OPENCORVUS_CONFIG_CONTENT", dir: directory })
    const layer = await loadSourceSnapshot(inline, { ...loadOptions, base: result })
    sourceRevisions.set(ConfigPaths.source(layer.revision.origin), layer.revision)
    if (inline.text) result = mergeConfigConcatArrays(result, layer.config)

    // Load managed config files last (highest priority) - enterprise admin-controlled
    // Kept separate from directories array to avoid write operations when installing plugins
    // which would fail on system directories requiring elevated permissions
    // This way it only loads config file and not skills/plugins/commands
    const managedLoadOptions = { ...loadOptions, persistMigrations: false, base: result }
    const managedFile = await ConfigPaths.assertCanonicalDirectory(managedDir)
    const managed = await loadStateFile(managedFile, managedLoadOptions)
    result = mergeConfigConcatArrays(result, managed)

    if (!result.username) result.username = os.userInfo().username
    // Apply flag overrides for compaction settings
    if (Flag.OPENCORVUS_DISABLE_AUTOCOMPACT) {
      result.compaction = { ...result.compaction, auto: false }
    }

    result.plugin = deduplicatePlugins(result.plugin ?? [])
    result = parseEffectiveConfig(result, managedFile)
    managedSecurity.set(result, { security_preset: managed.security_preset, permission_mode: managed.permission_mode, sandbox: managed.sandbox })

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
      discovery,
      deps,
      sourceRevisions: [...sourceRevisions.values()],
    }
  }

  async function projectSourcesAreCurrent(state: LoadedState): Promise<boolean> {
    return isDeepStrictEqual(state.discovery, ConfigPaths.discovery()) && sourceRevisionsAreCurrent(state.sourceRevisions)
  }

  async function loadState(options: LoadStateOptions = {}): Promise<LoadedState> {
    while (true) {
      const loaded = await SkillReadDiagnostics.phase("config.load", () => loadStateOnce(options))
      if (await SkillReadDiagnostics.phase("config.verify", () => projectSourcesAreCurrent(loaded))) return loaded
    }
  }

  const stateSource = createInstanceState(
    () => SkillReadDiagnostics.initialize("config", () => loadState()),
    undefined,
    "config",
  )

  async function resetProjectState(): Promise<void> {
    await using _owner = await Lock.write("config-peer-state-lifecycle")
    await stateSource.reset()
  }

  async function resetAllProjectStates(): Promise<void> {
    await using _owner = await Lock.write("config-peer-state-lifecycle")
    await stateSource.resetAll()
  }

  export const state = Object.assign(currentProjectState, {
    reset: resetProjectState,
    resetAll: resetAllProjectStates,
    inspectAll: stateSource.inspectAll,
  })

  export async function waitForDependencies() {
    const deps = await state().then((x) => x.deps)
    const outcomes = await SkillReadDiagnostics.phase("config.dependencies", () => Promise.all(deps))
    const errors = outcomes.flatMap((outcome) => (outcome.ok ? [] : [outcome.error]))
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) throw new AggregateError(errors, "Multiple config dependency installations failed")
  }

  async function withDependencyInstallOwner<T>(dir: string, fn: (ownedDirectory: string) => Promise<T>): Promise<T> {
    const ownedDirectory = Filesystem.resolve(dir)
    const key = `config-dependency-install:${Filesystem.normalizePath(ownedDirectory)}`
    await fs.mkdir(ownedDirectory, { recursive: true })
    // Dependency installation has no fixed wall-clock bound: registry access,
    // extraction and lifecycle scripts may all make legitimate progress for
    // longer than the generic keyed mutex's 30-second queue. Join the current
    // directory owner without inventing a shorter admission timeout, then use
    // the same retrying process lock as the other shared installation owners.
    using _directoryOwner = await Lock.write(key)
    return await withProcessLock(ownedDirectory, { realpath: false, retries: CROSS_PROCESS_LOCK_RETRY }, () =>
      fn(ownedDirectory),
    )
  }

  export async function installDependencies(dir: string) {
    return withDependencyInstallOwner(dir, async (dir) => {
      // A second project Instance may have completed the shared installation
      // while this owner waited. Re-check under both the process-local and
      // cross-process directory owner before changing canonical files.
      if (!(await needsInstallOwned(dir))) return
      const pkg = path.join(dir, "package.json")
      const gitignore = path.join(dir, ".gitignore")
      const targetVersion = installTargetVersion()
      const packageSchema = z.object({ dependencies: z.record(z.string(), z.string()).optional() }).passthrough()
      const previousPackage = await Filesystem.readText(pkg).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined
        throw error
      })
      const json =
        previousPackage === undefined ? { dependencies: {} } : packageSchema.parse(JSON.parse(previousPackage))
      json.dependencies = {
        ...json.dependencies,
        "@opencorvus-ai/plugin": targetVersion,
      }

      // Open the target generation before any canonical mutation. This
      // retires a historical target receipt first, so a crash can never pair
      // that receipt with bytes from this attempt and report them Ready.
      const installOccurrenceID = await PackageInstallReceipt.begin({
        root: dir,
        package: PLUGIN_DEPENDENCY,
        requestedVersion: targetVersion,
      })

      try {
        // Once the occurrence is open, advance the selector to the desired
        // generation and never roll it back independently of the physical
        // tree. A failed `bun install` may already have rewritten node_modules;
        // retaining the target selector beside a rolled-back/unsettled target
        // receipt makes the next owner reinstall. Restoring an old selector
        // would let its historical committed receipt bless that partial tree.
        await Filesystem.writeAtomic(pkg, JSON.stringify(json, null, 2))
        await Filesystem.writeAtomicIfAbsent(
          gitignore,
          ["node_modules", "package.json", "bun.lock", ".gitignore"].join("\n"),
        )
        // Install any additional dependencies defined in package.json so
        // local plugins can use their declared external packages.
        await BunProc.run(
          [
            "install",
            // TODO: get rid of this case (see: https://github.com/oven-sh/bun/issues/19936)
            ...(proxied() || process.env.CI ? ["--no-cache"] : []),
          ],
          { cwd: dir },
        )
        // Readiness is published only after the resolved tree verifies, so a
        // killed install can never be read back as an installed one.
        const installedVersion = z
          .object({ version: z.string().min(1) })
          .passthrough()
          .parse(await Filesystem.readJson(path.join(dir, "node_modules", PLUGIN_DEPENDENCY, "package.json"))).version
        await PackageInstallReceipt.verifyAndPublish({
          occurrenceID: installOccurrenceID,
          root: dir,
          package: PLUGIN_DEPENDENCY,
          requestedVersion: targetVersion,
          resolvedVersion: installedVersion,
          moduleDirectory: path.join(dir, "node_modules", PLUGIN_DEPENDENCY),
          // `bun install` installed everything this config declares, so the
          // receipt has to certify all of it: a tree whose user-declared
          // extra dependency never completed must not read as installed.
          additionalDependencies: Object.keys(json.dependencies ?? {}),
        })
      } catch (cause) {
        await PackageInstallReceipt.rollback(
          installOccurrenceID,
          cause instanceof Error ? cause.message : String(cause),
        ).catch(() => undefined)
        throw cause
      }
    })
  }

  async function isWritable(dir: string) {
    try {
      await fs.access(dir, constants.W_OK)
      return true
    } catch {
      return false
    }
  }

  async function needsInstallOwned(dir: string) {
    const nodeModules = path.join(dir, "node_modules")
    const pkg = path.join(dir, "package.json")
    const pkgExists = await Filesystem.exists(pkg)
    // Physical existence is not readiness. A killed `bun install` leaves a
    // node_modules tree and a package.json naming the right version behind,
    // and reading those as proof made every later load use an incomplete tree
    // forever. The completeness receipt for this exact tree and revision is
    // the authority, exactly as it is for the shared registry cache.
    let required = !existsSync(nodeModules) || !pkgExists
    if (!required) {
      const parsed = z
        .object({ dependencies: z.record(z.string(), z.string()).optional() })
        .passthrough()
        .parse(await Filesystem.readJson(pkg))
      const depVersion = parsed.dependencies?.["@opencorvus-ai/plugin"]
      if (!depVersion) required = true
      else {
        // The spec the install writes is the spec this compares against — one
        // spelling of the channel's target, so the receipt key and the manifest
        // entry cannot drift apart. The local channel's spec is a wildcard, and
        // every version satisfies a wildcard, so asking the registry whether it
        // was outdated was a network round trip whose only possible answer was
        // the one this comparison already gives.
        required = depVersion !== installTargetVersion()
      }
      if (!required) {
        const published = await PackageInstallReceipt.isPublished({
          root: dir,
          package: PLUGIN_DEPENDENCY,
          version: depVersion!,
        })
        if (!published) {
          log.info("config dependency tree has no completeness receipt, reinstalling", { dir, depVersion })
          required = true
        }
      }
    }
    if (!required) return false
    if (!(await isWritable(dir))) {
      throw new Error(`Config dependency installation is required but the directory is not writable: ${dir}`)
    }
    return true
  }

  export async function needsInstall(dir: string) {
    return withDependencyInstallOwner(dir, needsInstallOwned)
  }

  function rel(item: string, patterns: string[]) {
    const normalizedItem = item.replaceAll("\\", "/")
    for (const pattern of patterns) {
      const index = normalizedItem.indexOf(pattern)
      if (index === -1) continue
      return normalizedItem.slice(index + pattern.length)
    }
  }

  function trim(file: string) {
    const ext = path.extname(file)
    return ext.length ? file.slice(0, -ext.length) : file
  }

  const legacyBuiltinKinds = ["browser", "computer"] as const
  const conversationAgents = ["chat", "work"] as const

  function legacyBuiltinCommand(kind: (typeof legacyBuiltinKinds)[number], command: string[]): boolean {
    const [executable, argument, target] = command
    if (!executable || !argument) return false
    const bun = isBunExecutable(executable)
    if (command.length === 2 && kind === "computer" && bun) {
      return path.win32.isAbsolute(argument) && argument.replaceAll("\\", "/").endsWith("/src/mcp/computer/stdio.ts")
    }
    if (command.length !== 3 || argument !== "mcp" || target !== kind) return false
    const name = path.win32.basename(executable).toLowerCase()
    return name === "opencorvus" || name === "opencorvus.exe" || (kind === "browser" && bun)
  }

  function migrateLegacyBuiltinMcp(value: Record<string, unknown>, base: Info): Record<string, unknown> {
    const mcp = value.mcp
    if (!isRecord(mcp)) return value
    let nextMcp: Record<string, unknown> | undefined
    const next = { ...value }
    for (const kind of legacyBuiltinKinds) {
      const entry = mcp[kind]
      if (!isRecord(entry)) continue
      // A project can disable an inherited external server with the same shorthand.
      const disabled = entry.enabled === false && Object.keys(entry).length === 1 && !base.mcp?.[kind]
      if (!disabled) {
        const local = McpLocal.safeParse(entry)
        if (!local.success || !legacyBuiltinCommand(kind, local.data.command)) continue
      }
      nextMcp ??= { ...mcp }
      delete nextMcp[kind]
      const native = value[kind]
      if (native === undefined || isRecord(native)) next[kind] = { enabled: entry.enabled !== false, ...native }
    }
    return nextMcp ? { ...next, mcp: nextMcp } : value
  }

  async function loadCommand(dir: string) {
    const result: Record<string, Command> = {}
    for (const item of await Glob.scan("{command,commands}/**/*.md", {
      cwd: dir,
      absolute: true,
      dot: true,
      symlink: true,
    })) {
      const md = await ConfigMarkdown.parse(item)

      const patterns = ["/.opencorvus/command/", "/.opencorvus/commands/", "/command/", "/commands/"]
      const file = rel(item, patterns) ?? path.basename(item)
      const name = trim(file)

      const config = {
        name,
        ...md.data,
        template: md.content.trim(),
      }
      const parsed = Command.safeParse(config)
      if (parsed.success) {
        result[config.name] = parsed.data
        continue
      }
      throw new InvalidError({ path: item, issues: parsed.error.issues }, { cause: parsed.error })
    }
    return result
  }

  function packagedPluginRoots() {
    const explicit = (process.env.OPENCORVUS_PACKAGED_PLUGIN_DIR ?? "")
      .split(path.delimiter)
      .map((item) => item.trim())
      .filter(Boolean)
    return unique([...explicit, path.dirname(process.execPath)])
  }

  async function loadPackagedPlugins() {
    const plugins: string[] = []
    for (const dir of packagedPluginRoots()) {
      plugins.push(...(await loadPlugin(dir)))
    }
    return plugins
  }

  async function loadPlugin(dir: string) {
    const plugins: string[] = []

    for (const item of await Glob.scan("{plugin,plugins}/**/*.{ts,js,json}", {
      cwd: dir,
      absolute: true,
      dot: true,
      symlink: true,
    })) {
      plugins.push(pathToFileURL(item).href)
    }
    return plugins
  }

  /**
   * Extracts a canonical plugin name from a plugin specifier.
   * - For file:// URLs: extracts filename without extension
   * - For npm packages: extracts package name without version
   *
   * @example
   * getPluginName("file:///path/to/plugin/foo.js") // "foo"
   * getPluginName("oh-my-opencorvus@2.4.3") // "oh-my-opencorvus"
   * getPluginName("@scope/pkg@1.0.0") // "@scope/pkg"
   */
  export function getPluginName(plugin: string): string {
    if (plugin.startsWith("file://")) {
      return path.parse(new URL(plugin).pathname).name
    }
    const lastAt = plugin.lastIndexOf("@")
    if (lastAt > 0) {
      return plugin.substring(0, lastAt)
    }
    return plugin
  }

  /**
   * Deduplicates plugins by name, with later entries (higher priority) winning.
   * Priority order (highest to lowest):
   * 1. Local plugin/ directory
   * 2. Local opencorvus.jsonc
   * 3. Global plugin/ directory
   * 4. Global opencorvus.jsonc
   *
   * Since plugins are added in low-to-high priority order,
   * we reverse, deduplicate (keeping first occurrence), then restore order.
   */
  export function deduplicatePlugins(plugins: string[]): string[] {
    // seenNames: canonical plugin names for duplicate detection
    // e.g., "oh-my-opencorvus", "@scope/pkg"
    const seenNames = new Set<string>()

    // uniqueSpecifiers: full plugin specifiers to return
    // e.g., "oh-my-opencorvus@2.4.3", "file:///path/to/plugin.js"
    const uniqueSpecifiers: string[] = []

    for (const specifier of plugins.toReversed()) {
      const name = getPluginName(specifier)
      if (!seenNames.has(name)) {
        seenNames.add(name)
        uniqueSpecifiers.push(specifier)
      }
    }

    return uniqueSpecifiers.toReversed()
  }

  export const McpLocal = McpConfigSchema.McpLocal
  export const McpOAuth = McpConfigSchema.McpOAuth
  export type McpOAuth = McpConfigSchema.McpOAuth
  export const McpStaticCredential = McpConfigSchema.McpStaticCredential
  export type McpStaticCredential = McpConfigSchema.McpStaticCredential
  export const McpRemote = McpConfigSchema.McpRemote
  export const Mcp = McpConfigSchema.Mcp
  export type Mcp = McpConfigSchema.Mcp

  export const PermissionAction = z.enum(["allow", "deny"]).meta({
    ref: "PermissionActionConfig",
  })
  export type PermissionAction = z.infer<typeof PermissionAction>

  export const PermissionObject = z.record(z.string(), PermissionAction).meta({
    ref: "PermissionObjectConfig",
  })
  export type PermissionObject = z.infer<typeof PermissionObject>

  export const PermissionRule = z.union([PermissionAction, PermissionObject]).meta({
    ref: "PermissionRuleConfig",
  })
  export type PermissionRule = z.infer<typeof PermissionRule>

  export const Permission = z
    .union([
      // Last matching rule wins. Start with the authored map so named fields
      // and wildcard fields retain their relative positions during validation.
      z.record(z.string(), PermissionRule).and(z.looseObject({
        todo: PermissionAction.optional(),
        question: PermissionAction.optional(),
        webfetch: PermissionAction.optional(),
        websearch: PermissionAction.optional(),
        external_code_search: PermissionAction.optional(),
        doom_loop: PermissionAction.optional(),
      })),
      PermissionAction,
    ])
    .meta({
      ref: "PermissionConfig",
    })
  export type Permission = z.infer<typeof Permission>

  export const PrimaryAssistantID = z.enum(["coding", "chat", "control", "mission"])

  export const Command = z.object({
    template: z.string(),
    description: z.string().optional(),
    agent: PrimaryAssistantID.optional(),
    model: ModelId.optional(),
  })
  export type Command = z.infer<typeof Command>

  export const Skills = z.object({
    paths: z.array(z.string()).optional().describe("Additional paths to skill folders"),
    urls: z
      .array(z.string())
      .optional()
      .describe("URLs to fetch skills from (e.g., https://example.com/.well-known/skills/)"),
  })
  export type Skills = z.infer<typeof Skills>

  export const PackageUpdates = z
    .object({
      server_url: z
        .string()
        .url()
        .refine((value) => URL.canParse(value) && ["http:", "https:"].includes(new URL(value).protocol), {
          message: "package_updates.server_url must use http:// or https://.",
        })
        .describe("Base URL for the OpenCorvus Expert Squad and Skill update service"),
    })
    .strict()
  export type PackageUpdates = z.infer<typeof PackageUpdates>

  export const NativeAgentOverride = z
    .object({
      model: ModelId.optional(),
      variant: z
        .string()
        .optional()
        .describe("Default model variant for this agent (applies only when using the agent's configured model)."),
      temperature: z.number().optional(),
      top_p: z.number().optional(),
      prompt: z.string().optional(),
      prompt_append: z
        .string()
        .optional()
        .describe("Additional instructions appended after a code-owned stage-agent core prompt."),
      description: z.string().optional().describe("Description of when to use the agent"),
      options: z.record(z.string(), z.any()).optional(),
      color: z
        .union([
          z.string().regex(/^#[0-9a-fA-F]{6}$/, "Invalid hex color format"),
          z.enum(["primary", "secondary", "accent", "success", "warning", "error", "info"]),
        ])
        .optional()
        .describe("Hex color code (e.g., #FF5733) or theme color (e.g., primary)"),
      steps: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Maximum number of agentic iterations before forcing text-only response"),
      permission: Permission.optional(),
    })
    .strict()
    .meta({
      ref: "NativeAgentOverride",
    })
  export type NativeAgentOverride = z.infer<typeof NativeAgentOverride>

  export const MemoryAgentOverride = NativeAgentOverride.omit({ model: true }).meta({ ref: "MemoryAgentOverride" })
  export type MemoryAgentOverride = z.infer<typeof MemoryAgentOverride>

  // Session overlay: the EXACT subset of config a session may override
  // (decision §6-1, widest set). `.strict()` is the pinned-invariant guard
  // Role grants, permission rules, provider credentials, MCP and filesystem
  // exceptions stay outside this surface. Managed limits also apply on reads.
  // Every overlay value is `.nullable()`: a session overlay is an RFC 7396
  // merge-patch, so `null` is a first-class, schema-validated "delete this
  // override" signal (NOT an out-of-band `as never`). This keeps the gate
  // (Overlay) and the merge API (mergeOverlay) in lockstep.
  const OverlayAgent = z
    .object({
      // ModelId reused from the single source so model format stays in sync.
      model: ModelId.nullable().optional(),
      // variant selects a model variant for the agent's configured model — it
      // is part of the model-selection family opened by decision §6-1.
      variant: z.string().nullable().optional(),
      temperature: z.number().nullable().optional(),
      top_p: z.number().nullable().optional(),
      prompt: z.string().nullable().optional(),
      prompt_append: z.string().nullable().optional(),
    })
    .strict()

  // Exact session-overridable surface (decision §6-1 "widest"; spec §5/§13):
  // model + variant + temperature + top_p + agent prompt/prompt_append, plus
  // the system-scope prompt record (same shape as Info.prompt by design — a
  // session may override any prompt slot; prompts carry no security/cost
  // boundary, unlike the .strict()-excluded permission/tools/mcp/provider).
  export const Overlay = z
    .object({
      security_preset: SecurityPresetSchema.nullable().optional(),
      permission_mode: PermissionMode.nullable().optional(),
      sandbox: z.object({ mode: SandboxMode.nullable().optional() }).strict().nullable().optional(),
      model: ModelId.nullable().optional(),
      prompt: z.record(z.string(), z.string().nullable()).nullable().optional(),
      prompt_profile: z
        .lazy(() => PromptProfileOverlaySchema)
        .nullable()
        .optional(),
      skill_mounts: SkillMountOverlaySchema.nullable().optional(),
      runtime_templates: RuntimeTemplateOverlaysSchema.nullable().optional(),
      expert_squads: ExpertSquadRuntimeOverlaysSchema.nullable().optional(),
      agent: z
        .object({
          coding: OverlayAgent.nullable().optional(),
          chat: OverlayAgent.nullable().optional(),
          control: OverlayAgent.nullable().optional(),
          mission: OverlayAgent.nullable().optional(),
          title: OverlayAgent.nullable().optional(),
          summary: OverlayAgent.nullable().optional(),
          compaction: OverlayAgent.nullable().optional(),
          orchestrator: OverlayAgent.nullable().optional(),
        })
        .strict()
        .nullable()
        .optional(),
    })
    .strict()
    .superRefine((overlay, ctx) => {
      for (const [agentID, agentConfig] of Object.entries(overlay.agent ?? {})) {
        if (!agentConfig) continue
        const role = AgentRoleContract.get(agentID)
        if (role.promptConfigMode === "append" && agentConfig.prompt !== undefined) {
          ctx.addIssue({
            code: "custom",
            path: ["agent", agentID, "prompt"],
            message: `configOverlay.agent.${agentID}.prompt is invalid for append-mode agents; use prompt_append.`,
          })
        }
        if (
          role.promptConfigMode === "none" &&
          (agentConfig.prompt !== undefined || agentConfig.prompt_append !== undefined)
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["agent", agentID],
            message: `configOverlay.agent.${agentID} prompt configuration is not editable.`,
          })
        }
      }
    })
  export type Overlay = z.output<typeof Overlay>

  export const ConversationCapabilityDomainPolicy = z.enum(["auto", "explicit"])
  export type ConversationCapabilityDomainPolicy = z.output<typeof ConversationCapabilityDomainPolicy>

  export const ConversationMcpRef = z.string().min(1, { abort: true }).refine(isConversationMcpRef, {
    message: "An MCP assignment requires a connection name without leading or trailing whitespace.",
  })
  function capabilityDomain(ref: z.ZodString) {
    return z.object({
      policy: ConversationCapabilityDomainPolicy.optional(),
      enabled: z.array(ref).optional(),
      disabled: z.array(ref).optional(),
    }).strict()
  }
  export const ConversationCapabilityDomainConfig = capabilityDomain(z.string().trim().min(1))
  export type ConversationCapabilityDomainConfig = z.output<typeof ConversationCapabilityDomainConfig>

  export const PrimaryAssistantAgentCapabilities = z
    .object({
      skills: ConversationCapabilityDomainConfig.optional(),
      mcp_servers: capabilityDomain(ConversationMcpRef).optional(),
    })
    .strict()
  export type PrimaryAssistantAgentCapabilities = z.output<typeof PrimaryAssistantAgentCapabilities>

  export const PrimaryAssistantCapabilities = z
    .object({
      chat: PrimaryAssistantAgentCapabilities.optional(),
      work: PrimaryAssistantAgentCapabilities.optional(),
    })
    .strict()
  export type PrimaryAssistantCapabilities = z.output<typeof PrimaryAssistantCapabilities>

  export const Keybinds = z
    .object({
      leader: z.string().optional().default("ctrl+x").describe("Leader key for keybind combinations"),
      app_exit: z.string().optional().default("ctrl+c,ctrl+d,<leader>q").describe("Exit the application"),
      editor_open: z.string().optional().default("<leader>e").describe("Open external editor"),
      theme_list: z.string().optional().default("<leader>t").describe("List available themes"),
      sidebar_toggle: z.string().optional().default("<leader>b").describe("Toggle sidebar"),
      scrollbar_toggle: z.string().optional().default("none").describe("Toggle session scrollbar"),
      username_toggle: z.string().optional().default("none").describe("Toggle username visibility"),
      status_view: z.string().optional().default("<leader>s").describe("View status"),
      session_export: z.string().optional().default("<leader>x").describe("Export session to editor"),
      session_new: z.string().optional().default("<leader>n").describe("Create a new session"),
      session_list: z.string().optional().default("<leader>l").describe("List all sessions"),
      session_timeline: z.string().optional().default("<leader>g").describe("Show session timeline"),
      session_fork: z.string().optional().default("none").describe("Fork session from message"),
      session_rename: z.string().optional().default("ctrl+r").describe("Rename session"),
      session_delete: z.string().optional().default("ctrl+d").describe("Delete session"),
      stash_delete: z.string().optional().default("ctrl+d").describe("Delete stash entry"),
      model_provider_list: z.string().optional().default("ctrl+a").describe("Open provider list from model dialog"),
      model_favorite_toggle: z.string().optional().default("ctrl+f").describe("Toggle model favorite status"),
      session_share: z.string().optional().default("none").describe("Share current session"),
      session_unshare: z.string().optional().default("none").describe("Unshare current session"),
      session_interrupt: z.string().optional().default("escape").describe("Interrupt current session"),
      session_compact: z.string().optional().default("<leader>c").describe("Compact the session"),
      messages_page_up: z.string().optional().default("pageup,ctrl+alt+b").describe("Scroll messages up by one page"),
      messages_page_down: z
        .string()
        .optional()
        .default("pagedown,ctrl+alt+f")
        .describe("Scroll messages down by one page"),
      messages_line_up: z.string().optional().default("ctrl+alt+y").describe("Scroll messages up by one line"),
      messages_line_down: z.string().optional().default("ctrl+alt+e").describe("Scroll messages down by one line"),
      messages_half_page_up: z.string().optional().default("ctrl+alt+u").describe("Scroll messages up by half page"),
      messages_half_page_down: z
        .string()
        .optional()
        .default("ctrl+alt+d")
        .describe("Scroll messages down by half page"),
      messages_first: z.string().optional().default("ctrl+g,home").describe("Navigate to first message"),
      messages_last: z.string().optional().default("ctrl+alt+g,end").describe("Navigate to last message"),
      messages_next: z.string().optional().default("none").describe("Navigate to next message"),
      messages_previous: z.string().optional().default("none").describe("Navigate to previous message"),
      messages_last_user: z.string().optional().default("none").describe("Navigate to last user message"),
      messages_copy: z.string().optional().default("<leader>y").describe("Copy message"),
      messages_undo: z.string().optional().default("<leader>u").describe("Undo message"),
      messages_redo: z.string().optional().default("<leader>r").describe("Redo message"),
      messages_toggle_conceal: z
        .string()
        .optional()
        .default("<leader>h")
        .describe("Toggle code block concealment in messages"),
      tool_details: z.string().optional().default("none").describe("Toggle tool details visibility"),
      model_list: z.string().optional().default("<leader>m").describe("List available models"),
      model_cycle_recent: z.string().optional().default("f2").describe("Next recently used model"),
      model_cycle_recent_reverse: z.string().optional().default("shift+f2").describe("Previous recently used model"),
      model_cycle_favorite: z.string().optional().default("none").describe("Next favorite model"),
      model_cycle_favorite_reverse: z.string().optional().default("none").describe("Previous favorite model"),
      command_list: z.string().optional().default("ctrl+p").describe("List available commands"),
      agent_list: z.string().optional().default("<leader>a").describe("List agents"),
      agent_cycle: z.string().optional().default("tab").describe("Next agent"),
      agent_cycle_reverse: z.string().optional().default("shift+tab").describe("Previous agent"),
      variant_cycle: z.string().optional().default("ctrl+t").describe("Cycle model variants"),
      input_clear: z.string().optional().default("ctrl+c").describe("Clear input field"),
      input_paste: z.string().optional().default("ctrl+v").describe("Paste from clipboard"),
      input_submit: z.string().optional().default("return").describe("Submit input"),
      input_newline: z
        .string()
        .optional()
        .default("shift+return,ctrl+return,alt+return,ctrl+j")
        .describe("Insert newline in input"),
      input_move_left: z.string().optional().default("left,ctrl+b").describe("Move cursor left in input"),
      input_move_right: z.string().optional().default("right,ctrl+f").describe("Move cursor right in input"),
      input_move_up: z.string().optional().default("up").describe("Move cursor up in input"),
      input_move_down: z.string().optional().default("down").describe("Move cursor down in input"),
      input_select_left: z.string().optional().default("shift+left").describe("Select left in input"),
      input_select_right: z.string().optional().default("shift+right").describe("Select right in input"),
      input_select_up: z.string().optional().default("shift+up").describe("Select up in input"),
      input_select_down: z.string().optional().default("shift+down").describe("Select down in input"),
      input_line_home: z.string().optional().default("ctrl+a").describe("Move to start of line in input"),
      input_line_end: z.string().optional().default("ctrl+e").describe("Move to end of line in input"),
      input_select_line_home: z
        .string()
        .optional()
        .default("ctrl+shift+a")
        .describe("Select to start of line in input"),
      input_select_line_end: z.string().optional().default("ctrl+shift+e").describe("Select to end of line in input"),
      input_visual_line_home: z.string().optional().default("alt+a").describe("Move to start of visual line in input"),
      input_visual_line_end: z.string().optional().default("alt+e").describe("Move to end of visual line in input"),
      input_select_visual_line_home: z
        .string()
        .optional()
        .default("alt+shift+a")
        .describe("Select to start of visual line in input"),
      input_select_visual_line_end: z
        .string()
        .optional()
        .default("alt+shift+e")
        .describe("Select to end of visual line in input"),
      input_buffer_home: z.string().optional().default("home").describe("Move to start of buffer in input"),
      input_buffer_end: z.string().optional().default("end").describe("Move to end of buffer in input"),
      input_select_buffer_home: z
        .string()
        .optional()
        .default("shift+home")
        .describe("Select to start of buffer in input"),
      input_select_buffer_end: z.string().optional().default("shift+end").describe("Select to end of buffer in input"),
      input_delete_line: z.string().optional().default("ctrl+shift+d").describe("Delete line in input"),
      input_delete_to_line_end: z.string().optional().default("ctrl+k").describe("Delete to end of line in input"),
      input_delete_to_line_start: z.string().optional().default("ctrl+u").describe("Delete to start of line in input"),
      input_backspace: z.string().optional().default("backspace,shift+backspace").describe("Backspace in input"),
      input_delete: z.string().optional().default("ctrl+d,delete,shift+delete").describe("Delete character in input"),
      input_undo: z.string().optional().default("ctrl+-,super+z").describe("Undo in input"),
      input_redo: z.string().optional().default("ctrl+.,super+shift+z").describe("Redo in input"),
      input_word_forward: z
        .string()
        .optional()
        .default("alt+f,alt+right,ctrl+right")
        .describe("Move word forward in input"),
      input_word_backward: z
        .string()
        .optional()
        .default("alt+b,alt+left,ctrl+left")
        .describe("Move word backward in input"),
      input_select_word_forward: z
        .string()
        .optional()
        .default("alt+shift+f,alt+shift+right")
        .describe("Select word forward in input"),
      input_select_word_backward: z
        .string()
        .optional()
        .default("alt+shift+b,alt+shift+left")
        .describe("Select word backward in input"),
      input_delete_word_forward: z
        .string()
        .optional()
        .default("alt+d,alt+delete,ctrl+delete")
        .describe("Delete word forward in input"),
      input_delete_word_backward: z
        .string()
        .optional()
        .default("ctrl+w,ctrl+backspace,alt+backspace")
        .describe("Delete word backward in input"),
      history_previous: z.string().optional().default("up").describe("Previous history item"),
      history_next: z.string().optional().default("down").describe("Next history item"),
      session_child_first: z.string().optional().default("<leader>down").describe("Go to first child session"),
      session_child_cycle: z.string().optional().default("right").describe("Go to next child session"),
      session_child_cycle_reverse: z.string().optional().default("left").describe("Go to previous child session"),
      session_parent: z.string().optional().default("up").describe("Go to parent session"),
      terminal_suspend: z.string().optional().default("ctrl+z").describe("Suspend terminal"),
      terminal_title_toggle: z.string().optional().default("none").describe("Toggle terminal title"),
      tips_toggle: z.string().optional().default("<leader>h").describe("Toggle tips on home screen"),
      display_thinking: z.string().optional().default("none").describe("Toggle thinking blocks visibility"),
    })
    .strict()
    .meta({
      ref: "KeybindsConfig",
    })

  export const Server = z
    .object({
      port: z.number().int().positive().optional().describe("Port to listen on"),
      hostname: z.string().optional().describe("Hostname to listen on"),
      publicUrl: z.string().optional().describe("Public base URL used for externally visible attachment links"),
      mdns: z.boolean().optional().describe("Enable mDNS service discovery"),
      mdnsDomain: z.string().optional().describe("Custom domain name for mDNS service"),
      cors: z.array(z.string()).optional().describe("Additional domains to allow for CORS"),
    })
    .strict()
    .meta({
      ref: "ServerConfig",
    })

  const ChannelShape = Object.fromEntries(
    ChannelCatalog.map((channel) => [
      channel.id,
      buildChannelSchema(channel.id, `${channel.schemaName}ChannelConfig`).optional(),
    ]),
  ) as Record<(typeof ChannelCatalog)[number]["id"], z.ZodOptional<ReturnType<typeof buildChannelSchema>>>

  export const Channel = z.object(ChannelShape).strict().meta({
    ref: "ChannelConfig",
  })

  export const Provider = ModelsDev.Provider.partial()
    .extend({
      whitelist: z.array(z.string()).optional(),
      blacklist: z.array(z.string()).optional(),
      models: z
        .record(
          z.string(),
          ModelsDev.Model.partial().extend({
            status: z.enum(["alpha", "beta"]).optional(),
            variants: z
              .record(
                z.string(),
                z
                  .object({
                    disabled: z.boolean().optional().describe("Disable this variant for the model"),
                  })
                  .catchall(z.any()),
              )
              .optional()
              .describe("Variant-specific configuration"),
          }),
        )
        .optional(),
      options: z
        .object({
          apiKey: z.string().optional(),
          baseURL: z.string().optional(),
          setCacheKey: z.boolean().optional().describe("Enable promptCacheKey for this provider (default false)"),
          timeout: z
            .union([
              z
                .number()
                .int()
                .positive()
                .describe(
                  "Timeout in milliseconds for requests to this provider. Default is 300000 (5 minutes). Set to false to disable timeout.",
                ),
              z.literal(false).describe("Disable timeout for this provider entirely."),
            ])
            .optional()
            .describe(
              "Timeout in milliseconds for requests to this provider. Default is 300000 (5 minutes). Set to false to disable timeout.",
            ),
        })
        .catchall(z.any())
        .optional(),
    })
    .strict()
    .meta({
      ref: "ProviderConfig",
    })
  export type Provider = z.infer<typeof Provider>

  export const TerminalProfile = z
    .object({
      label: z.string().min(1).describe("Human-readable terminal profile label"),
      command: z.string().min(1).describe("Executable path or command resolved by the configured environment"),
      args: z.array(z.string()).optional().default([]).describe("Executable arguments, not shell-split from a string"),
      env: z
        .record(z.string(), z.string())
        .optional()
        .default({})
        .describe("Profile-owned terminal environment variables"),
      icon: z
        .enum(["terminal", "powershell", "command-prompt", "bash"])
        .optional()
        .describe("Terminal profile icon hint surfaced by Overlay launch controls"),
    })
    .strict()
    .meta({
      ref: "TerminalProfileConfig",
    })
  export type TerminalProfile = z.infer<typeof TerminalProfile>

  export const Terminal = z
    .object({
      default_profile_id: z.string().min(1).optional().describe("Default terminal profile id used by Overlay"),
      profiles: z.record(z.string(), TerminalProfile).optional().describe("Server-owned terminal profiles"),
    })
    .strict()
    .meta({
      ref: "TerminalConfig",
    })
  export type Terminal = z.infer<typeof Terminal>

  export const NetworkProxy = z
    .object({
      llmProvider: z
        .boolean()
        .optional()
        .describe("Route LLM provider HTTP requests through the configured HTTP(S) proxy"),
      webResearch: z
        .boolean()
        .optional()
        .describe("Route websearch and webfetch HTTP requests through the configured HTTP(S) proxy"),
      url: z.string().trim().min(1).optional().describe("HTTP(S) proxy URL, e.g. http://127.0.0.1:7890"),
      username: z.string().min(1).optional().describe("Proxy authentication username"),
      password: z.string().min(1).optional().describe("Proxy authentication password"),
    })
    .strict()
    .superRefine((proxy, ctx) => {
      const proxyEnabled = proxy.llmProvider === true || proxy.webResearch === true
      if (proxyEnabled && !proxy.url) {
        ctx.addIssue({
          code: "custom",
          path: ["url"],
          message: "network.proxy.url is required when network.proxy.llmProvider or network.proxy.webResearch is true.",
        })
        return
      }
      if (proxy.password && !proxy.username) {
        ctx.addIssue({
          code: "custom",
          path: ["password"],
          message: "network.proxy.username is required when network.proxy.password is set.",
        })
      }
      if (!proxy.url) return
      let parsed: URL
      try {
        parsed = new URL(proxy.url)
      } catch {
        ctx.addIssue({
          code: "custom",
          path: ["url"],
          message: "network.proxy.url must be a valid URL.",
        })
        return
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        ctx.addIssue({
          code: "custom",
          path: ["url"],
          message: "network.proxy.url must use http:// or https://.",
        })
      }
      if (parsed.username || parsed.password) {
        ctx.addIssue({
          code: "custom",
          path: ["url"],
          message:
            "network.proxy.url must not include credentials; use network.proxy.username and network.proxy.password.",
        })
      }
    })
    .meta({
      ref: "NetworkProxyConfig",
    })
  export type NetworkProxy = z.infer<typeof NetworkProxy>

  export const Network = z
    .object({
      proxy: NetworkProxy.optional().describe("HTTP proxy configuration for provider and web research traffic"),
    })
    .strict()
    .meta({
      ref: "NetworkConfig",
    })
  export type Network = z.infer<typeof Network>

  export const ExecutionCapacity = z
    .object({
      scheduler_message: z.number().int().min(1).max(64).optional(),
      automation: z.number().int().min(1).max(64).optional(),
      event: z.number().int().min(1).max(64).optional(),
      provider: z.number().int().min(1).max(64).optional(),
    })
    .strict()
    .meta({ ref: "ExecutionCapacityConfig" })
  export type ExecutionCapacity = z.infer<typeof ExecutionCapacity>

  export const LocalEnvironment = z
    .object({
      name: z.string().trim().min(1).describe("Display name for this project-local environment"),
      variables: z
        .record(z.string(), z.string())
        .optional()
        .describe("Environment variables for Bash and session shell commands"),
      setup_script: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe("Shell source executed before each Bash and session shell command"),
    })
    .strict()
    .meta({ ref: "LocalEnvironmentConfig" })
  export type LocalEnvironment = z.infer<typeof LocalEnvironment>

  export const Info = z
    .object({
      $schema: z.string().optional().describe("JSON schema reference for configuration validation"),
      logLevel: Log.Level.optional().describe("Log level"),
      server: Server.optional().describe("Server configuration for opencorvus serve"),
      network: Network.optional().describe("Network transport configuration"),
      execution_capacity: ExecutionCapacity.optional().describe(
        "Global physical execution limits. These bound resource use without owning scheduling, retry, or completion state.",
      ),
      local_environment: LocalEnvironment.optional().describe(
        "Project-owned environment variables and shell setup source applied to OpenCorvus Bash and session shell commands.",
      ),
      channel: Channel.optional().describe("Channel integration configuration"),
      command: z
        .record(z.string(), Command)
        .optional()
        .describe("Command configuration, see https://opencorvus.ai/docs/commands"),
      skills: Skills.optional().describe("Additional skill folder paths"),
      package_updates: PackageUpdates.optional().describe("Expert Squad and Skill update service configuration"),
      watcher: z
        .object({
          ignore: z.array(z.string()).optional(),
        })
        .optional(),
      plugin: z.string().array().optional(),
      snapshot: z
        .boolean()
        .optional()
        .describe("Capture file snapshots for saved session comparisons and patch evidence. Disabled unless set to true."),
      share: z
        .enum(["manual", "auto", "disabled"])
        .optional()
        .describe(
          "Control sharing behavior:'manual' allows manual sharing via commands, 'auto' enables automatic sharing, 'disabled' disables all sharing",
        ),
      autoupdate: z
        .union([z.boolean(), z.literal("notify")])
        .optional()
        .describe(
          "Automatically update to the latest version. Set to true to auto-update, false to disable, or 'notify' to show update notifications",
        ),
      disabled_providers: z.array(z.string()).optional().describe("Disable providers that are loaded automatically"),
      enabled_providers: z
        .array(z.string())
        .optional()
        .describe("When set, ONLY these providers will be enabled. All other providers will be ignored"),
      model: ModelId.describe(`Model to use in the format of provider/model, eg ${DEFAULT_MODEL}`).optional(),
      composer_predictions: z.object({
        enabled: z.boolean().describe("Suggest an editable next message using the current conversation model after a reply. Off by default."),
      }).strict().optional(),
      small_model: ModelId.describe(
        "Small model to use for tasks like title generation in the format of provider/model",
      ).optional(),
      default_agent: PrimaryAssistantID.optional().describe(
        "Default agent to use when none is specified. Must be a primary agent. When omitted, the built-in default is 'coding'; an invalid configured agent is an error.",
      ),
      username: z
        .string()
        .optional()
        .describe("Custom username to display in conversations instead of system username"),
      locale: z
        .enum(["en-US", "zh-CN"])
        .optional()
        .describe("Operator-selected system language used for assistant replies and Overlay localization."),
      agent: z
        .object({
          coding: NativeAgentOverride.optional(),
          chat: NativeAgentOverride.optional(),
          work: NativeAgentOverride.pick({ permission: true }).optional(),
          control: NativeAgentOverride.optional(),
          mission: NativeAgentOverride.optional(),
          title: NativeAgentOverride.optional(),
          summary: NativeAgentOverride.optional(),
          compaction: NativeAgentOverride.optional(),
          memory: MemoryAgentOverride.optional(),
          orchestrator: NativeAgentOverride.optional(),
        })
        .strict()
        .optional()
        .describe("Overrides for fixed native Primary, Helper, and Host identities."),
      runtime_templates: RuntimeTemplateOverridesSchema.optional().describe(
        "Execution overrides for code-owned worker runtime templates.",
      ),
      expert_squads: ExpertSquadRuntimeOverridesSchema.optional().describe(
        "Execution overrides keyed by exact expert-squad and projected dynamic-agent identity.",
      ),
      provider: z
        .record(z.string(), Provider)
        .optional()
        .describe("Custom provider configurations and model overrides"),
      mcp: z
        .record(
          z.string(),
          z.union([
            Mcp,
            z
              .object({
                enabled: z.literal(false),
              })
              .strict(),
          ]),
        )
        .optional()
        .describe("MCP (Model Context Protocol) server configurations"),
      formatter: z
        .union([
          z.literal(false),
          z.record(
            z.string(),
            z.object({
              disabled: z.boolean().optional(),
              command: z.array(z.string()).optional(),
              environment: z.record(z.string(), z.string()).optional(),
              extensions: z.array(z.string()).optional(),
              timeout: z
                .number()
                .int()
                .positive()
                .optional()
                .describe("Maximum formatter probe and execution time in milliseconds."),
            }),
          ),
        ])
        .optional(),
      auto_format_on_write: z
        .boolean()
        .optional()
        .describe(
          "Automatically run matching formatters after agent file-write tools (edit, write, apply_patch). Defaults to true when 'formatter' is explicitly configured with active entries, and false when unconfigured.",
        ),
      prompt: z
        .record(z.string(), z.string())
        .optional()
        .describe("System-scope prompt overrides keyed by prompt identifier (e.g. core_header)"),
      prompt_profile: z
        .lazy(() => PromptProfileConfigSchema)
        .describe("Active package-backed expert-squad prompt profile selection."),
      skill_mounts: SkillMountProjectConfigSchema.optional().describe(
        "Project-owned operator skill overrides qualified by expert squad, projected Skill owner, and default skill ref.",
      ),
      skill_policy: z
        .record(z.string(), PermissionAction)
        .optional()
        .describe(
          "Capability projection for installed Skills. Operator invocation authorization is controlled separately.",
        ),
      primary_assistant_capabilities: PrimaryAssistantCapabilities.optional().describe(
        "Project-owned Skill and MCP server assignments for fixed native primary assistants.",
      ),
      instructions: z.array(z.string()).optional().describe("Additional instruction files or patterns to include"),
      security_preset: SecurityPresetSchema
        .optional()
        .describe(
          "Unified security preset aligning permission_mode and OS sandbox defaults: 'read-only' (ask + read-only + no network), 'auto' (workspace_auto + workspace-write + no network), or 'full-access' (full_access + unconfined + network). Explicit permission_mode or sandbox fields override the preset. Never alters skill or MCP capability grants.",
        ),
      permission_mode: PermissionMode
        .default("full_access")
        .describe(
          "Operator authorization mode. 'full_access' skips prompts, 'workspace_auto' auto-admits non-destructive workspace file edits and sandbox-safe workspace shell commands while prompting for everything else, and 'ask' pauses permission-bearing invocations for an operator decision. Never alters sandbox network policy or capability grants.",
        ),
      permission_rules: z
        .object({
          allow: z
            .array(z.string().min(1))
            .optional()
            .describe("Declarative allow rules applied in ask mode (e.g. 'Bash(git status:*)', 'Read(**)')."),
          ask: z
            .array(z.string().min(1))
            .optional()
            .describe("Declarative ask rules that require explicit operator confirmation in ask mode."),
          deny: z
            .array(z.string().min(1))
            .optional()
            .describe("Declarative deny rules enforced across both ask and full_access modes (deny always wins)."),
        })
        .strict()
        .optional()
        .describe("Declarative tool and command permission rules evaluated with deny > ask > allow precedence."),
      sandbox: z
        .object({
          mode: SandboxMode.optional(),
          require_kernel_isolation: z
            .boolean()
            .optional()
            .describe(
              "Require OS kernel filesystem isolation for shell execution (fails closed with SANDBOX_UNAVAILABLE on hosts without kernel workspace-write confinement such as native Windows).",
            ),
          allow_network: z.boolean().optional(),
          allowed_domains: z
            .array(z.string().min(1))
            .optional()
            .describe("Outbound domain allowlist enforced through the local sandbox network proxy when allow_network is false."),
          extra_writable_paths: z.array(z.string().min(1)).optional(),
          protected_workspace_subpaths: z
            .array(z.string().min(1))
            .optional()
            .describe("Workspace-relative subpaths forced read-only in workspace-write mode (defaults to .git, .opencorvus, .husky, .env)."),
          denied_sensitive_subpaths: z.array(z.string().min(1)).optional(),
        })
        .strict()
        .optional()
        .describe("OS sandbox isolation policy for shell and file-write tools."),
      hooks: z
        .object({
          SessionStart: z.array(z.record(z.string(), z.unknown())).optional(),
          SessionEnd: z.array(z.record(z.string(), z.unknown())).optional(),
          UserPromptSubmit: z.array(z.record(z.string(), z.unknown())).optional(),
          PreToolUse: z.array(z.record(z.string(), z.unknown())).optional(),
          PostToolUse: z.array(z.record(z.string(), z.unknown())).optional(),
          PostToolUseFailure: z.array(z.record(z.string(), z.unknown())).optional(),
          PermissionRequest: z.array(z.record(z.string(), z.unknown())).optional(),
          PreCompact: z.array(z.record(z.string(), z.unknown())).optional(),
          Stop: z.array(z.record(z.string(), z.unknown())).optional(),
          SubagentStop: z.array(z.record(z.string(), z.unknown())).optional(),
          Notification: z.array(z.record(z.string(), z.unknown())).optional(),
        })
        .strict()
        .optional()
        .describe("Declarative lifecycle hooks executed on session, prompt, tool, permission, compaction, and stop events."),
      trusted_hook_projects: z
        .array(z.string().min(1))
        .optional()
        .describe(
          "Global-only allowlist of project directories trusted to execute repository-local declarative hooks (.opencorvus/hooks.json and project opencorvus.jsonc hooks).",
        ),
      lsp: z
        .union([
          z.literal(false),
          z
            .object({
              enabled: z.boolean().optional(),
              diagnostics_timeout_ms: z.number().int().min(50).max(5_000).optional(),
              idle_timeout_ms: z.number().int().min(5_000).max(3_600_000).optional(),
              servers: z
                .record(
                  z.string(),
                  z
                    .object({
                      command: z.array(z.string().min(1)).min(1),
                      extensions: z.array(z.string().min(1)).min(1),
                      env: z.record(z.string(), z.string()).optional(),
                      disabled: z.boolean().optional(),
                      initialization_options: z.record(z.string(), z.unknown()).optional(),
                    })
                    .strict(),
                )
                .optional(),
            })
            .strict(),
        ])
        .optional()
        .describe("On-demand Language Server Protocol (LSP) configuration for code intelligence and post-edit diagnostics."),
      terminal: Terminal.optional().describe("Server-owned Overlay terminal configuration."),
      compaction: z
        .object({
          auto: z.boolean().optional().describe("Enable automatic compaction when context is full"),
          max_context_tokens: z
            .number()
            .int()
            .positive()
            .optional()
            .describe(
              "Optional hard ceiling on prompt-context tokens for streamed requests and automatic compaction. When omitted, uses the selected model's full catalog input/context window (falling back to 256000 only when the model capacity is unknown).",
            ),
          reserved: z
            .number()
            .int()
            .min(0)
            .optional()
            .describe(
              "Optional minimum combined-window output reservation. Defaults to min(model output cap, 32000, 25% of context window); an independent input limit is intersected without subtracting it again.",
            ),
          threshold: z
            .number()
            .min(0.1)
            .max(1)
            .optional()
            .describe(
              "Fraction of usable context (after reserved buffer) that must be consumed before auto-compaction triggers. Defaults to 0.9 — compact late enough to use more of the available prompt window while still preserving reserved reply headroom.",
            ),
          tail_turns: z
            .number()
            .int()
            .min(0)
            .optional()
            .describe(
              "Maximum recent conversation units (user messages or completed assistant steps) considered for verbatim retention. Defaults to 2; tool call/result pairs remain intact.",
            ),
          preserve_recent_tokens: z
            .number()
            .int()
            .min(0)
            .optional()
            .describe(
              "Token budget for verbatim recent-tail retention. Defaults to 25% of usable prompt capacity, bounded by the compaction trigger; explicit zero retains no tail.",
            ),
        })
        .optional(),
      assistant: z
        .object({
          activity: z
            .object({
              session_llm_idle_ms: z
                .number()
                .int()
                .min(1000)
                .optional()
                .describe("Max idle (no stream chunk) window for session LLM streams, ms"),
              session_tool_idle_ms: z
                .number()
                .int()
                .min(1000)
                .optional()
                .describe("Max Tool handoff idle without committed progress or a trusted executor deadline, ms"),
              execution_progress_idle_ms: z
                .number()
                .int()
                .min(1000)
                .optional()
                .describe("Max idle window without durable execution progress, ms"),
            })
            .optional()
            .describe(
              "Inactivity thresholds for session LLM chunks, durable live Tool progress, and provider execution work.",
            ),
          max_executor_groups: z.number().int().min(1).optional().describe("Maximum parallel projected agent sessions"),
        })
        .strict()
        .optional()
        .describe("Shared assistant runtime activity and parallelism configuration"),
      experimental: z
        .object({
          disable_paste_summary: z.boolean().optional(),
          openTelemetry: z
            .boolean()
            .optional()
            .describe("Enable OpenTelemetry spans for AI SDK calls (using the 'telemetry' flag)"),
          primary_tools: z
            .array(z.string())
            .optional()
            .describe("Tools that should only be available to primary agents."),
          auto_question: z
            .boolean()
            .optional()
            .default(true)
            .describe(
              "Expire unanswered question interactions at the five-minute automatic deadline without attributing an operator decision. Independent fine-grained switch. When false, questions wait indefinitely for an operator reply.",
            ),
          mcp_timeout: z
            .number()
            .int()
            .positive()
            .optional()
            .describe(
              "Timeout in milliseconds for model context protocol (MCP) requests. Defaults to 30000 (30 seconds).",
            ),
          memory: z
            .object({
              enabled: z.boolean().optional().describe("Enable persistent memory store"),
              auto_inject: z.boolean().optional().describe("Auto-inject relevant memories into system prompt"),
              token_budget: z
                .number()
                .int()
                .min(100)
                .optional()
                .describe("Max tokens for auto-injected memory context"),
              document_token_limit: z
                .number()
                .int()
                .min(100)
                .max(10_000)
                .optional()
                .default(10_000)
                .describe("Fixed maximum estimated token count of Project MEMORY.MD"),
              organizer_input_token_budget: z
                .number()
                .int()
                .min(12_000)
                .max(100_000)
                .optional()
                .default(32_000)
                .describe("Maximum estimated input tokens for one Memory Organizer run"),
              pending_availability_limit: z
                .number()
                .int()
                .min(10)
                .max(10_000)
                .optional()
                .default(500)
                .describe("Maximum pending occurrences retained while the Memory Organizer is unavailable"),
              global_enabled: z
                .boolean()
                .optional()
                .describe("Enable cross-project Global USER_MEMORY.MD user profile and collaboration preferences"),
              global_token_limit: z
                .number()
                .int()
                .min(100)
                .max(4_000)
                .optional()
                .default(1_500)
                .describe("Maximum estimated token count of Global USER_MEMORY.MD"),
              rollout_extraction: z
                .boolean()
                .optional()
                .describe("Enable asynchronous per-session rollout summary extraction"),
              rollout_idle_ms: z
                .number()
                .int()
                .min(1_000)
                .max(86_400_000)
                .optional()
                .default(15_000)
                .describe("Idle debounce duration in milliseconds before extracting a settled root session"),
              max_rollout_age_days: z
                .number()
                .int()
                .min(1)
                .max(365)
                .optional()
                .default(14)
                .describe("Maximum age in days of settled sessions eligible for background rollout extraction"),
              max_unused_days: z
                .number()
                .int()
                .min(1)
                .max(365)
                .optional()
                .default(30)
                .describe("Maximum days an unused session rollout summary is retained before decay pruning"),
              max_rollouts_for_consolidation: z
                .number()
                .int()
                .min(1)
                .max(512)
                .optional()
                .default(64)
                .describe("Maximum ranked session rollout summaries consolidated into Project MEMORY.MD"),
            })
            .superRefine((memory, ctx) => {
              const documentLimit = memory.document_token_limit ?? 10_000
              const inputBudget = memory.organizer_input_token_budget ?? 32_000
              if (inputBudget <= documentLimit + 2_000) {
                ctx.addIssue({
                  code: "custom",
                  path: ["organizer_input_token_budget"],
                  message:
                    "organizer_input_token_budget must exceed document_token_limit plus the 2000-token Organizer protocol reserve",
                })
              }
            })
            .optional()
            .describe("Persistent memory configuration"),
        })
        .optional(),
      browser: BrowserUseConfigSchema.optional().describe("Built-in native Browser Use configuration"),
      computer: ComputerUseConfigSchema.optional().describe("Built-in native Computer Use configuration"),
    })
    .strict()
    .superRefine((config, ctx) => {
      for (const [agentID, agentConfig] of Object.entries(config.agent ?? {})) {
        if (!agentConfig || !("prompt" in agentConfig || "prompt_append" in agentConfig)) continue
        const role = AgentRoleContract.get(agentID)
        if (role.promptConfigMode === "append" && agentConfig.prompt !== undefined) {
          ctx.addIssue({
            code: "custom",
            path: ["agent", agentID, "prompt"],
            message: `config.agent.${agentID}.prompt is invalid for append-mode agents; use prompt_append.`,
          })
        }
        if (
          role.promptConfigMode === "none" &&
          (agentConfig.prompt !== undefined || agentConfig.prompt_append !== undefined)
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["agent", agentID],
            message: `config.agent.${agentID} prompt configuration is not editable.`,
          })
        }
      }
    })
    .meta({
      ref: "Config",
    })

  export type Info = z.output<typeof Info>

  export const Event = {
    ProjectChanged: BusEvent.define("project.config.changed", Info),
  }

  type DeclaredFields<T> = unknown extends T
    ? T
    : T extends readonly unknown[]
      ? T
      : T extends object
        ? string extends keyof T
          ? { [K in keyof T]: DeclaredFields<T[K]> }
          : { [K in keyof T]?: DeclaredFields<T[K]> }
        : T
  /** A canonical file owns only its declared values, not schema defaults. */
  export type Source = DeclaredFields<z.input<typeof Info>>

  function parseEffectiveConfig(value: unknown, source: string): Info {
    const expanded = isRecord(value) ? applySecurityPresetOverlay(value, value) : value
    const parsed = Info.safeParse(expanded)
    if (parsed.success) return parsed.data
    throw new InvalidError({ path: source, issues: parsed.error.issues })
  }

  function declaredValues(source: unknown, effective: unknown): unknown {
    if (!isRecord(source) || !isRecord(effective)) return structuredClone(effective)
    return Object.fromEntries(
      Object.keys(source)
        .filter((key) => Object.hasOwn(effective, key))
        .map((key) => [key, declaredValues(source[key], effective[key])]),
    )
  }

  // The old runtime registered both servers by default, even without a project entry.
  function migrateBuiltinAssignments(source: Source, base?: Info) {
    for (const agent of conversationAgents) {
      const domain = source.primary_assistant_capabilities?.[agent]?.mcp_servers
      if (!domain) continue
      for (const kind of legacyBuiltinKinds) {
        if (source.mcp?.[kind] || base?.mcp?.[kind]) continue
        if (domain.enabled?.includes(kind)) domain.enabled = domain.enabled.filter((name) => name !== kind)
        if (!domain.disabled?.includes(kind)) continue
        domain.disabled = domain.disabled.filter((name) => name !== kind)
        source.agent ??= {}
        const settings = (source.agent[agent] ??= {})
        if (settings.permission === "deny") continue
        const rules: Record<string, PermissionRule> = settings.permission === "allow" ? { "*": "allow" } : settings.permission ?? {}
        const tools = kind === "browser" ? BROWSER_USE_TOOL_IDS : COMPUTER_USE_TOOL_IDS
        for (const tool of tools) rules[tool] ??= "deny"
        settings.permission = rules
      }
    }
  }

  function parseSourceLayer(value: unknown, source: string, base: Info = Info.parse({})): Source {
    // Normalize each declared array as its own value. Extension-list accumulation
    // belongs to the actual layer merge, not the source's writable projection.
    const migratedValue = isRecord(value) ? migrateLegacyBuiltinMcp(value, base) : value
    const effective = parseEffectiveConfig(isRecord(migratedValue) ? mergeDeep(base, migratedValue) : migratedValue, source)
    return declaredValues(migratedValue, effective) as Source
  }

  // A candidate must validate its own references. Only existing documents can refer to retired defaults.
  function parseStoredLayer(value: unknown, source: string, base?: Info) {
    const declared = parseSourceLayer(value, source, base)
    migrateBuiltinAssignments(declared, base)
    return declared
  }

  function assertGlobalConfigFile() {
    return ConfigPaths.assertCanonicalDirectory(Global.Path.config, ["config.json"])
  }

  let globalState: Promise<{ config: Info; revision: SourceRevision }> | undefined
  // A foreground read can refresh the cache while the preceding event is still being delivered.
  let globalObservedRevision: SourceRevision | undefined
  let pendingGlobalSettlementEvent = false

  async function loadStableGlobalState(): Promise<{ config: Info; revision: SourceRevision }> {
    const filepath = await assertGlobalConfigFile()
    while (true) {
      const snapshot = await readSourceSnapshot(filepath)
      // File layers stay sparse; published global configuration is effective Info,
      // including schema defaults when the canonical file is absent or blank.
      const { config: layer, revision } = await loadSourceSnapshot(snapshot)
      const config = parseEffectiveConfig(layer, filepath)
      if (await sourceRevisionsAreCurrent([revision])) return { config, revision }
    }
  }

  async function currentGlobalState() {
    const cached = await globalState
    if (cached && (await sourceRevisionsAreCurrent([cached.revision]))) return cached
    await using _owner = await Lock.write("config-global-source-cache")
    const current = await globalState
    if (current && (await sourceRevisionsAreCurrent([current.revision]))) return current
    const next = loadStableGlobalState()
    globalState = next
    try {
      return await next
    } catch (error) {
      if (globalState === next) globalState = undefined
      throw error
    }
  }

  export const global = Object.assign(() => withConfigGenerationRead(async () => (await currentGlobalState()).config), {
    reset() {
      globalState = undefined
    },
  })

  export const { readFile } = ConfigPaths

  async function load(text: string, options: { dir: string; source: string }, loadOptions?: ConfigLoadOptions) {
    return loadParsed(await ConfigPaths.parseText(text, options), options, loadOptions)
  }

  async function loadParsed(
    data: unknown,
    origin: ConfigPaths.ParseSource,
    loadOptions?: ConfigLoadOptions,
  ) {
    const source = ConfigPaths.source(origin)

    const legacyCaps = migrateLegacyConversationCapabilitiesConfig(data)
    assertProjectOwnedConfigSource(legacyCaps.config, source, loadOptions)
    if (legacyCaps.migration && typeof origin === "string" && loadOptions?.persistMigrations !== false) {
      await ensureCanonicalConfigMigration(origin)
    }

    // Parse this exact snapshot, even if its migration just changed the file.
    // The enclosing source-revision check reloads any changed generation.
    return parseStoredLayer(legacyCaps.config, source, loadOptions?.base)
  }
  export const { JsonError, InvalidError } = ConfigPaths

  export const ConfigDirectoryTypoError = NamedError.create(
    "ConfigDirectoryTypoError",
    z.object({
      path: z.string(),
      dir: z.string(),
      suggestion: z.string(),
    }),
  )

  export class GlobalConfigCommittedReconcileError extends AggregateError {
    readonly committed = true
    constructor(
      errors: readonly unknown[],
      readonly config: Info,
    ) {
      super(errors, "Global configuration committed, but one or more project runtime projections did not fully settle")
      this.name = "GlobalConfigCommittedReconcileError"
    }
  }

  export class ProjectConfigCommittedReconcileError extends AggregateError {
    readonly committed = true
    constructor(
      errors: readonly unknown[],
      readonly config: Info,
    ) {
      super(errors, "Project configuration committed, but its runtime projection did not fully settle")
      this.name = "ProjectConfigCommittedReconcileError"
    }
  }

  export function committedMutationReceipt(
    error: GlobalConfigCommittedReconcileError | ProjectConfigCommittedReconcileError,
  ) {
    return {
      name: error.name,
      data: {
        committed: true as const,
        message: error.message,
        config: error.config,
        failures: error.errors.map((failure) => (failure instanceof Error ? failure.message : String(failure))),
      },
    }
  }

  type RuntimeTransition = Readonly<{
    directory: string
    before: Info
    after: Info
  }>

  /** Permission and pattern order affect behavior even when ordinary object keys are canonicalized. */
  export function runtimeIdentity(config: Info) {
    if (!config.agent) return config
    const agent = Object.fromEntries(Object.entries(config.agent).map(([id, item]) => [
      id, item?.permission === undefined ? item : { ...item, permission: CapabilityRules.fromConfig(item.permission) },
    ]))
    return { ...config, agent }
  }

  function runtimeConfigsEqual(left: Info, right: Info): boolean {
    return isDeepStrictEqual(JSON.parse(JSON.stringify(runtimeIdentity(left))), JSON.parse(JSON.stringify(runtimeIdentity(right))))
  }

  const pendingPeerTransitions = new Map<string, RuntimeTransition>()
  const queuedPeerTargets = new Map<string, Info>()
  const pendingPeerSettlements = new Map<string, Promise<void | { error: unknown }>>()
  const writerRetryDirectories = new Set<string>()
  // Observation survives config resets and ends with the Project instance.
  const observeProject = createInstanceState(() => true, undefined, "config-peer-reader")
  let peerConvergenceMonitor: ReturnType<typeof setInterval> | undefined
  let peerConvergenceRunning = false

  export async function publishGlobalConfigSettlement(): Promise<void> {
    await GlobalBus.emit("event", {
      directory: "global",
      payload: {
        type: GlobalDisposed.type,
        properties: {},
      },
    })
  }

  async function observeGlobalPeerState(): Promise<void> {
    await withConfigGenerationRead(async () => {
      if (!globalObservedRevision) return
      const current = await currentGlobalState()
      if (isDeepStrictEqual(current.revision, globalObservedRevision)) return
      globalObservedRevision = current.revision
      pendingGlobalSettlementEvent = true
    })
  }

  function projectRuntimeSettlementKey(directory: string): string {
    return `config-runtime-settlement:${Filesystem.normalizePath(directory)}`
  }

  async function prepareProjectRuntimeTransition(
    transition: RuntimeTransition,
    options: { resetDerivedCaches?: boolean; ownsTransition?: () => boolean } = {},
  ): Promise<() => Promise<void>> {
    const [{ MCP }, { Provider }, { NativeAgentRegistryLifecycle }, { ChannelSupervisor }] = await Promise.all([
      import("@/mcp"),
      import("@/provider/provider"),
      import("@/agent/native-agent-registry-lifecycle"),
      import("@/channel/supervisor"),
    ])
    const reconcileMcp = await MCP.prepareProjectConfigReconciliation({
      before: transition.before,
      after: transition.after,
      ownsTransition: options.ownsTransition,
    })
    return async () => {
      const resetDerivedCaches = options.resetDerivedCaches !== false
      const settled = await Promise.allSettled([
        reconcileMcp(),
        ...(resetDerivedCaches ? [Provider.reset(), NativeAgentRegistryLifecycle.reset()] : []),
        ChannelSupervisor.sync(transition.after),
      ])
      const failures = settled.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
      if (failures.length > 0) throw new ProjectConfigCommittedReconcileError(failures, transition.after)
      const { CapabilityCatalogCache } = await import("@/capability/catalog")
      await CapabilityCatalogCache.invalidate([
        "project-config",
        "mcp-config",
        "skill-manager",
        "mission-skill-registry",
        "expert-squad-registry",
        "tool-registry",
      ])
      try {
        await GlobalBus.emitAndWait("event", {
          directory: transition.directory,
          payload: {
            type: Event.ProjectChanged.type,
            properties: transition.after,
          },
        })
      } catch (error) {
        throw new ProjectConfigCommittedReconcileError([error], transition.after)
      }
    }
  }

  function advancePendingPeerTransition(directory: string, pending: RuntimeTransition): boolean {
    if (pendingPeerTransitions.get(directory) !== pending) return false
    const target = queuedPeerTargets.get(directory)
    queuedPeerTargets.delete(directory)
    if (!target || runtimeConfigsEqual(target, pending.after)) {
      pendingPeerTransitions.delete(directory)
      writerRetryDirectories.delete(directory)
      return false
    }
    pendingPeerTransitions.set(directory, {
      directory,
      before: pending.after,
      after: target,
    })
    return true
  }

  function queueCurrentConfigAfterPending(directory: string, config: Info): void {
    const pending = pendingPeerTransitions.get(directory)
    if (!pending || runtimeConfigsEqual(pending.after, config)) return
    queuedPeerTargets.set(directory, structuredClone(config) as Info)
  }

  async function settleProjectRuntimeTransition(
    transition: RuntimeTransition,
    options: { resetDerivedCaches?: boolean } = {},
  ): Promise<void> {
    await using _owner = await Lock.write(projectRuntimeSettlementKey(transition.directory))
    let settled: Info | undefined
    while (true) {
      const pending = pendingPeerTransitions.get(transition.directory)
      if (!pending) break
      try {
        const apply = await prepareProjectRuntimeTransition(pending)
        await apply()
        settled = pending.after
      } catch (error) {
        queuedPeerTargets.set(transition.directory, transition.after)
        writerRetryDirectories.add(transition.directory)
        ensurePeerConvergenceMonitor()
        schedulePendingPeerTransition(transition.directory)
        throw new ProjectConfigCommittedReconcileError([error], transition.after)
      }
      advancePendingPeerTransition(transition.directory, pending)
    }
    // Canonical reads while preparing a pending transition may have queued
    // this writer's target. Join its successful settlement in this same turn.
    if (settled && runtimeConfigsEqual(settled, transition.after)) return
    pendingPeerTransitions.set(transition.directory, transition)
    try {
      const apply = await prepareProjectRuntimeTransition(transition, options)
      await apply()
    } catch (error) {
      writerRetryDirectories.add(transition.directory)
      ensurePeerConvergenceMonitor()
      schedulePendingPeerTransition(transition.directory)
      throw error
    }
    advancePendingPeerTransition(transition.directory, transition)
  }

  async function runOutsideConfigOwners<T>(run: () => Promise<T>): Promise<T> {
    // A peer is an independent actor. Borrowing a live writer's owners would
    // let it settle that writer's credential stage before canonical commit.
    const [{ runOutsideSkillCatalogReferences }, { runOutsideConversationCapabilityReferences }] = await Promise.all([
      import("@/skill/reference-lock"),
      import("@/conversation/capability-transaction"),
    ])
    return configGenerationOwner.run(undefined, () =>
      configFileOwner.run(undefined, () =>
        DurablePublicationStore.runOutsideSubjectOwners(() =>
          runOutsideSkillCatalogReferences(() => runOutsideConversationCapabilityReferences(run)),
        ),
      ),
    )
  }

  function schedulePendingPeerTransition(directory: string): void {
    const pending = pendingPeerTransitions.get(directory)
    if (!pending) return
    if (pendingPeerSettlements.has(directory)) return
    let reschedulePending = false
    const settlement = Promise.all([import("@/project/instance"), import("@/storage/db")])
      .then(([{ Instance, runOutsideInstanceContext }, { Database }]) => {
        const settle = async () => {
          if (pendingPeerTransitions.get(directory) !== pending) return false
          // State admission may wait behind a Config writer's catalog owner.
          // Complete it before claiming the runtime turn that writer must join.
          await TestHooks.beforePeerRuntimePreparation?.({ directory, config: pending.after })
          const apply = await prepareProjectRuntimeTransition(pending, {
            ownsTransition: () => pendingPeerTransitions.get(directory) === pending,
          })
          await using _owner = await Lock.write(projectRuntimeSettlementKey(directory))
          if (pendingPeerTransitions.get(directory) !== pending) return false
          await TestHooks.beforePeerRuntimeSettlement?.({ directory, config: pending.after })
          await apply()
          reschedulePending = advancePendingPeerTransition(directory, pending)
          return true
        }
        return runOutsideConfigOwners(() =>
          Database.runOutsideContext(() =>
            runOutsideInstanceContext(async () =>
              writerRetryDirectories.has(directory)
                ? await Instance.provideProjectIdentity({ directory, fn: settle })
                : await Instance.tryProvideActive({ directory, fn: settle }),
            ),
          ),
        )
      })
      .then(async (settled) => {
        if (pendingPeerTransitions.get(directory) !== pending) return
        if (!settled) {
          // An identity-only writer can still be applying this transition.
          // Recheck under its runtime turn before retiring inactive peer work.
          await using _owner = await Lock.write(projectRuntimeSettlementKey(directory))
          if (pendingPeerTransitions.get(directory) !== pending) return
          if (writerRetryDirectories.has(directory)) {
            reschedulePending = true
            return
          }
          pendingPeerTransitions.delete(directory)
          queuedPeerTargets.delete(directory)
          writerRetryDirectories.delete(directory)
        }
      })
      .catch((error) => {
        log.warn("peer configuration runtime projection failed", {
          directory,
          error: error instanceof Error ? error.message : String(error),
        })
        return { error }
      })
      .finally(() => {
        if (pendingPeerSettlements.get(directory) === settlement) pendingPeerSettlements.delete(directory)
        if (reschedulePending) schedulePendingPeerTransition(directory)
      })
    pendingPeerSettlements.set(directory, settlement)
  }

  async function readCurrentProjectState(directory: string): Promise<LoadedState> {
    function reuse(loaded: LoadedState) {
      queueCurrentConfigAfterPending(directory, loaded.config)
      schedulePendingPeerTransition(directory)
      return loaded
    }
    const cached = await SkillReadDiagnostics.readState("config", stateSource)
    if (await projectSourcesAreCurrent(cached)) return reuse(cached)
    await using _owner = await Lock.write(`config-source-cache:${Filesystem.normalizePath(directory)}`)
    const owned = await SkillReadDiagnostics.readState("config", stateSource)
    if (await projectSourcesAreCurrent(owned)) return reuse(owned)
    const before = structuredClone(owned.config) as Info
    await stateSource.reset()
    const next = await SkillReadDiagnostics.readState("config", stateSource)
    const transition: RuntimeTransition = {
      directory,
      before,
      after: structuredClone(next.config) as Info,
    }
    if (!runtimeConfigsEqual(transition.before, transition.after)) {
      if (pendingPeerTransitions.has(directory)) queueCurrentConfigAfterPending(directory, transition.after)
      else pendingPeerTransitions.set(directory, transition)
      schedulePendingPeerTransition(directory)
    }
    return next
  }

  async function currentProjectState(): Promise<LoadedState> {
    return withConfigGenerationRead(async () => {
      await using _lifecycleOwner = await Lock.read("config-peer-state-lifecycle")
      const directory = ProjectInstanceContext.use().directory
      await TestHooks.afterProjectConfigAdmission?.({ directory })
      const loaded = await readCurrentProjectState(directory)
      observeProject()
      ensurePeerConvergenceMonitor()
      return loaded
    })
  }

  /** Join the current Project's runtime transition outside configuration and catalog owners. */
  export async function getForProjectRuntime(): Promise<Info> {
    const directory = ProjectInstanceContext.use().directory
    while (true) {
      const { config } = await currentProjectState()
      const pending = pendingPeerTransitions.get(directory)
      if (!pending) return config
      schedulePendingPeerTransition(directory)
      const result = await pendingPeerSettlements.get(directory)
      if (result && pendingPeerTransitions.get(directory) === pending) throw result.error
    }
  }

  async function convergeLoadedPeerStates(): Promise<void> {
    if (peerConvergenceRunning) return
    peerConvergenceRunning = true
    try {
      await observeGlobalPeerState()
      const { Instance } = await import("@/project/instance")
      const scan = await Instance.forEachActive({
        ifProcessClosing: "decline",
        fn: async () => {
          const directory = Filesystem.resolve(ProjectInstanceContext.use().directory)
          if (!observeProject.peek(directory)) return
          try {
            await currentProjectState()
          } catch (error) {
            log.warn("peer configuration convergence failed", {
              directory,
              error: error instanceof Error ? error.message : String(error),
            })
          }
        },
      })
      // A partial scan cannot publish convergence.
      if (scan === "declined") return
      for (const directory of writerRetryDirectories) schedulePendingPeerTransition(directory)
      await Promise.all([...pendingPeerSettlements.values()])
      if (
        pendingGlobalSettlementEvent &&
        pendingPeerTransitions.size === 0 &&
        queuedPeerTargets.size === 0 &&
        pendingPeerSettlements.size === 0
      ) {
        await publishGlobalConfigSettlement()
        pendingGlobalSettlementEvent = false
      }
    } finally {
      peerConvergenceRunning = false
    }
  }

  function ensurePeerConvergenceMonitor(): void {
    if (peerConvergenceMonitor) return
    peerConvergenceMonitor = setInterval(() => {
      if (
        !globalObservedRevision &&
        observeProject.inspectAll().length === 0 &&
        !pendingGlobalSettlementEvent &&
        pendingPeerTransitions.size === 0 &&
        queuedPeerTargets.size === 0 &&
        pendingPeerSettlements.size === 0
      ) {
        clearInterval(peerConvergenceMonitor)
        peerConvergenceMonitor = undefined
        return
      }
      void Promise.all([import("@/project/instance"), import("@/storage/db")])
        .then(([{ runOutsideInstanceContext }, { Database }]) =>
          runOutsideConfigOwners(() =>
            Database.runOutsideContext(() => runOutsideInstanceContext(() => convergeLoadedPeerStates())),
          ),
        )
        .catch((error) => {
          log.warn("peer configuration monitor failed", {
            error: error instanceof Error ? error.message : String(error),
          })
        })
    }, 250)
    peerConvergenceMonitor.unref()
  }

  export async function get() {
    return (await currentProjectState()).config
  }

  export async function snapshotForProject(directory: string, globalConfigOverride?: Source) {
    const resolvedDirectory = Filesystem.resolve(directory)
    const { Project } = await import("@/project/project")
    const worktree = await SkillReadDiagnostics.phase("config.snapshot.worktree", () =>
      Project.worktreeBoundary(resolvedDirectory),
    )
    return mergeOverlay((await readOnlyProjectSnapshot(resolvedDirectory, worktree, globalConfigOverride)).config, {})
  }

  async function readOnlyProjectSnapshot(directory: string, worktree: string, globalConfigOverride?: Source) {
    return loadState({
      readOnly: true,
      directory,
      worktree,
      globalFileOverride: globalConfigOverride ? { filepath: globalConfigFile(), config: globalConfigOverride } : undefined,
    })
  }

  export async function getGlobal() {
    return withConfigGenerationRead(async () => {
      const current = await currentGlobalState()
      globalObservedRevision ??= current.revision
      ensurePeerConvergenceMonitor()
      return current.config
    })
  }

  /** Returns only the project-owned writable config, without inherited global values. */
  export async function getProject() {
    return withConfigGenerationRead(async () => (await loadState({ readOnly: true, inspectProjectSource: true })).projectSource)
  }

  async function resolveProjectCandidate(projectConfig: Source) {
    return (
      await loadState({
        readOnly: true,
        projectFileOverride: {
          filepath: projectConfigFile(),
          config: projectConfig,
        },
      })
    ).config
  }

  async function resolveGlobalCandidate(globalConfig: Source) {
    const target = await assertGlobalConfigFile()
    return parseEffectiveConfig(parseSourceLayer(globalConfig, target), target)
  }

  export function projectConfigDirectory() {
    return path.join(ProjectInstanceContext.use().directory, ".opencorvus")
  }

  export function projectConfigFile() {
    return ConfigPaths.projectFile(ProjectInstanceContext.use().directory)
  }

  export async function resolveMcpConfigFile(input: { baseDirectory: string; worktree?: string; global?: boolean }) {
    if (input.global) return ConfigPaths.assertCanonicalDirectory(input.baseDirectory, ["config.json"])
    if (!input.worktree) {
      throw new Error("Project MCP config resolution requires the project worktree")
    }
    return ConfigPaths.assertCanonicalProject(input.baseDirectory, input.worktree)
  }

  export async function writeMcpConfigEntry(name: string, mcpConfig: Mcp, configPath: string) {
    const patch = { mcp: { [name]: mcpConfig } }
    const target = Filesystem.resolve(configPath)
    if (target === Filesystem.resolve(globalConfigFile())) {
      await writeGlobalMutation(patch, "mcp")
    } else {
      const directory = path.dirname(path.dirname(target))
      if (ConfigPaths.projectFile(directory) !== target) throw new Error(`Invalid project MCP configuration path: ${configPath}`)
      const { Instance } = await import("@/project/instance")
      await Instance.provideProjectIdentity({ directory, fn: () => writeProjectPatch(patch, { literalField: "mcp" }) })
    }
    return configPath
  }

  async function assertCanonicalProjectConfig() {
    const context = ProjectInstanceContext.use()
    return ConfigPaths.assertCanonicalProject(context.directory, context.worktree)
  }

  export type ProjectMergePatch = Record<string, unknown>

  export class LiteralPatchProjectionError extends Error {
    override readonly name = "LiteralPatchProjectionError"

    constructor(options?: ErrorOptions) {
      super("A configuration reference would change the submitted values.", options)
    }
  }

  // Catalog/reference readers may read Config while retaining their owners.
  // A writer must acquire those owners before excluding Config readers, or a
  // Skill projection and a concurrent Project initialization form a cycle.
  async function withConfigMutationAuthority<T>(mutate: () => Promise<T>): Promise<T> {
    if (configGenerationOwner.getStore()?.active) throw new ConfigGenerationReentrantMutationError()
    return withMutationOwner(() => withConfigGenerationWrite(mutate))
  }

  /** Own one complete configuration mutation, including staged effects that
   * precede the actual file writer. Generation writes remain the writer's job. */
  export async function withMutationOwner<T>(mutate: () => Promise<T>): Promise<T> {
    const [{ withConversationCapabilityReferenceMutation }, { withSkillCatalogMutation }, { SkillManager }] =
      await Promise.all([
        import("@/conversation/capability-transaction"),
        import("@/skill/reference-lock"),
        import("@/skill/manager"),
      ])
    return withSkillCatalogMutation(() =>
      withConversationCapabilityReferenceMutation(() => SkillManager.withCatalogMutationOwner(mutate)),
    )
  }

  async function writeProjectPatch(
    patch: ProjectMergePatch | ((currentProject: Source) => ProjectMergePatch | Promise<ProjectMergePatch>),
    options?: { literalField?: "mcp"; validate?: (candidate: Info) => Promise<void> },
  ) {
    return withConfigMutationAuthority(async () => {
      const projectDirectory = ProjectInstanceContext.use().directory
      const target = await assertCanonicalProjectConfig()
      await fs.mkdir(path.dirname(target), { recursive: true })
      return writeConfigFile(target, patch, {
        literalField: options?.literalField,
        resolve: resolveProjectCandidate,
        async commit(merged, persist) {
          assertProjectOwnedConfigSource(merged, target, { projectOwnedSource: "project" })
          await state.reset()
          const before = structuredClone(await get())
          const candidate = await resolveProjectCandidate(merged)
          const { validateConfigCandidate } = await import("@/config/candidate-validation")
          await validateConfigCandidate({
            config: candidate,
            root: "config",
            projectDirectory,
            projectOwnedCapabilities: true,
          })
          await options?.validate?.(candidate)
          await persist()
          try {
            await resetProjectState()
            global.reset()
            await TestHooks.beforeProjectRuntimeSettlement?.({ directory: projectDirectory, config: candidate })
            await settleProjectRuntimeTransition({ directory: projectDirectory, before, after: candidate })
            // Project Config writers already own the exact project identity
            // required by assertCanonicalProjectConfig(). Re-entering the
            // Instance here is both redundant and invalid while Project open
            // is preparing that same Instance. Reread the source generation
            // under the current identity so a peer write that won after our
            // commit still receives one ordered runtime transition.
            const current = await currentProjectState()
            if (!runtimeConfigsEqual(current.config, candidate)) {
              await settleProjectRuntimeTransition({ directory: projectDirectory, before: candidate, after: current.config })
            }
          } catch (error) {
            if (error instanceof ProjectConfigCommittedReconcileError) throw error
            throw new ProjectConfigCommittedReconcileError([error], candidate)
          }
          return { source: merged, effective: candidate }
        },
      })
    })
  }

  export async function updateProjectPatch(patch: ProjectMergePatch, validate?: (candidate: Info) => Promise<void>) {
    return (await writeProjectPatch(patch, { validate })).effective
  }

  export async function updateProjectPatchAtomic(
    resolve: (currentProject: Source) => ProjectMergePatch | Promise<ProjectMergePatch>,
    options?: { literalField: "mcp" },
  ) {
    return writeProjectPatch(resolve, options)
  }

  export async function update(config: Info) {
    return updateProjectPatch(config as ProjectMergePatch)
  }

  export function globalConfigFile() {
    return path.join(Global.Path.config, ConfigPaths.CANONICAL_FILE_NAME)
  }

  function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value)
  }

  function patchJsonc(input: string, patch: unknown, path: string[] = [], literalField?: "mcp"): string {
    if (!isRecord(patch) || (path.length === 2 && path[0] === literalField)) {
      // RFC 7396: a null value in the patch signals deletion of that key.
      // jsonc-parser's modify() removes the key when the value is undefined.
      if (patch === null) {
        let current: unknown = parseJsonc(input)
        for (const segment of path) {
          if (!isRecord(current) || !Object.hasOwn(current, segment)) return input
          current = current[segment]
        }
      }
      const valueToWrite = patch === null ? undefined : patch
      const edits = modify(input, path, valueToWrite, {
        formattingOptions: {
          insertSpaces: true,
          tabSize: 2,
        },
      })
      return applyEdits(input, edits)
    }

    let current: unknown = parseJsonc(input)
    for (const segment of path) {
      current = isRecord(current) && Object.hasOwn(current, segment) ? current[segment] : undefined
    }
    if (!isRecord(current)) {
      input = applyEdits(input, modify(input, path, {}, { formattingOptions: { insertSpaces: true, tabSize: 2 } }))
    }

    return Object.entries(patch).reduce((result, [key, value]) => {
      if (value === undefined) return result
      return patchJsonc(result, value, [...path, key], literalField)
    }, input)
  }

  function parseConfigData(text: string, filepath: string): unknown {
    const errors: JsoncParseError[] = []
    const data = parseJsonc(text, errors, { allowTrailingComma: true })
    if (errors.length) {
      throw new JsonError({
        path: filepath,
        message: ConfigPaths.jsonErrorMessage(text, errors),
      })
    }

    return data
  }

  function parseConfig(text: string, filepath: string): Source {
    return migrateLegacyConversationCapabilitiesConfig(parseConfigData(text, filepath)).config as Source
  }

  // Apply only the moves made by the layer projection, preserving unrelated authored text.
  function canonicalBuiltinText(text: string, source: Source, projected: Source): string {
    for (const kind of legacyBuiltinKinds) {
      if (!source.mcp?.[kind] || projected.mcp?.[kind]) continue
      text = patchJsonc(text, null, ["mcp", kind])
      if (source[kind]?.enabled === undefined) text = patchJsonc(text, projected[kind]?.enabled, [kind, "enabled"])
    }
    for (const agent of conversationAgents) {
      const original = source.primary_assistant_capabilities?.[agent]?.mcp_servers
      const current = projected.primary_assistant_capabilities?.[agent]?.mcp_servers
      if (!original || !current) continue
      for (const key of ["enabled", "disabled"] as const) {
        if (original[key]?.length === current[key]?.length) continue
        text = patchJsonc(text, current[key], ["primary_assistant_capabilities", agent, "mcp_servers", key])
        if (key === "disabled") {
          const previous = source.agent?.[agent]?.permission
          const rules = projected.agent?.[agent]?.permission
          if (!isRecord(rules)) continue
          const additions = Object.entries(rules).filter(([tool]) => !isRecord(previous) || !Object.hasOwn(previous, tool))
          text = patchJsonc(text, Object.fromEntries(additions), ["agent", agent, "permission"])
        }
      }
    }
    return text
  }

  async function migrateCanonicalConfigText(text: string, filepath: string) {
    const parsed = await ConfigPaths.parseText(text, filepath)
    const legacyCaps = migrateLegacyConversationCapabilitiesConfig(parsed)
    if (!legacyCaps.migration) return { text, source: legacyCaps.config }
    const canonical = legacyCaps.config as Record<string, unknown>
    const updated = applyEdits(
      text,
      modify(text, ["primary_assistant_capabilities"], canonical.primary_assistant_capabilities, {
        formattingOptions: { insertSpaces: true, tabSize: 2 },
      }),
    )
    return {
      text: updated,
      source: legacyCaps.config,
      capabilityMigration: legacyCaps.migration,
    }
  }

  // RFC 7396-compatible deep merge: null values in the source delete the
  // corresponding key from the target, matching patchJsonc's behavior.
  function mergeWithNullDelete(target: any, source: any): any {
    if (!isRecord(source)) return source
    const result: Record<string, unknown> = isRecord(target) ? { ...target } : {}
    for (const [k, v] of Object.entries(source)) {
      if (v === null) {
        delete result[k]
      } else if (isRecord(v)) {
        result[k] = mergeWithNullDelete(result[k], v)
      } else {
        result[k] = v
      }
    }
    return result
  }

  export class SecurityConflict extends Error {}

  export function hasSecurityOverlay(patch: Overlay) {
    return patch.security_preset !== undefined || patch.permission_mode !== undefined || patch.sandbox !== undefined
  }

  function assertSecurityLimits(base: Info, result: Info, patch: Overlay) {
    const managed = managedSecurity.get(base)
    const limit = managed?.security_preset && resolveSecurityPreset(managed.security_preset)
    const permission = managed?.permission_mode ?? limit?.permission_mode
    const mode = managed?.sandbox?.mode ?? limit?.sandbox.mode
    const network = managed?.sandbox?.allow_network ?? limit?.sandbox.allow_network
    const root = ProjectInstanceContext.tryUse()?.directory ?? process.cwd()
    const options = { config: result.sandbox, securityPreset: result.security_preset }
    const policy = Sandbox.resolvePolicy(root, options)
    if (patch.security_preset || patch.sandbox?.mode) {
      const requested = Sandbox.resolvePolicy(root, { ...options, env: {} })
      if (policy.mode !== requested.mode || policy.allowNetwork !== requested.allowNetwork) {
        throw new SecurityConflict("Session sandbox conflicts with the server sandbox environment")
      }
    }
    if ((permission && PermissionMode.options.indexOf(result.permission_mode) < PermissionMode.options.indexOf(permission)) ||
        (mode && SandboxMode.options.indexOf(policy.mode) > SandboxMode.options.indexOf(mode)) ||
        (managed?.sandbox?.require_kernel_isolation && !policy.requireKernelIsolation) ||
        (policy.allowNetwork && (network === false || (managed?.sandbox?.allowed_domains?.length && network !== true)))) {
      throw new SecurityConflict("Session security would exceed managed policy")
    }
  }

  // THE single API for applying a sparse session overlay onto a base config.
  // A session overlay is exactly an RFC 7396 merge-patch (sparse delta, null
  // deletes a key), so this reuses the existing mergeWithNullDelete primitive
  // rather than reimplementing deep/null-delete merge (single source — the
  // overlay schema forbids array keys, so the file-load concat-array layering
  // in mergeConfigConcatArrays is a different operation, not a parallel impl).
  // `base` (the Instance-cached project config) MUST stay immutable: callers
  // hold the resolved config and may mutate nested objects. mergeWithNullDelete
  // only shallow-clones each touched level, so unpatched nested subtrees would
  // alias `base` and a later mutation would silently pollute the shared cache
  // (the exact §8.3 pollution this design exists to prevent). structuredClone
  // fully de-aliases the result from `base`.
  export function mergeOverlay(base: Info, patch: Overlay): Info {
    const merged = mergeWithNullDelete(base, patch)
    const result = structuredClone(applySecurityPresetOverlay(merged, patch)) as Info
    if (hasSecurityOverlay(patch)) assertSecurityLimits(base, result, patch)
    const limits = managedSecurity.get(base)
    if (limits) managedSecurity.set(result, limits)
    return result
  }

  /** Null belongs to an incoming merge patch. It cannot be a stored object member. */
  export function parseStoredOverlay(raw: unknown = {}): Overlay {
    function check(value: unknown, path: string): void {
      if (value === null) throw new Error(`Stored session overlay contains a null at ${path}`)
      if (isRecord(value)) {
        for (const [key, child] of Object.entries(value)) check(child, `${path}.${key}`)
      }
    }
    const overlay = Overlay.parse(raw)
    check(overlay, "configOverlay")
    return overlay
  }

  export function applyOverlayPatch(current: Overlay, patch: Overlay): Overlay {
    return parseStoredOverlay(structuredClone(mergeWithNullDelete(current, patch)))
  }

  export function previewOverlayUpdate(base: Info, current: Overlay, patch: Overlay) {
    const nextOverlay = applyOverlayPatch(current, patch)
    const effective = Info.parse(mergeOverlay(base, nextOverlay))
    return { nextOverlay, effective }
  }

  export function mergePatch(base: Info, patch: ProjectMergePatch): Record<string, unknown> {
    return structuredClone(mergeWithNullDelete(base, patch)) as Record<string, unknown>
  }

  // Serializes read-modify-write of each config file. Two concurrent
  // PATCH /config requests (e.g. user picks build=A then integrity=B in the
  // overlay panel before the first save returns) would otherwise both
  // readText() against the same "before" snapshot and the second write would
  // clobber the first agent's override. Keyed by absolute filepath so the
  // project file and the global file get independent locks.
  const writeConfigLocks = new Map<string, Promise<unknown>>()
  type ConfigFileOwner = { key: string; active: boolean; parent?: ConfigFileOwner }
  const configFileOwner = new AsyncLocalStorage<ConfigFileOwner | undefined>()

  async function ensureCanonicalConfigMigration(filepath: string) {
    const key = Filesystem.normalizeForCompare(filepath)
    for (let owner = configFileOwner.getStore(); owner; owner = owner.parent) {
      if (owner.active && owner.key === key) return
    }
    await withConfigFileLock(filepath, async () => undefined, "expanded")
  }

  /** Every writer of a config file takes the same cross-process lock. */
  function withConfigFileLock<T>(
    filepath: string,
    run: () => Promise<T>,
    sourceSyntax: "literal" | "expanded" = "literal",
  ): Promise<T> {
    filepath = Filesystem.resolve(filepath)
    return withSharedJsonFactLock({
      locks: writeConfigLocks,
      filepath,
      // Exactly what `loadFile` synthesizes for a missing file.
      empty: "{}",
      run: async () => {
        const owner: ConfigFileOwner = {
          key: Filesystem.normalizeForCompare(filepath),
          active: true,
          parent: configFileOwner.getStore(),
        }
        return configFileOwner.run(owner, async () => {
          try {
            // Normalize this target before a commit hook can read any source.
            // Migration owns only these bytes; it never enters a Config/cache
            // owner or acquires another file lock.
            const current = await Filesystem.readText(filepath)
            if (current.trim()) {
              // Explicit writers diagnose their authored JSONC before any
              // substitution. Reader-triggered migration has the reader's
              // expanded syntax contract, including unquoted env values.
              if (sourceSyntax === "literal") parseConfigData(current, filepath)
              const migrated = await migrateCanonicalConfigText(current, filepath)
              if (migrated.capabilityMigration) {
                await Filesystem.writeAtomic(filepath, migrated.text)
                log.info("legacy conversation capabilities configuration migrated", {
                  source: filepath,
                  agents: migrated.capabilityMigration.agents,
                })
              }
            }
            return await run()
          } finally {
            owner.active = false
          }
        })
      },
    })
  }

  async function writeConfigFile<T>(
    filepath: string,
    config: unknown | ((existing: Source) => unknown | Promise<unknown>),
    hooks: {
      literalField?: "mcp"
      resolve(source: Source): Promise<Info>
      commit(merged: Source, persist: () => Promise<void>): Promise<T>
    },
  ) {
    // The read has to happen inside the cross-process lock. Two backends over
    // one data root would otherwise read the same "before" snapshot, patch
    // different keys, and let the later atomic replacement discard the
    // earlier override — the same lost update the in-process queue already
    // prevents between two requests to this process.
    return withConfigFileLock(filepath, async () => {
      const before = await Filesystem.readText(filepath).catch((err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") return "{}"
        throw new JsonError({ path: filepath }, { cause: err })
      })

      const authored = parseConfig(before, filepath)
      const existing = parseStoredLayer(authored, filepath, await hooks.resolve(authored))
      // A null patch must clear the migrated switch, including on the first edit.
      const canonical = canonicalBuiltinText(before, authored, existing)
      const appliedPatch = typeof config === "function" ? await config(existing) : config
      const literalField = hooks.literalField
      // A registration supplies a complete definition. Ordinary config patches still merge nested fields.
      const expectedLiteral = literalField === undefined ? undefined : {
        ...(await ConfigPaths.parseText(canonical, filepath) as Source)[literalField],
        ...JSON.parse(JSON.stringify((appliedPatch as Source)[literalField])),
      }
      const prepare = async (text: string) => {
        // The projected source drives both the text migration and runtime settlement.
        const candidate = await migrateCanonicalConfigText(text, filepath).catch((cause) => {
          if (literalField !== undefined) throw new LiteralPatchProjectionError({ cause })
          throw cause
        })
        const source = candidate.source as Source
        const merged = parseSourceLayer(source, filepath, await hooks.resolve(source))
        const updated = canonicalBuiltinText(candidate.text, source, merged)
        if (literalField !== undefined && (updated !== candidate.text || !isDeepStrictEqual(source[literalField], expectedLiteral))) {
          throw new LiteralPatchProjectionError()
        }
        return { text: updated, merged }
      }

      let candidate = await prepare(patchJsonc(canonical, appliedPatch, [], literalField))
      if (Object.keys(candidate.merged).length > 0 && !candidate.merged.$schema) {
        candidate = await prepare(patchJsonc(candidate.text, CONFIG_SCHEMA_URL, ["$schema"]))
      }
      const { text: updated, merged } = candidate
      return hooks.commit(merged, () => Filesystem.writeAtomic(filepath, updated))
    })
  }

  type GlobalProjectTransition = {
    directory: string
    before: Info
    after: Info
    rewarm: boolean
  }

  async function globalProjectDirectories(): Promise<string[]> {
    const [{ Instance }, { Project }] = await Promise.all([import("@/project/instance"), import("@/project/project")])
    const directories = [...Project.registeredDirectories()]
    await Instance.forEachActive({
      fn() {
        if (!Project.isReplay(Instance.project.id)) directories.push(Instance.directory)
      },
    })
    return [...new Set(directories.map((directory) => Filesystem.resolve(directory)))]
  }

  async function commitGlobalCandidate(merged: Source, persist: () => Promise<void>) {
    const effectiveGlobal = await resolveGlobalCandidate(merged)
    const { SkillManager } = await import("@/skill/manager")
    const managedSkillRoot = SkillManager.managedRoot()
    for (const configuredPath of effectiveGlobal.skills?.paths ?? []) {
      const expanded = Filesystem.expandHomePrefix(configuredPath, Global.Path.home)
      const resolved = path.isAbsolute(expanded) ? expanded : path.resolve(Global.Path.config, expanded)
      if (Filesystem.contains(managedSkillRoot, resolved) && !(await Filesystem.isDir(resolved))) {
        throw new ConfigCandidateValidationError({
          message: `Managed Skill path does not exist: ${resolved}`,
        })
      }
    }
    const directories = await SkillReadDiagnostics.phase("config.global.projects", globalProjectDirectories)
    log.debug("global mutation project inventory", {
      projects: directories.length,
      loaded: stateSource.inspectAll().length,
    })
    const { Instance } = await import("@/project/instance")
    await Instance.withRetainedProjectIdentities({
      directories,
      fn: async () => {
        const transitions = await commitGlobalProjectCandidates(effectiveGlobal, merged, persist, directories)
        await SkillReadDiagnostics.phase("config.global.reconcile", () =>
          reconcileGlobalProjectTransitions(transitions),
        )
      },
    })
  }

  function assertProjectMcpOwnership(directory: string, before: Source, after: Source) {
    for (const name of legacyBuiltinKinds) {
      const assigned = (source: Source, agent: (typeof conversationAgents)[number]) => {
        const refs = source.primary_assistant_capabilities?.[agent]?.mcp_servers
        return refs?.enabled?.includes(name) || refs?.disabled?.includes(name) || false
      }
      if (Boolean(before.mcp?.[name]) !== Boolean(after.mcp?.[name]) ||
          conversationAgents.some((agent) => assigned(before, agent) !== assigned(after, agent))) {
        throw new ConfigCandidateValidationError({
          message: `Global MCP change would reassign ${name} in ${directory}. Resolve its project settings first.`,
        })
      }
    }
  }

  async function commitGlobalProjectCandidates(
    effectiveGlobal: Info,
    merged: Source,
    persist: () => Promise<void>,
    directories: readonly string[],
  ) {
    const { validateConfigCandidate } = await import("@/config/candidate-validation")
    const { Instance } = await import("@/project/instance")
    const loadedDirectories = new Set(stateSource.inspectAll().map((entry) => Filesystem.resolve(entry.key)))
    const { ProjectDirectoryAdmission } = await import("@/project/directory-admission")
    const outcomes = await ProjectDirectoryAdmission.registrationBatch({
      concurrency: os.availableParallelism(),
      items: directories,
      run: async (directory) =>
        await Instance.provideProjectIdentity({
          directory,
          fn: async (): Promise<GlobalProjectTransition> => {
            const worktree = Instance.worktree
            const previous = await SkillReadDiagnostics.phase("config.global.before", () =>
              readOnlyProjectSnapshot(directory, worktree),
            )
            const candidate = await SkillReadDiagnostics.phase("config.global.after", () =>
              readOnlyProjectSnapshot(directory, worktree, merged),
            )
            const before = previous.config
            const after = candidate.config
            assertProjectMcpOwnership(directory, previous.projectSource, candidate.projectSource)
            await validateConfigCandidate({
              config: after,
              root: "global config",
              projectDirectory: directory,
              projectOwnedCapabilities: true,
            })
            return {
              directory,
              before,
              after,
              rewarm: loadedDirectories.has(Filesystem.resolve(directory)),
            }
          },
        }),
    })
    const transitions: GlobalProjectTransition[] = []
    for (const outcome of outcomes) {
      if (outcome.status === "rejected") throw outcome.reason
      transitions.push(outcome.value)
    }
    await validateConfigCandidate({
      config: effectiveGlobal,
      root: "global config",
      providerScope: "global",
    })
    await TestHooks.beforeGlobalPersist?.()
    await SkillReadDiagnostics.phase("config.global.persist", persist)
    global.reset()
    if (globalObservedRevision) globalObservedRevision = (await currentGlobalState()).revision
    await SkillReadDiagnostics.phase("config.global.reset", resetAllProjectStates)
    return transitions
  }

  async function reconcileGlobalProjectTransitions(transitions: readonly GlobalProjectTransition[]) {
    const [{ Instance }, { Provider }, { NativeAgentRegistryLifecycle }] = await Promise.all([
      import("@/project/instance"),
      import("@/provider/provider"),
      import("@/agent/native-agent-registry-lifecycle"),
    ])
    const cacheSettlements = await Promise.allSettled([Provider.resetAll(), NativeAgentRegistryLifecycle.resetAll()])
    await TestHooks.beforeGlobalRuntimeSettlement?.({
      transitions: transitions.map((transition) => ({
        directory: transition.directory,
        before: transition.before,
        after: transition.after,
      })),
    })
    const settled = await Promise.allSettled(
      transitions.map((transition) =>
        (async () => {
          await Instance.provideProjectIdentity({
            directory: transition.directory,
            fn: async () => {
              await settleProjectRuntimeTransition(
                {
                  directory: transition.directory,
                  before: transition.before,
                  after: transition.after,
                },
                { resetDerivedCaches: false },
              )
            },
          })
          if (transition.rewarm) {
            await Instance.tryProvideActive({
              directory: transition.directory,
              fn: async () => {
                const current = await currentProjectState()
                if (runtimeConfigsEqual(current.config, transition.after)) return
                await settleProjectRuntimeTransition({
                  directory: transition.directory,
                  before: transition.after,
                  after: current.config,
                })
              },
            })
          }
        })(),
      ),
    )
    const failures = [...cacheSettlements, ...settled].filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    )
    if (failures.length > 0) {
      throw new GlobalConfigCommittedReconcileError(
        failures.map((failure) => failure.reason),
        await getGlobal(),
      )
    }
  }

  async function writeGlobalMutation(patch: unknown | ((existing: Source) => unknown | Promise<unknown>), literalField?: "mcp") {
    const target = await assertGlobalConfigFile()
    return SkillReadDiagnostics.phase("config.global.write", () =>
      withConfigMutationAuthority(async () => {
        const written = await writeConfigFile(target, patch, {
          literalField,
          resolve: resolveGlobalCandidate,
          async commit(merged, persist) {
            await commitGlobalCandidate(merged, persist)
            return merged
          },
        })
        return parseEffectiveConfig(written, target)
      }),
    )
  }

  export function assertNoProjectOwnedConfig(input: Record<string, unknown>) {
    for (const key of ["skill_mounts", "primary_assistant_capabilities", "local_environment"] as const) {
      if (Object.hasOwn(input, key)) {
        throw new Error(`${key} is project-owned and cannot be written to global configuration.`)
      }
    }
  }

  export async function writeGlobal(config: Info) {
    assertNoProjectOwnedConfig(config)
    return writeGlobalMutation(config)
  }

  export async function updateGlobalPatch(patch: ProjectMergePatch) {
    assertNoProjectOwnedConfig(patch)
    return updateGlobalPatchAtomic(() => patch)
  }

  export async function updateGlobalPatchAtomic(
    resolve: (currentGlobal: Info, currentWritable: Source) => ProjectMergePatch | Promise<ProjectMergePatch>,
  ) {
    return writeGlobalMutation(async (currentWritable) => {
      const effective = await resolveGlobalCandidate(currentWritable)
      const patch = await resolve(effective, structuredClone(currentWritable))
      assertNoProjectOwnedConfig(patch)
      return patch
    })
  }
}

import { parse as parseJsonc, type ParseError } from "jsonc-parser"
import type {
  Hooks,
  PluginInput,
  PluginResource,
  PluginResourceManifestEntry,
  PluginResources,
  PluginServiceRegistration,
  Plugin as PluginInstance,
} from "@opencorvus-ai/plugin"
import { Config } from "../config/config"
import { Bus } from "../bus"
import { Log } from "../util/log"
import { BunProc } from "../bun"
import { Instance, reenterActiveInstance } from "../project/instance"
import { createInstanceState } from "../project/instance-state"
import { NamedError } from "@opencorvus-ai/util/error"
import { supervisedHostProcessFacade } from "@/util/process-facade"
import { AmazonBedrockAuthPlugin } from "./amazon-bedrock"
import { AzureAuthPlugin } from "./azure"
import { CloudflareAIGatewayAuthPlugin, CloudflareWorkersAuthPlugin } from "./cloudflare"
import { CodexAuthPlugin } from "./openai/codex"
import { CopilotAuthPlugin } from "./github-copilot/copilot"
import { DigitalOceanAuthPlugin } from "./digitalocean"
import { GitlabAuthPlugin } from "./gitlab"
import { GoogleAIPlanAuthPlugin } from "./google-ai-plan"
import { GoogleVertexAnthropicAuthPlugin, GoogleVertexAuthPlugin } from "./google-vertex"
import { KongAuthPlugin } from "./kong"
import { LiteLLMAuthPlugin } from "./litellm"
import { PoeAuthPlugin } from "./poe"
import { PortkeyAuthPlugin } from "./portkey"
import { SnowflakeCortexAuthPlugin } from "./snowflake-cortex"
import { XaiAuthPlugin } from "./xai"
import { IN_PROCESS_BASE_URL } from "@/server/in-process-client"
import { chmod, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { createHash, randomUUID } from "node:crypto"
import z from "zod"
import { lazy } from "@opencorvus-ai/util/lazy"
import { Auth } from "@/auth"
import { ProviderCredentialExchange } from "@/provider/credential-exchange"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { canonicalDigestSource, compareCanonicalStrings } from "@/util/canonical-digest"
import { Installation } from "@/installation"
import { Global } from "@/global"
import {
  activeHookDirectory,
  dispatchLifecycleHook as dispatchRegisteredLifecycleHook,
  dispatchRuntimeDeclarativeHook,
  hasRuntimeDeclarativeHooksForEvent,
  registerExtensionHostHookDispatcher,
} from "@/hooks/runtime"
import { DeclarativeHooks } from "@/hooks"
import {
  ExtensionHost,
  resolveRuntimeProfile,
  type ExtensionHookHandler,
  type ExtensionHostInstance,
  type RuntimeProfile,
} from "@/runtime/extension-host"
import type { HarnessPort } from "@/runtime/harness-protocol"
import { GLOBAL_TOOL_IDS } from "@/tool/tool-id-catalog"
import { ProjectInstanceContext } from "../project/instance-context"
import { SessionEventLog } from "@/session/event-log"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"

export type ChatParamsOutput = Parameters<Required<Hooks>["chat.params"]>[1]
type ChatHeadersOutput = Parameters<Required<Hooks>["chat.headers"]>[1]
type ChatMessageInput = Parameters<Required<Hooks>["chat.params"]>[0]

type PhysicalProviderRequest = Omit<ChatMessageInput, "message"> & {
  requestID: string
  message?: ChatMessageInput["message"]
}

export type PhysicalProviderHooks = {
  "provider.chat.params"?: (input: PhysicalProviderRequest, output: ChatParamsOutput) => Promise<void>
  "provider.chat.headers"?: (input: PhysicalProviderRequest, output: ChatHeadersOutput) => Promise<void>
}

type RuntimeHooks = Hooks & PhysicalProviderHooks
type HookEntry = {
  owner: "internal" | "project"
  specifier: string
  serviceID?: string
  revision: string
  hook: RuntimeHooks
}

export namespace Plugin {
  const log = Log.create({ service: "plugin" })

  export const PluginServiceNotFoundError = NamedError.create(
    "PluginServiceNotFoundError",
    z.object({
      message: z.string(),
      serviceID: z.string(),
    }),
  )

  export const PluginServiceRegistrationError = NamedError.create(
    "PluginServiceRegistrationError",
    z.object({
      message: z.string(),
      serviceID: z.string().optional(),
      specifier: z.string().optional(),
    }),
  )

  // ID = identifier. Duplicate plugin service identifiers would make route
  // ownership ambiguous, so startup keeps this as a hard registration error.
  export const PluginServiceDuplicateIDError = NamedError.create(
    "PluginServiceDuplicateIDError",
    z.object({
      message: z.string(),
      serviceID: z.string(),
      firstSpecifier: z.string(),
      secondSpecifier: z.string(),
    }),
  )

  export type PluginServiceInfo = PluginServiceRegistration & {
    specifier: string
  }

  const PluginServiceRegistrationSchema = z.object({
    id: z.string().min(1),
    app: z.custom<PluginServiceRegistration["app"]>(
      (value) =>
        typeof value === "object" && value !== null && typeof (value as { fetch?: unknown }).fetch === "function",
      "Plugin service app.fetch must be callable",
    ),
  })

  const PluginManifest = z.object({
    packageSpecifier: z.string().min(1),
    serviceID: z.string().min(1),
    backendExport: z.string().min(1),
    overlayExport: z.string().min(1).optional(),
    resources: z.array(
      z.object({
        id: z.string().min(1),
        kind: z.enum(["worker", "asset", "runtime"]),
        path: z.string().min(1).optional(),
        paths: z
          .object({
            win32: z.string().min(1).optional(),
            linux: z.string().min(1).optional(),
            darwin: z.string().min(1).optional(),
          })
          .optional(),
      }),
    ),
  })

  // Built-in plugins that are directly imported (not installed from npm).
  const INTERNAL_PLUGINS: PluginInstance[] = [
    CodexAuthPlugin,
    GoogleAIPlanAuthPlugin,
    AmazonBedrockAuthPlugin,
    GoogleVertexAuthPlugin,
    GoogleVertexAnthropicAuthPlugin,
    CopilotAuthPlugin,
    GitlabAuthPlugin,
    PoeAuthPlugin,
    LiteLLMAuthPlugin,
    KongAuthPlugin,
    PortkeyAuthPlugin,
    CloudflareWorkersAuthPlugin,
    CloudflareAIGatewayAuthPlugin,
    AzureAuthPlugin,
    DigitalOceanAuthPlugin,
    SnowflakeCortexAuthPlugin,
    XaiAuthPlugin,
  ]

  const credentials: PluginInput["credentials"] = {
    refresh: ProviderCredentialExchange.refresh,
    updateApiMetadata: async (input) => {
      await Auth.updateApiMetadata(input.providerID, input.current, input.metadata)
    },
  }

  const sessions: PluginInput["sessions"] = {
    async message(input) {
      return MessageStore.get(input)
    },
    async get(input) {
      return Session.get(input.sessionID)
    },
  }

  const unavailableSessions: PluginInput["sessions"] = {
    async message() {
      throw new Error("Session facts are unavailable while loading global Provider auth hooks")
    },
    async get() {
      throw new Error("Session facts are unavailable while loading global Provider auth hooks")
    },
  }

  type GlobalProviderPluginInput = Pick<PluginInput, "credentials" | "sessions" | "serverUrl" | "process" | "resources">

  const globalProviderHooks = lazy(async () => {
    const hooks: Hooks[] = []
    for (const plugin of INTERNAL_PLUGINS) {
      const specifier = `internal:${plugin.name || "anonymous"}`
      try {
        const input: GlobalProviderPluginInput = {
          credentials,
          sessions: unavailableSessions,
          serverUrl: new URL(IN_PROCESS_BASE_URL),
          process: supervisedHostProcessFacade(`plugin:${specifier}`, false),
          resources: emptyResources(),
        }
        const hook = await (plugin as unknown as (input: GlobalProviderPluginInput) => Promise<Hooks>)(input)
        if (hook.auth) hooks.push(hook)
      } catch (cause) {
        throw pluginFailure("global Provider hook initialization", specifier, cause)
      }
    }
    return hooks
  })

  function emptyResources(): PluginResources {
    return {
      all: () => [],
      get(id) {
        throw new Error(`Plugin resource not available: ${id}`)
      },
    }
  }

  function pluginManifestPath(plugin: string) {
    return plugin.startsWith("file://") ? fileURLToPath(plugin) : plugin
  }

  function pluginManifestResourceRoot(manifestPath: string) {
    const segments = path.resolve(manifestPath).split(path.sep)
    const pluginSegment = segments.lastIndexOf("plugins")
    if (pluginSegment > 0) return segments.slice(0, pluginSegment).join(path.sep)
    return path.dirname(manifestPath)
  }

  function resourceManifestPath(resource: PluginResourceManifestEntry) {
    const osPath = resource.paths?.[process.platform as "win32" | "linux" | "darwin"]
    const selected = osPath ?? resource.path
    if (!selected) throw new Error(`Plugin resource ${resource.id} has no path for ${process.platform}`)
    return selected
  }

  async function createPluginResources(
    manifestPath: string,
    resources: PluginResourceManifestEntry[],
  ): Promise<{ resources: PluginResources; revision: string }> {
    const root = pluginManifestResourceRoot(manifestPath)
    const seen = new Set<string>()
    const budget = { files: 0, bytes: 0 }
    const resolved: PluginResource[] = []
    const revisions: Array<{ id: string; kind: string; selected_path: string; artifact_digest: string }> = []
    for (const resource of resources) {
      if (seen.has(resource.id)) throw new Error(`Plugin resource ID is duplicated: ${resource.id}`)
      seen.add(resource.id)
      const selectedPath = resourceManifestPath(resource)
      const captured = await capturePluginResource(path.resolve(root, selectedPath), budget)
      const absolutePath = await publishPluginResource(captured, resource.id)
      resolved.push({
        id: resource.id,
        kind: resource.kind,
        path: selectedPath,
        absolutePath,
      })
      revisions.push({
        id: resource.id,
        kind: resource.kind,
        selected_path: selectedPath,
        artifact_digest: captured.digest,
      })
    }
    return {
      resources: {
        all: () => [...resolved],
        get(id) {
          const resource = resolved.find((item) => item.id === id)
          if (!resource) throw new Error(`Plugin resource not available: ${id}`)
          return resource
        },
      },
      revision: canonicalDigestSource("plugin-resource-snapshot-v1", {
        platform: process.platform,
        resources: revisions.sort((left, right) => compareCanonicalStrings(left.id, right.id)),
      }).sha256,
    }
  }

  function pluginFailure(phase: string, specifier: string, cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause)
    return new Error(`Plugin ${phase} failed for ${specifier}: ${message}`, { cause })
  }

  const PLUGIN_ARTIFACT_MAX_FILES = 20_000
  const PLUGIN_ARTIFACT_MAX_BYTES = 512 * 1024 * 1024
  type PluginModuleArtifact = Readonly<{
    entry: string
    revision: string
    bytes: Buffer
  }>

  type CapturedPluginResourceEntry =
    | Readonly<{ kind: "directory"; relative: string }>
    | Readonly<{ kind: "file"; relative: string; mode: number; bytes: Buffer }>

  type CapturedPluginResource = Readonly<{
    rootKind: "directory" | "file"
    digest: string
    entries: readonly CapturedPluginResourceEntry[]
  }>

  function bytesSHA256(bytes: Uint8Array): string {
    return createHash("sha256").update(bytes).digest("hex")
  }

  async function pluginModuleEntry(specifier: string): Promise<string> {
    let candidate = specifier.startsWith("file://") ? fileURLToPath(specifier) : specifier
    try {
      if (!path.isAbsolute(candidate)) candidate = await Bun.resolve(candidate, Instance.directory)
      const resolved = await realpath(candidate)
      const stat = await lstat(resolved)
      if (stat.isFile()) return resolved
      if (!stat.isDirectory()) throw new Error("resolved entry is not a file or directory")
      return realpath(await Bun.resolve(resolved, Instance.directory))
    } catch (cause) {
      throw new Error(`Plugin module ${specifier} has no Bun-resolvable deployment entry`, { cause })
    }
  }

  async function buildPluginModuleArtifact(specifier: string): Promise<PluginModuleArtifact> {
    const entry = await pluginModuleEntry(specifier)
    const build = await Bun.build({
      entrypoints: [entry],
      target: "bun",
      format: "esm",
      metafile: true,
      splitting: false,
      packages: "bundle",
    })
    if (!build.success) {
      throw new Error(
        `Plugin module ${specifier} could not be materialized by the Bun loader: ${build.logs.map((log) => log.message).join("; ")}`,
      )
    }
    if (!build.metafile) throw new Error(`Plugin module ${specifier} build produced no module graph`)
    if (build.outputs.length !== 1) {
      throw new Error(`Plugin module ${specifier} build produced ${build.outputs.length} outputs; expected one`)
    }
    const bytes = Buffer.from(await build.outputs[0]!.arrayBuffer())
    const inputCount = Object.keys(build.metafile.inputs).length
    if (inputCount > PLUGIN_ARTIFACT_MAX_FILES || bytes.byteLength > PLUGIN_ARTIFACT_MAX_BYTES) {
      throw new Error(
        `Plugin module artifact exceeds ${PLUGIN_ARTIFACT_MAX_FILES} inputs or ${PLUGIN_ARTIFACT_MAX_BYTES} output bytes`,
      )
    }
    return Object.freeze({ entry, revision: bytesSHA256(bytes), bytes })
  }

  const pluginModulePublications = new Map<string, Promise<string>>()

  async function publishPluginModuleArtifact(artifact: PluginModuleArtifact): Promise<string> {
    const active = pluginModulePublications.get(artifact.revision)
    if (active) return active
    const publication = (async () => {
      // Compiled Bun caches directory entries after an import. Publish each new
      // immutable revision in its own directory before resolving that directory.
      const outdir = path.join(Global.Path.cache, "plugin-modules", "bundle-v1", artifact.revision)
      const target = path.join(outdir, "index.mjs")
      await mkdir(outdir, { recursive: true })
      const existing = await readFile(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined
        throw error
      })
      if (existing) {
        if (bytesSHA256(existing) !== artifact.revision) {
          throw new Error(`Plugin module content-addressed cache is corrupt at ${target}`)
        }
        return realpath(target)
      }
      const temporary = path.join(outdir, `.${artifact.revision}.${process.pid}.${randomUUID()}.tmp`)
      await writeFile(temporary, artifact.bytes, { flag: "wx" })
      try {
        await rename(temporary, target)
      } catch (error) {
        const winner = await readFile(target).catch((readError: NodeJS.ErrnoException) => {
          if (readError.code === "ENOENT") return undefined
          throw readError
        })
        if (!winner || bytesSHA256(winner) !== artifact.revision) throw error
      } finally {
        await rm(temporary, { force: true })
      }
      return realpath(target)
    })()
    pluginModulePublications.set(artifact.revision, publication)
    try {
      return await publication
    } finally {
      pluginModulePublications.delete(artifact.revision)
    }
  }

  async function capturePluginResource(
    source: string,
    budget: { files: number; bytes: number },
  ): Promise<CapturedPluginResource> {
    const root = await realpath(source)
    const rootStat = await lstat(root)
    const rootKind = rootStat.isDirectory() ? "directory" : rootStat.isFile() ? "file" : undefined
    if (!rootKind) throw new Error(`Unsupported Plugin resource artifact: ${source}`)
    const captured: CapturedPluginResourceEntry[] = []
    const visit = async (absolute: string, relative: string, ancestors: ReadonlySet<string>): Promise<void> => {
      const stat = await lstat(absolute)
      if (stat.isSymbolicLink()) {
        const target = await realpath(absolute)
        if (ancestors.has(target)) throw new Error(`Plugin resource contains a symlink cycle at ${relative || "."}`)
        await visit(target, relative, new Set([...ancestors, target]))
        return
      }
      if (stat.isDirectory()) {
        captured.push(Object.freeze({ kind: "directory", relative }))
        const children = (await readdir(absolute, { withFileTypes: true })).sort((left, right) =>
          compareCanonicalStrings(left.name, right.name),
        )
        for (const child of children) {
          await visit(
            path.join(absolute, child.name),
            relative ? `${relative}/${child.name}` : child.name,
            ancestors,
          )
        }
        return
      }
      if (!stat.isFile()) throw new Error(`Unsupported Plugin resource entry: ${absolute}`)
      const bytes = await readFile(absolute)
      budget.files++
      budget.bytes += bytes.byteLength
      if (budget.files > PLUGIN_ARTIFACT_MAX_FILES || budget.bytes > PLUGIN_ARTIFACT_MAX_BYTES) {
        throw new Error(
          `Plugin resources exceed ${PLUGIN_ARTIFACT_MAX_FILES} files or ${PLUGIN_ARTIFACT_MAX_BYTES} bytes`,
        )
      }
      captured.push(Object.freeze({ kind: "file", relative, mode: stat.mode & 0o777, bytes }))
    }
    await visit(root, "", new Set([root]))
    const hash = createHash("sha256").update(`plugin-resource-artifact-v1\0${rootKind}\0`)
    for (const entry of captured) {
      hash.update(`${entry.kind === "directory" ? "d" : "f"}\0${entry.relative}\0`)
      if (entry.kind === "file") {
        hash.update(`${entry.mode}\0${entry.bytes.byteLength}\0`)
        hash.update(entry.bytes)
      }
    }
    return Object.freeze({ rootKind, digest: hash.digest("hex"), entries: Object.freeze(captured) })
  }

  function pluginResourcePayloadPath(root: string, kind: CapturedPluginResource["rootKind"]): string {
    return path.join(root, kind === "directory" ? "directory" : "file")
  }

  async function writeCapturedPluginResource(root: string, captured: CapturedPluginResource): Promise<string> {
    const payload = pluginResourcePayloadPath(root, captured.rootKind)
    if (captured.rootKind === "directory") await mkdir(payload, { recursive: true })
    for (const entry of captured.entries) {
      const target = entry.relative
        ? path.join(payload, ...entry.relative.split("/"))
        : payload
      if (entry.kind === "directory") {
        await mkdir(target, { recursive: true })
        continue
      }
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, entry.bytes, { flag: "wx", mode: entry.mode })
      await chmod(target, entry.mode)
    }
    await writeFile(
      path.join(root, "receipt.json"),
      `${JSON.stringify({ schema_version: 1, digest: captured.digest, root_kind: captured.rootKind })}\n`,
      { flag: "wx" },
    )
    return payload
  }

  async function verifyPublishedPluginResource(
    root: string,
    expected: CapturedPluginResource,
  ): Promise<string | undefined> {
    const receipt = await readFile(path.join(root, "receipt.json"), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined
      throw error
    })
    if (!receipt) return undefined
    const parsed = z
      .object({
        schema_version: z.literal(1),
        digest: z.string().regex(/^[a-f0-9]{64}$/),
        root_kind: z.enum(["directory", "file"]),
      })
      .strict()
      .safeParse(JSON.parse(receipt))
    if (!parsed.success || parsed.data.digest !== expected.digest || parsed.data.root_kind !== expected.rootKind) {
      throw new Error(`Plugin resource content-addressed cache receipt is corrupt at ${root}`)
    }
    const payload = pluginResourcePayloadPath(root, expected.rootKind)
    const verified = await capturePluginResource(payload, { files: 0, bytes: 0 })
    if (verified.digest !== expected.digest) {
      throw new Error(`Plugin resource content-addressed cache payload is corrupt at ${payload}`)
    }
    return payload
  }

  const pluginResourcePublications = new Map<string, Promise<string>>()

  async function publishPluginResource(captured: CapturedPluginResource, resourceID: string): Promise<string> {
    const active = pluginResourcePublications.get(captured.digest)
    if (active) return active
    const publication = (async () => {
      const outdir = path.join(Global.Path.cache, "plugin-resources", "snapshot-v1")
      const target = path.join(outdir, captured.digest)
      await mkdir(outdir, { recursive: true })
      const existing = await verifyPublishedPluginResource(target, captured)
      if (existing) return existing
      const staging = path.join(outdir, `.${captured.digest}.${process.pid}.${randomUUID()}.tmp`)
      await mkdir(staging, { recursive: false })
      try {
        await writeCapturedPluginResource(staging, captured)
        try {
          await rename(staging, target)
        } catch (error) {
          const winner = await verifyPublishedPluginResource(target, captured)
          if (!winner) throw error
        }
      } finally {
        await rm(staging, { recursive: true, force: true })
      }
      const published = await verifyPublishedPluginResource(target, captured)
      if (!published) throw new Error(`Plugin resource ${resourceID} was not published at ${target}`)
      return published
    })()
    pluginResourcePublications.set(captured.digest, publication)
    try {
      return await publication
    } finally {
      pluginResourcePublications.delete(captured.digest)
    }
  }

  async function pluginModuleRevision(specifier: string): Promise<string> {
    return (await buildPluginModuleArtifact(specifier)).revision
  }

  async function loadSelection(specifiers: readonly string[]) {
    const profile = resolveRuntimeProfile()
    const hooks: HookEntry[] = []
    const baseInput = {
      credentials,
      sessions,
      project: Instance.project,
      worktree: Instance.worktree,
      directory: Instance.directory,
      serverUrl: new URL(IN_PROCESS_BASE_URL),
    }

    function pluginInput(resources: PluginResources = emptyResources(), specifier = "anonymous"): PluginInput {
      return {
        ...baseInput,
        process: supervisedHostProcessFacade(`plugin:${specifier}`, false),
        resources,
      }
    }

    if (profile.features.authPlugins) {
      for (const plugin of INTERNAL_PLUGINS) {
        log.info("loading internal plugin", { name: plugin.name })
        const specifier = `internal:${plugin.name || "anonymous"}`
        try {
          hooks.push({
            owner: "internal",
            specifier,
            revision: canonicalDigestSource("internal-plugin-v1", {
              specifier,
              opencorvus_version: Installation.VERSION,
            }).sha256,
            hook: (await plugin(pluginInput(emptyResources(), specifier))) as RuntimeHooks,
          })
        } catch (cause) {
          throw pluginFailure("initialization", specifier, cause)
        }
      }
    }

    function manifestModuleSpecifier(manifest: z.infer<typeof PluginManifest>) {
      if (manifest.backendExport.startsWith("./")) {
        return `${manifest.packageSpecifier}/${manifest.backendExport.slice(2)}`
      }
      if (manifest.backendExport.startsWith("/")) {
        return `${manifest.packageSpecifier}${manifest.backendExport}`
      }
      return manifest.backendExport
    }

    async function loadPluginModule(
      plugin: string,
      diagnosticSpecifier = plugin,
      serviceID?: string,
      resources = emptyResources(),
      options: { artifact?: PluginModuleArtifact; revision?: string } = {},
    ) {
      try {
        const artifact = options.artifact ?? (await buildPluginModuleArtifact(plugin))
        const moduleRevision = options.revision ?? artifact.revision
        await TestHooks.afterModuleArtifactBuilt?.({
          specifier: diagnosticSpecifier,
          revision: artifact.revision,
        })
        const modulePath = await publishPluginModuleArtifact(artifact)
        const mod = await import(pathToFileURL(modulePath).href)
        const seen = new Set<PluginInstance>()
        const loaded: HookEntry[] = []
        for (const [_name, fn] of Object.entries<PluginInstance>(mod)) {
          if (seen.has(fn)) continue
          seen.add(fn)
          loaded.push({
            owner: "project",
            specifier: diagnosticSpecifier,
            serviceID,
            revision: moduleRevision,
            hook: await fn(pluginInput(resources, diagnosticSpecifier)),
          })
        }
        if (loaded.length === 0) throw new Error("Plugin module does not export a plugin factory")
        hooks.push(...loaded)
      } catch (cause) {
        throw pluginFailure("module load", diagnosticSpecifier, cause)
      }
    }

    async function loadPluginSpecifier(plugin: string) {
      if (plugin.endsWith(".json") || plugin.endsWith(".jsonc")) {
        try {
          const manifestPath = pluginManifestPath(plugin)
          const raw = await readFile(manifestPath, "utf8")
          const errors: ParseError[] = []
          const parsed = plugin.endsWith(".jsonc") ? parseJsonc(raw, errors, { allowTrailingComma: true }) : JSON.parse(raw)
          if (errors.length) throw new Error(`Invalid plugin manifest ${plugin} at offset ${errors[0]!.offset}`)
          const manifest = PluginManifest.parse(parsed)
          const backend = manifestModuleSpecifier(manifest)
          const backendArtifact = await buildPluginModuleArtifact(backend)
          const resourceSnapshot = await createPluginResources(manifestPath, manifest.resources)
          log.info("loading plugin manifest", {
            path: plugin,
            packageSpecifier: manifest.packageSpecifier,
            backendExport: manifest.backendExport,
            serviceID: manifest.serviceID,
          })
          await loadPluginModule(backend, plugin, manifest.serviceID, resourceSnapshot.resources, {
            artifact: backendArtifact,
            revision: canonicalDigestSource("plugin-manifest-module-v2", {
              manifest_bytes: raw,
              backend_revision: backendArtifact.revision,
              resource_revision: resourceSnapshot.revision,
            }).sha256,
          })
        } catch (cause) {
          throw pluginFailure("manifest load", plugin, cause)
        }
        return
      }

      await loadPluginModule(plugin)
    }

    const plugins = profile.features.jsPlugins ? specifiers : ([] as const)
    if (plugins.length) await Config.waitForDependencies()

    for (let plugin of plugins) {
      log.info("loading plugin", { path: plugin })
      if (!plugin.startsWith("file://")) {
        const lastAtIndex = plugin.lastIndexOf("@")
        const pkg = lastAtIndex > 0 ? plugin.substring(0, lastAtIndex) : plugin
        const version = lastAtIndex > 0 ? plugin.substring(lastAtIndex + 1) : "latest"
        plugin = await BunProc.install(pkg, version)
      }
      // Prevent duplicate initialization when plugins export the same function
      // as both a named export and default export (e.g., `export const X` and `export default X`).
      // Object.entries(mod) would return both entries pointing to the same function reference.
      await loadPluginSpecifier(plugin)
    }

    return { hooks, profile, pluginInput }
  }

  // Only the live Instance owns services and the directory's lifecycle dispatcher.
  async function loadState(specifiers: readonly string[]) {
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
            await Promise.allSettled([closeShells(), closeBackground()])
          })
        },
      })
      const [{ VisionToolkitExtension }, { RsiGenomeMicroToolExtension }] = await Promise.all([
        import("@/vision-toolkit/extension"),
        import("@/rsi/micro-tool-provider"),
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
                const { SessionHarnessDriver } = await import("@/session/harness-driver")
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
              status: async () => (await import("@/mcp")).MCP.status(),
              observedCatalogSnapshot: async () => (await import("@/mcp")).MCP.observedCatalogSnapshot(),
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
      services: undefined as Promise<Map<string, PluginServiceInfo>> | undefined,
    }
  }

  const activeProfilesByDirectory = new Map<string, RuntimeProfile>()

  const state = createInstanceState(
    async () => {
      const directory = Instance.directory
      const loaded = await loadState((await Config.get()).plugin ?? [])
      activeProfilesByDirectory.set(directory, loaded.host.profile)
      return { ...loaded, directory }
    },
    async (loaded) => {
      loaded.unregisterLifecycle()
      activeProfilesByDirectory.delete(loaded.directory)
      await loaded.host.dispose()
    },
    "plugin",
  )

  function registrationList(result: PluginServiceRegistration | PluginServiceRegistration[] | void) {
    if (!result) return []
    return (Array.isArray(result) ? result : [result]).map((registration) =>
      PluginServiceRegistrationSchema.parse(registration),
    )
  }

  function manifestServiceOwner(entry: { specifier: string; serviceID?: string }) {
    return entry.serviceID ? `${entry.specifier}\u0000${entry.serviceID}` : undefined
  }

  export async function services() {
    const current = await state()
    current.services ??= (async () => {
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
    })()
    return current.services
  }

  export async function trigger<
    Name extends Exclude<keyof Required<Hooks>, "auth" | "event" | "service" | "provider">,
    Input = Parameters<Required<Hooks>[Name]>[0],
    Output = Parameters<Required<Hooks>[Name]>[1],
  >(name: Name, input: Input, output: Output): Promise<Output> {
    if (!name) return output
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
  export async function dispatchLifecycleHook<
    Output extends Record<string, unknown> = Record<string, unknown>,
  >(input: {
    name: string
    projectDir?: string
    input: Record<string, unknown>
    output: Output
  }): Promise<Output> {
    await dispatchRegisteredLifecycleHook(input)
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
    return applyPhysicalProviderHooks(name, input, output, (await state()).hooks)
  }

  export async function applyPhysicalProviderHooks<
    Name extends keyof Required<PhysicalProviderHooks>,
    Input = Parameters<Required<PhysicalProviderHooks>[Name]>[0],
    Output = Parameters<Required<PhysicalProviderHooks>[Name]>[1],
  >(name: Name, input: Input, output: Output, entries: HookEntry[]): Promise<Output> {
    for (const entry of entries) {
      if (entry.owner !== "internal") continue
      const fn = entry.hook[name]
      if (!fn) continue
      try {
        await (fn as (input: Input, output: Output) => unknown)(input, output)
      } catch (cause) {
        throw pluginFailure(`physical Provider hook ${String(name)}`, entry.specifier, cause)
      }
    }
    return output
  }

  function sameSpecifiers(left: readonly string[], right: readonly string[]) {
    return left.length === right.length && left.every((specifier, index) => specifier === right[index])
  }

  /** Explicit selection belongs to the supplied candidate, including an empty selection. */
  export async function list(specifiers?: readonly string[]) {
    const selected = specifiers === undefined ? undefined : [...specifiers]
    if (selected && !sameSpecifiers(selected, (await Config.get()).plugin ?? [])) {
      return (await loadSelection(selected)).hooks.map((entry) => entry.hook)
    }
    const current = await state()
    const loaded = selected && !sameSpecifiers(selected, current.specifiers) ? await loadSelection(selected) : current
    return loaded.hooks.map((entry) => entry.hook)
  }

  /** Exact identity of the loaded hook surface for occurrence materialization. */
  export async function revision(): Promise<string> {
    const current = await state()
    return canonicalDigestSource("plugin-materialization-revision-v1", {
      opencorvus_version: Installation.VERSION,
      configured_specifiers: [...current.specifiers].sort(compareCanonicalStrings),
      loaded_hooks: current.hooks
        .map((entry) => ({
          owner: entry.owner,
          specifier: entry.specifier,
          service_id: entry.serviceID ?? null,
          hook_names: Reflect.ownKeys(entry.hook)
            .filter((key): key is string => typeof key === "string")
            .sort(compareCanonicalStrings),
          revision: entry.revision,
        }))
        .sort((left, right) =>
          compareCanonicalStrings(
            `${left.owner}\u0000${left.specifier}\u0000${left.service_id ?? ""}`,
            `${right.owner}\u0000${right.specifier}\u0000${right.service_id ?? ""}`,
          ),
        ),
    }).sha256
  }

  export namespace TestHooks {
    export let afterModuleArtifactBuilt:
      | ((input: { specifier: string; revision: string }) => void | Promise<void>)
      | undefined

    export function moduleRevision(specifier: string): Promise<string> {
      return pluginModuleRevision(specifier)
    }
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

  const initialization = createInstanceState(
    async () => {
      const current = await state()
      const hooks = current.hooks
      const config = await Config.get()
      for (const entry of hooks) {
        if (!entry.hook.config) continue
        try {
          await entry.hook.config(config)
        } catch (cause) {
          throw pluginFailure("config hook", entry.specifier, cause)
        }
      }
      await services()
      if (!current.host.hasExtension("builtin:plugin-bus-bridge")) {
        await current.host.register({
          id: "builtin:plugin-bus-bridge",
          kind: "subsystem",
          register(ctx) {
            const lifetime = new AbortController()
            const unsub = Bus.subscribeAll(async (input: Bus.Envelope) => {
              const failures: unknown[] = []
              for (const entry of hooks) {
                const hook = entry.hook.event
                if (!hook) continue
                input.signal?.throwIfAborted()
                lifetime.signal.throwIfAborted()
                try {
                  await Bus.deliverPluginEvent(input, async event => hook({ event: event as Parameters<typeof hook>[0]["event"] }), lifetime.signal)
                } catch (cause) {
                  failures.push(pluginFailure("event hook", entry.specifier, cause))
                }
              }
              if (failures.length === 1) throw failures[0]
              if (failures.length) throw new AggregateError(failures, "Plugin event delivery failed")
            })
            ctx.onDispose(() => lifetime.abort())
            ctx.onDispose(unsub)
          },
        })
      }
    },
    undefined,
    "plugin-initialization",
  )

  export async function init() {
    await initialization()
  }
}

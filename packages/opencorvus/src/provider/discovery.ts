import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Auth, OAUTH_DUMMY_KEY } from "../auth"
import { Config } from "../config/config"
import { updateGlobalConfigPatchAtomic } from "../config/update-global"
import { Env } from "../env"
import { Global } from "../global"
import { extractAccountId, isCodexOAuthModelAllowed, parseJwtClaims } from "../plugin/openai/codex"
import { Instance } from "../project/instance"
import { canonicalDigestSource, sha256Text } from "../util/canonical-digest"
import { Filesystem } from "../util/filesystem"
import { Log } from "../util/log"
import { withSharedJsonFactLock } from "../util/process-lock"
import { ProviderAuth } from "./auth"
import { ModelsDev } from "./models"
import { Provider } from "./provider"

const log = Log.create({ service: "provider.discovery" })

const MAX_STATIC_ENV_FILE_BYTES = 256 * 1024
const MAX_CODEX_MODELS_CACHE_BYTES = 4 * 1024 * 1024
const SUPPORTED_MODEL_MODALITIES = new Set<"text" | "audio" | "image" | "video" | "pdf">([
  "text",
  "audio",
  "image",
  "video",
  "pdf",
])
const REGISTRY_QUERY_TIMEOUT_MS = 1_500
const LOCAL_RUNTIME_HTTP_TIMEOUT_MS = 1_200
const MAX_OLLAMA_INSPECT_MODELS = 24
const OLLAMA_SHOW_CONCURRENCY = 6
const MAX_PERSISTED_DISMISSED_FINGERPRINTS = 512

const MULTI_PARAM_CUSTOM_LOADER_PROVIDERS = new Set([
  "amazon-bedrock",
  "azure",
  "azure-cognitive-services",
  "cloudflare-ai-gateway",
  "cloudflare-workers-ai",
  "google-vertex",
  "google-vertex-anthropic",
  "sap-ai-core",
  "snowflake-cortex",
])

const PROVIDER_DISPLAY_PRIORITY = [
  "openai",
  "anthropic",
  "google",
  "ollama",
  "lmstudio",
  "github-copilot",
  "alibaba-cn",
  "deepseek",
  "openrouter",
  "xai",
  "amazon-bedrock",
  "google-vertex",
  "azure",
  "gitlab",
]

const PLACEHOLDER_SECRET_PATTERNS = [
  /^(?:your[_-]?|my[_-]?|enter[_-]?|insert[_-]?|replace[_-]?|paste[_-]?|put[_-]?)/i,
  /^(?:todo|changeme|change[_-]?me|placeholder|example|dummy|sample|none|null|undefined|false|true|test[_-]?key)$/i,
  /^(?:<[^>]+>|\[[^\]]+\]|\{[^}]+\})$/,
  /^(?:x{3,}|sk-x{3,}|sk-ant-x{3,}|sk-\.{3,}|ai-x{3,})$/i,
  /(?:your[_-]?api[_-]?key|api[_-]?key[_-]?here|replace[_-]?me|insert[_-]?key|<api[_-]?key>|\*{3,})/i,
]

const EMBEDDING_MODEL_NAME_PATTERN =
  /(?:^|[-_/:])(?:embed|embedding|embeddings|bge|nomic-embed|mxbai-embed|all-minilm|snowflake-arctic-embed|paraphrase|text-embedding|e5)(?:$|[-_/:0-9])/i

export namespace ProviderDiscovery {
  export const Scope = z.enum(["project", "global"]).meta({ ref: "ProviderDiscoveryScope" })
  export type Scope = z.infer<typeof Scope>

  export const Status = z
    .enum(["ready", "activatable", "auth_required", "installed_inactive"])
    .meta({ ref: "ProviderDiscoveryStatus" })
  export type Status = z.infer<typeof Status>

  export const SourceKind = z
    .enum([
      "process_env",
      "saved_auth",
      "provider_config",
      "provider_loader",
      "embedded",
      "shell_env",
      "windows_registry_env",
      "external_cli",
      "local_runtime",
    ])
    .meta({ ref: "ProviderDiscoverySourceKind" })
  export type SourceKind = z.infer<typeof SourceKind>

  export const UseModelAction = z
    .object({
      kind: z.literal("use_model"),
      defaultModelID: z.string(),
      defaultModelName: z.string(),
      modelCount: z.number().int().nonnegative(),
      sampleModels: z.array(z.string()),
    })
    .strict()

  export const ActivateAction = z
    .object({
      kind: z.literal("activate"),
      targetID: z.string(),
      credentialKind: z.enum(["api_key", "oauth", "external", "local"]),
      modelCount: z.number().int().nonnegative().optional(),
      sampleModels: z.array(z.string()).optional(),
      hasCustomBaseURL: z.boolean().optional(),
    })
    .strict()

  export const ProviderAuthAction = z
    .object({
      kind: z.literal("provider_auth"),
      methodIndex: z.number().int().nonnegative().optional(),
      methodType: z.enum(["oauth", "api", "external"]),
      methodLabel: z.string(),
    })
    .strict()

  export const NoneAction = z
    .object({
      kind: z.literal("none"),
    })
    .strict()

  export const Action = z
    .discriminatedUnion("kind", [UseModelAction, ActivateAction, ProviderAuthAction, NoneAction])
    .meta({ ref: "ProviderDiscoveryAction" })
  export type Action = z.infer<typeof Action>

  export const Item = z
    .object({
      id: z.string(),
      fingerprint: z.string(),
      providerID: z.string(),
      providerName: z.string(),
      status: Status,
      sourceKind: SourceKind,
      sourceName: z.string(),
      envVarName: z.string().optional(),
      detail: z.string().optional(),
      dismissed: z.boolean(),
      action: Action,
    })
    .strict()
    .meta({ ref: "ProviderDiscoveryItem" })
  export type Item = z.infer<typeof Item>

  export const Report = z
    .object({
      scannedAt: z.number(),
      scope: Scope,
      items: Item.array(),
      issues: Provider.LoadIssue.array(),
    })
    .strict()
    .meta({ ref: "ProviderDiscoveryReport" })
  export type Report = z.infer<typeof Report>

  export const ActivationResult = z
    .object({
      ok: z.boolean(),
      providerID: z.string(),
      providerName: z.string(),
      connected: z.boolean(),
      modelCount: z.number().int().nonnegative(),
      defaultModelID: z.string().optional(),
      defaultModelName: z.string().optional(),
      sampleModels: z.array(z.string()),
      issues: Provider.LoadIssue.array(),
    })
    .strict()
    .meta({ ref: "ProviderDiscoveryActivationResult" })
  export type ActivationResult = z.infer<typeof ActivationResult>

  export const DismissResult = z
    .object({
      ok: z.literal(true),
      dismissedCount: z.number().int().nonnegative(),
    })
    .strict()
    .meta({ ref: "ProviderDiscoveryDismissResult" })
  export type DismissResult = z.infer<typeof DismissResult>

  export const TargetNotFoundError = NamedError.create(
    "ProviderDiscoveryTargetNotFoundError",
    z
      .object({
        targetID: z.string(),
        message: z.string(),
      })
      .strict(),
  )

  export type ProbeContext = {
    home?: string
    platform?: NodeJS.Platform
    processEnv?: Record<string, string | undefined>
    projectDirectory?: string
    which?: (command: string) => string | undefined
    fetch?: typeof fetch
    readRegistryEnv?: () => Promise<Record<string, string>>
    ollamaOrigin?: string
    lmstudioOrigin?: string
  }

  const StateFileSchema = z
    .object({
      version: z.literal(1),
      dismissed: z.record(z.string(), z.number()),
    })
    .strict()
  type StateFile = z.infer<typeof StateFileSchema>

  const stateLocks = new Map<string, Promise<unknown>>()
  const inflightScans = new Map<string, Promise<Report>>()

  function stateFilePath(): string {
    return path.join(Global.Path.data, "provider-discovery-state.json")
  }

  async function readStateFile(): Promise<StateFile> {
    try {
      const raw = await Filesystem.readJson<unknown>(stateFilePath())
      const parsed = StateFileSchema.safeParse(raw)
      if (parsed.success) return parsed.data
    } catch {
      // Missing or unreadable discovery UI preference file defaults cleanly to empty dismissed set.
    }
    return { version: 1, dismissed: {} }
  }

  async function mutateDismissedState(
    mutate: (current: Record<string, number>) => Record<string, number>,
  ): Promise<Record<string, number>> {
    const filepath = stateFilePath()
    return withSharedJsonFactLock({
      locks: stateLocks,
      filepath,
      empty: JSON.stringify({ version: 1, dismissed: {} }),
      mode: 0o600,
      run: async () => {
        const current = await readStateFile()
        const updated = mutate({ ...current.dismissed })
        const entries = Object.entries(updated)
          .filter(([key, ts]) => key.trim().length > 0 && Number.isFinite(ts))
          .sort((a, b) => b[1] - a[1])
          .slice(0, MAX_PERSISTED_DISMISSED_FINGERPRINTS)
        const pruned = Object.fromEntries(entries)
        await Filesystem.writeAtomic(
          filepath,
          JSON.stringify({ version: 1, dismissed: pruned } satisfies StateFile, null, 2),
          0o600,
        )
        return pruned
      },
    })
  }

  export function isPlausibleSecretValue(raw: unknown): raw is string {
    if (typeof raw !== "string") return false
    const trimmed = raw.trim()
    if (trimmed.length < 8) return false
    if (trimmed === OAUTH_DUMMY_KEY) return false
    if (/[\r\n\0]/.test(trimmed)) return false
    // Reject unexpanded POSIX ($VAR, ${VAR}, $(cmd), `cmd`) or Windows (%VAR%) substitutions.
    if (/\$[{(A-Za-z_]/.test(trimmed) || trimmed.includes("`")) return false
    if (/%[A-Za-z_][A-Za-z0-9_]*%/.test(trimmed)) return false
    for (const pattern of PLACEHOLDER_SECRET_PATTERNS) {
      if (pattern.test(trimmed)) return false
    }
    return true
  }

  function unescapeDoubleQuotedValue(inner: string): string {
    return inner.replace(/\\(["\\nrt])/g, (_match, ch: string) => {
      switch (ch) {
        case "n":
          return "\n"
        case "r":
          return "\r"
        case "t":
          return "\t"
        default:
          return ch
      }
    })
  }

  function parseQuotedOrBareStaticValue(
    rawValue: string,
    syntax: "posix" | "fish" | "powershell",
  ): string | undefined {
    const trimmed = rawValue.trim()
    if (!trimmed) return undefined

    if (trimmed.startsWith("'")) {
      if (syntax === "powershell") {
        const match = /^'((?:[^']|'')*)'(?:\s*#.*)?$/.exec(trimmed)
        if (!match) return undefined
        return match[1]!.replace(/''/g, "'").trim()
      }
      const match = /^'([^']*)'(?:\s*#.*)?$/.exec(trimmed)
      if (!match) return undefined
      return match[1]!.trim()
    }

    if (trimmed.startsWith('"')) {
      const match = /^"((?:[^"\\]|\\.)*)"(?:\s*#.*)?$/.exec(trimmed)
      if (!match) return undefined
      const inner = match[1]!
      // Dynamic variable/command expansions inside double quotes cannot be resolved statically without executing a shell.
      if (/\$[{(A-Za-z_]/.test(inner)) return undefined
      if (syntax !== "powershell" && inner.includes("`")) return undefined
      if (syntax === "powershell" && /\$\(/.test(inner)) return undefined
      return unescapeDoubleQuotedValue(inner).trim()
    }

    const withoutInlineComment = trimmed.replace(/\s+#.*$/, "").trim()
    if (!withoutInlineComment) return undefined
    if (syntax === "powershell") {
      const noSemi = withoutInlineComment.replace(/;\s*$/, "").trim()
      if (!noSemi || /\s/.test(noSemi) || noSemi.includes("$")) return undefined
      return noSemi
    }
    if (/\s/.test(withoutInlineComment) || /[$`()]/.test(withoutInlineComment)) return undefined
    return withoutInlineComment
  }

  /**
   * Statically parse environment variable assignments from POSIX shell profiles,
   * dotenv files, systemd environment.d files, Fish config.fish, or PowerShell profiles
   * without spawning any interactive shell process.
   */
  export function parseStaticEnvAssignments(
    content: string,
    syntax: "posix" | "fish" | "powershell" = "posix",
  ): Record<string, string> {
    const result: Record<string, string> = {}
    const lines = content.split(/\r?\n/)

    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line || line.startsWith("#")) continue

      if (syntax === "fish") {
        const fishMatch =
          /^set\s+(?:(?:-[gxUun]+|--export|--global|--universal)\s+)+([A-Za-z_][A-Za-z0-9_]*)\s+(.+)$/.exec(line)
        if (!fishMatch) continue
        const [, key, rawVal] = fishMatch
        const parsed = parseQuotedOrBareStaticValue(rawVal!, "fish")
        if (key && parsed !== undefined) result[key] = parsed
        continue
      }

      if (syntax === "powershell") {
        const psMatch = /^\$env:([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/i.exec(line)
        if (!psMatch) continue
        const [, key, rawVal] = psMatch
        const parsed = parseQuotedOrBareStaticValue(rawVal!, "powershell")
        if (key && parsed !== undefined) result[key] = parsed
        continue
      }

      const posixMatch = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
      if (!posixMatch) continue
      const [, key, rawVal] = posixMatch
      const parsed = parseQuotedOrBareStaticValue(rawVal!, "posix")
      if (key && parsed !== undefined) result[key] = parsed
    }

    return result
  }

  export function parseWindowsRegQueryEnv(stdout: string): Record<string, string> {
    const result: Record<string, string> = {}
    for (const rawLine of stdout.split(/\r?\n/)) {
      const match = /^\s+([^\s]+)\s+REG_(?:EXPAND_)?SZ\s+(.+)$/.exec(rawLine)
      if (!match) continue
      const key = match[1]?.trim()
      const value = match[2]?.trim()
      if (!key || !value) continue
      if (/%[A-Za-z_][A-Za-z0-9_]*%/.test(value)) continue
      result[key] = value
    }
    return result
  }

  export async function readWindowsUserEnvironment(): Promise<Record<string, string>> {
    if (process.platform !== "win32") return {}
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const proc = Bun.spawn(["reg.exe", "query", "HKCU\\Environment"], {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
        windowsHide: true,
      })
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          try {
            proc.kill()
          } catch {
            // ignore kill error
          }
          resolve(null)
        }, REGISTRY_QUERY_TIMEOUT_MS)
        timer.unref?.()
      })
      const exitCode = await Promise.race([proc.exited, timeout])
      if (exitCode !== 0) return {}
      const stdout = await new Response(proc.stdout).text()
      return parseWindowsRegQueryEnv(stdout)
    } catch {
      return {}
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async function readTextBounded(filepath: string, maxBytes = MAX_STATIC_ENV_FILE_BYTES): Promise<string | undefined> {
    let handle: fs.FileHandle | undefined
    try {
      const stat = await fs.stat(filepath)
      if (!stat.isFile() || stat.size <= 0) return undefined
      const length = Math.min(stat.size, maxBytes)
      handle = await fs.open(filepath, "r")
      const buffer = Buffer.allocUnsafe(length)
      const { bytesRead } = await handle.read(buffer, 0, length, 0)
      return buffer.subarray(0, bytesRead).toString("utf8")
    } catch {
      return undefined
    } finally {
      await handle?.close().catch(() => undefined)
    }
  }

  async function readJsonBounded<T = unknown>(
    filepath: string,
    maxBytes = MAX_STATIC_ENV_FILE_BYTES,
  ): Promise<T | undefined> {
    const text = await readTextBounded(filepath, maxBytes)
    if (!text) return undefined
    try {
      return JSON.parse(text) as T
    } catch {
      return undefined
    }
  }

  type CodexModelsCacheEntry = {
    slug?: unknown
    display_name?: unknown
    visibility?: unknown
    context_window?: unknown
    max_output_tokens?: unknown
    input_modalities?: unknown
    supported_reasoning_levels?: unknown
  }

  async function loadCodexCachedModels(codexHome: string): Promise<Record<string, ModelsDev.Model>> {
    const cache = await readJsonBounded<{
      fetched_at?: unknown
      models?: unknown
    }>(path.join(codexHome, "models_cache.json"), MAX_CODEX_MODELS_CACHE_BYTES)
    if (!Array.isArray(cache?.models)) return {}
    const fetchedDate =
      typeof cache.fetched_at === "string" && /^\d{4}-\d{2}-\d{2}/.test(cache.fetched_at)
        ? cache.fetched_at.slice(0, 10)
        : "2026-01-01"
    const models: Record<string, ModelsDev.Model> = {}
    for (const raw of cache.models as CodexModelsCacheEntry[]) {
      const slug = typeof raw?.slug === "string" ? raw.slug.trim() : ""
      if (!slug || !isCodexOAuthModelAllowed(slug)) continue
      if (typeof raw?.visibility === "string" && raw.visibility.trim().toLowerCase() === "hide") continue
      const displayName =
        typeof raw?.display_name === "string" && raw.display_name.trim() ? raw.display_name.trim() : slug
      const inputWindow =
        typeof raw?.context_window === "number" && Number.isFinite(raw.context_window) && raw.context_window > 0
          ? Math.floor(raw.context_window)
          : 272_000
      const outputTokens =
        typeof raw?.max_output_tokens === "number" &&
        Number.isFinite(raw.max_output_tokens) &&
        raw.max_output_tokens > 0
          ? Math.floor(raw.max_output_tokens)
          : 128_000
      const rawModalities = Array.isArray(raw?.input_modalities)
        ? raw.input_modalities.filter(
            (m): m is "text" | "audio" | "image" | "video" | "pdf" =>
              typeof m === "string" && SUPPORTED_MODEL_MODALITIES.has(m as "text" | "audio" | "image" | "video" | "pdf"),
          )
        : []
      const inputModalities = rawModalities.length > 0 ? Array.from(new Set(rawModalities)) : (["text"] as const)
      const hasAttachment = inputModalities.some((m) => m !== "text")
      const hasReasoning =
        Array.isArray(raw?.supported_reasoning_levels) && raw.supported_reasoning_levels.length > 0
      const familyMatch = /^(gpt-\d+(?:\.\d+)?)/i.exec(slug)
      models[slug] = ModelsDev.Model.parse({
        id: slug,
        name: displayName,
        family: familyMatch ? familyMatch[1]!.toLowerCase() : "gpt",
        release_date: fetchedDate,
        attachment: hasAttachment,
        reasoning: hasReasoning,
        temperature: false,
        tool_call: true,
        cost: {
          input: 0,
          output: 0,
          cache_read: 0,
          cache_write: 0,
        },
        limit: {
          context: inputWindow + outputTokens,
          input: inputWindow,
          output: outputTokens,
        },
        modalities: {
          input: [...inputModalities],
          output: ["text"],
        },
        options: {},
      })
    }
    return models
  }

  async function pathExists(filepath: string): Promise<boolean> {
    try {
      await fs.access(filepath)
      return true
    } catch {
      return false
    }
  }

  export function normalizeClaudeCodeAnthropicBaseURL(rawUrl: unknown): string | undefined {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) return undefined
    try {
      const parsed = new URL(rawUrl.trim())
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined
      const cleanPath = parsed.pathname.replace(/\/+$/, "")
      if (parsed.hostname.toLowerCase() === "api.anthropic.com" && (cleanPath === "" || cleanPath === "/v1")) {
        return undefined
      }
      const normalizedPath = cleanPath.endsWith("/v1") ? cleanPath : `${cleanPath}/v1`
      return `${parsed.origin}${normalizedPath}`
    } catch {
      return undefined
    }
  }

  export function resolveLoopbackRuntimeOrigin(rawHost: string | undefined, defaultPort: number): string {
    const fallback = `http://127.0.0.1:${defaultPort}`
    if (!rawHost || !rawHost.trim()) return fallback
    const candidate = /^https?:\/\//i.test(rawHost.trim()) ? rawHost.trim() : `http://${rawHost.trim()}`
    try {
      const url = new URL(candidate)
      if (url.protocol !== "http:" && url.protocol !== "https:") return fallback
      const host = url.hostname.toLowerCase()
      const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]"
      if (!isLoopback) return fallback
      const normalizedHost = host === "localhost" ? "127.0.0.1" : url.hostname
      const port = url.port || String(defaultPort)
      return `${url.protocol}//${normalizedHost}:${port}`
    } catch {
      return fallback
    }
  }

  type ActivationCommit = {
    targetID: string
    credentialKind: "api_key" | "oauth" | "external" | "local"
    hasCustomBaseURL?: boolean
    modelCount?: number
    sampleModels?: string[]
    auth?: Auth.Info
    globalProviderPatch?: Config.Provider
    catalogSeedModels?: Record<string, ModelsDev.Model>
  }

  type Candidate = {
    providerID: string
    providerName: string
    status: Status
    sourceKind: SourceKind
    sourceName: string
    sourceRank: number
    envVarName?: string
    detail?: string
    materialDigest: string
    action: Action
    activation?: ActivationCommit
  }

  function statusRank(status: Status): number {
    switch (status) {
      case "ready":
        return 4
      case "activatable":
        return 3
      case "auth_required":
        return 2
      case "installed_inactive":
        return 1
    }
  }

  function reportSortBucket(item: Pick<Item, "status" | "sourceKind">): number {
    if (item.status === "activatable") return 0
    if (item.status === "auth_required") return 1
    if (item.status === "ready") return item.sourceKind === "process_env" ? 2 : 3
    return 4
  }

  function providerDisplayRank(providerID: string): number {
    const idx = PROVIDER_DISPLAY_PRIORITY.indexOf(providerID)
    return idx === -1 ? PROVIDER_DISPLAY_PRIORITY.length : idx
  }

  function canActivateWithSingleApiKey(
    providerID: string,
    declaration: Provider.Info,
    envVarName: string,
    processEnv: Record<string, string | undefined>,
  ): boolean {
    if (MULTI_PARAM_CUSTOM_LOADER_PROVIDERS.has(providerID)) return false
    const keyLikeVar =
      declaration.env.length === 1 || /(?:_API_KEY|_KEY|_TOKEN|_SECRET|_PAT)$/i.test(envVarName)
    if (!keyLikeVar) return false
    const models = Object.values(declaration.models)
    for (const model of models) {
      const url = model.api?.url
      if (typeof url === "string") {
        for (const match of url.matchAll(/\$\{([^}]+)\}/g)) {
          const placeholderKey = match[1]
          if (placeholderKey && !processEnv[placeholderKey]?.trim()) {
            return false
          }
        }
      }
    }
    return true
  }

  function pickAuthMethod(
    methods: ProviderAuth.Method[] | undefined,
    preferType?: "oauth" | "api" | "external",
    preferIdHint?: string,
  ): { methodIndex?: number; methodType: "oauth" | "api" | "external"; methodLabel: string } {
    if (!methods || methods.length === 0) {
      return {
        methodType: "api",
        methodLabel: "API key",
      }
    }
    if (preferIdHint) {
      const hintLower = preferIdHint.toLowerCase()
      const idx = methods.findIndex((m) => m.label.toLowerCase().includes(hintLower))
      if (idx !== -1) {
        return {
          methodIndex: idx,
          methodType: methods[idx]!.type,
          methodLabel: methods[idx]!.label,
        }
      }
    }
    if (preferType) {
      const preferredIdx = methods.findIndex((m) => m.type === preferType && m.preferred)
      const typeIdx = preferredIdx !== -1 ? preferredIdx : methods.findIndex((m) => m.type === preferType)
      if (typeIdx !== -1) {
        return {
          methodIndex: typeIdx,
          methodType: methods[typeIdx]!.type,
          methodLabel: methods[typeIdx]!.label,
        }
      }
    }
    const defaultIdx = Math.max(
      0,
      methods.findIndex((m) => m.preferred),
    )
    const chosen = methods[defaultIdx] ?? methods[0]!
    return {
      methodIndex: defaultIdx,
      methodType: chosen.type,
      methodLabel: chosen.label,
    }
  }

  async function discoverAwsProfilesAtHome(
    home: string,
    env: Record<string, string | undefined>,
  ): Promise<string[]> {
    const files = [
      env.AWS_CONFIG_FILE ?? path.join(home, ".aws", "config"),
      env.AWS_SHARED_CREDENTIALS_FILE ?? path.join(home, ".aws", "credentials"),
    ]
    const found = new Set<string>()
    for (let index = 0; index < files.length; index++) {
      const content = await readTextBounded(files[index]!)
      if (!content) continue
      for (const match of content.matchAll(/^\s*\[([^\]\r\n]+)\]/gm)) {
        const section = match[1]!.trim()
        if (!section) continue
        if (index === 1 || section === "default") {
          found.add(section)
        } else if (section.startsWith("profile ")) {
          const name = section.slice(8).trim()
          if (name) found.add(name)
        }
      }
    }
    return Array.from(found).sort((a, b) => a.localeCompare(b))
  }

  async function discoverGcloudAtHome(
    home: string,
    platform: NodeJS.Platform,
    env: Record<string, string | undefined>,
  ): Promise<{ hasAdcFile: boolean; hasConfigDir: boolean; projects: string[]; locations: string[] }> {
    const gcloudDir = (() => {
      if (env.CLOUDSDK_CONFIG) {
        if (env.CLOUDSDK_CONFIG === "~") return home
        if (env.CLOUDSDK_CONFIG.startsWith("~/")) return path.join(home, env.CLOUDSDK_CONFIG.slice(2))
        return env.CLOUDSDK_CONFIG
      }
      if (platform === "win32" && env.APPDATA) {
        return path.join(env.APPDATA, "gcloud")
      }
      return path.join(home, ".config", "gcloud")
    })()

    const hasConfigDir = await pathExists(gcloudDir)
    const adcPath = path.join(gcloudDir, "application_default_credentials.json")
    const adcJson = await readJsonBounded<{
      client_id?: unknown
      refresh_token?: unknown
      type?: unknown
      quota_project_id?: unknown
    }>(adcPath)
    const hasAdcFile = Boolean(
      adcJson &&
        typeof adcJson === "object" &&
        (typeof adcJson.refresh_token === "string" || typeof adcJson.type === "string"),
    )

    const activeName = ((await readTextBounded(path.join(gcloudDir, "active_config"))) ?? "").trim() || "default"
    const activeFile = `config_${activeName}`
    let configFiles: string[] = []
    try {
      configFiles = (await fs.readdir(path.join(gcloudDir, "configurations")))
        .filter((name) => name.startsWith("config_"))
        .sort((a, b) => Number(b === activeFile) - Number(a === activeFile) || a.localeCompare(b))
    } catch {
      configFiles = []
    }

    const contents = await Promise.all(
      configFiles.map(async (name) => (await readTextBounded(path.join(gcloudDir, "configurations", name))) ?? ""),
    )
    const adcProject =
      typeof adcJson?.quota_project_id === "string" && adcJson.quota_project_id.trim()
        ? adcJson.quota_project_id.trim()
        : undefined
    const envProject =
      env.GOOGLE_VERTEX_PROJECT ?? env.GOOGLE_CLOUD_PROJECT ?? env.GCP_PROJECT ?? env.GCLOUD_PROJECT
    const projects = Array.from(
      new Set(
        [
          envProject,
          ...contents.map((c) => c.match(/^project\s*=\s*(\S+)/m)?.[1]),
          adcProject,
        ].filter((v): v is string => typeof v === "string" && v.trim().length > 0),
      ),
    )

    const envLocation = env.GOOGLE_VERTEX_LOCATION ?? env.GOOGLE_CLOUD_LOCATION ?? env.VERTEX_LOCATION
    const locations = Array.from(
      new Set(
        [
          envLocation,
          ...contents.flatMap((c) => Array.from(c.matchAll(/^region\s*=\s*(\S+)/gm), (m) => m[1]!)),
          "global",
        ].filter((v): v is string => typeof v === "string" && v.trim().length > 0),
      ),
    )

    return { hasAdcFile, hasConfigDir, projects, locations }
  }

  type DiscoveredLocalRuntime = {
    providerID: "ollama" | "lmstudio"
    providerName: string
    sourceName: string
    running: boolean
    installed: boolean
    origin: string
    models: NonNullable<Config.Provider["models"]>
    modelIds: string[]
  }

  function isEmbeddingModelName(modelId: string): boolean {
    return EMBEDDING_MODEL_NAME_PATTERN.test(modelId)
  }

  function extractOllamaContextLength(modelInfo: Record<string, unknown> | undefined): number {
    if (!modelInfo || typeof modelInfo !== "object") return 32_768
    for (const [key, value] of Object.entries(modelInfo)) {
      if (key.endsWith(".context_length") && typeof value === "number" && Number.isFinite(value) && value > 0) {
        return value
      }
    }
    return 32_768
  }

  async function mapWithConcurrency<T, R>(
    items: readonly T[],
    concurrency: number,
    worker: (item: T) => Promise<R>,
  ): Promise<R[]> {
    const results = new Array<R>(items.length)
    let cursor = 0
    const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor++
        results[index] = await worker(items[index]!)
      }
    })
    await Promise.all(runners)
    return results
  }

  async function probeOllamaRuntime(input: {
    origin: string
    home: string
    which: (cmd: string) => string | undefined
    fetchFn: typeof fetch
  }): Promise<DiscoveredLocalRuntime> {
    const installed = Boolean(input.which("ollama")) || (await pathExists(path.join(input.home, ".ollama")))
    try {
      const tagsRes = await input.fetchFn(`${input.origin}/api/tags`, {
        signal: AbortSignal.timeout(LOCAL_RUNTIME_HTTP_TIMEOUT_MS),
      })
      if (!tagsRes.ok) {
        return {
          providerID: "ollama",
          providerName: "Ollama (Local)",
          sourceName: "Ollama",
          running: false,
          installed,
          origin: input.origin,
          models: {},
          modelIds: [],
        }
      }
      const tagsJson = (await tagsRes.json()) as {
        models?: Array<{
          name?: unknown
          model?: unknown
          details?: { family?: unknown }
        }>
      }
      const rawModels = (Array.isArray(tagsJson?.models) ? tagsJson.models : [])
        .map((entry) => {
          const id =
            typeof entry?.name === "string" && entry.name.trim()
              ? entry.name.trim()
              : typeof entry?.model === "string" && entry.model.trim()
                ? entry.model.trim()
                : undefined
          return id
            ? {
                id,
                family: typeof entry?.details?.family === "string" ? entry.details.family : undefined,
              }
            : undefined
        })
        .filter((v): v is { id: string; family: string | undefined } => Boolean(v))
        .slice(0, MAX_OLLAMA_INSPECT_MODELS)

      const inspected = await mapWithConcurrency(rawModels, OLLAMA_SHOW_CONCURRENCY, async (entry) => {
        try {
          const showRes = await input.fetchFn(`${input.origin}/api/show`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ model: entry.id }),
            signal: AbortSignal.timeout(LOCAL_RUNTIME_HTTP_TIMEOUT_MS),
          })
          if (!showRes.ok) return { entry, capabilities: undefined, contextLength: 32_768 }
          const showJson = (await showRes.json()) as {
            capabilities?: unknown
            model_info?: Record<string, unknown>
          }
          const capabilities = Array.isArray(showJson?.capabilities)
            ? showJson.capabilities.filter((c): c is string => typeof c === "string")
            : undefined
          return {
            entry,
            capabilities,
            contextLength: extractOllamaContextLength(showJson?.model_info),
          }
        } catch {
          return { entry, capabilities: undefined, contextLength: 32_768 }
        }
      })

      const models: NonNullable<Config.Provider["models"]> = {}
      for (const { entry, capabilities, contextLength } of inspected) {
        if (capabilities && capabilities.length > 0) {
          if (!capabilities.includes("completion")) continue
        } else if (isEmbeddingModelName(entry.id)) {
          continue
        }

        const hasTools = capabilities ? capabilities.includes("tools") : true
        const hasVision = capabilities
          ? capabilities.includes("vision")
          : /(?:^|[-_/:])(?:vl|vision|llava|pixtral|minicpm-v|gemma3)(?:$|[-_/:0-9])/i.test(entry.id)
        const hasThinking = capabilities
          ? capabilities.includes("thinking")
          : /(?:deepseek-r1|qwq|qwen3|gpt-oss|r1)/i.test(entry.id)

        models[entry.id] = {
          name: entry.id,
          ...(entry.family ? { family: entry.family } : {}),
          tool_call: hasTools,
          reasoning: hasThinking,
          temperature: true,
          attachment: hasVision,
          modalities: {
            input: hasVision ? ["text", "image"] : ["text"],
            output: ["text"],
          },
          limit: {
            context: contextLength,
            output: Math.min(Math.max(4_096, Math.floor(contextLength / 4)), 32_768),
          },
        }
      }

      return {
        providerID: "ollama",
        providerName: "Ollama (Local)",
        sourceName: "Ollama",
        running: true,
        installed: true,
        origin: input.origin,
        models,
        modelIds: Object.keys(models),
      }
    } catch {
      return {
        providerID: "ollama",
        providerName: "Ollama (Local)",
        sourceName: "Ollama",
        running: false,
        installed,
        origin: input.origin,
        models: {},
        modelIds: [],
      }
    }
  }

  async function probeLmStudioRuntime(input: {
    origin: string
    home: string
    which: (cmd: string) => string | undefined
    fetchFn: typeof fetch
  }): Promise<DiscoveredLocalRuntime> {
    const installed = Boolean(input.which("lms")) || (await pathExists(path.join(input.home, ".lmstudio")))
    const models: NonNullable<Config.Provider["models"]> = {}

    try {
      const v0Res = await input.fetchFn(`${input.origin}/api/v0/models`, {
        signal: AbortSignal.timeout(LOCAL_RUNTIME_HTTP_TIMEOUT_MS),
      })
      if (v0Res.ok) {
        const v0Json = (await v0Res.json()) as {
          data?: Array<{
            id?: unknown
            type?: unknown
            max_context_length?: unknown
            loaded_context_length?: unknown
          }>
        }
        for (const item of Array.isArray(v0Json?.data) ? v0Json.data : []) {
          const id = typeof item?.id === "string" ? item.id.trim() : ""
          if (!id) continue
          const modelType = typeof item?.type === "string" ? item.type.toLowerCase() : undefined
          if (modelType) {
            if (modelType !== "llm" && modelType !== "vlm") continue
          } else if (isEmbeddingModelName(id)) {
            continue
          }
          const hasVision = modelType === "vlm"
          const ctxLen =
            typeof item?.loaded_context_length === "number" && item.loaded_context_length > 0
              ? item.loaded_context_length
              : typeof item?.max_context_length === "number" && item.max_context_length > 0
                ? item.max_context_length
                : 32_768
          models[id] = {
            name: id,
            tool_call: true,
            reasoning: /(?:deepseek-r1|qwq|qwen3|gpt-oss|r1)/i.test(id),
            temperature: true,
            attachment: hasVision,
            modalities: {
              input: hasVision ? ["text", "image"] : ["text"],
              output: ["text"],
            },
            limit: {
              context: ctxLen,
              output: Math.min(Math.max(4_096, Math.floor(ctxLen / 4)), 32_768),
            },
          }
        }
        return {
          providerID: "lmstudio",
          providerName: "LM Studio (Local)",
          sourceName: "LM Studio",
          running: true,
          installed: true,
          origin: input.origin,
          models,
          modelIds: Object.keys(models),
        }
      }

      const v1Res = await input.fetchFn(`${input.origin}/v1/models`, {
        signal: AbortSignal.timeout(LOCAL_RUNTIME_HTTP_TIMEOUT_MS),
      })
      if (v1Res.ok) {
        const v1Json = (await v1Res.json()) as { data?: Array<{ id?: unknown }> }
        for (const item of Array.isArray(v1Json?.data) ? v1Json.data : []) {
          const id = typeof item?.id === "string" ? item.id.trim() : ""
          if (!id || isEmbeddingModelName(id)) continue
          models[id] = {
            name: id,
            tool_call: true,
            reasoning: /(?:deepseek-r1|qwq|qwen3|gpt-oss|r1)/i.test(id),
            temperature: true,
            attachment: false,
            modalities: {
              input: ["text"],
              output: ["text"],
            },
            limit: {
              context: 32_768,
              output: 8_192,
            },
          }
        }
        return {
          providerID: "lmstudio",
          providerName: "LM Studio (Local)",
          sourceName: "LM Studio",
          running: true,
          installed: true,
          origin: input.origin,
          models,
          modelIds: Object.keys(models),
        }
      }
    } catch {
      // LM Studio local server is not listening on loopback.
    }

    return {
      providerID: "lmstudio",
      providerName: "LM Studio (Local)",
      sourceName: "LM Studio",
      running: false,
      installed,
      origin: input.origin,
      models: {},
      modelIds: [],
    }
  }

  type ShellEnvSourceFile = {
    filepath: string
    label: string
    syntax: "posix" | "fish" | "powershell"
    rank: number
  }

  async function collectStaticEnvFiles(input: {
    home: string
    platform: NodeJS.Platform
    projectDirectory?: string
  }): Promise<ShellEnvSourceFile[]> {
    const files: ShellEnvSourceFile[] = []
    if (input.projectDirectory) {
      files.push(
        {
          filepath: path.join(input.projectDirectory, ".env.local"),
          label: ".env.local",
          syntax: "posix",
          rank: 95,
        },
        {
          filepath: path.join(input.projectDirectory, ".env"),
          label: ".env",
          syntax: "posix",
          rank: 94,
        },
      )
    }

    files.push(
      { filepath: path.join(input.home, ".env"), label: "~/.env", syntax: "posix", rank: 90 },
      { filepath: path.join(input.home, ".zshenv"), label: "~/.zshenv", syntax: "posix", rank: 88 },
      { filepath: path.join(input.home, ".zshrc"), label: "~/.zshrc", syntax: "posix", rank: 87 },
      { filepath: path.join(input.home, ".zprofile"), label: "~/.zprofile", syntax: "posix", rank: 86 },
      { filepath: path.join(input.home, ".bashrc"), label: "~/.bashrc", syntax: "posix", rank: 85 },
      { filepath: path.join(input.home, ".bash_profile"), label: "~/.bash_profile", syntax: "posix", rank: 84 },
      { filepath: path.join(input.home, ".profile"), label: "~/.profile", syntax: "posix", rank: 83 },
      {
        filepath: path.join(input.home, ".config", "fish", "config.fish"),
        label: "~/.config/fish/config.fish",
        syntax: "fish",
        rank: 82,
      },
    )

    try {
      const envDir = path.join(input.home, ".config", "environment.d")
      const confNames = (await fs.readdir(envDir)).filter((name) => name.endsWith(".conf")).sort()
      for (const name of confNames) {
        files.push({
          filepath: path.join(envDir, name),
          label: `~/.config/environment.d/${name}`,
          syntax: "posix",
          rank: 81,
        })
      }
    } catch {
      // Optional systemd user environment.d directory is absent.
    }

    const psCandidates =
      input.platform === "win32"
        ? [
            {
              filepath: path.join(input.home, "Documents", "PowerShell", "Microsoft.PowerShell_profile.ps1"),
              label: "PowerShell profile.ps1",
            },
            {
              filepath: path.join(input.home, "Documents", "WindowsPowerShell", "Microsoft.PowerShell_profile.ps1"),
              label: "WindowsPowerShell profile.ps1",
            },
          ]
        : [
            {
              filepath: path.join(input.home, ".config", "powershell", "Microsoft.PowerShell_profile.ps1"),
              label: "~/.config/powershell/Microsoft.PowerShell_profile.ps1",
            },
          ]
    for (const ps of psCandidates) {
      files.push({
        filepath: ps.filepath,
        label: ps.label,
        syntax: "powershell",
        rank: 80,
      })
    }

    return files
  }

  function safeProjectDirectory(): string | undefined {
    try {
      return Instance.directory
    } catch {
      return undefined
    }
  }

  function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
  }

  function isOpenCodeOAuthImportable(
    providerID: string,
    oauth: z.infer<typeof Auth.Oauth>,
    googleOAuthConfigured: boolean,
  ): boolean {
    if (!isPlausibleSecretValue(oauth.refresh) || !isPlausibleSecretValue(oauth.access)) return false
    if (providerID === "openai") {
      if (oauth.methodID === "chatgpt-token-sharing") {
        return typeof oauth.metadata?.clientID === "string" && oauth.metadata.clientID.trim().length > 0
      }
      return true
    }
    if (providerID === "google") {
      return googleOAuthConfigured && isRecord(oauth.metadata?.dpopKey)
    }
    // GitHub Copilot projections query live entitlements during Provider.buildState; prefer dedicated device login.
    if (providerID === "github-copilot") return false
    return true
  }

  async function collectDiscoverySnapshot(input: {
    scope: Scope
    probe?: ProbeContext
  }): Promise<{
    candidates: Candidate[]
    issues: Provider.LoadIssue[]
  }> {
    const scope = input.scope
    const home = input.probe?.home ?? Global.Path.home
    const platform = input.probe?.platform ?? process.platform
    const processEnv =
      input.probe?.processEnv ?? (scope === "global" ? { ...process.env } : Env.all())
    const projectDirectory =
      input.probe && "projectDirectory" in input.probe
        ? input.probe.projectDirectory
        : scope === "project"
          ? safeProjectDirectory()
          : undefined
    const which = input.probe?.which ?? ((cmd: string) => Bun.which(cmd) ?? undefined)
    const fetchFn = input.probe?.fetch ?? fetch
    const readRegistry =
      input.probe?.readRegistryEnv ??
      (platform === "win32" ? readWindowsUserEnvironment : async () => ({}))

    const configIssues: Provider.LoadIssue[] = []
    let configAvailable = true
    const config = await (scope === "global" ? Config.getGlobal() : Config.get()).catch((error) => {
      const authError = Auth.findReadError(error)
      if (authError) throw authError
      configAvailable = false
      configIssues.push({
        phase: "config.read",
        message: error instanceof Error ? error.message : String(error),
      })
      return {} as Config.Info
    })

    // Ensure malformed auth.json surfaces 503 AuthReadError consistently with other provider routes.
    await Auth.all()

    const disabled = new Set(config.disabled_providers ?? [])
    const enabled = config.enabled_providers ? new Set(config.enabled_providers) : undefined
    const isAllowed = (providerID: string) =>
      (enabled ? enabled.has(providerID) : true) && !disabled.has(providerID)

    const [loaded, authMethods] = await Promise.all([
      scope === "global"
        ? Provider.catalogGlobal(config, configAvailable)
        : Provider.catalog({ config, configAvailable }),
      ProviderAuth.methods(scope).catch(() => ({}) as Record<string, ProviderAuth.Method[]>),
    ])

    const database = loaded.database
    const connected = loaded.providers
    const issues = Provider.dedupeLoadIssues([...configIssues, ...loaded.issues])
    const candidates: Candidate[] = []

    const googleOAuthConfigured = Boolean(
      processEnv.OPENCORVUS_GOOGLE_OAUTH_CLIENT_ID?.trim() &&
        processEnv.OPENCORVUS_GOOGLE_OAUTH_CLIENT_SECRET?.trim(),
    )

    // 1. Already runnable (ready) providers in the active scope.
    for (const [providerID, provider] of Object.entries(connected)) {
      if (!isAllowed(providerID)) continue
      const sortedModels = Provider.sort(Object.values(provider.models))
      const firstModel = sortedModels[0]
      if (!firstModel) continue

      const credential = loaded.credentialSources[providerID]!
      const sourceKind = credential.kind
      const isFromProcessEnv = credential.kind === "process_env"
      const matchedEnvVar = isFromProcessEnv ? credential.envVar : undefined
      const sourceName = matchedEnvVar ?? provider.name
      const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)

      candidates.push({
        providerID,
        providerName: provider.name,
        status: "ready",
        sourceKind,
        sourceName,
        sourceRank: isFromProcessEnv ? 100 : 99,
        ...(isFromProcessEnv && matchedEnvVar ? { envVarName: matchedEnvVar } : {}),
        materialDigest: sha256Text(
          "opencorvus.discovery.ready.v1",
          JSON.stringify({
            providerID,
            sourceKind,
            envVar: matchedEnvVar ?? null,
            keyHash:
              isFromProcessEnv && matchedEnvVar && processEnv[matchedEnvVar]
                ? sha256Text("opencorvus.discovery.env-val.v1", processEnv[matchedEnvVar]!.trim())
                : null,
            firstModel: firstModel.id,
            count: sortedModels.length,
          }),
        ),
        action: {
          kind: "use_model",
          defaultModelID: firstModel.id,
          defaultModelName: firstModel.name || firstModel.id,
          modelCount: sortedModels.length,
          sampleModels,
        },
      })
    }

    // 2. Process environment variables for multi-env single-key providers (e.g. GEMINI_API_KEY for google)
    // that are present in processEnv but not auto-merged until explicitly saved by operator confirmation.
    for (const [providerID, declaration] of Object.entries(database)) {
      if (!isAllowed(providerID) || connected[providerID]) continue
      const matchedVar = declaration.env.find((envName) => isPlausibleSecretValue(processEnv[envName]))
      if (!matchedVar) continue
      const rawSecret = processEnv[matchedVar]!.trim()
      if (canActivateWithSingleApiKey(providerID, declaration, matchedVar, processEnv)) {
        const targetID = `env:process:${providerID}:${matchedVar}`
        const sortedModels = Provider.sort(Object.values(declaration.models))
        const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)
        candidates.push({
          providerID,
          providerName: declaration.name,
          status: "activatable",
          sourceKind: "process_env",
          sourceName: matchedVar,
          sourceRank: 98,
          envVarName: matchedVar,
          materialDigest: sha256Text("opencorvus.discovery.secret.v1", `${providerID}:${matchedVar}:${rawSecret}`),
          action: {
            kind: "activate",
            targetID,
            credentialKind: "api_key",
            ...(sortedModels.length > 0 ? { modelCount: sortedModels.length, sampleModels } : {}),
          },
          activation: {
            targetID,
            credentialKind: "api_key",
            modelCount: sortedModels.length,
            sampleModels,
            auth: {
              type: "api",
              key: rawSecret,
            },
          },
        })
      } else {
        const method = pickAuthMethod(authMethods[providerID], "api")
        candidates.push({
          providerID,
          providerName: declaration.name,
          status: "auth_required",
          sourceKind: "process_env",
          sourceName: matchedVar,
          sourceRank: 75,
          envVarName: matchedVar,
          materialDigest: sha256Text("opencorvus.discovery.auth-hint.v1", `${providerID}:process_env:${matchedVar}`),
          action: {
            kind: "provider_auth",
            ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
            methodType: method.methodType,
            methodLabel: method.methodLabel,
          },
        })
      }
    }

    // 3. Static shell / dotenv / PowerShell / Fish files + Windows HKCU\Environment + local runtimes + external CLIs (concurrent).
    const ollamaOrigin = resolveLoopbackRuntimeOrigin(
      input.probe?.ollamaOrigin ?? processEnv.OLLAMA_HOST,
      11_434,
    )
    const lmstudioOrigin = resolveLoopbackRuntimeOrigin(input.probe?.lmstudioOrigin, 1_234)

    const [envFiles, registryEnv, ollamaRuntime, lmstudioRuntime, awsProfiles, gcloudInfo] = await Promise.all([
      collectStaticEnvFiles({ home, platform, projectDirectory }),
      readRegistry(),
      probeOllamaRuntime({ origin: ollamaOrigin, home, which, fetchFn }),
      probeLmStudioRuntime({ origin: lmstudioOrigin, home, which, fetchFn }),
      discoverAwsProfilesAtHome(home, processEnv),
      discoverGcloudAtHome(home, platform, processEnv),
    ])

    const parsedEnvFiles = await Promise.all(
      envFiles.map(async (entry) => {
        const text = await readTextBounded(entry.filepath)
        if (!text) return undefined
        const vars = parseStaticEnvAssignments(text, entry.syntax)
        return Object.keys(vars).length > 0 ? { ...entry, vars } : undefined
      }),
    )

    // Helper to register discovered unloaded environment variables from shell files or Windows registry.
    const registerUnloadedEnvSource = (
      vars: Record<string, string>,
      sourceKind: "shell_env" | "windows_registry_env",
      sourceLabel: string,
      rank: number,
    ) => {
      for (const [providerID, declaration] of Object.entries(database)) {
        if (!isAllowed(providerID) || connected[providerID]) continue
        const envCandidates =
          providerID === "alibaba-cn"
            ? ["DASHSCOPE_API_KEY", ...declaration.env]
            : [
                ...declaration.env,
                ...(Object.values(declaration.models).some((m) => m.api?.url?.includes("dashscope"))
                  ? ["DASHSCOPE_API_KEY"]
                  : []),
              ]
        const matchedVar = envCandidates.find((envName) => isPlausibleSecretValue(vars[envName]))
        if (!matchedVar) continue
        const secret = vars[matchedVar]!.trim()

        if (canActivateWithSingleApiKey(providerID, declaration, matchedVar, { ...vars, ...processEnv })) {
          const sourceSlug = sourceLabel.replace(/[^a-zA-Z0-9._-]+/g, "_")
          const targetID = `env:${sourceKind}:${sourceSlug}:${providerID}:${matchedVar}`
          const sortedModels = Provider.sort(Object.values(declaration.models))
          const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)
          candidates.push({
            providerID,
            providerName: declaration.name,
            status: "activatable",
            sourceKind,
            sourceName: sourceLabel,
            sourceRank: rank,
            envVarName: matchedVar,
            materialDigest: sha256Text(
              "opencorvus.discovery.secret.v1",
              `${providerID}:${sourceKind}:${sourceLabel}:${matchedVar}:${secret}`,
            ),
            action: {
              kind: "activate",
              targetID,
              credentialKind: "api_key",
              ...(sortedModels.length > 0 ? { modelCount: sortedModels.length, sampleModels } : {}),
            },
            activation: {
              targetID,
              credentialKind: "api_key",
              modelCount: sortedModels.length,
              sampleModels,
              auth: {
                type: "api",
                key: secret,
              },
            },
          })
        } else {
          const method = pickAuthMethod(authMethods[providerID], "api")
          candidates.push({
            providerID,
            providerName: declaration.name,
            status: "auth_required",
            sourceKind,
            sourceName: sourceLabel,
            sourceRank: Math.max(40, rank - 25),
            envVarName: matchedVar,
            materialDigest: sha256Text(
              "opencorvus.discovery.auth-hint.v1",
              `${providerID}:${sourceKind}:${sourceLabel}:${matchedVar}`,
            ),
            action: {
              kind: "provider_auth",
              ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
              methodType: method.methodType,
              methodLabel: method.methodLabel,
            },
          })
        }
      }
    }

    for (const fileEntry of parsedEnvFiles) {
      if (!fileEntry) continue
      registerUnloadedEnvSource(fileEntry.vars, "shell_env", fileEntry.label, fileEntry.rank)
    }

    if (Object.keys(registryEnv).length > 0) {
      registerUnloadedEnvSource(registryEnv, "windows_registry_env", "HKCU\\Environment", 78)
    }

    // 4. Local LLM runtimes (Ollama & LM Studio).
    for (const runtime of [ollamaRuntime, lmstudioRuntime]) {
      if (!isAllowed(runtime.providerID) || connected[runtime.providerID]) continue
      if (runtime.running && runtime.modelIds.length > 0) {
        const sortedIds = [...runtime.modelIds].sort((a, b) => a.localeCompare(b))
        const sampleModels = sortedIds.slice(0, 3)
        const targetID = `local:${runtime.providerID}`
        candidates.push({
          providerID: runtime.providerID,
          providerName: runtime.providerName,
          status: "activatable",
          sourceKind: "local_runtime",
          sourceName: runtime.sourceName,
          sourceRank: 96,
          detail: `${sortedIds.length} models (${sampleModels.join(", ")})`,
          materialDigest: sha256Text(
            "opencorvus.discovery.local-runtime.v1",
            JSON.stringify({
              providerID: runtime.providerID,
              origin: runtime.origin,
              models: sortedIds,
            }),
          ),
          action: {
            kind: "activate",
            targetID,
            credentialKind: "local",
            modelCount: sortedIds.length,
            sampleModels,
          },
          activation: {
            targetID,
            credentialKind: "local",
            modelCount: sortedIds.length,
            sampleModels,
            globalProviderPatch: {
              name: runtime.providerName,
              api: `${runtime.origin}/v1`,
              npm: "@ai-sdk/openai-compatible",
              env: [],
              models: runtime.models,
            },
          },
        })
      } else if (runtime.installed || runtime.running) {
        candidates.push({
          providerID: runtime.providerID,
          providerName: runtime.providerName,
          status: "installed_inactive",
          sourceKind: "local_runtime",
          sourceName: runtime.sourceName,
          sourceRank: 20,
          detail: runtime.running ? "0 chat models loaded" : `${runtime.origin} offline`,
          materialDigest: sha256Text(
            "opencorvus.discovery.local-inactive.v1",
            `${runtime.providerID}:${runtime.running ? "empty" : "offline"}`,
          ),
          action: { kind: "none" },
        })
      }
    }

    // 5. External AI & Cloud CLI tools.

    // 5a. OpenAI Codex CLI ($CODEX_HOME/auth.json or ~/.codex/auth.json or `codex` binary)
    if (isAllowed("openai") && !connected["openai"] && database["openai"]) {
      const codexHome = processEnv.CODEX_HOME?.trim() || path.join(home, ".codex")
      const codexAuth = await readJsonBounded<{
        OPENAI_API_KEY?: unknown
        tokens?: {
          access_token?: unknown
          refresh_token?: unknown
          id_token?: unknown
          account_id?: unknown
        }
      }>(path.join(codexHome, "auth.json"))
      const sortedModels = Provider.sort(Object.values(database["openai"].models))
      const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)

      if (isPlausibleSecretValue(codexAuth?.OPENAI_API_KEY)) {
        const key = codexAuth.OPENAI_API_KEY.trim()
        const targetID = "cli:codex:api"
        candidates.push({
          providerID: "openai",
          providerName: database["openai"].name,
          status: "activatable",
          sourceKind: "external_cli",
          sourceName: "OpenAI Codex CLI",
          sourceRank: 97,
          envVarName: "OPENAI_API_KEY",
          materialDigest: sha256Text("opencorvus.discovery.secret.v1", `codex:api:${key}`),
          action: {
            kind: "activate",
            targetID,
            credentialKind: "api_key",
            modelCount: sortedModels.length,
            sampleModels,
          },
          activation: {
            targetID,
            credentialKind: "api_key",
            modelCount: sortedModels.length,
            sampleModels,
            auth: {
              type: "api",
              key,
            },
          },
        })
      } else if (
        isPlausibleSecretValue(codexAuth?.tokens?.access_token) &&
        isPlausibleSecretValue(codexAuth?.tokens?.refresh_token)
      ) {
        const access = codexAuth.tokens.access_token.trim()
        const refresh = codexAuth.tokens.refresh_token.trim()
        const idToken = typeof codexAuth.tokens.id_token === "string" ? codexAuth.tokens.id_token.trim() : undefined
        const explicitAccountId =
          typeof codexAuth.tokens.account_id === "string" && codexAuth.tokens.account_id.trim()
            ? codexAuth.tokens.account_id.trim()
            : undefined
        const accountId =
          explicitAccountId ??
          extractAccountId({
            id_token: idToken ?? "",
            access_token: access,
            refresh_token: refresh,
          })
        const rawClaims = parseJwtClaims(access) as { exp?: unknown } | undefined
        const expires =
          typeof rawClaims?.exp === "number" && Number.isFinite(rawClaims.exp)
            ? rawClaims.exp * 1000
            : Date.now() - 1_000
        const codexCachedModels = await loadCodexCachedModels(codexHome)
        const missingCodexModels: Record<string, ModelsDev.Model> = {}
        for (const [id, model] of Object.entries(codexCachedModels)) {
          if (!database["openai"].models[id]) missingCodexModels[id] = model
        }
        const codexModels = sortedModels.filter((m) => isCodexOAuthModelAllowed(m.api.id))
        const codexModelIDs = [
          ...codexModels.map((m) => m.id),
          ...Object.keys(missingCodexModels).filter((id) => !codexModels.some((m) => m.id === id)),
        ]
        const codexSampleModels = codexModelIDs.slice(0, 3)
        const targetID = "cli:codex:oauth"
        candidates.push({
          providerID: "openai",
          providerName: database["openai"].name,
          status: "activatable",
          sourceKind: "external_cli",
          sourceName: "OpenAI Codex CLI",
          sourceRank: 97,
          materialDigest: sha256Text("opencorvus.discovery.secret.v1", `codex:oauth:${refresh}`),
          action: {
            kind: "activate",
            targetID,
            credentialKind: "oauth",
            ...(codexModelIDs.length > 0 ? { modelCount: codexModelIDs.length, sampleModels: codexSampleModels } : {}),
          },
          activation: {
            targetID,
            credentialKind: "oauth",
            ...(codexModelIDs.length > 0 ? { modelCount: codexModelIDs.length, sampleModels: codexSampleModels } : {}),
            ...(Object.keys(missingCodexModels).length > 0 ? { catalogSeedModels: missingCodexModels } : {}),
            auth: {
              type: "oauth",
              methodID: "chatgpt-browser",
              refresh,
              access,
              expires,
              ...(accountId ? { accountId } : {}),
            },
          },
        })
      } else if (Boolean(which("codex")) || (await pathExists(codexHome))) {
        const method = pickAuthMethod(authMethods["openai"], "oauth")
        candidates.push({
          providerID: "openai",
          providerName: database["openai"].name,
          status: "auth_required",
          sourceKind: "external_cli",
          sourceName: "OpenAI Codex CLI",
          sourceRank: 72,
          materialDigest: sha256Text("opencorvus.discovery.cli.v1", "openai:codex"),
          action: {
            kind: "provider_auth",
            ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
            methodType: method.methodType,
            methodLabel: method.methodLabel,
          },
        })
      }
    }

    // 5b. Anthropic Claude Code (~/.claude/settings.json, ~/.claude.json, or `claude` binary)
    if (isAllowed("anthropic") && !connected["anthropic"] && database["anthropic"]) {
      const claudeDir = path.join(home, ".claude")
      const [claudeSettings, claudeDotJson] = await Promise.all([
        readJsonBounded<{
          env?: Record<string, unknown>
        }>(path.join(claudeDir, "settings.json")),
        readJsonBounded<{
          primaryApiKey?: unknown
        }>(path.join(home, ".claude.json")),
      ])

      const settingsEnv = isRecord(claudeSettings?.env) ? claudeSettings.env : undefined
      const claudeKeyCandidate = isPlausibleSecretValue(settingsEnv?.ANTHROPIC_API_KEY)
        ? { key: settingsEnv.ANTHROPIC_API_KEY.trim(), envVarName: "ANTHROPIC_API_KEY" }
        : isPlausibleSecretValue(settingsEnv?.ANTHROPIC_AUTH_TOKEN)
          ? { key: settingsEnv.ANTHROPIC_AUTH_TOKEN.trim(), envVarName: "ANTHROPIC_AUTH_TOKEN" }
          : isPlausibleSecretValue(claudeDotJson?.primaryApiKey)
            ? { key: claudeDotJson.primaryApiKey.trim(), envVarName: undefined }
            : undefined

      const customBaseURL = normalizeClaudeCodeAnthropicBaseURL(settingsEnv?.ANTHROPIC_BASE_URL)
      const sortedModels = Provider.sort(Object.values(database["anthropic"].models))
      const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)

      if (claudeKeyCandidate) {
        const targetID = "cli:claude:api"
        candidates.push({
          providerID: "anthropic",
          providerName: database["anthropic"].name,
          status: "activatable",
          sourceKind: "external_cli",
          sourceName: "Claude Code",
          sourceRank: 97,
          ...(claudeKeyCandidate.envVarName ? { envVarName: claudeKeyCandidate.envVarName } : {}),
          ...(customBaseURL ? { detail: customBaseURL } : {}),
          materialDigest: sha256Text(
            "opencorvus.discovery.secret.v1",
            `claude:${claudeKeyCandidate.key}:${customBaseURL ?? ""}`,
          ),
          action: {
            kind: "activate",
            targetID,
            credentialKind: "api_key",
            modelCount: sortedModels.length,
            sampleModels,
            ...(customBaseURL ? { hasCustomBaseURL: true } : {}),
          },
          activation: {
            targetID,
            credentialKind: "api_key",
            modelCount: sortedModels.length,
            sampleModels,
            ...(customBaseURL ? { hasCustomBaseURL: true } : {}),
            auth: {
              type: "api",
              key: claudeKeyCandidate.key,
            },
            ...(customBaseURL
              ? {
                  globalProviderPatch: {
                    options: {
                      baseURL: customBaseURL,
                    },
                  },
                }
              : {}),
          },
        })
      } else if (Boolean(which("claude")) || (await pathExists(claudeDir)) || Boolean(claudeDotJson)) {
        const method = pickAuthMethod(authMethods["anthropic"], "api")
        candidates.push({
          providerID: "anthropic",
          providerName: database["anthropic"].name,
          status: "auth_required",
          sourceKind: "external_cli",
          sourceName: "Claude Code",
          sourceRank: 72,
          materialDigest: sha256Text("opencorvus.discovery.cli.v1", "anthropic:claude"),
          action: {
            kind: "provider_auth",
            ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
            methodType: method.methodType,
            methodLabel: method.methodLabel,
          },
        })
      }
    }

    // 5c. Google Gemini CLI (~/.gemini/.env, ~/.gemini/oauth_creds.json, or `gemini` binary)
    if (isAllowed("google") && !connected["google"] && database["google"]) {
      const geminiDir = path.join(home, ".gemini")
      const geminiEnvText = await readTextBounded(path.join(geminiDir, ".env"))
      const geminiVars = geminiEnvText ? parseStaticEnvAssignments(geminiEnvText, "posix") : {}
      const geminiVarName = ["GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "GOOGLE_API_KEY"].find((name) =>
        isPlausibleSecretValue(geminiVars[name]),
      )

      if (geminiVarName) {
        const key = geminiVars[geminiVarName]!.trim()
        const targetID = "cli:gemini:api"
        const sortedModels = Provider.sort(Object.values(database["google"].models))
        const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)
        candidates.push({
          providerID: "google",
          providerName: database["google"].name,
          status: "activatable",
          sourceKind: "external_cli",
          sourceName: "Gemini CLI",
          sourceRank: 97,
          envVarName: geminiVarName,
          materialDigest: sha256Text("opencorvus.discovery.secret.v1", `gemini:${geminiVarName}:${key}`),
          action: {
            kind: "activate",
            targetID,
            credentialKind: "api_key",
            modelCount: sortedModels.length,
            sampleModels,
          },
          activation: {
            targetID,
            credentialKind: "api_key",
            modelCount: sortedModels.length,
            sampleModels,
            auth: {
              type: "api",
              key,
            },
          },
        })
      } else if (
        Boolean(which("gemini")) ||
        (await pathExists(path.join(geminiDir, "oauth_creds.json"))) ||
        (await pathExists(path.join(geminiDir, "settings.json")))
      ) {
        const method = pickAuthMethod(authMethods["google"], googleOAuthConfigured ? "oauth" : "api")
        candidates.push({
          providerID: "google",
          providerName: database["google"].name,
          status: "auth_required",
          sourceKind: "external_cli",
          sourceName: "Gemini CLI",
          sourceRank: 72,
          materialDigest: sha256Text(
            "opencorvus.discovery.cli.v1",
            `google:gemini:${googleOAuthConfigured ? "oauth" : "api"}`,
          ),
          action: {
            kind: "provider_auth",
            ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
            methodType: method.methodType,
            methodLabel: method.methodLabel,
          },
        })
      }
    }

    // 5d. OpenCode CLI (opencode/auth.json across XDG / macOS / Windows paths)
    const opencodeAuthPaths = Array.from(
      new Set(
        [
          processEnv.XDG_DATA_HOME ? path.join(processEnv.XDG_DATA_HOME, "opencode", "auth.json") : undefined,
          path.join(home, ".local", "share", "opencode", "auth.json"),
          platform === "darwin"
            ? path.join(home, "Library", "Application Support", "opencode", "auth.json")
            : undefined,
          processEnv.LOCALAPPDATA ? path.join(processEnv.LOCALAPPDATA, "opencode", "auth.json") : undefined,
          processEnv.APPDATA ? path.join(processEnv.APPDATA, "opencode", "auth.json") : undefined,
        ].filter((v): v is string => Boolean(v)),
      ),
    )

    for (const opencodeAuthPath of opencodeAuthPaths) {
      const rawJson = await readJsonBounded<Record<string, unknown>>(opencodeAuthPath)
      if (!isRecord(rawJson)) continue
      for (const [providerID, rawEntry] of Object.entries(rawJson)) {
        const declaration = database[providerID]
        if (!declaration || !isAllowed(providerID) || connected[providerID]) continue
        const unwrapped = isRecord(rawEntry) && "info" in rawEntry ? rawEntry.info : rawEntry
        const parsedAuth = Auth.Info.safeParse(unwrapped)
        if (!parsedAuth.success) continue
        const info = parsedAuth.data
        const sortedModels = Provider.sort(Object.values(declaration.models))
        const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)

        if (info.type === "api" && isPlausibleSecretValue(info.key)) {
          const hasMetadata = Boolean(info.metadata && Object.keys(info.metadata).length > 0)
          if (!hasMetadata && !canActivateWithSingleApiKey(providerID, declaration, "API_KEY", processEnv)) {
            continue
          }
          const targetID = `cli:opencode:${providerID}`
          candidates.push({
            providerID,
            providerName: declaration.name,
            status: "activatable",
            sourceKind: "external_cli",
            sourceName: "OpenCode CLI",
            sourceRank: 93,
            materialDigest: sha256Text("opencorvus.discovery.secret.v1", `opencode:api:${providerID}:${info.key}`),
            action: {
              kind: "activate",
              targetID,
              credentialKind: "api_key",
              modelCount: sortedModels.length,
              sampleModels,
            },
            activation: {
              targetID,
              credentialKind: "api_key",
              modelCount: sortedModels.length,
              sampleModels,
              auth: info,
            },
          })
        } else if (info.type === "oauth" && isOpenCodeOAuthImportable(providerID, info, googleOAuthConfigured)) {
          const oauthModels =
            providerID === "openai" ? sortedModels.filter((m) => isCodexOAuthModelAllowed(m.api.id)) : sortedModels
          const oauthSampleModels = oauthModels.slice(0, 3).map((m) => m.id)
          const targetID = `cli:opencode:${providerID}`
          candidates.push({
            providerID,
            providerName: declaration.name,
            status: "activatable",
            sourceKind: "external_cli",
            sourceName: "OpenCode CLI",
            sourceRank: 93,
            materialDigest: sha256Text(
              "opencorvus.discovery.secret.v1",
              `opencode:oauth:${providerID}:${info.refresh}`,
            ),
            action: {
              kind: "activate",
              targetID,
              credentialKind: "oauth",
              ...(oauthModels.length > 0 ? { modelCount: oauthModels.length, sampleModels: oauthSampleModels } : {}),
            },
            activation: {
              targetID,
              credentialKind: "oauth",
              ...(oauthModels.length > 0 ? { modelCount: oauthModels.length, sampleModels: oauthSampleModels } : {}),
              auth: info,
            },
          })
        } else if (
          info.type === "external" &&
          info.methodID.trim() &&
          info.metadata &&
          Object.keys(info.metadata).length > 0
        ) {
          const targetID = `cli:opencode:${providerID}`
          candidates.push({
            providerID,
            providerName: declaration.name,
            status: "activatable",
            sourceKind: "external_cli",
            sourceName: "OpenCode CLI",
            sourceRank: 93,
            materialDigest: sha256Text(
              "opencorvus.discovery.secret.v1",
              `opencode:external:${providerID}:${info.methodID}:${JSON.stringify(info.metadata)}`,
            ),
            action: {
              kind: "activate",
              targetID,
              credentialKind: "external",
              modelCount: sortedModels.length,
              sampleModels,
            },
            activation: {
              targetID,
              credentialKind: "external",
              modelCount: sortedModels.length,
              sampleModels,
              auth: info,
            },
          })
        }
      }
      break
    }

    // 5e. GitHub CLI / GitHub Copilot CLI -> github-copilot
    if (isAllowed("github-copilot") && !connected["github-copilot"] && database["github-copilot"]) {
      const ghPaths = [
        path.join(home, ".config", "gh", "hosts.yml"),
        processEnv.APPDATA ? path.join(processEnv.APPDATA, "GitHub CLI", "hosts.yml") : undefined,
        path.join(home, ".copilot"),
        path.join(home, ".config", "github-copilot", "hosts.json"),
        path.join(home, ".config", "github-copilot", "apps.json"),
        processEnv.LOCALAPPDATA ? path.join(processEnv.LOCALAPPDATA, "github-copilot", "hosts.json") : undefined,
        processEnv.LOCALAPPDATA ? path.join(processEnv.LOCALAPPDATA, "github-copilot", "apps.json") : undefined,
      ].filter((v): v is string => Boolean(v))

      const hasCopilotFiles = (await Promise.all(ghPaths.map(pathExists))).some(Boolean)
      const hasCopilotCli = Boolean(which("copilot"))
      const hasGhCli = Boolean(which("gh"))
      if (hasCopilotFiles || hasCopilotCli || hasGhCli) {
        const sourceName = hasCopilotCli ? "GitHub Copilot CLI" : "GitHub CLI (gh)"
        const method = pickAuthMethod(authMethods["github-copilot"], "oauth")
        candidates.push({
          providerID: "github-copilot",
          providerName: database["github-copilot"].name,
          status: "auth_required",
          sourceKind: "external_cli",
          sourceName,
          sourceRank: 74,
          materialDigest: sha256Text("opencorvus.discovery.cli.v1", `github-copilot:${sourceName}`),
          action: {
            kind: "provider_auth",
            ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
            methodType: method.methodType,
            methodLabel: method.methodLabel,
          },
        })
      }
    }

    // 5f. GitLab CLI (glab) -> gitlab
    if (isAllowed("gitlab") && !connected["gitlab"] && database["gitlab"]) {
      const glabPaths = [
        processEnv.GLAB_CONFIG_DIR ? path.join(processEnv.GLAB_CONFIG_DIR, "config.yml") : undefined,
        path.join(home, ".config", "glab-cli", "config.yml"),
        processEnv.LOCALAPPDATA ? path.join(processEnv.LOCALAPPDATA, "glab-cli", "config.yml") : undefined,
        processEnv.APPDATA ? path.join(processEnv.APPDATA, "glab-cli", "config.yml") : undefined,
      ].filter((v): v is string => Boolean(v))
      const hasGlabConfig = (await Promise.all(glabPaths.map(pathExists))).some(Boolean)
      if (hasGlabConfig || Boolean(which("glab"))) {
        const method = pickAuthMethod(authMethods["gitlab"], "oauth")
        candidates.push({
          providerID: "gitlab",
          providerName: database["gitlab"].name,
          status: "auth_required",
          sourceKind: "external_cli",
          sourceName: "GitLab CLI (glab)",
          sourceRank: 71,
          materialDigest: sha256Text("opencorvus.discovery.cli.v1", "gitlab:glab"),
          action: {
            kind: "provider_auth",
            ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
            methodType: method.methodType,
            methodLabel: method.methodLabel,
          },
        })
      }
    }

    // 5g. AWS CLI & ~/.aws profiles -> amazon-bedrock
    if (isAllowed("amazon-bedrock") && !connected["amazon-bedrock"] && database["amazon-bedrock"]) {
      const sortedModels = Provider.sort(Object.values(database["amazon-bedrock"].models))
      const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)
      const region = processEnv.AWS_REGION?.trim() || processEnv.AWS_DEFAULT_REGION?.trim()

      if (awsProfiles.length === 1) {
        const profile = awsProfiles[0]!
        const targetID = `cli:aws:profile:${profile}`
        candidates.push({
          providerID: "amazon-bedrock",
          providerName: database["amazon-bedrock"].name,
          status: "activatable",
          sourceKind: "external_cli",
          sourceName: "AWS CLI (~/.aws)",
          sourceRank: 91,
          detail: `Profile: ${profile}`,
          materialDigest: sha256Text("opencorvus.discovery.external.v1", `aws:${profile}:${region ?? ""}`),
          action: {
            kind: "activate",
            targetID,
            credentialKind: "external",
            modelCount: sortedModels.length,
            sampleModels,
          },
          activation: {
            targetID,
            credentialKind: "external",
            modelCount: sortedModels.length,
            sampleModels,
            auth: {
              type: "external",
              methodID: "aws-profile",
              metadata: {
                profile,
                ...(region ? { region } : {}),
              },
            },
          },
        })
      } else if (awsProfiles.length > 1 || Boolean(which("aws"))) {
        const method = pickAuthMethod(authMethods["amazon-bedrock"], "external")
        candidates.push({
          providerID: "amazon-bedrock",
          providerName: database["amazon-bedrock"].name,
          status: "auth_required",
          sourceKind: "external_cli",
          sourceName: "AWS CLI (~/.aws)",
          sourceRank: 71,
          ...(awsProfiles.length > 1
            ? { detail: `${awsProfiles.length} profiles (${awsProfiles.slice(0, 3).join(", ")})` }
            : {}),
          materialDigest: sha256Text("opencorvus.discovery.cli.v1", `aws:${awsProfiles.join(",")}`),
          action: {
            kind: "provider_auth",
            ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
            methodType: method.methodType,
            methodLabel: method.methodLabel,
          },
        })
      }
    }

    // 5h. Google Cloud SDK (gcloud & Application Default Credentials) -> google-vertex
    if (isAllowed("google-vertex") && !connected["google-vertex"] && database["google-vertex"]) {
      const sortedModels = Provider.sort(Object.values(database["google-vertex"].models))
      const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)

      if (gcloudInfo.hasAdcFile && gcloudInfo.projects.length >= 1) {
        const project = gcloudInfo.projects[0]!
        const location = gcloudInfo.locations[0] ?? "global"
        const targetID = "cli:gcloud:adc"
        candidates.push({
          providerID: "google-vertex",
          providerName: database["google-vertex"].name,
          status: "activatable",
          sourceKind: "external_cli",
          sourceName: "Google Cloud SDK (ADC)",
          sourceRank: 91,
          detail: `${project} (${location})`,
          materialDigest: sha256Text("opencorvus.discovery.external.v1", `gcloud:${project}:${location}`),
          action: {
            kind: "activate",
            targetID,
            credentialKind: "external",
            modelCount: sortedModels.length,
            sampleModels,
          },
          activation: {
            targetID,
            credentialKind: "external",
            modelCount: sortedModels.length,
            sampleModels,
            auth: {
              type: "external",
              methodID: "google-adc",
              metadata: {
                project,
                location,
              },
            },
          },
        })
      } else if (gcloudInfo.hasAdcFile || gcloudInfo.hasConfigDir || Boolean(which("gcloud"))) {
        const method = pickAuthMethod(authMethods["google-vertex"], "external")
        candidates.push({
          providerID: "google-vertex",
          providerName: database["google-vertex"].name,
          status: "auth_required",
          sourceKind: "external_cli",
          sourceName: "Google Cloud SDK (gcloud)",
          sourceRank: 71,
          materialDigest: sha256Text("opencorvus.discovery.cli.v1", "google-vertex:gcloud"),
          action: {
            kind: "provider_auth",
            ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
            methodType: method.methodType,
            methodLabel: method.methodLabel,
          },
        })
      }
    }

    // 5i. Microsoft Azure CLI (az & ~/.azure/azureProfile.json) -> azure
    if (isAllowed("azure") && !connected["azure"] && database["azure"]) {
      const azureProfile = await readJsonBounded<{ subscriptions?: unknown[] }>(
        path.join(home, ".azure", "azureProfile.json"),
      )
      const hasSubscriptions =
        Array.isArray(azureProfile?.subscriptions) && azureProfile.subscriptions.length > 0
      const envResource =
        processEnv.AZURE_RESOURCE_NAME?.trim() || processEnv.AZURE_COGNITIVE_SERVICES_RESOURCE_NAME?.trim()
      const hasAzBinary = Boolean(which("az"))

      if (hasSubscriptions && envResource) {
        const sortedModels = Provider.sort(Object.values(database["azure"].models))
        const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)
        const targetID = "cli:az:entra"
        candidates.push({
          providerID: "azure",
          providerName: database["azure"].name,
          status: "activatable",
          sourceKind: "external_cli",
          sourceName: "Azure CLI (az)",
          sourceRank: 91,
          detail: envResource,
          materialDigest: sha256Text("opencorvus.discovery.external.v1", `azure:${envResource}`),
          action: {
            kind: "activate",
            targetID,
            credentialKind: "external",
            modelCount: sortedModels.length,
            sampleModels,
          },
          activation: {
            targetID,
            credentialKind: "external",
            modelCount: sortedModels.length,
            sampleModels,
            auth: {
              type: "external",
              methodID: "azure-cli",
              metadata: {
                resourceName: envResource,
              },
            },
          },
        })
      } else if (hasSubscriptions || hasAzBinary) {
        const method = pickAuthMethod(authMethods["azure"], hasAzBinary ? "external" : "api")
        candidates.push({
          providerID: "azure",
          providerName: database["azure"].name,
          status: "auth_required",
          sourceKind: "external_cli",
          sourceName: "Azure CLI (az)",
          sourceRank: 70,
          materialDigest: sha256Text("opencorvus.discovery.cli.v1", "azure:az"),
          action: {
            kind: "provider_auth",
            ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
            methodType: method.methodType,
            methodLabel: method.methodLabel,
          },
        })
      }
    }

    // 5j. Additional installed AI / Cloud CLIs (grok, doctl, wrangler, snow/snowsql, litellm).
    const additionalClis: Array<{
      binaries: string[]
      providerID: string
      sourceName: string
    }> = [
      { binaries: ["grok"], providerID: "xai", sourceName: "xAI Grok CLI" },
      { binaries: ["doctl"], providerID: "digitalocean", sourceName: "DigitalOcean CLI (doctl)" },
      { binaries: ["wrangler"], providerID: "cloudflare-workers-ai", sourceName: "Cloudflare Wrangler" },
      { binaries: ["snow", "snowsql"], providerID: "snowflake-cortex", sourceName: "Snowflake CLI" },
      { binaries: ["litellm"], providerID: "litellm", sourceName: "LiteLLM CLI" },
    ]

    for (const spec of additionalClis) {
      const declaration = database[spec.providerID]
      if (!declaration || !isAllowed(spec.providerID) || connected[spec.providerID]) continue
      if (!spec.binaries.some((bin) => Boolean(which(bin)))) continue
      const method = pickAuthMethod(authMethods[spec.providerID])
      candidates.push({
        providerID: spec.providerID,
        providerName: declaration.name,
        status: "auth_required",
        sourceKind: "external_cli",
        sourceName: spec.sourceName,
        sourceRank: 68,
        materialDigest: sha256Text("opencorvus.discovery.cli.v1", `${spec.providerID}:${spec.sourceName}`),
        action: {
          kind: "provider_auth",
          ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
          methodType: method.methodType,
          methodLabel: method.methodLabel,
        },
      })
    }

    return { candidates, issues }
  }

  function computeFingerprint(candidate: Candidate): string {
    return canonicalDigestSource("opencorvus.provider.discovery-item.v1", {
      providerID: candidate.providerID,
      status: candidate.status,
      sourceKind: candidate.sourceKind,
      sourceName: candidate.sourceName,
      envVarName: candidate.envVarName ?? null,
      materialDigest: candidate.materialDigest,
    }).sha256
  }

  function dedupeCandidatesByProvider(
    candidates: readonly Candidate[],
    dismissedMap: Record<string, number>,
  ): Item[] {
    const winners = new Map<string, Candidate>()
    for (const candidate of candidates) {
      const current = winners.get(candidate.providerID)
      if (!current) {
        winners.set(candidate.providerID, candidate)
        continue
      }
      const rankDiff = statusRank(candidate.status) - statusRank(current.status)
      if (rankDiff > 0 || (rankDiff === 0 && candidate.sourceRank > current.sourceRank)) {
        winners.set(candidate.providerID, candidate)
      }
    }

    const items: Item[] = Array.from(winners.values()).map((candidate) => {
      const fingerprint = computeFingerprint(candidate)
      return {
        id: `${candidate.providerID}:${candidate.status}:${candidate.sourceKind}`,
        fingerprint,
        providerID: candidate.providerID,
        providerName: candidate.providerName,
        status: candidate.status,
        sourceKind: candidate.sourceKind,
        sourceName: candidate.sourceName,
        ...(candidate.envVarName ? { envVarName: candidate.envVarName } : {}),
        ...(candidate.detail ? { detail: candidate.detail } : {}),
        dismissed: Object.hasOwn(dismissedMap, fingerprint),
        action: candidate.action,
      }
    })

    items.sort((left, right) => {
      const bucketDiff = reportSortBucket(left) - reportSortBucket(right)
      if (bucketDiff !== 0) return bucketDiff
      const dismissDiff = Number(left.dismissed) - Number(right.dismissed)
      if (dismissDiff !== 0) return dismissDiff
      const priorityDiff = providerDisplayRank(left.providerID) - providerDisplayRank(right.providerID)
      if (priorityDiff !== 0) return priorityDiff
      return left.providerName.localeCompare(right.providerName)
    })

    return items
  }

  export async function scan(input?: {
    scope?: Scope
    refresh?: boolean
    probe?: ProbeContext
  }): Promise<Report> {
    const scope = input?.scope ?? "project"
    if (input?.probe) {
      const [{ candidates, issues }, state] = await Promise.all([
        collectDiscoverySnapshot({ scope, probe: input.probe }),
        readStateFile(),
      ])
      return {
        scannedAt: Date.now(),
        scope,
        items: dedupeCandidatesByProvider(candidates, state.dismissed),
        issues,
      }
    }

    const dirKey = scope === "project" ? (safeProjectDirectory() ?? "") : ""
    const flightKey = `${scope}:${dirKey}`
    if (!input?.refresh) {
      const active = inflightScans.get(flightKey)
      if (active) return active
    }

    const run = (async (): Promise<Report> => {
      const [{ candidates, issues }, state] = await Promise.all([
        collectDiscoverySnapshot({ scope }),
        readStateFile(),
      ])
      return {
        scannedAt: Date.now(),
        scope,
        items: dedupeCandidatesByProvider(candidates, state.dismissed),
        issues,
      }
    })().finally(() => {
      if (inflightScans.get(flightKey) === run) {
        inflightScans.delete(flightKey)
      }
    })

    inflightScans.set(flightKey, run)
    return run
  }

  export async function dismiss(input: {
    fingerprints: readonly string[]
    restore?: boolean
  }): Promise<DismissResult> {
    const clean = Array.from(
      new Set(input.fingerprints.map((fp) => fp.trim()).filter((fp) => fp.length > 0)),
    )
    const now = Date.now()
    const next = await mutateDismissedState((current) => {
      for (const fp of clean) {
        if (input.restore) delete current[fp]
        else current[fp] = now
      }
      return current
    })
    inflightScans.clear()
    return {
      ok: true,
      dismissedCount: Object.keys(next).length,
    }
  }

  export async function activate(input: {
    targetID: string
    scope?: Scope
    probe?: ProbeContext
    invalidate?: () => Promise<Provider.LoadIssue[]>
  }): Promise<ActivationResult> {
    const scope = input.scope ?? "project"
    const { candidates } = await collectDiscoverySnapshot({
      scope,
      probe: input.probe,
    })
    const matched = candidates.find((candidate) => candidate.activation?.targetID === input.targetID)
    if (!matched || !matched.activation) {
      throw new TargetNotFoundError({
        targetID: input.targetID,
        message: `Discovered credential or local runtime target '${input.targetID}' is no longer available. Re-scan and try again.`,
      })
    }

    const { activation, providerID } = matched

    if (activation.auth) {
      await Auth.set(providerID, activation.auth)
    }

    if (activation.globalProviderPatch) {
      const patch = activation.globalProviderPatch
      await updateGlobalConfigPatchAtomic((currentGlobal) => {
        const existingProvider = currentGlobal.provider?.[providerID]
        const mergedOptions =
          existingProvider?.options || patch.options
            ? {
                ...(existingProvider?.options ?? {}),
                ...(patch.options ?? {}),
              }
            : undefined
        const mergedModels =
          existingProvider?.models || patch.models
            ? {
                ...(existingProvider?.models ?? {}),
                ...(patch.models ?? {}),
              }
            : undefined
        return {
          provider: {
            [providerID]: {
              ...(patch.name ? { name: patch.name } : {}),
              ...(patch.api ? { api: patch.api } : {}),
              ...(patch.npm ? { npm: patch.npm } : {}),
              ...(patch.env ? { env: patch.env } : {}),
              ...(mergedOptions ? { options: mergedOptions } : {}),
              ...(mergedModels ? { models: mergedModels } : {}),
            },
          },
        }
      })
    }

    if (activation.catalogSeedModels && Object.keys(activation.catalogSeedModels).length > 0) {
      await ModelsDev.mergeMissingProviderModels(providerID, activation.catalogSeedModels)
    }

    const invalidationIssues = input.invalidate
      ? await input.invalidate()
      : (await Provider.resetAll(), [] as Provider.LoadIssue[])

    const config = await (scope === "global" ? Config.getGlobal() : Config.get())
    const loaded =
      scope === "global" ? await Provider.catalogGlobal(config) : await Provider.catalog({ config })
    const connectedProvider = loaded.providers[providerID]
    const sortedModels = connectedProvider ? Provider.sort(Object.values(connectedProvider.models)) : []
    const firstModel = sortedModels[0]
    const activated = Boolean(connectedProvider && sortedModels.length > 0)

    if (activated) {
      await dismiss({ fingerprints: [computeFingerprint(matched)] })
    }

    const activationIssues: Provider.LoadIssue[] = activated
      ? []
      : [
          {
            phase: "discovery.activate",
            providerID,
            message:
              "Credential was saved, but no compatible models are projected for this provider in the active model catalog.",
          },
        ]

    log.info("activated discovered provider", {
      providerID,
      targetID: input.targetID,
      connected: activated,
      modelCount: sortedModels.length,
    })

    return {
      ok: activated,
      providerID,
      providerName: connectedProvider?.name ?? matched.providerName,
      connected: activated,
      modelCount: sortedModels.length,
      ...(firstModel ? { defaultModelID: firstModel.id, defaultModelName: firstModel.name || firstModel.id } : {}),
      sampleModels: sortedModels.slice(0, 3).map((m) => m.id),
      issues: Provider.dedupeLoadIssues([...invalidationIssues, ...loaded.issues, ...activationIssues]),
    }
  }
}

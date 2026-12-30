import { isRecord } from "@opencorvus-ai/util/is-record"
import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { Auth, OAUTH_DUMMY_KEY } from "../../auth"
import { isCodexOAuthModelAllowed } from "../../plugin/openai/codex"
import { Instance } from "../../project/instance"
import { ModelsDev } from "../models"
import {
  FILESYSTEM_PROBE_TIMEOUT_MS,
  PLACEHOLDER_SECRET_PATTERNS,
  REGISTRY_QUERY_TIMEOUT_MS,
  MAX_STATIC_ENV_FILE_BYTES,
  MAX_CODEX_MODELS_CACHE_BYTES,
} from "./contract"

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

function parseQuotedOrBareStaticValue(rawValue: string, syntax: "posix" | "fish" | "powershell"): string | undefined {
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

export async function filesystemProbe<T>(
  run: () => Promise<T>,
  timeoutMs = FILESYSTEM_PROBE_TIMEOUT_MS,
): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    // The operation keeps ownership of its handle, including a late open or close.
    return await Promise.race([
      run(),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export function readTextBounded(filepath: string, maxBytes = MAX_STATIC_ENV_FILE_BYTES) {
  return filesystemProbe(() => readText(filepath, maxBytes))
}

async function readText(filepath: string, maxBytes: number) {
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

export async function readJsonBounded<T = unknown>(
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

// A CLI cache is a candidate source, not a model declaration. Require core
// observed metadata (identity, context window, modalities, reasoning levels)
// while gracefully accepting real Codex CLI `models_cache.json` rows that omit
// non-Codex fields like `release_date`, `max_output_tokens`, `output_modalities`,
// `tool_call`, or `temperature`.
const CodexCacheRow = z.object({
  slug: z.string().trim().min(1),
  display_name: z.string().trim().min(1),
  visibility: z.string().optional(),
  release_date: z.iso.date().optional(),
  context_window: z.number().int().positive(),
  max_output_tokens: z.number().int().positive().optional(),
  input_modalities: ModelsDev.Model.shape.modalities.unwrap().shape.input.min(1),
  output_modalities: ModelsDev.Model.shape.modalities.unwrap().shape.output.min(1).optional(),
  supported_reasoning_levels: z.array(z.object({ effort: z.string().min(1) })),
  tool_call: z.boolean().optional(),
  temperature: z.boolean().optional(),
  supported_in_api: z.boolean().optional(),
  shell_type: z.string().optional(),
  apply_patch_tool_type: z.string().optional(),
  cost: ModelsDev.Model.shape.cost,
})

function codexCacheDateFallback(fetchedAt: unknown): string {
  if (typeof fetchedAt === "string") {
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(fetchedAt.trim())
    if (match?.[1]) return match[1]
  }
  return "2026-01-01"
}

export async function loadCodexCachedModels(codexHome: string): Promise<Record<string, ModelsDev.Model>> {
  const cache = await readJsonBounded<{ fetched_at?: unknown; models?: unknown }>(
    path.join(codexHome, "models_cache.json"),
    MAX_CODEX_MODELS_CACHE_BYTES,
  )
  const models: Record<string, ModelsDev.Model> = {}
  if (!Array.isArray(cache?.models)) return models
  const fallbackDate = codexCacheDateFallback(cache.fetched_at)
  for (const raw of cache.models) {
    const parsed = CodexCacheRow.safeParse(raw)
    if (!parsed.success) continue
    const row = parsed.data
    if (!isCodexOAuthModelAllowed(row.slug) || row.visibility?.trim().toLowerCase() === "hide") continue
    const outputLimit = row.max_output_tokens ?? Math.min(128_000, Math.max(16_384, Math.floor(row.context_window / 2)))
    const toolCall = row.tool_call ?? Boolean(row.apply_patch_tool_type || row.shell_type || row.supported_in_api)
    const temperature = row.temperature ?? row.supported_reasoning_levels.length === 0
    models[row.slug] = ModelsDev.LiveModelInfo.parse({
      id: row.slug,
      name: row.display_name,
      release_date: row.release_date ?? fallbackDate,
      attachment: row.input_modalities.some((m) => m !== "text"),
      reasoning: row.supported_reasoning_levels.length > 0,
      temperature,
      tool_call: toolCall,
      ...(row.cost ? { cost: row.cost } : {}),
      limit: { context: row.context_window, output: outputLimit },
      modalities: { input: row.input_modalities, output: row.output_modalities ?? ["text"] },
      options: {},
    })
  }
  return models
}

export async function pathExists(filepath: string): Promise<boolean> {
  try {
    return (
      (await filesystemProbe(async () => {
        await fs.access(filepath)
        return true
      })) === true
    )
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

export async function discoverAwsProfilesAtHome(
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

export async function discoverGcloudAtHome(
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
    configFiles = ((await filesystemProbe(() => fs.readdir(path.join(gcloudDir, "configurations")))) ?? [])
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
  const envProject = env.GOOGLE_VERTEX_PROJECT ?? env.GOOGLE_CLOUD_PROJECT ?? env.GCP_PROJECT ?? env.GCLOUD_PROJECT
  const projects = Array.from(
    new Set(
      [envProject, ...contents.map((c) => c.match(/^project\s*=\s*(\S+)/m)?.[1]), adcProject].filter(
        (v): v is string => typeof v === "string" && v.trim().length > 0,
      ),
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

type ShellEnvSourceFile = {
  filepath: string
  label: string
  syntax: "posix" | "fish" | "powershell"
  rank: number
}

export async function collectStaticEnvFiles(input: {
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
    const confNames = ((await filesystemProbe(() => fs.readdir(envDir))) ?? [])
      .filter((name) => name.endsWith(".conf"))
      .sort()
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

export function safeProjectDirectory(): string | undefined {
  try {
    return Instance.directory
  } catch {
    return undefined
  }
}


export function isOpenCodeOAuthImportable(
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

import { readdir, stat } from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { isConversationMcpRef } from "@opencorvus-ai/util/conversation-mcp-ref"
import { NamedError } from "@opencorvus-ai/util/error"
import { Config } from "@/config/config"
import { updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { Flag } from "@/flag/flag"
import { Global } from "@/global"
import { Instance } from "@/project/instance"
import { claudeHome, codexHome, dshHome, expandHomePath } from "@/util/external-homes"
import { canonicalDigestSource } from "@/util/canonical-digest"
import { Filesystem } from "@/util/filesystem"
import { Log } from "@/util/log"
import { inlineCredential } from "@/util/inline-credential"
import { withSharedJsonFactLock } from "@/util/process-lock"
import {
  extractProcessEnvVarFromJsExpr,
  isCordisJsTagValue,
  parseSafeCordisYaml,
} from "@/util/safe-cordis-yaml"
import { parseSimpleToml, type TomlTable } from "@/util/simple-toml"

const log = Log.create({ service: "mcp.discovery" })

const MAX_EXTERNAL_MCP_CONFIG_BYTES = 256 * 1024
const MAX_PERSISTED_DISMISSED_FINGERPRINTS = 512

const SECRET_ARG_FLAG_PATTERN = /^--?(?:token|api[-_]?key|secret|password|auth|bearer|key)(?:=|$)/i
const PLAUSIBLE_INLINE_SECRET_PATTERN = new RegExp("^" + inlineCredential.source)

interface NativeEquivalentRule {
  readonly pattern: RegExp
  readonly kind: "tool" | "skill"
  readonly id: string
  readonly title: string
}

const NATIVE_EQUIVALENT_RULES: readonly NativeEquivalentRule[] = [
  {
    pattern: /(?:^|\/|-)dsh-vision-toolkit(?:$|@)|agent-vision-toolkit/i,
    kind: "tool",
    id: "vision_inspect",
    title: "OpenCorvus Vision Toolkit (vision_inspect + vision-toolkit)",
  },
  {
    pattern: /@playwright\/mcp|playwright-mcp|server-puppeteer|chrome-devtools-mcp|@deepseek-ai\/dsh-browser/i,
    kind: "tool",
    id: "browser",
    title: "OpenCorvus Native Browser Use",
  },
  {
    pattern: /(?:^|\/)(?:cua-mcp|dsh-cua|computer-use-mcp)(?:$|@)|@trycua\//i,
    kind: "tool",
    id: "computer",
    title: "OpenCorvus Native Computer Use",
  },
  {
    pattern: /(?:^|\/)(?:archify|dsh-archify)(?:$|@)/i,
    kind: "skill",
    id: "archify",
    title: "OpenCorvus Built-in Skill (archify)",
  },
  {
    pattern: /(?:^|\/)(?:open-design|huashu-design)(?:$|@)/i,
    kind: "skill",
    id: "open-design",
    title: "OpenCorvus Built-in Skill (open-design)",
  },
  {
    pattern: /(?:^|\/)(?:nuwa-skill|dsh-nuwa)(?:$|@)/i,
    kind: "skill",
    id: "nuwa",
    title: "OpenCorvus Built-in Skill (nuwa)",
  },
]

export interface McpDiscoveryProbeEnv {
  readonly home?: string
  readonly env?: NodeJS.ProcessEnv
  readonly projectDir?: string
}

interface StateFile {
  version: 1
  dismissed: Record<string, number>
}

const stateLocks = new Map<string, Promise<void>>()

function stateFilePath(): string {
  return path.join(Global.Path.data, "external-asset-discovery-state.json")
}

async function readStateFile(): Promise<StateFile> {
  const raw = await Filesystem.readJson<unknown>(stateFilePath()).catch(() => undefined)
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { version: 1, dismissed: {} }
  }
  const rec = raw as { dismissed?: unknown }
  if (!rec.dismissed || typeof rec.dismissed !== "object" || Array.isArray(rec.dismissed)) {
    return { version: 1, dismissed: {} }
  }
  const dismissed: Record<string, number> = {}
  for (const [k, v] of Object.entries(rec.dismissed as Record<string, unknown>)) {
    if (typeof v === "number" && Number.isFinite(v)) dismissed[k] = v
  }
  return { version: 1, dismissed }
}

async function updateDismissedState(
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
      const next = mutate({ ...current.dismissed })
      const pruned = Object.fromEntries(
        Object.entries(next)
          .filter(([key, ts]) => key.trim().length > 0 && Number.isFinite(ts))
          .sort((a, b) => b[1] - a[1])
          .slice(0, MAX_PERSISTED_DISMISSED_FINGERPRINTS),
      )
      await Filesystem.writeAtomic(
        filepath,
        JSON.stringify({ version: 1, dismissed: pruned } satisfies StateFile, null, 2),
        0o600,
      )
      return pruned
    },
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

async function readBoundedText(filePath: string): Promise<string | undefined> {
  const info = await stat(filePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined
    throw error
  })
  if (!info || !info.isFile()) return undefined
  if (info.size > MAX_EXTERNAL_MCP_CONFIG_BYTES) {
    throw new Error(`Configuration file exceeds ${MAX_EXTERNAL_MCP_CONFIG_BYTES} byte limit`)
  }
  const text = await Filesystem.readText(filePath)
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

function sanitizeSafeName(rawName: string): string {
  const trimmed = rawName.trim()
  if (!trimmed) return "external-mcp"
  if (isConversationMcpRef(trimmed)) return trimmed
  const collapsed = trimmed.replace(/\s+/g, "-")
  return isConversationMcpRef(collapsed) ? collapsed : "external-mcp"
}

function extractPlaceholderEnvVar(raw: string): { exactVar?: string; templated: string; referencedVars: string[] } {
  const trimmed = raw.trim()
  const exactBraced = /^\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(trimmed)
  if (exactBraced) {
    return { exactVar: exactBraced[1]!, templated: `{env:${exactBraced[1]!}}`, referencedVars: [exactBraced[1]!] }
  }
  const exactBare = /^\$([A-Za-z_][A-Za-z0-9_]*)$/.exec(trimmed)
  if (exactBare) {
    return { exactVar: exactBare[1]!, templated: `{env:${exactBare[1]!}}`, referencedVars: [exactBare[1]!] }
  }
  const exactOpenCorvus = /^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(trimmed)
  if (exactOpenCorvus) {
    return {
      exactVar: exactOpenCorvus[1]!,
      templated: `{env:${exactOpenCorvus[1]!}}`,
      referencedVars: [exactOpenCorvus[1]!],
    }
  }

  const vars = new Set<string>()
  const templated = raw
    .replace(/\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_m, varName: string) => {
      vars.add(varName)
      return `{env:${varName}}`
    })
    .replace(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, varName: string) => {
      vars.add(varName)
      return `{env:${varName}}`
    })
  return { templated, referencedVars: [...vars] }
}

function expandWorkspacePlaceholders(value: string, home: string, projectDir?: string): string {
  let out = expandHomePath(value, home)
  if (projectDir) {
    out = out
      .replaceAll("${workspaceFolder}", projectDir)
      .replaceAll("${CLAUDE_PROJECT_DIR}", projectDir)
      .replaceAll("$CLAUDE_PROJECT_DIR", projectDir)
  }
  return out
}

function redactCommandPreview(command: readonly string[]): string {
  if (command.length === 0) return ""
  const exe = path.basename(command[0]!) || command[0]!
  const safeArgs: string[] = []
  let redactNext = false
  for (let i = 1; i < command.length && safeArgs.length < 4; i += 1) {
    const arg = command[i]!
    if (redactNext) {
      safeArgs.push("<redacted>")
      redactNext = false
      continue
    }
    if (SECRET_ARG_FLAG_PATTERN.test(arg)) {
      if (arg.includes("=")) {
        const flagName = arg.slice(0, arg.indexOf("="))
        safeArgs.push(`${flagName}=<redacted>`)
      } else {
        safeArgs.push(arg)
        redactNext = true
      }
      continue
    }
    if (PLAUSIBLE_INLINE_SECRET_PATTERN.test(arg) || /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/.test(arg)) {
      safeArgs.push("<redacted>")
      continue
    }
    safeArgs.push(arg)
  }
  if (command.length - 1 > safeArgs.length) safeArgs.push("…")
  return [exe, ...safeArgs].join(" ")
}

function redactRemoteUrlSummary(rawUrl: string): string {
  try {
    const cleaned = rawUrl.replace(/\{env:[^}]+\}|\$\{[^}]+\}/g, "REDACTED")
    const parsed = new URL(cleaned)
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`
  } catch {
    return "remote-endpoint"
  }
}

function detectNativeEquivalent(
  name: string,
  packageOrCommandHints: readonly string[],
): z.infer<typeof McpDiscovery.NativeEquivalent> | undefined {
  const haystack = [name, ...packageOrCommandHints].join(" ")
  for (const rule of NATIVE_EQUIVALENT_RULES) {
    if (rule.pattern.test(haystack)) {
      return { kind: rule.kind, id: rule.id, title: rule.title }
    }
  }
  return undefined
}

interface InternalCandidate {
  id: string
  fingerprint: string
  name: string
  suggestedTargetName: string
  ecosystem: z.infer<typeof McpDiscovery.Ecosystem>
  sourceScope: "global" | "project"
  sourceLabel: string
  sourcePath: string
  transport: z.infer<typeof McpDiscovery.Transport>
  summary: string
  envVarNames: string[]
  missingEnvVars: string[]
  status: z.infer<typeof McpDiscovery.Status>
  reason?: string
  nativeEquivalent?: z.infer<typeof McpDiscovery.NativeEquivalent>
  recommendedTargetScope: "global" | "project"
  config?: Config.Mcp
  extractedStaticSecret?: string
}

interface RawExternalServerSpec {
  ecosystem: z.infer<typeof McpDiscovery.Ecosystem>
  sourceScope: "global" | "project"
  sourceLabel: string
  sourcePath: string
  name: string
  command?: string
  args?: string[]
  cwd?: string
  url?: string
  transportHint?: string
  headers?: Record<string, unknown>
  env?: Record<string, unknown>
  bearerTokenEnvVar?: string
  envHttpHeaders?: Record<string, string>
  timeoutMs?: number
  disabled?: boolean
  pluginPackageName?: string
}

function normalizeCandidateSpec(
  raw: RawExternalServerSpec,
  input: {
    home: string
    env: NodeJS.ProcessEnv
    projectDir?: string
    defaultScope: "global" | "project"
    configuredMcp: Readonly<Record<string, NonNullable<Config.Info["mcp"]>[string]>>
  },
): InternalCandidate {
  const safeName = sanitizeSafeName(raw.name)
  const hintTokens = [
    ...(raw.pluginPackageName ? [raw.pluginPackageName] : []),
    ...(raw.command ? [raw.command] : []),
    ...(raw.args ?? []),
    ...(raw.url ? [redactRemoteUrlSummary(raw.url)] : []),
  ]
  const nativeEq = detectNativeEquivalent(raw.name, hintTokens)
  const recommendedTargetScope: "global" | "project" =
    input.defaultScope === "global" ? "global" : raw.sourceScope

  const envVarSet = new Set<string>()
  const missingEnvSet = new Set<string>()

  const buildResult = (partial: {
    transport: z.infer<typeof McpDiscovery.Transport>
    summary: string
    status: z.infer<typeof McpDiscovery.Status>
    reason?: string
    config?: Config.Mcp
    extractedStaticSecret?: string
  }): InternalCandidate => {
    const envVarNames = [...envVarSet].sort()
    const missingEnvVars = [...missingEnvSet].sort()
    let suggestedTargetName = safeName
    if (Object.hasOwn(input.configuredMcp, suggestedTargetName)) {
      const prefixed = sanitizeSafeName(`${raw.ecosystem}-${safeName}`)
      suggestedTargetName = Object.hasOwn(input.configuredMcp, prefixed)
        ? sanitizeSafeName(`${raw.ecosystem}-${raw.sourceScope}-${safeName}`)
        : prefixed
    }
    const id = canonicalDigestSource("mcp-discovery-target-v1", {
      ecosystem: raw.ecosystem,
      sourceScope: raw.sourceScope,
      sourcePath: Filesystem.normalizeForCompare(raw.sourcePath),
      name: raw.name,
    }).sha256.slice(0, 24)
    const fingerprint = canonicalDigestSource("mcp-discovery-fingerprint-v1", {
      id,
      transport: partial.transport,
      summary: partial.summary,
      envVarNames,
      status: partial.status,
    }).sha256
    return {
      id,
      fingerprint,
      name: raw.name,
      suggestedTargetName,
      ecosystem: raw.ecosystem,
      sourceScope: raw.sourceScope,
      sourceLabel: raw.sourceLabel,
      sourcePath: raw.sourcePath,
      transport: partial.transport,
      summary: partial.summary,
      envVarNames,
      missingEnvVars,
      status: partial.status,
      ...(partial.reason ? { reason: partial.reason } : {}),
      ...(nativeEq ? { nativeEquivalent: nativeEq } : {}),
      recommendedTargetScope,
      ...(partial.config ? { config: partial.config } : {}),
      ...(partial.extractedStaticSecret ? { extractedStaticSecret: partial.extractedStaticSecret } : {}),
    }
  }

  // Non-MCP DSH capability bundle recognized by native equivalence dictionary
  if (!raw.command && !raw.url && nativeEq) {
    return buildResult({
      transport: "unknown",
      summary: raw.pluginPackageName ?? raw.name,
      status: "native_equivalent",
      reason: `Covered natively by ${nativeEq.title}`,
    })
  }

  if (raw.disabled) {
    return buildResult({
      transport: raw.url ? "streamable-http" : raw.command ? "stdio" : "unknown",
      summary: raw.url ? redactRemoteUrlSummary(raw.url) : redactCommandPreview([raw.command ?? "", ...(raw.args ?? [])]),
      status: "unsupported",
      reason: "Disabled in external configuration",
    })
  }

  // Branch 1: Remote HTTP / SSE MCP Server
  if (raw.url && raw.url.trim()) {
    const expandedUrl = expandWorkspacePlaceholders(raw.url.trim(), input.home, input.projectDir)
    const urlInfo = extractPlaceholderEnvVar(expandedUrl)
    for (const v of urlInfo.referencedVars) {
      envVarSet.add(v)
      if (input.env[v] === undefined) missingEnvSet.add(v)
    }
    const hint = (raw.transportHint ?? "").toLowerCase()
    const isSse = hint === "sse" || (!hint && /\/sse(?:\/?$|\?)/i.test(expandedUrl))
    const transport: "streamable-http" | "sse" = isSse ? "sse" : "streamable-http"
    const summary = redactRemoteUrlSummary(expandedUrl)

    const headers: Record<string, string> = {}
    let staticCredential: Config.McpStaticCredential | undefined
    let extractedStaticSecret: string | undefined

    if (raw.bearerTokenEnvVar) {
      envVarSet.add(raw.bearerTokenEnvVar)
      const envVal = input.env[raw.bearerTokenEnvVar]
      if (envVal !== undefined && envVal.length > 0) {
        headers.Authorization = `Bearer {env:${raw.bearerTokenEnvVar}}`
      } else {
        missingEnvSet.add(raw.bearerTokenEnvVar)
      }
    }

    if (raw.envHttpHeaders) {
      for (const [headerName, envVar] of Object.entries(raw.envHttpHeaders)) {
        if (!envVar) continue
        envVarSet.add(envVar)
        if (input.env[envVar] !== undefined) {
          headers[headerName] = `{env:${envVar}}`
        } else {
          missingEnvSet.add(envVar)
        }
      }
    }

    if (raw.headers) {
      for (const [headerName, rawVal] of Object.entries(raw.headers)) {
        if (isCordisJsTagValue(rawVal)) {
          const jsVar = extractProcessEnvVarFromJsExpr(rawVal.__cordisJsExpr)
          if (jsVar) {
            envVarSet.add(jsVar)
            if (input.env[jsVar] !== undefined) headers[headerName] = `{env:${jsVar}}`
            else missingEnvSet.add(jsVar)
          }
          continue
        }
        if (typeof rawVal !== "string" || !rawVal.trim()) continue
        const info = extractPlaceholderEnvVar(rawVal)
        if (info.referencedVars.length > 0) {
          for (const v of info.referencedVars) {
            envVarSet.add(v)
            if (input.env[v] === undefined) missingEnvSet.add(v)
          }
          if (info.referencedVars.every((v) => input.env[v] !== undefined)) {
            headers[headerName] = info.templated
          }
          continue
        }
        // Literal header value: extract static Authorization Bearer or X-API-Key into credential store descriptor
        const bearerMatch = /^Bearer\s+(\S+)$/i.exec(rawVal.trim())
        if (headerName.toLowerCase() === "authorization" && bearerMatch && !staticCredential) {
          staticCredential = { type: "bearer" }
          extractedStaticSecret = bearerMatch[1]!
          continue
        }
        if (/api[-_]?key|token|secret|auth/i.test(headerName) && !staticCredential) {
          staticCredential = { type: "header", name: headerName }
          extractedStaticSecret = rawVal.trim()
          continue
        }
        headers[headerName] = rawVal
      }
    }

    if (nativeEq) {
      return buildResult({
        transport,
        summary,
        status: "native_equivalent",
        reason: `Covered natively by ${nativeEq.title}`,
      })
    }

    if (missingEnvSet.size > 0 && urlInfo.referencedVars.some((v) => missingEnvSet.has(v))) {
      return buildResult({
        transport,
        summary,
        status: "unsupported",
        reason: `Required URL environment variable is unset: ${[...missingEnvSet].join(", ")}`,
      })
    }

    const remoteConfig: Config.Mcp = {
      type: "remote",
      url: urlInfo.templated,
      transport,
      enabled: missingEnvSet.size === 0,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(staticCredential ? { credential: staticCredential, oauth: false as const } : {}),
      ...(raw.timeoutMs ? { timeout: raw.timeoutMs } : {}),
    }

    const existingSameSignature = Object.values(input.configuredMcp).some((entry) => {
      if (!isRecord(entry) || !("type" in entry) || entry.type !== "remote" || typeof entry.url !== "string") return false
      return redactRemoteUrlSummary(entry.url) === summary
    })
    if (existingSameSignature) {
      return buildResult({
        transport,
        summary,
        status: "already_configured",
        config: remoteConfig,
        extractedStaticSecret,
      })
    }

    const hasNameConflict = Object.hasOwn(input.configuredMcp, safeName)
    return buildResult({
      transport,
      summary,
      status: hasNameConflict ? "name_conflict" : "importable",
      ...(missingEnvSet.size > 0
        ? { reason: `Optional auth env var currently unset: ${[...missingEnvSet].join(", ")}` }
        : {}),
      config: remoteConfig,
      extractedStaticSecret,
    })
  }

  // Branch 2: Local Stdio MCP Server
  if (raw.command && raw.command.trim()) {
    const resolvedCwd = raw.cwd
      ? (() => {
          const expanded = expandWorkspacePlaceholders(raw.cwd.trim(), input.home, input.projectDir)
          return path.isAbsolute(expanded)
            ? path.resolve(expanded)
            : path.resolve(input.projectDir ?? path.dirname(raw.sourcePath), expanded)
        })()
      : undefined

    let executable = expandWorkspacePlaceholders(raw.command.trim(), input.home, input.projectDir)
    if (resolvedCwd && (executable.startsWith("./") || executable.startsWith("../") || executable.startsWith(".\\") || executable.startsWith("..\\"))) {
      executable = path.resolve(resolvedCwd, executable)
    }

    const resolvedArgs = (raw.args ?? []).map((arg) => {
      const expanded = expandWorkspacePlaceholders(arg, input.home, input.projectDir)
      if (
        resolvedCwd &&
        (expanded.startsWith("./") || expanded.startsWith("../") || expanded.startsWith(".\\") || expanded.startsWith("..\\"))
      ) {
        return path.resolve(resolvedCwd, expanded)
      }
      return expanded
    })

    const commandArray = [executable, ...resolvedArgs]
    const summary = redactCommandPreview(commandArray)

    const environment: Record<string, string> = {}
    if (raw.env) {
      for (const [envKey, rawVal] of Object.entries(raw.env)) {
        if (!envKey.trim()) continue
        if (isCordisJsTagValue(rawVal)) {
          const jsVar = extractProcessEnvVarFromJsExpr(rawVal.__cordisJsExpr)
          if (jsVar) {
            envVarSet.add(jsVar)
            // OpenCorvus localMcpBaseEnvironment already inherits Env.snapshot(); drop redundant self-pass-throughs
            // so unset optional env vars never trigger ConfigPaths.substitute errors.
            if (jsVar !== envKey && input.env[jsVar] !== undefined) {
              environment[envKey] = `{env:${jsVar}}`
            } else if (input.env[jsVar] === undefined) {
              missingEnvSet.add(jsVar)
            }
          }
          continue
        }
        if (typeof rawVal === "number" || typeof rawVal === "boolean") {
          environment[envKey] = String(rawVal)
          continue
        }
        if (typeof rawVal !== "string") continue

        const placeholder = extractPlaceholderEnvVar(rawVal)
        if (placeholder.exactVar) {
          envVarSet.add(placeholder.exactVar)
          if (placeholder.exactVar !== envKey && input.env[placeholder.exactVar] !== undefined) {
            environment[envKey] = `{env:${placeholder.exactVar}}`
          } else if (input.env[placeholder.exactVar] === undefined) {
            missingEnvSet.add(placeholder.exactVar)
          }
          continue
        }
        if (placeholder.referencedVars.length > 0) {
          for (const v of placeholder.referencedVars) {
            envVarSet.add(v)
            if (input.env[v] === undefined) missingEnvSet.add(v)
          }
          if (placeholder.referencedVars.every((v) => input.env[v] !== undefined)) {
            environment[envKey] = placeholder.templated
          }
          continue
        }

        // Literal value in external config: if sensitive key name, record key name in envVarNames
        // and prefer referencing process.env[envKey] if already identically present in host env.
        if (/key|token|secret|password|auth|credential/i.test(envKey)) {
          envVarSet.add(envKey)
          if (input.env[envKey] === rawVal) {
            // Host environment already supplies the exact value; inherit cleanly without writing literal secret!
            continue
          }
        }
        environment[envKey] = rawVal
      }
    }

    if (nativeEq) {
      return buildResult({
        transport: "stdio",
        summary,
        status: "native_equivalent",
        reason: `Covered natively by ${nativeEq.title}`,
      })
    }

    const localConfig: Config.Mcp = {
      type: "local",
      command: commandArray,
      ...(Object.keys(environment).length > 0 ? { environment } : {}),
      enabled: missingEnvSet.size === 0,
      ...(raw.timeoutMs ? { timeout: raw.timeoutMs } : {}),
    }

    const existingSameSignature = Object.values(input.configuredMcp).some((entry) => {
      if (!isRecord(entry) || !("type" in entry) || entry.type !== "local" || !Array.isArray(entry.command)) return false
      return JSON.stringify(entry.command) === JSON.stringify(commandArray)
    })
    if (existingSameSignature) {
      return buildResult({
        transport: "stdio",
        summary,
        status: "already_configured",
        config: localConfig,
      })
    }

    const hasNameConflict = Object.hasOwn(input.configuredMcp, safeName)
    return buildResult({
      transport: "stdio",
      summary,
      status: hasNameConflict ? "name_conflict" : "importable",
      ...(missingEnvSet.size > 0
        ? { reason: `Referenced env var currently unset in OpenCorvus process: ${[...missingEnvSet].join(", ")}` }
        : {}),
      config: localConfig,
    })
  }

  return buildResult({
    transport: "unknown",
    summary: raw.name,
    status: "unsupported",
    reason: "Missing command or URL in external MCP entry",
  })
}

function parseJsonServerMap(
  map: Record<string, unknown>,
  meta: {
    ecosystem: "claude" | "cursor"
    sourceScope: "global" | "project"
    sourceLabel: string
    sourcePath: string
  },
  out: RawExternalServerSpec[],
) {
  for (const [name, value] of Object.entries(map)) {
    if (!isRecord(value)) continue
    const command = typeof value.command === "string" ? value.command : undefined
    const args = Array.isArray(value.args)
      ? value.args.filter((item): item is string => typeof item === "string")
      : undefined
    const url =
      typeof value.url === "string"
        ? value.url
        : typeof value.httpUrl === "string"
          ? value.httpUrl
          : undefined
    if (!command && !url) continue
    const timeoutMs =
      typeof value.timeout === "number" && Number.isInteger(value.timeout) && value.timeout > 0
        ? value.timeout
        : undefined
    out.push({
      ...meta,
      name,
      command,
      args,
      cwd: typeof value.cwd === "string" ? value.cwd : undefined,
      url,
      transportHint: typeof value.type === "string" ? value.type : typeof value.transport === "string" ? value.transport : undefined,
      headers: isRecord(value.headers) ? value.headers : undefined,
      env: isRecord(value.env) ? value.env : isRecord(value.environment) ? value.environment : undefined,
      timeoutMs,
      disabled: value.disabled === true || value.enabled === false,
    })
  }
}

async function collectClaudeSpecs(
  home: string,
  projectDir: string | undefined,
  specs: RawExternalServerSpec[],
  issues: Array<{ sourcePath: string; message: string }>,
) {
  const claudeJsonPath = path.join(home, ".claude.json")
  try {
    const text = await readBoundedText(claudeJsonPath)
    if (text) {
      const parsed = JSON.parse(text) as unknown
      if (isRecord(parsed)) {
        if (isRecord(parsed.mcpServers)) {
          parseJsonServerMap(
            parsed.mcpServers,
            {
              ecosystem: "claude",
              sourceScope: "global",
              sourceLabel: "Claude Code (~/.claude.json)",
              sourcePath: claudeJsonPath,
            },
            specs,
          )
        }
        if (projectDir && isRecord(parsed.projects)) {
          const targetProjectKey = Filesystem.normalizeForCompare(path.resolve(projectDir))
          for (const [projPath, projConfig] of Object.entries(parsed.projects)) {
            if (!isRecord(projConfig) || !isRecord(projConfig.mcpServers)) continue
            if (Filesystem.normalizeForCompare(path.resolve(projPath)) !== targetProjectKey) continue
            parseJsonServerMap(
              projConfig.mcpServers,
              {
                ecosystem: "claude",
                sourceScope: "project",
                sourceLabel: "Claude Code (project ~/.claude.json)",
                sourcePath: claudeJsonPath,
              },
              specs,
            )
          }
        }
      }
    }
  } catch (error) {
    issues.push({
      sourcePath: claudeJsonPath,
      message: error instanceof Error ? error.message : String(error),
    })
  }

  const claudeSettingsPath = path.join(claudeHome(home), "settings.json")
  try {
    const text = await readBoundedText(claudeSettingsPath)
    if (text) {
      const parsed = JSON.parse(text) as unknown
      if (isRecord(parsed) && isRecord(parsed.mcpServers)) {
        parseJsonServerMap(
          parsed.mcpServers,
          {
            ecosystem: "claude",
            sourceScope: "global",
            sourceLabel: "Claude Code (~/.claude/settings.json)",
            sourcePath: claudeSettingsPath,
          },
          specs,
        )
      }
    }
  } catch (error) {
    issues.push({
      sourcePath: claudeSettingsPath,
      message: error instanceof Error ? error.message : String(error),
    })
  }

  if (projectDir && !Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG) {
    const projectMcpJson = path.join(projectDir, ".mcp.json")
    try {
      const text = await readBoundedText(projectMcpJson)
      if (text) {
        const parsed = JSON.parse(text) as unknown
        if (isRecord(parsed)) {
          const serverMap = isRecord(parsed.mcpServers) ? parsed.mcpServers : parsed
          parseJsonServerMap(
            serverMap,
            {
              ecosystem: "claude",
              sourceScope: "project",
              sourceLabel: "Workspace (.mcp.json)",
              sourcePath: projectMcpJson,
            },
            specs,
          )
        }
      }
    } catch (error) {
      issues.push({
        sourcePath: projectMcpJson,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

function parseCodexTomlTable(
  parsed: TomlTable,
  meta: { sourceScope: "global" | "project"; sourceLabel: string; sourcePath: string },
  out: RawExternalServerSpec[],
) {
  const servers = parsed.mcp_servers
  if (!isRecord(servers)) return
  for (const [name, entry] of Object.entries(servers)) {
    if (!isRecord(entry)) continue
    const command = typeof entry.command === "string" ? entry.command : undefined
    const args = Array.isArray(entry.args)
      ? entry.args.filter((item): item is string => typeof item === "string")
      : undefined
    const url = typeof entry.url === "string" ? entry.url : undefined
    if (!command && !url) continue
    const envHttpHeaders: Record<string, string> = {}
    if (isRecord(entry.env_http_headers)) {
      for (const [k, v] of Object.entries(entry.env_http_headers)) {
        if (typeof v === "string" && v.trim()) envHttpHeaders[k] = v.trim()
      }
    }
    const timeoutSec =
      typeof entry.tool_timeout_sec === "number"
        ? entry.tool_timeout_sec
        : typeof entry.startup_timeout_sec === "number"
          ? entry.startup_timeout_sec
          : undefined
    const timeoutMs =
      timeoutSec !== undefined && Number.isFinite(timeoutSec) && timeoutSec > 0
        ? Math.round(timeoutSec * 1000)
        : undefined
    out.push({
      ecosystem: "codex",
      ...meta,
      name,
      command,
      args,
      cwd: typeof entry.cwd === "string" ? entry.cwd : undefined,
      url,
      headers: isRecord(entry.http_headers) ? entry.http_headers : undefined,
      env: isRecord(entry.env) ? entry.env : undefined,
      bearerTokenEnvVar: typeof entry.bearer_token_env_var === "string" ? entry.bearer_token_env_var.trim() : undefined,
      ...(Object.keys(envHttpHeaders).length > 0 ? { envHttpHeaders } : {}),
      timeoutMs,
      disabled: entry.enabled === false,
    })
  }
}

async function collectCodexSpecs(
  env: NodeJS.ProcessEnv,
  home: string,
  projectDir: string | undefined,
  specs: RawExternalServerSpec[],
  issues: Array<{ sourcePath: string; message: string }>,
) {
  const globalToml = path.join(codexHome(env, home), "config.toml")
  try {
    const text = await readBoundedText(globalToml)
    if (text) {
      parseCodexTomlTable(
        parseSimpleToml(text),
        {
          sourceScope: "global",
          sourceLabel: "OpenAI Codex (config.toml)",
          sourcePath: globalToml,
        },
        specs,
      )
    }
  } catch (error) {
    issues.push({
      sourcePath: globalToml,
      message: error instanceof Error ? error.message : String(error),
    })
  }

  if (projectDir && !Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG) {
    const projectToml = path.join(projectDir, ".codex", "config.toml")
    try {
      const text = await readBoundedText(projectToml)
      if (text) {
        parseCodexTomlTable(
          parseSimpleToml(text),
          {
            sourceScope: "project",
            sourceLabel: "OpenAI Codex (.codex/config.toml)",
            sourcePath: projectToml,
          },
          specs,
        )
      }
    } catch (error) {
      issues.push({
        sourcePath: projectToml,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

function collectDshPatchEntries(
  node: unknown,
  meta: { sourceScope: "global" | "project"; sourceLabel: string; sourcePath: string },
  out: RawExternalServerSpec[],
) {
  if (!node) return
  if (Array.isArray(node)) {
    for (const item of node) collectDshPatchEntries(item, meta, out)
    return
  }
  if (!isRecord(node)) return

  if (Array.isArray(node.plugins)) {
    collectDshPatchEntries(node.plugins, meta, out)
  }

  const pkgName = typeof node.name === "string" ? node.name.trim() : ""
  if (!pkgName) return

  if (pkgName === "@deepseek-ai/dsh-mcp-client") {
    const cfg = isRecord(node.config) ? node.config : {}
    const serverName =
      typeof cfg.serverName === "string" && cfg.serverName.trim()
        ? cfg.serverName.trim()
        : typeof node.id === "string" && node.id.trim()
          ? node.id.trim().replace(/^mcp[-_]/i, "")
          : "dsh-mcp"
    const command = typeof cfg.command === "string" ? cfg.command : undefined
    const args = Array.isArray(cfg.args)
      ? cfg.args.filter((item): item is string => typeof item === "string")
      : undefined
    const url = typeof cfg.url === "string" ? cfg.url : undefined
    const mergedEnv: Record<string, unknown> = {
      ...(isRecord(cfg.env) ? cfg.env : {}),
      ...(isRecord(node.env) ? node.env : {}),
    }
    out.push({
      ecosystem: "dsh",
      ...meta,
      name: serverName,
      command,
      args,
      cwd: typeof cfg.cwd === "string" ? cfg.cwd : undefined,
      url,
      transportHint: typeof cfg.transport === "string" ? cfg.transport : undefined,
      headers: isRecord(cfg.headers) ? cfg.headers : undefined,
      env: Object.keys(mergedEnv).length > 0 ? mergedEnv : undefined,
      disabled: node.enabled === false || cfg.enabled === false,
      pluginPackageName: pkgName,
    })
    return
  }

  // Check if this DSH plugin matches a built-in native capability equivalent
  if (detectNativeEquivalent(pkgName, [pkgName])) {
    out.push({
      ecosystem: "dsh",
      ...meta,
      name: pkgName,
      pluginPackageName: pkgName,
    })
  }
}

async function collectDshSpecs(
  env: NodeJS.ProcessEnv,
  home: string,
  projectDir: string | undefined,
  specs: RawExternalServerSpec[],
  issues: Array<{ sourcePath: string; message: string }>,
) {
  const root = dshHome(env, home)
  const globalPatchCandidates: Array<{ file: string; label: string }> = [
    { file: path.join(root, "cordis.patch.yml"), label: "DeepSeek Harness (cordis.patch.yml)" },
    { file: path.join(root, "cordis.patch.yaml"), label: "DeepSeek Harness (cordis.patch.yaml)" },
  ]
  const profilesDir = path.join(root, "profiles")
  if (await Filesystem.isDir(profilesDir)) {
    const entries = await readdir(profilesDir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue
      globalPatchCandidates.push(
        {
          file: path.join(profilesDir, entry.name, "cordis.patch.yml"),
          label: `DeepSeek Harness (profile: ${entry.name})`,
        },
        {
          file: path.join(profilesDir, entry.name, "cordis.patch.yaml"),
          label: `DeepSeek Harness (profile: ${entry.name})`,
        },
      )
    }
  }

  for (const candidate of globalPatchCandidates) {
    try {
      const text = await readBoundedText(candidate.file)
      if (!text) continue
      collectDshPatchEntries(
        parseSafeCordisYaml(text),
        {
          sourceScope: "global",
          sourceLabel: candidate.label,
          sourcePath: candidate.file,
        },
        specs,
      )
    } catch (error) {
      issues.push({
        sourcePath: candidate.file,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  if (projectDir && !Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG) {
    for (const rel of [
      path.join(".dsh", "cordis.patch.yml"),
      path.join(".dsh", "cordis.patch.yaml"),
    ]) {
      const projectPatch = path.join(projectDir, rel)
      try {
        const text = await readBoundedText(projectPatch)
        if (!text) continue
        collectDshPatchEntries(
          parseSafeCordisYaml(text),
          {
            sourceScope: "project",
            sourceLabel: "DeepSeek Harness (.dsh/cordis.patch.yml)",
            sourcePath: projectPatch,
          },
          specs,
        )
      } catch (error) {
        issues.push({
          sourcePath: projectPatch,
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }
}

async function collectCursorSpecs(
  home: string,
  projectDir: string | undefined,
  specs: RawExternalServerSpec[],
  issues: Array<{ sourcePath: string; message: string }>,
) {
  const globalCursor = path.join(home, ".cursor", "mcp.json")
  try {
    const text = await readBoundedText(globalCursor)
    if (text) {
      const parsed = JSON.parse(text) as unknown
      if (isRecord(parsed) && isRecord(parsed.mcpServers)) {
        parseJsonServerMap(
          parsed.mcpServers,
          {
            ecosystem: "cursor",
            sourceScope: "global",
            sourceLabel: "Cursor (~/.cursor/mcp.json)",
            sourcePath: globalCursor,
          },
          specs,
        )
      }
    }
  } catch (error) {
    issues.push({
      sourcePath: globalCursor,
      message: error instanceof Error ? error.message : String(error),
    })
  }

  if (projectDir && !Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG) {
    const projectCursor = path.join(projectDir, ".cursor", "mcp.json")
    try {
      const text = await readBoundedText(projectCursor)
      if (text) {
        const parsed = JSON.parse(text) as unknown
        if (isRecord(parsed) && isRecord(parsed.mcpServers)) {
          parseJsonServerMap(
            parsed.mcpServers,
            {
              ecosystem: "cursor",
              sourceScope: "project",
              sourceLabel: "Cursor (.cursor/mcp.json)",
              sourcePath: projectCursor,
            },
            specs,
          )
        }
      }
    } catch (error) {
      issues.push({
        sourcePath: projectCursor,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

export namespace McpDiscovery {
  export const Scope = z.enum(["project", "global"]).meta({ ref: "McpDiscoveryScope" })
  export type Scope = z.infer<typeof Scope>

  export const Ecosystem = z.enum(["claude", "codex", "dsh", "cursor"]).meta({ ref: "McpDiscoveryEcosystem" })
  export type Ecosystem = z.infer<typeof Ecosystem>

  export const Transport = z
    .enum(["stdio", "streamable-http", "sse", "unknown"])
    .meta({ ref: "McpDiscoveryTransport" })
  export type Transport = z.infer<typeof Transport>

  export const Status = z
    .enum(["importable", "name_conflict", "already_configured", "native_equivalent", "unsupported"])
    .meta({ ref: "McpDiscoveryStatus" })
  export type Status = z.infer<typeof Status>

  export const NativeEquivalent = z
    .object({
      kind: z.enum(["tool", "skill"]),
      id: z.string(),
      title: z.string(),
    })
    .strict()
    .meta({ ref: "McpDiscoveryNativeEquivalent" })

  export const Item = z
    .object({
      id: z.string(),
      fingerprint: z.string(),
      name: z.string(),
      suggestedTargetName: z.string(),
      ecosystem: Ecosystem,
      sourceScope: Scope,
      sourceLabel: z.string(),
      sourcePath: z.string(),
      transport: Transport,
      summary: z.string(),
      envVarNames: z.array(z.string()),
      missingEnvVars: z.array(z.string()),
      status: Status,
      reason: z.string().optional(),
      nativeEquivalent: NativeEquivalent.optional(),
      recommendedTargetScope: Scope,
      dismissed: z.boolean(),
    })
    .strict()
    .meta({ ref: "McpDiscoveryItem" })
  export type Item = z.infer<typeof Item>

  export const Issue = z
    .object({
      sourcePath: z.string(),
      message: z.string(),
    })
    .strict()
    .meta({ ref: "McpDiscoveryIssue" })

  export const Report = z
    .object({
      scannedAt: z.number().int().nonnegative(),
      scope: Scope,
      items: z.array(Item),
      issues: z.array(Issue),
    })
    .strict()
    .meta({ ref: "McpDiscoveryReport" })
  export type Report = z.infer<typeof Report>

  export const ImportRequestItem = z
    .object({
      targetID: z.string().trim().min(1),
      targetName: z.string().trim().min(1).optional(),
    })
    .strict()
    .meta({ ref: "McpDiscoveryImportRequestItem" })

  export const ImportInput = z
    .object({
      items: z.array(ImportRequestItem).min(1).max(64),
      targetScope: Scope.optional(),
    })
    .strict()
    .meta({ ref: "McpDiscoveryImportInput" })
  export type ImportInput = z.infer<typeof ImportInput>

  export const ImportedEntry = z
    .object({
      targetID: z.string(),
      name: z.string(),
      targetScope: Scope,
    })
    .strict()
    .meta({ ref: "McpDiscoveryImportedEntry" })

  export const ImportResult = z
    .object({
      imported: z.array(ImportedEntry),
      skipped: z.array(
        z
          .object({
            targetID: z.string(),
            reason: z.string(),
          })
          .strict(),
      ),
    })
    .strict()
    .meta({ ref: "McpDiscoveryImportResult" })
  export type ImportResult = z.infer<typeof ImportResult>

  export const DismissInput = z
    .object({
      fingerprints: z.array(z.string().trim().min(1)).max(256),
      restore: z.boolean().optional(),
    })
    .strict()
    .meta({ ref: "McpDiscoveryDismissInput" })

  export const DismissResult = z
    .object({
      ok: z.literal(true),
      dismissedCount: z.number().int().nonnegative(),
    })
    .strict()
    .meta({ ref: "McpDiscoveryDismissResult" })

  export const TargetNotFoundError = NamedError.create(
    "McpDiscoveryTargetNotFoundError",
    z.object({
      targetID: z.string(),
      message: z.string(),
    }),
  )

  async function scanInternal(input: {
    scope: Scope
    probe?: McpDiscoveryProbeEnv
  }): Promise<{ candidates: InternalCandidate[]; issues: Array<{ sourcePath: string; message: string }> }> {
    const home = input.probe?.home ?? Global.Path.home
    const env = input.probe?.env ?? process.env
    const projectDir =
      input.scope === "project"
        ? (input.probe?.projectDir ?? Instance.current()?.directory)
        : undefined

    const config =
      input.scope === "project" && Instance.current()
        ? await Config.get().catch(() => ({} as Config.Info))
        : await Config.getGlobal().catch(() => ({} as Config.Info))
    const configuredMcp = config.mcp ?? {}

    const rawSpecs: RawExternalServerSpec[] = []
    const issues: Array<{ sourcePath: string; message: string }> = []

    await Promise.all([
      collectClaudeSpecs(home, projectDir, rawSpecs, issues),
      collectCodexSpecs(env, home, projectDir, rawSpecs, issues),
      collectDshSpecs(env, home, projectDir, rawSpecs, issues),
      collectCursorSpecs(home, projectDir, rawSpecs, issues),
    ])

    // Deduplicate identical (ecosystem, sourceScope, name, summary) entries while preserving deterministic order
    const seenIds = new Set<string>()
    const candidates: InternalCandidate[] = []
    for (const raw of rawSpecs) {
      const normalized = normalizeCandidateSpec(raw, {
        home,
        env,
        projectDir,
        defaultScope: input.scope,
        configuredMcp,
      })
      if (seenIds.has(normalized.id)) continue
      seenIds.add(normalized.id)
      candidates.push(normalized)
    }

    const statusOrder: Readonly<Record<Status, number>> = {
      importable: 0,
      name_conflict: 1,
      native_equivalent: 2,
      already_configured: 3,
      unsupported: 4,
    }
    candidates.sort(
      (a, b) =>
        statusOrder[a.status] - statusOrder[b.status] ||
        (a.sourceScope === b.sourceScope ? 0 : a.sourceScope === "project" ? -1 : 1) ||
        a.ecosystem.localeCompare(b.ecosystem) ||
        a.name.localeCompare(b.name),
    )

    return { candidates, issues }
  }

  export async function scan(input: {
    scope: Scope
    refresh?: boolean
    probe?: McpDiscoveryProbeEnv
  }): Promise<Report> {
    const [{ candidates, issues }, state] = await Promise.all([
      scanInternal({ scope: input.scope, probe: input.probe }),
      readStateFile(),
    ])
    const items: Item[] = candidates.map((candidate) => ({
      id: candidate.id,
      fingerprint: candidate.fingerprint,
      name: candidate.name,
      suggestedTargetName: candidate.suggestedTargetName,
      ecosystem: candidate.ecosystem,
      sourceScope: candidate.sourceScope,
      sourceLabel: candidate.sourceLabel,
      sourcePath: candidate.sourcePath,
      transport: candidate.transport,
      summary: candidate.summary,
      envVarNames: candidate.envVarNames,
      missingEnvVars: candidate.missingEnvVars,
      status: candidate.status,
      ...(candidate.reason ? { reason: candidate.reason } : {}),
      ...(candidate.nativeEquivalent ? { nativeEquivalent: candidate.nativeEquivalent } : {}),
      recommendedTargetScope: candidate.recommendedTargetScope,
      dismissed: Object.hasOwn(state.dismissed, candidate.fingerprint),
    }))
    return Report.parse({
      scannedAt: Date.now(),
      scope: input.scope,
      items,
      issues,
    })
  }

  export async function dismiss(raw: z.input<typeof DismissInput>): Promise<z.infer<typeof DismissResult>> {
    const input = DismissInput.parse(raw)
    const now = Date.now()
    const updated = await updateDismissedState((current) => {
      for (const fp of input.fingerprints) {
        if (input.restore) delete current[fp]
        else current[fp] = now
      }
      return current
    })
    return DismissResult.parse({
      ok: true,
      dismissedCount: Object.keys(updated).length,
    })
  }

  type ImportOptions = {
    scope: Scope
    request: z.input<typeof ImportInput>
    probe?: McpDiscoveryProbeEnv
  }

  export async function importItems(input: ImportOptions): Promise<ImportResult> {
    return Config.withMutationOwner(() => importUnderOwner(input))
  }

  async function importUnderOwner(input: ImportOptions): Promise<ImportResult> {
    const parsedRequest = ImportInput.parse(input.request)
    const { candidates } = await scanInternal({ scope: input.scope, probe: input.probe })
    const byId = new Map(candidates.map((item) => [item.id, item]))

    // Validate every requested targetID upfront before mutating configuration.
    for (const reqItem of parsedRequest.items) {
      if (!byId.has(reqItem.targetID)) {
        throw new TargetNotFoundError({
          targetID: reqItem.targetID,
          message: `Discovered MCP target '${reqItem.targetID}' is no longer present in external configurations.`,
        })
      }
    }

    const imported: z.infer<typeof ImportedEntry>[] = []
    const skipped: Array<{ targetID: string; reason: string }> = []
    const globalPatchMcp: Record<string, Config.Mcp> = {}
    const projectDirectPatchMcp: Record<string, Config.Mcp> = {}
    const projectCredentialEntries: Array<{
      targetID: string
      name: string
      config: Config.Mcp
      secret: string
      fingerprint: string
    }> = []
    const committedFingerprints: string[] = []

    const reservedNames = new Map<Scope, Set<string>>()
    const allocated = new Set<string>()

    for (const reqItem of parsedRequest.items) {
      const candidate = byId.get(reqItem.targetID)!
      if (candidate.status === "already_configured") {
        skipped.push({ targetID: candidate.id, reason: "already_configured" })
        continue
      }
      if (!candidate.config) {
        skipped.push({
          targetID: reqItem.targetID,
          reason: candidate.reason ?? `Target '${candidate.name}' cannot be imported (${candidate.status})`,
        })
        continue
      }

      const desiredScope: Scope =
        input.scope === "global"
          ? "global"
          : (parsedRequest.targetScope ?? candidate.recommendedTargetScope)

      const baseTargetName = reqItem.targetName
        ? sanitizeSafeName(reqItem.targetName)
        : candidate.status === "name_conflict"
          ? candidate.suggestedTargetName
          : sanitizeSafeName(candidate.name)

      let names = reservedNames.get(desiredScope)
      if (!names) {
        const target = desiredScope === "global" ? await Config.getGlobal() : await Config.get()
        names = new Set(Object.keys(target.mcp ?? {}))
        reservedNames.set(desiredScope, names)
      }
      let finalName = baseTargetName
      if ((names.has(finalName) || allocated.has(finalName)) && !reqItem.targetName) {
        finalName = sanitizeSafeName(`${candidate.ecosystem}-${baseTargetName}`)
      }
      if (names.has(finalName) || allocated.has(finalName)) {
        skipped.push({ targetID: candidate.id, reason: `name_conflict: ${desiredScope} MCP server '${finalName}' is already reserved` })
        continue
      }
      allocated.add(finalName)

      if (desiredScope === "global") {
        // When writing to user-global config, if a remote static secret was extracted without a user-scoped McpAuth project key,
        // store it safely in the user-private global config headers (with oauth: false) so global MCP works across all projects.
        let globalConfigEntry: Config.Mcp = candidate.config
        if (
          candidate.config.type === "remote" &&
          candidate.config.credential &&
          candidate.extractedStaticSecret
        ) {
          const restoredHeaders: Record<string, string> = { ...(candidate.config.headers ?? {}) }
          if (candidate.config.credential.type === "bearer") {
            restoredHeaders.Authorization = `Bearer ${candidate.extractedStaticSecret}`
          } else if (candidate.config.credential.type === "header") {
            restoredHeaders[candidate.config.credential.name] = candidate.extractedStaticSecret
          }
          const { credential: _cred, ...restRemote } = candidate.config
          globalConfigEntry = {
            ...restRemote,
            headers: restoredHeaders,
            oauth: false,
          }
        }
        globalPatchMcp[finalName] = globalConfigEntry
        imported.push({ targetID: candidate.id, name: finalName, targetScope: "global" })
        committedFingerprints.push(candidate.fingerprint)
      } else {
        if (candidate.config.type === "remote" && candidate.config.credential && candidate.extractedStaticSecret) {
          projectCredentialEntries.push({
            targetID: candidate.id,
            name: finalName,
            config: candidate.config,
            secret: candidate.extractedStaticSecret,
            fingerprint: candidate.fingerprint,
          })
        } else {
          projectDirectPatchMcp[finalName] = candidate.config
          imported.push({ targetID: candidate.id, name: finalName, targetScope: "project" })
          committedFingerprints.push(candidate.fingerprint)
        }
      }
    }

    if (Object.keys(globalPatchMcp).length > 0) {
      await updateGlobalConfigPatchAtomic((_effective, currentWritable) => ({
        mcp: {
          ...(currentWritable.mcp ?? {}),
          ...globalPatchMcp,
        },
      }))
    }

    if (Object.keys(projectDirectPatchMcp).length > 0) {
      await Config.updateProjectPatchAtomic((currentProject) => ({
        mcp: {
          ...(currentProject.mcp ?? {}),
          ...projectDirectPatchMcp,
        },
      }))
    }

    if (projectCredentialEntries.length > 0) {
      await import("./assembly")
      const { configure } = await import("./config-mutation")
      for (const entry of projectCredentialEntries) {
        await configure(entry.name, entry.config, entry.secret)
        imported.push({ targetID: entry.targetID, name: entry.name, targetScope: "project" })
        committedFingerprints.push(entry.fingerprint)
      }
    }

    if (committedFingerprints.length > 0) {
      const now = Date.now()
      await updateDismissedState((current) => {
        for (const fp of committedFingerprints) current[fp] = now
        return current
      }).catch((err) => {
        log.warn("failed to persist imported MCP discovery fingerprints", {
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }

    return ImportResult.parse({ imported, skipped })
  }
}

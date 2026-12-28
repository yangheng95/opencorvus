import { mcpConfigIdentity, redactRemoteUrlSummary } from "./identity"
import * as DiscoveryContracts from "./discovery-contracts"
import { stat } from "node:fs/promises"
import { statSync } from "node:fs"
import { resolveExecutableFile } from "@/util/which"
import path from "node:path"
import z from "zod"
import { isConversationMcpRef } from "@opencorvus-ai/util/conversation-mcp-ref"
import { Config } from "@/config/config"
import { expandHomePath } from "@/util/external-homes"
import { canonicalDigestSource } from "@/util/canonical-digest"
import { Filesystem } from "@/util/filesystem"
import { inlineCredential, isEnvReferenceTemplate, redactCommandArgs } from "@/util/inline-credential"
import { ProviderError } from "@/provider/error"
import { extractProcessEnvVarFromJsExpr, isCordisJsTagValue } from "@/util/safe-cordis-yaml"


const MAX_EXTERNAL_MCP_CONFIG_BYTES = 256 * 1024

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

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export async function readBoundedText(filePath: string): Promise<string | undefined> {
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

export function sanitizeSafeName(rawName: string): string {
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

export function redactCommandPreview(command: readonly string[]): string {
  if (command.length === 0) return ""
  const exe = path.basename(command[0]!) || command[0]!
  const redacted = redactCommandArgs(command, { redactEnvRefs: true })
  const safeArgs = redacted.slice(1, 5)
  if (redacted.length - 1 > safeArgs.length) safeArgs.push("…")
  return [exe, ...safeArgs].join(" ")
}

export { redactRemoteUrlSummary }

export const LocalCommandIssue = z.strictObject({
  code: z.enum(["missing_executable", "invalid_executable", "missing_resource", "invalid_resource"]),
  argumentIndex: z.number().int().nonnegative(),
})

/** Inspect literal local paths without executing a command or exposing its arguments. */
export function localCommandIssues(command: readonly string[], cwd: string, env: NodeJS.ProcessEnv) {
  const issues: z.infer<typeof LocalCommandIssue>[] = []
  for (const [argumentIndex, argument] of command.entries()) {
    const executable = argumentIndex === 0
    const value = executable ? argument : argument.replace(/^--?[^=]+=/, "")
    if (isEnvReferenceTemplate(value) || /^[\\/]{2}/.test(value)) continue
    const explicit = path.isAbsolute(value) || /^\.\.?[\\/]/.test(value)
    if (!executable && !explicit) continue
    const resource = explicit ? path.resolve(cwd, value) : value
    try {
      if (executable && resolveExecutableFile(resource, env)) continue
      const entry = explicit ? statSync(resource, { throwIfNoEntry: false }) : undefined
      if (executable) {
        issues.push({ argumentIndex, code: entry ? "invalid_executable" : "missing_executable" })
      } else if (!entry) {
        issues.push({ argumentIndex, code: "missing_resource" })
      } else if (!entry.isFile() && !entry.isDirectory()) {
        issues.push({ argumentIndex, code: "invalid_resource" })
      }
    } catch {
      issues.push({ argumentIndex, code: executable ? "invalid_executable" : "invalid_resource" })
    }
  }
  return issues
}

export function detectNativeEquivalent(
  name: string,
  packageOrCommandHints: readonly string[],
): z.infer<typeof DiscoveryContracts.NativeEquivalent> | undefined {
  const haystack = [name, ...packageOrCommandHints].join(" ")
  for (const rule of NATIVE_EQUIVALENT_RULES) {
    if (rule.pattern.test(haystack)) {
      return { kind: rule.kind, id: rule.id, title: rule.title }
    }
  }
  return undefined
}

export interface InternalCandidate {
  id: string
  fingerprint: string
  name: string
  suggestedTargetName: string
  ecosystem: z.infer<typeof DiscoveryContracts.Ecosystem>
  sourceScope: "global" | "project"
  sourceLabel: string
  sourcePath: string
  transport: z.infer<typeof DiscoveryContracts.Transport>
  summary: string
  envVarNames: string[]
  missingEnvVars: string[]
  status: z.infer<typeof DiscoveryContracts.Status>
  reason?: string
  nativeEquivalent?: z.infer<typeof DiscoveryContracts.NativeEquivalent>
  recommendedTargetScope: "global" | "project"
  config?: Config.Mcp
  extractedStaticSecret?: string
}

export interface RawExternalServerSpec {
  ecosystem: z.infer<typeof DiscoveryContracts.Ecosystem>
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

// The only static credential owner is the project's remote MCP credential slot.
// Apply this to the selected destination on both review and the import rescan.
function credentialIssue(config: Config.Mcp, scope: DiscoveryContracts.Scope) {
  if (config.type === "local") {
    const safe = redactCommandArgs(config.command)
    if (safe.some((arg, i) => arg !== config.command[i]) ||
      Object.entries(config.environment ?? {}).some(([key, value]) =>
        value && !isEnvReferenceTemplate(value) && (ProviderError.isCredentialKey(key) || inlineCredential.test(value)))) {
      return "Static command or environment credentials require environment references."
    }
    return
  }
  if (config.credential && scope === "global") {
    return "Global MCP imports cannot store static credentials. Use project scope or an environment reference."
  }
  const url = URL.parse(config.url)
  if (url && (url.username || url.password || [...url.searchParams].some(([key, value]) =>
    value && ProviderError.isSensitiveURLQueryParam(key) && !isEnvReferenceTemplate(value)))) {
    return "Static URL credentials cannot be imported. Use an environment reference."
  }
}

export function normalizeCandidateSpec(
  raw: RawExternalServerSpec,
  input: {
    home: string
    env: NodeJS.ProcessEnv
    projectDir?: string
    defaultScope: "global" | "project"
    targetScope?: DiscoveryContracts.Scope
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
    input.defaultScope === "global" ? "global" : input.targetScope ?? raw.sourceScope

  const envVarSet = new Set<string>()
  const missingEnvSet = new Set<string>()

  const buildResult = (partial: {
    transport: z.infer<typeof DiscoveryContracts.Transport>
    summary: string
    status: z.infer<typeof DiscoveryContracts.Status>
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
    const sourceID = canonicalDigestSource("mcp-discovery-target-v1", {
      ecosystem: raw.ecosystem,
      sourceScope: raw.sourceScope,
      sourcePath: Filesystem.normalizeForCompare(raw.sourcePath),
      name: raw.name,
    }).sha256.slice(0, 24)
    const revision = canonicalDigestSource("mcp-discovery-definition-v1", {
      sourceID,
      source: JSON.stringify(raw),
      definition: partial.config ? mcpConfigIdentity(partial.config) : null,
      dependencies: envVarNames.map(name => [name, input.env[name] ?? null]),
    }).sha256
    const id = sourceID + "." + revision
    const fingerprint = canonicalDigestSource("mcp-discovery-fingerprint-v2", { id }).sha256
    const issue = partial.config && credentialIssue(partial.config, recommendedTargetScope)
    if (issue) partial = { transport: partial.transport, summary: partial.summary, status: "unsupported", reason: issue }
    if (partial.config?.type === "local") {
      const resources = localCommandIssues(partial.config.command, input.projectDir ?? path.dirname(raw.sourcePath), {
        ...input.env, ...partial.config.environment,
      })
      if (resources.length) partial.reason = [
        partial.reason,
        ...resources.map(item => "command[" + item.argumentIndex + "] " + item.code),
      ].filter(Boolean).join(", ")
    }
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
    const extraSensitiveHeaders: string[] = []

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
        // Literal header value: extract static Authorization Bearer or X-API-Key into credential store descriptor.
        // Never allow secondary sensitive headers to fall through into plaintext headers.
        const isAuthorizationHeader = headerName.toLowerCase() === "authorization"
        const isSensitiveHeader = ProviderError.isCredentialKey(headerName) || /api[-_]?key|token|secret|auth/i.test(headerName)
        const bearerMatch = /^Bearer\s+(\S+)$/i.exec(rawVal.trim())
        if (isAuthorizationHeader && bearerMatch) {
          if (!staticCredential) {
            staticCredential = { type: "bearer" }
            extractedStaticSecret = bearerMatch[1]!
          } else {
            extraSensitiveHeaders.push(headerName)
          }
          continue
        }
        if (isSensitiveHeader) {
          if (!staticCredential) {
            staticCredential = { type: "header", name: headerName }
            extractedStaticSecret = rawVal.trim()
          } else {
            extraSensitiveHeaders.push(headerName)
          }
          continue
        }
        headers[headerName] = rawVal
      }
    }

    if (extraSensitiveHeaders.length > 0) {
      return buildResult({
        transport,
        summary,
        status: "unsupported",
        reason: `Multiple static authentication headers (${extraSensitiveHeaders.join(", ")}) cannot be stored in a single credential slot; configure them via {env:VAR} placeholders instead.`,
      })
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

    const identity = mcpConfigIdentity(remoteConfig)
    const existingSameSignature = Object.values(input.configuredMcp).some(entry => mcpConfigIdentity(entry) === identity)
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

    const commandArray: [string, ...string[]] = [executable, ...resolvedArgs]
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

    const identity = mcpConfigIdentity(localConfig)
    const existingSameSignature = Object.values(input.configuredMcp).some(entry => mcpConfigIdentity(entry) === identity)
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

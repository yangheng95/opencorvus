import path from "node:path"
import z from "zod"
import { Global } from "@/global"
import { resolveCanonicalPathSync } from "@/sandbox"
import { Filesystem } from "@/util/filesystem"
import { safeStringify } from "@/util/log-safety"
import { normalizeExecutableName, shellCommandAnalysis } from "./shell-scope"
import { parsePermissionRuleParts, PermissionRuleStringSchema } from "./mode"

const PermissionRulesConfigSchema = z
  .object({
    allow: z.array(PermissionRuleStringSchema).optional(),
    ask: z.array(PermissionRuleStringSchema).optional(),
    deny: z.array(PermissionRuleStringSchema).optional(),
  })
  .strict()

export type PermissionRulesConfig = z.infer<typeof PermissionRulesConfigSchema>

type PermissionRuleOutcome =
  | { decision: "deny"; rule: string; reason: string }
  | { decision: "ask"; rule: string; reason: string }
  | { decision: "allow"; rule: string; reason: string }
  | { decision: "none" }

interface ParsedPermissionRule {
  raw: string
  toolPattern: string
  specifier?: string
}

const TOOL_ALIASES: Readonly<Record<string, string>> = {
  bash: "bash",
  shell: "bash",
  read: "read",
  edit: "edit",
  write: "write",
  applypatch: "apply_patch",
  apply_patch: "apply_patch",
  webfetch: "webfetch",
  websearch: "websearch",
  glob: "glob",
  grep: "search_code",
  search_code: "search_code",
  list: "list",
  ls: "list",
  process: "process",
  code_intel: "code_intel",
  codeintel: "code_intel",
  run_script: "run_script",
  runscript: "run_script",
  vision_inspect: "vision_inspect",
  visioninspect: "vision_inspect",
}

function normalizeToolPattern(rawTool: string): string {
  const trimmed = rawTool.trim()
  const lower = trimmed.toLowerCase()
  return Object.hasOwn(TOOL_ALIASES, lower) ? TOOL_ALIASES[lower]! : lower
}

function parsePermissionRule(raw: string): ParsedPermissionRule | undefined {
  const parsed = parsePermissionRuleParts(raw)
  if (!parsed) return undefined
  return {
    raw: parsed.raw,
    toolPattern: normalizeToolPattern(parsed.tool),
    specifier: parsed.specifier,
  }
}

const MAX_COMPILED_GLOB_CACHE = 512
const compiledGlobCache = new Map<string, RegExp>()

function globToRegExp(pattern: string, options?: { pathMode?: boolean }): RegExp {
  const pathMode = options?.pathMode === true
  const cacheKey = `${pathMode ? "p" : "g"}\0${pattern}`
  const cached = compiledGlobCache.get(cacheKey)
  if (cached) {
    compiledGlobCache.delete(cacheKey)
    compiledGlobCache.set(cacheKey, cached)
    return cached
  }
  let out = "^"
  let i = 0
  while (i < pattern.length) {
    const ch = pattern[i]!
    if (ch === "*") {
      let stars = 0
      while (pattern[i] === "*") {
        stars += 1
        i += 1
      }
      if (pathMode) {
        if (stars >= 2) {
          if (pattern[i] === "/") {
            out += "(?:.*/)?"
            i += 1
          } else {
            out += ".*"
          }
        } else {
          out += "[^/]*"
        }
      } else {
        out += ".*"
      }
      continue
    }
    if (ch === "?") {
      out += pathMode ? "[^/]" : "."
      i += 1
      continue
    }
    if (/[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`
    } else {
      out += ch
    }
    i += 1
  }
  out += "$"
  const compiled = new RegExp(out, "i")
  compiledGlobCache.set(cacheKey, compiled)
  if (compiledGlobCache.size > MAX_COMPILED_GLOB_CACHE) {
    const oldest = compiledGlobCache.keys().next().value
    if (oldest !== undefined) compiledGlobCache.delete(oldest)
  }
  return compiled
}

function matchesToolName(toolPattern: string, toolName: string): boolean {
  const actual = normalizeToolPattern(toolName)
  if (toolPattern === "*") return true
  if (!toolPattern.includes("*") && !toolPattern.includes("?")) {
    return toolPattern === actual
  }
  return globToRegExp(toolPattern).test(actual)
}

function toPosixPath(value: string): string {
  return value.replaceAll("\\", "/")
}

interface ResolvedTargetPathCandidates {
  readonly pathCandidates: readonly string[]
  readonly basenames: readonly string[]
}

function resolveTargetPathCandidates(
  targetPaths: readonly string[],
  workspaceRoot?: string,
): ResolvedTargetPathCandidates[] {
  const resolvedWorkspace = workspaceRoot
    ? Filesystem.normalizeWindowsPath(path.resolve(Filesystem.windowsPath(workspaceRoot)))
    : undefined
  const canonicalWorkspace = resolvedWorkspace ? resolveCanonicalPathSync(resolvedWorkspace) : undefined
  return targetPaths.map((targetPath) => {
    const translatedTarget = Filesystem.windowsPath(targetPath)
    const resolvedTarget = Filesystem.normalizeWindowsPath(
      resolvedWorkspace && !path.isAbsolute(translatedTarget)
        ? path.resolve(resolvedWorkspace, translatedTarget)
        : path.resolve(translatedTarget),
    )
    const canonicalTarget = resolveCanonicalPathSync(resolvedTarget)
    const pathCandidates = new Set<string>()
    const basenames = new Set<string>()
    const addCandidates = (absPath: string, root?: string) => {
      const posixAbs = toPosixPath(absPath)
      pathCandidates.add(posixAbs.replace(/^\.\//, ""))
      basenames.add(path.posix.basename(posixAbs))
      if (root) {
        const rel = toPosixPath(path.relative(root, absPath))
        if (rel && Filesystem.contains(root, absPath) && !path.isAbsolute(rel)) {
          pathCandidates.add(rel.replace(/^\.\//, ""))
        }
      }
    }
    addCandidates(resolvedTarget, resolvedWorkspace)
    addCandidates(canonicalTarget, canonicalWorkspace)
    return {
      pathCandidates: [...pathCandidates],
      basenames: [...basenames],
    }
  })
}

function expandRulePathSpecifiers(specifier: string): string[] {
  const trimmed = specifier.trim()
  if (trimmed === "~" || trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    const rawHome = Filesystem.normalizeWindowsPath(Filesystem.windowsPath(Global.Path.home))
    const homes = [rawHome]
    try {
      const canonicalHome = resolveCanonicalPathSync(rawHome)
      if (canonicalHome && canonicalHome !== rawHome) homes.push(canonicalHome)
    } catch {}
    return [
      ...new Set(
        homes.map((home) => toPosixPath(Filesystem.expandHomePrefix(trimmed, home)).replace(/^\.\//, "")),
      ),
    ]
  }
  return [toPosixPath(Filesystem.windowsPath(trimmed)).replace(/^\.\//, "")]
}

function matchesResolvedPathRule(specifier: string, resolved: ResolvedTargetPathCandidates): boolean {
  for (const normalizedSpec of expandRulePathSpecifiers(specifier)) {
    const regex = globToRegExp(normalizedSpec, { pathMode: true })
    for (const candidate of resolved.pathCandidates) {
      if (regex.test(candidate)) return true
    }
    if (!normalizedSpec.includes("/")) {
      for (const basename of resolved.basenames) {
        if (regex.test(basename)) return true
      }
    }
  }
  return false
}

function matchesBashCommandText(specifier: string, commandText: string): boolean {
  const spec = specifier.trim()
  const cmd = commandText.trim()
  if (!spec || !cmd) return false
  if (spec === "*") return true
  // Claude Code / Codex prefix syntax: "git status:*" matches "git status" and "git status --short".
  if (spec.endsWith(":*")) {
    const prefix = spec.slice(0, -2).trim().replace(/\s+/g, " ")
    if (!prefix) return true
    const lowerCmd = cmd.replace(/\s+/g, " ").toLowerCase()
    const lowerPrefix = prefix.toLowerCase()
    return lowerCmd === lowerPrefix || lowerCmd.startsWith(`${lowerPrefix} `)
  }
  if (spec.includes("*") || spec.includes("?")) {
    return globToRegExp(spec).test(cmd)
  }
  return cmd.toLowerCase() === spec.toLowerCase()
}

function matchesWebFetchRule(specifier: string, urlValue: string): boolean {
  const spec = specifier.trim()
  if (!spec) return true
  try {
    const parsed = new URL(urlValue)
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, "")
    if (spec.toLowerCase().startsWith("domain:")) {
      const pattern = spec.slice("domain:".length).trim().toLowerCase().replace(/\.+$/, "")
      if (!pattern) return false
      if (pattern.startsWith("*.")) {
        const suffix = pattern.slice(2)
        if (!suffix) return false
        return host.length > suffix.length + 1 && host.endsWith(`.${suffix}`)
      }
      return host === pattern
    }
    return globToRegExp(spec).test(urlValue)
  } catch {
    return globToRegExp(spec).test(urlValue)
  }
}

interface PermissionRuleEvaluationInput {
  toolName: string
  args: unknown
  scope?: Record<string, unknown>
  workspaceRoot?: string
}

function extractPaths(input: PermissionRuleEvaluationInput): string[] {
  const paths: string[] = []
  const resource =
    input.scope && typeof input.scope.resource === "object" && input.scope.resource !== null
      ? (input.scope.resource as Record<string, unknown>)
      : undefined
  if (resource && Array.isArray(resource.paths)) {
    for (const item of resource.paths) {
      if (typeof item === "string" && item.trim()) paths.push(item)
    }
  }
  const args =
    input.args && typeof input.args === "object" && !Array.isArray(input.args)
      ? (input.args as Record<string, unknown>)
      : undefined
  if (args) {
    for (const key of ["filePath", "file_path", "path", "targetPath", "comparePath", "workdir"]) {
      const value = args[key]
      if (typeof value === "string" && value.trim()) paths.push(value)
    }
    if (Array.isArray(args.files)) {
      for (const entry of args.files) {
        if (typeof entry === "string" && entry.trim()) {
          paths.push(entry)
        } else if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          const candidate = (entry as Record<string, unknown>).filePath
          if (typeof candidate === "string" && candidate.trim()) paths.push(candidate)
        }
      }
    }
    if (typeof args.patchText === "string") {
      for (const match of args.patchText.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)) {
        const matched = match[1]?.trim()
        if (matched) paths.push(matched)
      }
    }
  }
  return [...new Set(paths)]
}

function extractCommand(input: PermissionRuleEvaluationInput): string | undefined {
  const args =
    input.args && typeof input.args === "object" && !Array.isArray(input.args)
      ? (input.args as Record<string, unknown>)
      : undefined
  if (args && typeof args.command === "string" && args.command.trim()) {
    return args.command
  }
  const resource =
    input.scope && typeof input.scope.resource === "object" && input.scope.resource !== null
      ? (input.scope.resource as Record<string, unknown>)
      : undefined
  if (resource && typeof resource.command === "string" && resource.command.trim()) {
    return resource.command
  }
  return undefined
}

function extractUrl(input: PermissionRuleEvaluationInput): string | undefined {
  const args =
    input.args && typeof input.args === "object" && !Array.isArray(input.args)
      ? (input.args as Record<string, unknown>)
      : undefined
  if (args && typeof args.url === "string" && args.url.trim()) return args.url
  const resource =
    input.scope && typeof input.scope.resource === "object" && input.scope.resource !== null
      ? (input.scope.resource as Record<string, unknown>)
      : undefined
  if (resource && typeof resource.endpoint === "string" && resource.endpoint.trim()) return resource.endpoint
  return undefined
}

interface NonBashEvaluationContext {
  readonly normalizedTool: string
  resolvedPaths?: ResolvedTargetPathCandidates[]
  extractedUrl?: string | null
  serializedArgs?: string
}

function matchNonBashRule(
  rule: ParsedPermissionRule,
  input: PermissionRuleEvaluationInput,
  mode: "any" | "all",
  evalContext: NonBashEvaluationContext,
): boolean {
  if (!matchesToolName(rule.toolPattern, input.toolName)) return false
  if (!rule.specifier) return true
  const tool = evalContext.normalizedTool
  if (
    tool === "read" ||
    tool === "vision_inspect" ||
    tool === "edit" ||
    tool === "write" ||
    tool === "apply_patch" ||
    tool === "glob" ||
    tool === "search_code" ||
    tool === "list" ||
    tool === "code_intel"
  ) {
    if (evalContext.resolvedPaths === undefined) {
      const paths = extractPaths(input)
      evalContext.resolvedPaths = paths.length > 0 ? resolveTargetPathCandidates(paths, input.workspaceRoot) : []
    }
    if (evalContext.resolvedPaths.length === 0) return false
    return mode === "all"
      ? evalContext.resolvedPaths.every((resolved) => matchesResolvedPathRule(rule.specifier!, resolved))
      : evalContext.resolvedPaths.some((resolved) => matchesResolvedPathRule(rule.specifier!, resolved))
  }
  if (tool === "webfetch") {
    if (evalContext.extractedUrl === undefined) {
      evalContext.extractedUrl = extractUrl(input) ?? null
    }
    if (!evalContext.extractedUrl) return false
    return matchesWebFetchRule(rule.specifier, evalContext.extractedUrl)
  }
  if (evalContext.serializedArgs === undefined) {
    evalContext.serializedArgs = safeStringify(input.args ?? {})
  }
  return globToRegExp(rule.specifier).test(evalContext.serializedArgs)
}

async function evaluateBashRules(
  rules: { deny: ParsedPermissionRule[]; ask: ParsedPermissionRule[]; allow: ParsedPermissionRule[] },
  command: string,
  shell?: string,
): Promise<PermissionRuleOutcome> {
  const bashDeny = rules.deny.filter((r) => matchesToolName(r.toolPattern, "bash"))
  const bashAsk = rules.ask.filter((r) => matchesToolName(r.toolPattern, "bash"))
  const bashAllow = rules.allow.filter((r) => matchesToolName(r.toolPattern, "bash"))

  if (bashDeny.length === 0 && bashAsk.length === 0 && bashAllow.length === 0) {
    return { decision: "none" }
  }

  let subcommands: Array<{ raw: string; restrictiveCandidates: string[]; allowCandidates: string[] }> = []
  let astParsed = false
  let hasFileWriteRedirect = false
  try {
    const analysis = await shellCommandAnalysis(command, { shell })
    subcommands = analysis.invocations
      .map((inv) => {
        const raw = [inv.executable, ...inv.arguments].join(" ").trim()
        const normalizedExe = normalizeExecutableName(inv.executable)
        const normalized = [normalizedExe, ...inv.arguments].join(" ").trim()
        const hasDirectoryPrefix = inv.executable.includes("/") || inv.executable.includes("\\")
        const restrictiveCandidates = normalized && normalized !== raw ? [raw, normalized] : raw ? [raw] : []
        const allowCandidates =
          !hasDirectoryPrefix && normalized && normalized !== raw ? [raw, normalized] : raw ? [raw] : []
        return { raw, restrictiveCandidates, allowCandidates }
      })
      .filter((entry) => entry.raw.length > 0)
    hasFileWriteRedirect = analysis.hasFileWriteRedirect
    astParsed = true
  } catch {
    const trimmed = command.trim()
    subcommands = trimmed ? [{ raw: trimmed, restrictiveCandidates: [trimmed], allowCandidates: [trimmed] }] : []
  }

  // 1. Deny always wins: match full command OR any individual AST sub-command
  //    (including executable-normalized forms so `/usr/bin/rm` or `git.exe` cannot bypass deny rules).
  for (const rule of bashDeny) {
    if (!rule.specifier) {
      return { decision: "deny", rule: rule.raw, reason: `Denied by permission rule '${rule.raw}'` }
    }
    if (matchesBashCommandText(rule.specifier, command)) {
      return { decision: "deny", rule: rule.raw, reason: `Denied by permission rule '${rule.raw}'` }
    }
    for (const sub of subcommands) {
      if (sub.restrictiveCandidates.some((candidate) => matchesBashCommandText(rule.specifier!, candidate))) {
        return { decision: "deny", rule: rule.raw, reason: `Denied sub-command '${sub.raw}' by permission rule '${rule.raw}'` }
      }
    }
  }

  // 2. Ask wins over allow: any matching sub-command or full command forces operator prompt.
  for (const rule of bashAsk) {
    if (!rule.specifier) {
      return { decision: "ask", rule: rule.raw, reason: `Confirmation required by permission rule '${rule.raw}'` }
    }
    if (matchesBashCommandText(rule.specifier, command)) {
      return { decision: "ask", rule: rule.raw, reason: `Confirmation required by permission rule '${rule.raw}'` }
    }
    for (const sub of subcommands) {
      if (sub.restrictiveCandidates.some((candidate) => matchesBashCommandText(rule.specifier!, candidate))) {
        return { decision: "ask", rule: rule.raw, reason: `Confirmation required for '${sub.raw}' by permission rule '${rule.raw}'` }
      }
    }
  }

  // 3. Allow requires AST-parsed sub-commands where EVERY sub-command matches an allow rule
  //    (prevents `git status && evil_cmd` from auto-allowing just because `git status` matched).
  //    Commands with file-write redirections (`>`, `>>`, `>|`, `&>`, `&>>`, `<>`) cannot be
  //    auto-allowed by a command prefix rule like `Bash(git status:*)` — they require either a
  //    blanket `Bash` allow rule or an explicit non-wildcard exact command match.
  if (bashAllow.length > 0 && astParsed && subcommands.length > 0) {
    if (hasFileWriteRedirect) {
      const explicitAllow = bashAllow.find(
        (rule) =>
          !rule.specifier ||
          (!rule.specifier.includes("*") &&
            !rule.specifier.includes("?") &&
            matchesBashCommandText(rule.specifier, command)),
      )
      if (explicitAllow) {
        return {
          decision: "allow",
          rule: explicitAllow.raw,
          reason: `Allowed by permission rule(s): ${explicitAllow.raw}`,
        }
      }
      return { decision: "none" }
    }
    const matchedRules: string[] = []
    let allAllowed = true
    for (const sub of subcommands) {
      const matched = bashAllow.find(
        (rule) =>
          !rule.specifier || sub.allowCandidates.some((candidate) => matchesBashCommandText(rule.specifier!, candidate)),
      )
      if (!matched) {
        allAllowed = false
        break
      }
      matchedRules.push(matched.raw)
    }
    if (allAllowed) {
      const summaryRule = [...new Set(matchedRules)].join(", ")
      return {
        decision: "allow",
        rule: summaryRule,
        reason: `Allowed by permission rule(s): ${summaryRule}`,
      }
    }
  }

  return { decision: "none" }
}

async function evaluatePermissionRules(
  config: PermissionRulesConfig | undefined,
  input: PermissionRuleEvaluationInput,
): Promise<PermissionRuleOutcome> {
  if (!config) return { decision: "none" }
  const deny = (config.deny ?? []).map(parsePermissionRule).filter((r): r is ParsedPermissionRule => Boolean(r))
  const ask = (config.ask ?? []).map(parsePermissionRule).filter((r): r is ParsedPermissionRule => Boolean(r))
  const allow = (config.allow ?? []).map(parsePermissionRule).filter((r): r is ParsedPermissionRule => Boolean(r))
  if (deny.length === 0 && ask.length === 0 && allow.length === 0) return { decision: "none" }

  const tool = normalizeToolPattern(input.toolName)
  if (tool === "bash") {
    const command = extractCommand(input)
    if (command) {
      const resource = input.scope?.resource
      const shell = resource && typeof resource === "object" && "shell" in resource && typeof resource.shell === "string"
        ? resource.shell : undefined
      return evaluateBashRules({ deny, ask, allow }, command, shell)
    }
  }

  // Strict precedence: deny > ask > allow
  const evalContext: NonBashEvaluationContext = { normalizedTool: tool }
  for (const rule of deny) {
    if (matchNonBashRule(rule, input, "any", evalContext)) {
      return { decision: "deny", rule: rule.raw, reason: `Denied by permission rule '${rule.raw}'` }
    }
  }
  for (const rule of ask) {
    if (matchNonBashRule(rule, input, "any", evalContext)) {
      return { decision: "ask", rule: rule.raw, reason: `Confirmation required by permission rule '${rule.raw}'` }
    }
  }
  for (const rule of allow) {
    if (matchNonBashRule(rule, input, "all", evalContext)) {
      return { decision: "allow", rule: rule.raw, reason: `Allowed by permission rule '${rule.raw}'` }
    }
  }
  return { decision: "none" }
}

export const PermissionPolicyRules = {
  Schema: PermissionRulesConfigSchema,
  parsePermissionRule,
  evaluatePermissionRules,
}

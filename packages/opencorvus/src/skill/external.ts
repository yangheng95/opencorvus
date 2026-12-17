import { createHash } from "node:crypto"
import { readdir, stat } from "node:fs/promises"
import path from "node:path"
import { reservedCoreToolIDs } from "@/agent/tool-pool-data"
import { ConfigMarkdown } from "@/config/markdown"
import { Global } from "@/global"
import {
  EXTERNAL_PROJECT_DIRS,
  ExternalSkillEcosystem,
  claudeHome,
  codexHome,
  dshAgentsHome,
  dshHome,
  ecosystemForDirectoryName,
  expandHomePath,
  inferExternalEcosystemFromPath,
  isExternalSkillLocation,
  resolveExternalEnvHome,
} from "@/util/external-homes"
import { Filesystem } from "@/util/filesystem"
import { Glob } from "@/util/glob"
import { parseSafeCordisYaml } from "@/util/safe-cordis-yaml"
import { sliceUtf16 } from "@/util/utf8"
import { SkillNameSchema } from "./name"
import { SkillPlatform } from "./platform"

export {
  EXTERNAL_PROJECT_DIRS,
  ExternalSkillEcosystem,
  claudeHome,
  codexHome,
  dshAgentsHome,
  dshHome,
  ecosystemForDirectoryName,
  expandHomePath,
  inferExternalEcosystemFromPath,
  isExternalSkillLocation,
  resolveExternalEnvHome,
}

export const MAX_EXTERNAL_SKILL_FILE_BYTES = 256 * 1024
const MAX_EXTERNAL_COMPANION_YAML_BYTES = 64 * 1024
export const MAX_EXTERNAL_SKILL_DESCRIPTION_CHARS = 240
const MAX_COMPATIBILITY_CHARS = 500
const MAX_DIGEST_SUPPORTING_FILES = 64

const ECOSYSTEM_PRIORITY: Readonly<Record<ExternalSkillEcosystem, number>> = {
  agents: 0,
  claude: 1,
  codex: 2,
  dsh: 3,
}

const EXTERNAL_TOOL_NAME_MAP: Readonly<Record<string, string>> = {
  bash: "bash",
  shell: "bash",
  terminal: "bash",
  run_command: "bash",
  read: "read",
  readfile: "read",
  read_file: "read",
  view: "read",
  edit: "edit",
  editfile: "edit",
  edit_file: "edit",
  multiedit: "edit",
  multi_edit: "edit",
  str_replace: "edit",
  str_replace_editor: "edit",
  notebookedit: "edit",
  notebook_edit: "edit",
  write: "write",
  writefile: "write",
  write_file: "write",
  create_file: "write",
  apply_patch: "apply_patch",
  applypatch: "apply_patch",
  patch: "apply_patch",
  grep: "search_code",
  ripgrep: "search_code",
  search_code: "search_code",
  ls: "list",
  list: "list",
  listdir: "list",
  list_dir: "list",
  glob: "glob",
  find_files: "glob",
  find_by_name: "glob",
  webfetch: "webfetch",
  web_fetch: "webfetch",
  fetch: "webfetch",
  websearch: "websearch",
  web_search: "websearch",
  todo: "todo",
  todowrite: "todo",
  todo_write: "todo",
  todoread: "todo",
  todo_read: "todo",
  task: "delegate_agent",
  agent: "delegate_agent",
  subagent: "delegate_agent",
  delegate_agent: "delegate_agent",
  question: "question",
  askuserquestion: "question",
  ask_user_question: "question",
  ask_question: "question",
}

const REPAIRABLE_FRONTMATTER_KEYS = new Set([
  "name",
  "description",
  "whenToUse",
  "when_to_use",
  "argument-hint",
  "argument_hint",
  "allowed-tools",
  "allowed_tools",
  "license",
  "compatibility",
  "model",
  "version",
])

async function readBoundedUtf8(filePath: string, maxBytes: number): Promise<string | undefined> {
  const fileStat = await stat(filePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined
    throw error
  })
  if (!fileStat || !fileStat.isFile() || fileStat.size > maxBytes) return undefined
  const text = await Filesystem.readText(filePath)
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

function collectCustomSkillDirsFromDshNode(node: unknown, out: string[]): void {
  if (!node) return
  if (Array.isArray(node)) {
    for (const item of node) collectCustomSkillDirsFromDshNode(item, out)
    return
  }
  if (typeof node !== "object") return
  const record = node as Record<string, unknown>
  if (Array.isArray(record.customSkillDirs)) {
    for (const dir of record.customSkillDirs) {
      if (typeof dir === "string" && dir.trim()) out.push(dir.trim())
    }
  }
  if (record.config && typeof record.config === "object") {
    collectCustomSkillDirsFromDshNode(record.config, out)
  }
  if (record.skills && typeof record.skills === "object") {
    collectCustomSkillDirsFromDshNode(record.skills, out)
  }
  if (record.plugins && (Array.isArray(record.plugins) || typeof record.plugins === "object")) {
    collectCustomSkillDirsFromDshNode(record.plugins, out)
  }
}

export async function discoverDshCustomSkillDirs(
  dshRoot: string,
  home = Global.Path.home,
): Promise<string[]> {
  if (!(await Filesystem.isDir(dshRoot))) return []
  const candidates: string[] = [
    path.join(dshRoot, "config.yaml"),
    path.join(dshRoot, "config.yml"),
    path.join(dshRoot, "cordis.patch.yml"),
    path.join(dshRoot, "cordis.patch.yaml"),
  ]
  const profilesRoot = path.join(dshRoot, "profiles")
  if (await Filesystem.isDir(profilesRoot)) {
    const entries = await readdir(profilesRoot, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      candidates.push(
        path.join(profilesRoot, entry.name, "cordis.patch.yml"),
        path.join(profilesRoot, entry.name, "cordis.patch.yaml"),
      )
    }
  }

  const rawDirs: string[] = []
  for (const file of candidates) {
    const content = await readBoundedUtf8(file, MAX_EXTERNAL_SKILL_FILE_BYTES).catch(() => undefined)
    if (!content) continue
    try {
      const parsed = parseSafeCordisYaml(content)
      collectCustomSkillDirsFromDshNode(parsed, rawDirs)
    } catch {
      // Ignore malformed external DSH configuration files during customSkillDirs discovery.
    }
  }

  const seen = new Set<string>()
  const resolvedDirs: string[] = []
  for (const raw of rawDirs) {
    const expanded = expandHomePath(raw, home)
    const resolved = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(dshRoot, expanded)
    const key = Filesystem.normalizeForCompare(resolved)
    if (seen.has(key)) continue
    seen.add(key)
    resolvedDirs.push(resolved)
  }
  return resolvedDirs
}

export interface ExternalSkillScanTarget {
  readonly root: string
  readonly pattern: string
  readonly ecosystem: ExternalSkillEcosystem
}

export async function globalExternalSkillScanTargets(
  env: NodeJS.ProcessEnv = process.env,
  home = Global.Path.home,
): Promise<ExternalSkillScanTarget[]> {
  const dshRoot = dshHome(env, home)
  const primary: ExternalSkillScanTarget[] = [
    { root: dshAgentsHome(env, home), pattern: "skills/**/SKILL.md", ecosystem: "agents" },
    { root: claudeHome(home), pattern: "skills/**/SKILL.md", ecosystem: "claude" },
    { root: codexHome(env, home), pattern: "skills/**/SKILL.md", ecosystem: "codex" },
    { root: dshRoot, pattern: "skills/**/SKILL.md", ecosystem: "dsh" },
  ]
  const seenKeys = new Set(primary.map((item) => Filesystem.normalizeForCompare(path.join(item.root, "skills"))))
  for (const item of primary) seenKeys.add(Filesystem.normalizeForCompare(item.root))

  const customDirs = await discoverDshCustomSkillDirs(dshRoot, home)
  for (const customDir of customDirs) {
    const key = Filesystem.normalizeForCompare(customDir)
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    primary.push({ root: customDir, pattern: "**/SKILL.md", ecosystem: "dsh" })
  }
  return primary
}

function hasOpeningFrontmatterFence(text: string): boolean {
  return /^---[ \t]*\r?\n/.test(text)
}

function repairFrontmatterUnquotedColons(rawText: string): string | undefined {
  const match = /^(---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))([\s\S]*)$/.exec(rawText)
  if (!match) return undefined
  const [, open, yamlBody, close, rest] = match
  let changed = false
  const repairedLines = yamlBody!.split(/\r?\n/).map((line) => {
    const kv = /^([ \t]*)([A-Za-z_][A-Za-z0-9_-]*):[ \t]+(.+)$/.exec(line)
    if (!kv) return line
    const [, indent, key, rawVal] = kv
    if (!REPAIRABLE_FRONTMATTER_KEYS.has(key!)) return line
    const trimmedVal = rawVal!.trim()
    if (
      !trimmedVal ||
      trimmedVal.startsWith('"') ||
      trimmedVal.startsWith("'") ||
      trimmedVal.startsWith("[") ||
      trimmedVal.startsWith("{") ||
      trimmedVal.startsWith("|") ||
      trimmedVal.startsWith(">")
    ) {
      return line
    }
    if (!trimmedVal.includes(": ") && !trimmedVal.endsWith(":")) return line
    changed = true
    return `${indent}${key}: ${JSON.stringify(trimmedVal)}`
  })
  if (!changed) return undefined
  return `${open}${repairedLines.join("\n")}${close}${rest}`
}

function parseExternalMarkdown(rawText: string, filePath: string): { data: Record<string, unknown>; content: string } {
  const stripped = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText
  if (!hasOpeningFrontmatterFence(stripped)) {
    return { data: {}, content: stripped }
  }
  try {
    const parsed = ConfigMarkdown.parseText(stripped, filePath)
    return {
      data: parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data) ? (parsed.data as Record<string, unknown>) : {},
      content: parsed.content,
    }
  } catch (error) {
    if (ConfigMarkdown.FrontmatterError.isInstance(error)) {
      const repaired = repairFrontmatterUnquotedColons(stripped)
      if (repaired) {
        const parsed = ConfigMarkdown.parseText(repaired, filePath)
        return {
          data:
            parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data)
              ? (parsed.data as Record<string, unknown>)
              : {},
          content: parsed.content,
        }
      }
    }
    throw error
  }
}

function cleanSingleLineSummary(raw: string, maxChars = MAX_EXTERNAL_SKILL_DESCRIPTION_CHARS): string {
  const collapsed = raw
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
  if (collapsed.length <= maxChars) return collapsed
  return `${sliceUtf16(collapsed, 0, maxChars - 1).trimEnd()}…`
}

function inferDescriptionFromBody(markdownBody: string): string | undefined {
  const lines = markdownBody.split(/\r?\n/)
  let inFence = false
  const paragraphLines: string[] = []
  let firstHeading: string | undefined

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence
      if (paragraphLines.length > 0) break
      continue
    }
    if (inFence) continue
    if (!trimmed) {
      if (paragraphLines.length > 0) break
      continue
    }
    const heading = /^#{1,6}\s+(.+)$/.exec(trimmed)
    if (heading) {
      firstHeading ??= heading[1]!.trim()
      if (paragraphLines.length > 0) break
      continue
    }
    if (/^[-*+]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed) || trimmed.startsWith(">") || trimmed.startsWith("|")) {
      if (paragraphLines.length > 0) break
      continue
    }
    paragraphLines.push(trimmed)
  }

  const candidate = paragraphLines.length > 0 ? paragraphLines.join(" ") : firstHeading
  if (!candidate) return undefined
  const summary = cleanSingleLineSummary(candidate)
  return summary || undefined
}

interface CompanionOpenAiYaml {
  shortDescription?: string
  displayName?: string
  mcpDependencies: string[]
}

async function readCompanionOpenAiYaml(skillDir: string): Promise<CompanionOpenAiYaml | undefined> {
  const yamlPath = path.join(skillDir, "agents", "openai.yaml")
  const text = await readBoundedUtf8(yamlPath, MAX_EXTERNAL_COMPANION_YAML_BYTES).catch(() => undefined)
  if (!text) return undefined
  try {
    const parsed = parseSafeCordisYaml(text)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
    const root = parsed as Record<string, unknown>
    const iface =
      root.interface && typeof root.interface === "object" && !Array.isArray(root.interface)
        ? (root.interface as Record<string, unknown>)
        : undefined
    const deps =
      root.dependencies && typeof root.dependencies === "object" && !Array.isArray(root.dependencies)
        ? (root.dependencies as Record<string, unknown>)
        : undefined
    const mcpDependencies: string[] = []
    if (Array.isArray(deps?.tools)) {
      for (const tool of deps.tools) {
        if (!tool || typeof tool !== "object" || Array.isArray(tool)) continue
        const rec = tool as Record<string, unknown>
        if (rec.type === "mcp" && typeof rec.value === "string" && rec.value.trim()) {
          mcpDependencies.push(rec.value.trim())
        }
      }
    }
    return {
      shortDescription: typeof iface?.short_description === "string" ? iface.short_description.trim() : undefined,
      displayName: typeof iface?.display_name === "string" ? iface.display_name.trim() : undefined,
      mcpDependencies,
    }
  } catch {
    return undefined
  }
}

function parseRawToolList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean)
  }
  if (typeof raw === "string" && raw.trim()) {
    // Split comma-separated or whitespace-separated Claude `allowed-tools` expressions (respecting parentheses like `Bash(git status)`).
    const tokens: string[] = []
    let current = ""
    let depth = 0
    for (const ch of raw) {
      if (ch === "(") depth += 1
      else if (ch === ")" && depth > 0) depth -= 1
      if (depth === 0 && (ch === "," || /\s/.test(ch))) {
        if (current.trim()) tokens.push(current.trim())
        current = ""
        continue
      }
      current += ch
    }
    if (current.trim()) tokens.push(current.trim())
    return tokens
  }
  return []
}

export function normalizeExternalToolHints(rawTools: readonly string[]): {
  requiredTools: string[]
  unmappedTools: string[]
} {
  const canonicalCore = reservedCoreToolIDs()
  const required = new Set<string>()
  const unmapped = new Set<string>()

  for (const raw of rawTools) {
    const baseName = raw.replace(/\([^)]*\)$/, "").trim()
    if (!baseName) continue
    if (canonicalCore.has(baseName)) {
      required.add(baseName)
      continue
    }
    const mapped = EXTERNAL_TOOL_NAME_MAP[baseName.toLowerCase()]
    if (mapped && canonicalCore.has(mapped)) {
      required.add(mapped)
      continue
    }
    unmapped.add(baseName)
  }

  return {
    requiredTools: [...required],
    unmappedTools: [...unmapped],
  }
}

export interface NormalizedExternalSkillData {
  name: string
  description: string
  aliases: string[]
  license?: string
  compatibility?: string
  metadata?: Record<string, string>
  platforms: SkillPlatform.Value[]
  priority: number
  required_tools: string[]
  expires_at?: string
  content: string
}

export async function parseExternalSkillFile(filePath: string): Promise<NormalizedExternalSkillData> {
  const fileStat = await stat(filePath)
  if (!fileStat.isFile()) {
    throw new Error(`External Skill path is not a regular file: ${filePath}`)
  }
  if (fileStat.size > MAX_EXTERNAL_SKILL_FILE_BYTES) {
    throw new Error(`External Skill file exceeds ${MAX_EXTERNAL_SKILL_FILE_BYTES} byte limit: ${filePath}`)
  }

  const rawText = await Filesystem.readText(filePath)
  const { data, content } = parseExternalMarkdown(rawText, filePath)
  const skillDir = path.dirname(filePath)
  const companion = await readCompanionOpenAiYaml(skillDir)

  const rawName = typeof data.name === "string" && data.name.trim() ? data.name.trim() : path.basename(skillDir)
  const name = SkillNameSchema.parse(rawName)

  const authoredDescription = typeof data.description === "string" ? data.description.trim() : ""
  const description =
    (authoredDescription ? cleanSingleLineSummary(authoredDescription) : undefined) ??
    (companion?.shortDescription ? cleanSingleLineSummary(companion.shortDescription) : undefined) ??
    inferDescriptionFromBody(content) ??
    `External Skill ${name}`

  const aliasSet = new Set<string>()
  if (Array.isArray(data.aliases)) {
    for (const alias of data.aliases) {
      if (typeof alias === "string" && alias.trim() && alias.trim() !== name) {
        aliasSet.add(alias.trim())
      }
    }
  }
  if (companion?.displayName && companion.displayName !== name) {
    aliasSet.add(companion.displayName)
  }

  const metadata: Record<string, string> = {}
  if (data.metadata && typeof data.metadata === "object" && !Array.isArray(data.metadata)) {
    for (const [key, val] of Object.entries(data.metadata as Record<string, unknown>)) {
      if (typeof val === "string" && val.trim()) metadata[key] = val.trim()
    }
  }
  const whenToUse =
    typeof data.whenToUse === "string"
      ? data.whenToUse.trim()
      : typeof data.when_to_use === "string"
        ? data.when_to_use.trim()
        : ""
  if (whenToUse) metadata.when_to_use = cleanSingleLineSummary(whenToUse, 360)

  const argumentHint =
    typeof data["argument-hint"] === "string"
      ? data["argument-hint"].trim()
      : typeof data.argument_hint === "string"
        ? data.argument_hint.trim()
        : ""
  if (argumentHint) metadata.argument_hint = cleanSingleLineSummary(argumentHint, 200)

  const rawToolTokens = [
    ...parseRawToolList(data.required_tools),
    ...parseRawToolList(data["allowed-tools"] ?? data.allowed_tools),
  ]
  const { requiredTools, unmappedTools } = normalizeExternalToolHints(rawToolTokens)

  const compatibilityParts: string[] = []
  if (typeof data.compatibility === "string" && data.compatibility.trim()) {
    compatibilityParts.push(data.compatibility.trim())
  }
  if (companion?.mcpDependencies.length) {
    compatibilityParts.push(`MCP dependencies: ${companion.mcpDependencies.join(", ")}`)
  }
  if (unmappedTools.length > 0) {
    compatibilityParts.push(`External tool hints: ${unmappedTools.join(", ")}`)
  }
  const joinedCompatibility = compatibilityParts.join(" | ").trim()
  const compatibility = joinedCompatibility
    ? sliceUtf16(joinedCompatibility, 0, MAX_COMPATIBILITY_CHARS)
    : undefined

  const platforms: SkillPlatform.Value[] = []
  if (Array.isArray(data.platforms)) {
    for (const entry of data.platforms) {
      const parsedPlatform = SkillPlatform.Schema.safeParse(entry)
      if (parsedPlatform.success && !platforms.includes(parsedPlatform.data)) {
        platforms.push(parsedPlatform.data)
      }
    }
  }

  const priority = typeof data.priority === "number" && Number.isFinite(data.priority) ? data.priority : 0

  let expiresAt: string | undefined
  if (data.expires_at !== undefined && data.expires_at !== null) {
    const rawExpires =
      data.expires_at instanceof Date
        ? data.expires_at.toISOString()
        : typeof data.expires_at === "number" && Number.isFinite(data.expires_at)
          ? new Date(data.expires_at).toISOString()
          : typeof data.expires_at === "string"
            ? data.expires_at.trim()
            : ""
    if (rawExpires && !Number.isNaN(Date.parse(rawExpires))) {
      expiresAt = rawExpires
    }
  }

  return {
    name,
    description,
    aliases: [...aliasSet],
    ...(typeof data.license === "string" && data.license.trim() ? { license: data.license.trim() } : {}),
    ...(compatibility ? { compatibility } : {}),
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    platforms,
    priority,
    required_tools: requiredTools,
    ...(expiresAt ? { expires_at: expiresAt } : {}),
    content,
  }
}

export async function computeExternalSkillFingerprints(
  location: string,
  parsed: Pick<NormalizedExternalSkillData, "name" | "description" | "content">,
): Promise<{ realKey: string; contentDigest: string }> {
  const resolvedReal = await Filesystem.realpath(location).catch(() => path.resolve(location))
  const realKey = Filesystem.normalizeForCompare(resolvedReal)
  const dir = path.dirname(location)
  let supportingEntries: string[] = []
  try {
    const files = await Glob.scan("**/*", {
      cwd: dir,
      absolute: false,
      include: "file",
      dot: false,
      symlink: true,
    })
    const sorted = files
      .map((item) => item.replaceAll("\\", "/"))
      .filter((item) => item.toLowerCase() !== "skill.md")
      .sort()
      .slice(0, MAX_DIGEST_SUPPORTING_FILES)
    supportingEntries = await Promise.all(
      sorted.map(async (rel) => {
        const size = await stat(path.join(dir, rel))
          .then((s) => s.size)
          .catch(() => -1)
        return `${rel}:${size}`
      }),
    )
  } catch {
    supportingEntries = []
  }

  const contentDigest = createHash("sha256")
    .update("opencorvus-external-skill-v1\0", "utf8")
    .update(
      JSON.stringify({
        name: parsed.name,
        description: parsed.description.trim(),
        content: parsed.content.replace(/\r\n/g, "\n").trim(),
        supporting: supportingEntries,
      }),
      "utf8",
    )
    .digest("hex")

  return { realKey, contentDigest }
}

export interface ExternalSkillCandidate<TSkill> {
  readonly name: string
  readonly location: string
  readonly ecosystem: ExternalSkillEcosystem
  readonly scope: "project" | "global"
  readonly realKey: string
  readonly contentDigest: string
  readonly skill: TSkill
}

export interface ResolvedExternalSkillEntry<TSkill> {
  readonly candidate: ExternalSkillCandidate<TSkill>
  readonly mergedLocations: string[]
}

export function deduplicateExternalScopeCandidates<TSkill>(
  candidates: readonly ExternalSkillCandidate<TSkill>[],
  onDuplicateConflict: (input: { name: string; location: string; locations: string[] }) => void,
): Map<string, ResolvedExternalSkillEntry<TSkill>> {
  const sorted = [...candidates].sort((left, right) => {
    const ecoDiff = ECOSYSTEM_PRIORITY[left.ecosystem] - ECOSYSTEM_PRIORITY[right.ecosystem]
    if (ecoDiff !== 0) return ecoDiff
    return left.location.localeCompare(right.location)
  })

  const accepted = new Map<string, { candidate: ExternalSkillCandidate<TSkill>; merged: Map<string, string> }>()
  const quarantined = new Map<string, string[]>()

  for (const item of sorted) {
    const itemNormLoc = Filesystem.normalizeForCompare(item.location)
    const existingQuarantine = quarantined.get(item.name)
    if (existingQuarantine) {
      if (!existingQuarantine.some((loc) => Filesystem.normalizeForCompare(loc) === itemNormLoc)) {
        existingQuarantine.push(item.location)
        onDuplicateConflict({ name: item.name, location: item.location, locations: [...existingQuarantine] })
      }
      continue
    }

    const current = accepted.get(item.name)
    if (!current) {
      accepted.set(item.name, { candidate: item, merged: new Map() })
      continue
    }

    const currentNormLoc = Filesystem.normalizeForCompare(current.candidate.location)
    if (itemNormLoc === currentNormLoc) continue

    if (item.realKey === current.candidate.realKey || item.contentDigest === current.candidate.contentDigest) {
      if (!current.merged.has(itemNormLoc)) {
        current.merged.set(itemNormLoc, item.location)
      }
      continue
    }

    // Divergent same-scope definitions: quarantine all divergent variants of this name in this scope.
    accepted.delete(item.name)
    const conflictLocations = [current.candidate.location, ...current.merged.values(), item.location]
    quarantined.set(item.name, conflictLocations)
    onDuplicateConflict({ name: item.name, location: item.location, locations: [...conflictLocations] })
  }

  const out = new Map<string, ResolvedExternalSkillEntry<TSkill>>()
  for (const [name, value] of accepted) {
    out.set(name, {
      candidate: value.candidate,
      mergedLocations: [...value.merged.values()],
    })
  }
  return out
}

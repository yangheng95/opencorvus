import { createHash } from "node:crypto"
import { parse as parseJsonc, printParseErrorCode, type ParseError } from "jsonc-parser"
import { transform as transformTypeScript } from "sucrase"
import z from "zod"
import { DynamicAgentIDSchema } from "@/agent/dynamic-agent-id"
import { RuntimeTemplateID, type RuntimeTemplateID as RuntimeTemplateIDValue } from "@/agent/runtime-template-id"
import {
  allPackageProjectableDefaultHostToolIDs,
  coreBuiltInToolIDs,
  orchestratorSchedulerProjectableToolIDs,
  packageProjectableDefaultHostToolIDsForRole,
  packageProjectableDefaultHostToolIDsForRuntimeTemplate,
  projectableRuntimeTemplateBuiltInToolIDs,
} from "@/agent/tool-pool-data"
import { McpConfigSchema } from "@/config/mcp-schema"
import { EMBEDDED_EXPERT_SQUAD_IDS } from "@/expert-squad/builtin/ids"
import {
  materializeExpertSquadCapabilities,
  type MaterializedExpertSquadCapabilities,
} from "@/expert-squad/capability-grants"
import { BUILTIN_EXPERT_SQUAD_NAMESPACE, ExpertSquadIDSchema, ExpertSquadNamespaceSchema } from "@/expert-squad/id"
import { defaultToolNameFromRef } from "@/expert-squad/provider-names"
import { DefaultSkillRefSchema } from "@/skill/default-skill-ref"
import { PackageDefinition } from "@/skill/definition"
import { assertSkillProjectionExecutable } from "@/skill/eligibility"
import { parseFrontmatter } from "@/util/frontmatter"
import {
  ExpertSquadManifestV2Schema,
  validateExpertSquadManifestDispatchTopology,
  type ExpertSquadManifestV2,
} from "@opencorvus-ai/sdk/expert-squad-authoring"
import type { RsiScope, RsiTier } from "./types"

const MANIFEST_FILE = "expert-squad.jsonc"
const TOP_LEVEL_FILES = new Set([MANIFEST_FILE, "README.md", "selector.md"])
const TOP_LEVEL_DIRECTORIES = new Set(["agents", "skills", "tools", "mcp", "lib", "assets"])
const AGENT_ALLOWED_CHILDREN = new Set(["system.md", "skills", "tools", "mcp", "lib"])
const RUNTIME_INTERNAL_ENTRIES = new Set([".opencorvus", ".r", "runtime", "worktrees", ".opencorvus-meta.json"])
const BUILTIN_ID_SET = new Set<string>(EMBEDDED_EXPERT_SQUAD_IDS)
const PACKAGE_TREE_DIGEST_ABI = "opencorvus.expert-squad.package-tree.v1"
const MAX_SQUAD_FILE_BYTES = 256 * 1024

const RefSegmentSchema = z
  .string()
  .min(1)
  .regex(/^[^/\\]+$/, "canonical ref segments cannot contain / or \\")

function uniqueRefList(field: string) {
  return z.array(z.string().min(1)).superRefine((refs, context) => {
    const seen = new Set<string>()
    for (const [index, ref] of refs.entries()) {
      if (seen.has(ref)) {
        context.addIssue({ code: "custom", path: [index], message: `${field} repeats ${ref}` })
      }
      seen.add(ref)
    }
  })
}

const PackageMcpCapabilitiesSchema = z
  .object({
    tools: uniqueRefList("capabilities.tools").pipe(z.array(RefSegmentSchema)).optional().default([]),
    prompts: uniqueRefList("capabilities.prompts").pipe(z.array(RefSegmentSchema)).optional().default([]),
    resources: uniqueRefList("capabilities.resources").pipe(z.array(RefSegmentSchema)).optional().default([]),
  })
  .strict()
  .optional()
  .default({ tools: [], prompts: [], resources: [] })

const PackageMcpHttpUrlSchema = z
  .string()
  .url()
  .refine(
    (value) => URL.canParse(value) && ["http:", "https:"].includes(new URL(value).protocol),
    "Package MCP URL must use HTTP or HTTPS",
  )

const PackageMcpDefinitionSchema = McpConfigSchema.McpRemote.omit({ enabled: true })
  .extend({ url: PackageMcpHttpUrlSchema, capabilities: PackageMcpCapabilitiesSchema })
  .strict()

export interface ResolvedGenomeExpertSquad {
  readonly id: string
  readonly namespace: string
  readonly source: RsiScope
  readonly manifest: ExpertSquadManifestV2
  readonly files: Readonly<Record<string, string>>
  readonly packageDigest: string
  readonly tier: RsiTier
  readonly skillRefs: readonly string[]
  readonly toolRefs: readonly string[]
  readonly mcpServerRefs: readonly string[]
  readonly fileCount: number
  readonly totalBytes: number
}

export function extractExpertSquadPathParts(assetPath: string): { squadID: string; relativePath: string } | undefined {
  const clean = assetPath.replaceAll("\\", "/").replace(/^\/+/, "")
  if (!clean.startsWith("expert-squads/")) return undefined
  const rest = clean.slice("expert-squads/".length)
  const slash = rest.indexOf("/")
  if (slash <= 0 || slash >= rest.length - 1) {
    throw new Error(`Expert Squad asset path ${JSON.stringify(assetPath)} must match expert-squads/<id>/<file>`)
  }
  const squadID = rest.slice(0, slash)
  const relativePath = rest.slice(slash + 1)
  if (!ExpertSquadIDSchema.safeParse(squadID).success) {
    throw new Error(`Invalid Expert Squad ID ${JSON.stringify(squadID)} in path ${JSON.stringify(assetPath)}`)
  }
  const segments = relativePath.split("/")
  if (segments.some((seg) => !seg || seg === "." || seg === ".." || RUNTIME_INTERNAL_ENTRIES.has(seg))) {
    throw new Error(`Illegal Expert Squad relative path ${JSON.stringify(relativePath)} in ${JSON.stringify(assetPath)}`)
  }
  return { squadID, relativePath }
}

export function isHighRiskExpertSquadRelativePath(relativePath: string): boolean {
  const clean = relativePath.replaceAll("\\", "/").replace(/^\/+/, "")
  if (
    clean.startsWith("tools/") ||
    clean.startsWith("mcp/") ||
    clean.startsWith("lib/") ||
    clean.startsWith("assets/")
  ) {
    return true
  }
  const agentMatch = /^agents\/[^/]+\/(tools|mcp|lib)\//.exec(clean)
  return Boolean(agentMatch)
}

export function isHighRiskExpertSquadManifest(manifest: Partial<ExpertSquadManifestV2> | undefined): boolean {
  if (!manifest) return false
  if (manifest.system_role) return true
  if (manifest.artifact_publishers && Object.values(manifest.artifact_publishers).some((ref) => ref !== null)) {
    return true
  }
  const agents = manifest.capability_projection?.agents
  if (agents && typeof agents === "object") {
    for (const agent of Object.values(agents)) {
      if (agent && typeof agent === "object" && "execution_contract" in agent && agent.execution_contract) {
        return true
      }
    }
  }
  return false
}

function parseJsoncStrict(text: string, source: string): unknown {
  const errors: ParseError[] = []
  const parsed = parseJsonc(text, errors, { allowTrailingComma: true })
  if (errors.length > 0) {
    const first = errors[0]!
    throw new Error(`${source}: invalid JSONC (${printParseErrorCode(first.error)} at offset ${first.offset})`)
  }
  return parsed
}

export function isHighRiskGenomeExpertSquadTree(tree: ReadonlyMap<string, string>, squadID: string): boolean {
  const prefix = `expert-squads/${squadID}/`
  for (const [key, content] of tree.entries()) {
    if (!key.startsWith(prefix)) continue
    const rel = key.slice(prefix.length)
    if (isHighRiskExpertSquadRelativePath(rel)) return true
    if (rel === MANIFEST_FILE) {
      try {
        const raw = parseJsoncStrict(content, key)
        if (raw && typeof raw === "object" && isHighRiskExpertSquadManifest(raw as Partial<ExpertSquadManifestV2>)) {
          return true
        }
      } catch {
        // Malformed manifest will be rejected during full validation; keep conservative default here.
      }
    }
  }
  return false
}

export function computeExpertSquadBundleDigest(files: Readonly<Record<string, string>>): string {
  const digest = createHash("sha256")
  digest.update(PACKAGE_TREE_DIGEST_ABI, "utf8")
  for (const relativePath of Object.keys(files).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const content = files[relativePath]!
    const relativePathBytes = Buffer.from(relativePath, "utf8")
    const contentBytes = Buffer.from(content, "utf8")
    const pathLength = Buffer.allocUnsafe(4)
    pathLength.writeUInt32BE(relativePathBytes.byteLength)
    const byteLength = Buffer.allocUnsafe(8)
    byteLength.writeBigUInt64BE(BigInt(contentBytes.byteLength))
    digest.update(pathLength)
    digest.update(relativePathBytes)
    digest.update(byteLength)
    digest.update(contentBytes)
  }
  return digest.digest("hex")
}

interface CollectedResources {
  skills: Map<string, { requiredTools: string[] }>
  tools: Set<string>
  mcpDeclarations: Set<string>
  mcpTools: Set<string>
  mcpPrompts: Set<string>
  mcpResources: Set<string>
  hasLibOrAssets: boolean
}

function collectSkillsUnderPrefix(input: {
  files: Readonly<Record<string, string>>
  dirPrefix: string
  refBase: string
  resources: CollectedResources
  context: string
}) {
  const entries = Object.keys(input.files)
    .filter((rel) => rel.startsWith(input.dirPrefix))
    .map((rel) => rel.slice(input.dirPrefix.length))
    .sort()
  if (entries.length === 0) return

  const skillDirs = new Set<string>()
  for (const rel of entries) {
    if (rel === "SKILL.md") {
      throw new Error(`${input.context}: SKILL.md must live inside a named skill directory`)
    }
    if (rel.endsWith("/SKILL.md")) {
      const skillDir = rel.slice(0, -"/SKILL.md".length)
      if (!skillDir) throw new Error(`${input.context}: SKILL.md must live inside a named skill directory`)
      skillDirs.add(skillDir)
    }
  }

  for (const dir of skillDirs) {
    for (const other of skillDirs) {
      if (other !== dir && other.startsWith(`${dir}/`)) {
        throw new Error(`${input.context}: nested SKILL.md inside ${dir} is not allowed`)
      }
    }
  }

  for (const rel of entries) {
    const ownerDir = [...skillDirs].find((dir) => rel === `${dir}/SKILL.md` || rel.startsWith(`${dir}/`))
    if (!ownerDir) {
      throw new Error(`${input.context}.${rel}: unexpected file outside a named skill directory`)
    }
  }

  for (const skillDir of [...skillDirs].sort()) {
    const fullRel = `${input.dirPrefix}${skillDir}/SKILL.md`
    const raw = input.files[fullRel]!
    const ref = `${input.refBase}/${skillDir}`
    const parsed = parseFrontmatter(raw)
    const def = PackageDefinition.safeParse(parsed.data)
    if (!def.success) {
      throw new Error(`Package skill ${ref}: invalid frontmatter: ${def.error.message}`)
    }
    if (!parsed.content.trim()) {
      throw new Error(`Package skill ${ref}: SKILL.md body cannot be empty`)
    }
    if (input.resources.skills.has(ref)) {
      throw new Error(`${input.context}: duplicate package skill ref "${ref}"`)
    }
    input.resources.skills.set(ref, { requiredTools: def.data.required_tools })
  }
}

function collectToolsUnderPrefix(input: {
  files: Readonly<Record<string, string>>
  dirPrefix: string
  refBase: string
  resources: CollectedResources
  context: string
}) {
  const entries = Object.keys(input.files)
    .filter((rel) => rel.startsWith(input.dirPrefix))
    .map((rel) => rel.slice(input.dirPrefix.length))
    .sort()
  for (const rel of entries) {
    if (rel.includes("/")) {
      throw new Error(`${input.context}.${rel}: expected direct file under tools directory`)
    }
    if (!/\.(?:js|ts)$/.test(rel)) {
      throw new Error(`${input.context}.${rel}: unsupported tool extension`)
    }
    const toolID = rel.replace(/\.(?:js|ts)$/, "")
    if (!RefSegmentSchema.safeParse(toolID).success) {
      throw new Error(`${input.context}.${rel}: invalid canonical tool ref segment "${toolID}"`)
    }
    const source = input.files[`${input.dirPrefix}${rel}`]!
    if (!source.trim()) {
      throw new Error(`${input.context}.${rel}: package tool file cannot be empty`)
    }
    try {
      transformTypeScript(source, { transforms: ["typescript"] })
    } catch (error) {
      throw new Error(
        `${input.context}.${rel}: TypeScript syntax check failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const ref = `${input.refBase}/${toolID}`
    if (input.resources.tools.has(ref)) {
      throw new Error(`${input.context}: duplicate package tool ref "${ref}"`)
    }
    input.resources.tools.add(ref)
  }
}

function collectMcpUnderPrefix(input: {
  files: Readonly<Record<string, string>>
  dirPrefix: string
  refBase: string
  resources: CollectedResources
  context: string
}) {
  const entries = Object.keys(input.files)
    .filter((rel) => rel.startsWith(input.dirPrefix))
    .map((rel) => rel.slice(input.dirPrefix.length))
    .sort()
  for (const rel of entries) {
    if (rel.includes("/")) {
      throw new Error(`${input.context}.${rel}: expected direct file under mcp directory`)
    }
    if (!/\.(?:json|jsonc)$/.test(rel)) {
      throw new Error(`${input.context}.${rel}: unsupported MCP definition extension`)
    }
    const serverID = rel.replace(/\.(?:json|jsonc)$/, "")
    if (!RefSegmentSchema.safeParse(serverID).success) {
      throw new Error(`${input.context}.${rel}: invalid canonical MCP server ref segment "${serverID}"`)
    }
    const serverRef = `${input.refBase}/${serverID}`
    const fullRel = `${input.dirPrefix}${rel}`
    const definition = PackageMcpDefinitionSchema.parse(parseJsoncStrict(input.files[fullRel]!, fullRel))
    if (input.resources.mcpDeclarations.has(serverRef)) {
      throw new Error(`${input.context}: duplicate package MCP server ref "${serverRef}"`)
    }
    input.resources.mcpDeclarations.add(serverRef)
    for (const tool of definition.capabilities.tools) {
      const ref = `${serverRef}/tool/${tool}`
      if (input.resources.mcpTools.has(ref)) throw new Error(`${serverRef}.tools: duplicate ref "${ref}"`)
      input.resources.mcpTools.add(ref)
    }
    for (const prompt of definition.capabilities.prompts) {
      const ref = `${serverRef}/prompt/${prompt}`
      if (input.resources.mcpPrompts.has(ref)) throw new Error(`${serverRef}.prompts: duplicate ref "${ref}"`)
      input.resources.mcpPrompts.add(ref)
    }
    for (const resource of definition.capabilities.resources) {
      const ref = `${serverRef}/resource/${resource}`
      if (input.resources.mcpResources.has(ref)) throw new Error(`${serverRef}.resources: duplicate ref "${ref}"`)
      input.resources.mcpResources.add(ref)
    }
  }
}

function assertDefaultRef(ref: string, kind: string, context: string) {
  const pattern = new RegExp(`^default/${kind}/[^/\\\\]+$`)
  if (!pattern.test(ref)) {
    throw new Error(`${context}: default ${kind} ref "${ref}" must match default/${kind}/<name>`)
  }
}

function packageMcpServerRefFromTypedRef(ref: string, kind: "tool" | "prompt" | "resource", context: string) {
  const marker = `/${kind}/`
  const index = ref.lastIndexOf(marker)
  if (index < 0) throw new Error(`${context}: invalid package MCP ${kind} ref "${ref}"`)
  return ref.slice(0, index)
}

function packageMcpRefsExpandedByServers(serverRefs: readonly string[], available: ReadonlySet<string>, kind: string) {
  const result = new Set<string>()
  for (const serverRef of serverRefs) {
    const prefix = `${serverRef}/${kind}/`
    for (const ref of available) {
      if (ref.startsWith(prefix)) result.add(ref)
    }
  }
  return result
}

function validateProjection(input: {
  id: string
  context: string
  capabilities: MaterializedExpertSquadCapabilities
  ownerID: string
  resources: CollectedResources
  knownBuiltInToolIDs: Set<string>
  projectableBuiltInToolIDs: Set<string>
  knownDefaultHostToolIDs: Set<string>
  projectableDefaultHostToolIDs: Set<string>
}) {
  const {
    id,
    context,
    capabilities,
    ownerID,
    resources,
    knownBuiltInToolIDs,
    projectableBuiltInToolIDs,
    knownDefaultHostToolIDs,
    projectableDefaultHostToolIDs,
  } = input
  const skillToolIDs = new Set([
    ...capabilities.builtInToolIDs,
    ...capabilities.defaultToolRefs.map(defaultToolNameFromRef),
  ])
  for (const toolID of capabilities.builtInToolIDs) {
    if (!knownBuiltInToolIDs.has(toolID)) throw new Error(`${context}: unknown built-in tool "${toolID}"`)
    if (!projectableBuiltInToolIDs.has(toolID)) {
      throw new Error(`${context}: built-in tool "${toolID}" is not supplied by this base-role runtime template`)
    }
  }
  for (const ref of capabilities.defaultSkillRefs) {
    const parsed = DefaultSkillRefSchema.safeParse(ref)
    if (!parsed.success) {
      throw new Error(`${context}: default skill ref ${JSON.stringify(ref)} must match default/skill/<name>`)
    }
    assertSkillProjectionExecutable({ capabilityRef: ref, requiredTools: [], projectedToolIDs: skillToolIDs, context })
  }
  for (const ref of capabilities.defaultToolRefs) {
    assertDefaultRef(ref, "tool", context)
    const toolID = defaultToolNameFromRef(ref)
    if (!knownDefaultHostToolIDs.has(toolID)) throw new Error(`${context}: unknown default host tool "${toolID}"`)
    if (!projectableDefaultHostToolIDs.has(toolID)) {
      throw new Error(`${context}: default host tool "${toolID}" is not supplied by this base-role runtime template`)
    }
  }
  for (const ref of capabilities.defaultMcpServerRefs) assertDefaultRef(ref, "mcp", context)
  if (capabilities.defaultMcpServerRefs.length > 0) {
    throw new Error(
      `${context}: default MCP server capabilities are not supported; project exact MCP tool, prompt, or resource refs instead`,
    )
  }
  for (const ref of capabilities.defaultMcpToolRefs) {
    if (!/^default\/mcp\/[^/\\]+\/tool\/[^/\\]+$/.test(ref)) {
      throw new Error(`${context}: invalid default MCP tool ref "${ref}"`)
    }
  }
  for (const ref of capabilities.defaultMcpPromptRefs) {
    if (!/^default\/mcp\/[^/\\]+\/prompt\/[^/\\]+$/.test(ref)) {
      throw new Error(`${context}: invalid default MCP prompt ref "${ref}"`)
    }
  }
  for (const ref of capabilities.defaultMcpResourceRefs) {
    if (!/^default\/mcp\/[^/\\]+\/resource\/[^/\\]+$/.test(ref)) {
      throw new Error(`${context}: invalid default MCP resource ref "${ref}"`)
    }
  }

  const assertOwned = (ref: string, available: ReadonlySet<string> | ReadonlyMap<string, unknown>, label: string) => {
    if (!ref.startsWith(`${id}/`)) throw new Error(`${context}: package ${label} "${ref}" must be namespaced by ${id}`)
    if (!available.has(ref)) throw new Error(`${context}: package ${label} "${ref}" is not declared in this package`)
    if (!ref.startsWith(`${id}/shared/`) && !ref.startsWith(`${id}/${ownerID}/`)) {
      throw new Error(`${context}: package ${label} "${ref}" must be shared or owned by agents.${ownerID}`)
    }
  }

  for (const ref of capabilities.packageSkillRefs) {
    assertOwned(ref, resources.skills, "skill")
    assertSkillProjectionExecutable({
      capabilityRef: ref,
      requiredTools: resources.skills.get(ref)!.requiredTools,
      projectedToolIDs: skillToolIDs,
      context,
    })
  }
  for (const ref of capabilities.packageToolRefs) {
    assertOwned(ref, resources.tools, "tool")
  }
  for (const ref of capabilities.packageMcpServerRefs) {
    assertOwned(ref, resources.mcpDeclarations, "MCP server")
  }
  const serverMcpTools = packageMcpRefsExpandedByServers(capabilities.packageMcpServerRefs, resources.mcpTools, "tool")
  const serverMcpPrompts = packageMcpRefsExpandedByServers(
    capabilities.packageMcpServerRefs,
    resources.mcpPrompts,
    "prompt",
  )
  const serverMcpResources = packageMcpRefsExpandedByServers(
    capabilities.packageMcpServerRefs,
    resources.mcpResources,
    "resource",
  )
  for (const [refs, available, expanded, kind] of [
    [capabilities.packageMcpToolRefs, resources.mcpTools, serverMcpTools, "tool"],
    [capabilities.packageMcpPromptRefs, resources.mcpPrompts, serverMcpPrompts, "prompt"],
    [capabilities.packageMcpResourceRefs, resources.mcpResources, serverMcpResources, "resource"],
  ] as const) {
    for (const ref of refs) {
      if (expanded.has(ref)) {
        throw new Error(`${context}: package MCP ${kind} ref "${ref}" is already mounted by a server capability ref`)
      }
      if (!ref.startsWith(`${id}/`) || !available.has(ref)) {
        throw new Error(`${context}: package MCP ${kind} ref "${ref}" is not declared in this package`)
      }
      const serverRef = packageMcpServerRefFromTypedRef(ref, kind, context)
      if (!serverRef.startsWith(`${id}/shared/`) && !serverRef.startsWith(`${id}/${ownerID}/`)) {
        throw new Error(`${context}: package MCP ${kind} ref "${ref}" must be shared or owned by agents.${ownerID}`)
      }
    }
  }
}

function assertAgentLocalResourcesProjected(input: {
  id: string
  agentID: string
  context: string
  capabilities: MaterializedExpertSquadCapabilities
  resources: CollectedResources
}) {
  const prefix = `${input.id}/${input.agentID}/`
  const check = (available: Iterable<string>, selected: ReadonlySet<string>, kind: string) => {
    for (const ref of available) {
      if (ref.startsWith(prefix) && !selected.has(ref)) {
        throw new Error(`${input.context}: agent-local ${kind} "${ref}" is not projected`)
      }
    }
  }
  check(input.resources.skills.keys(), new Set(input.capabilities.packageSkillRefs), "skill")
  check(input.resources.tools, new Set(input.capabilities.packageToolRefs), "tool")

  const selectedServers = new Set(input.capabilities.packageMcpServerRefs)
  const selectedTyped = new Set([
    ...input.capabilities.packageMcpToolRefs,
    ...input.capabilities.packageMcpPromptRefs,
    ...input.capabilities.packageMcpResourceRefs,
  ])
  for (const serverRef of input.resources.mcpDeclarations) {
    if (!serverRef.startsWith(prefix) || selectedServers.has(serverRef)) continue
    if ([...selectedTyped].some((ref) => ref.startsWith(`${serverRef}/`))) continue
    throw new Error(`${input.context}: agent-local MCP server "${serverRef}" is not projected`)
  }
  check(
    input.resources.mcpTools,
    new Set([
      ...input.capabilities.packageMcpToolRefs,
      ...packageMcpRefsExpandedByServers(input.capabilities.packageMcpServerRefs, input.resources.mcpTools, "tool"),
    ]),
    "MCP tool",
  )
  check(
    input.resources.mcpPrompts,
    new Set([
      ...input.capabilities.packageMcpPromptRefs,
      ...packageMcpRefsExpandedByServers(input.capabilities.packageMcpServerRefs, input.resources.mcpPrompts, "prompt"),
    ]),
    "MCP prompt",
  )
  check(
    input.resources.mcpResources,
    new Set([
      ...input.capabilities.packageMcpResourceRefs,
      ...packageMcpRefsExpandedByServers(
        input.capabilities.packageMcpServerRefs,
        input.resources.mcpResources,
        "resource",
      ),
    ]),
    "MCP resource",
  )
}

function assertSharedResourcesProjected(input: {
  id: string
  capabilities: readonly MaterializedExpertSquadCapabilities[]
  resources: CollectedResources
}) {
  const sharedPrefix = `${input.id}/shared/`
  const selectedSkills = new Set<string>()
  const selectedTools = new Set<string>()
  const selectedServers = new Set<string>()
  const selectedMcpTools = new Set<string>()
  const selectedMcpPrompts = new Set<string>()
  const selectedMcpResources = new Set<string>()

  for (const cap of input.capabilities) {
    for (const ref of cap.packageSkillRefs) selectedSkills.add(ref)
    for (const ref of cap.packageToolRefs) selectedTools.add(ref)
    for (const ref of cap.packageMcpServerRefs) selectedServers.add(ref)
    for (const ref of cap.packageMcpToolRefs) {
      selectedMcpTools.add(ref)
      selectedServers.add(packageMcpServerRefFromTypedRef(ref, "tool", "shared package MCP tool"))
    }
    for (const ref of cap.packageMcpPromptRefs) {
      selectedMcpPrompts.add(ref)
      selectedServers.add(packageMcpServerRefFromTypedRef(ref, "prompt", "shared package MCP prompt"))
    }
    for (const ref of cap.packageMcpResourceRefs) {
      selectedMcpResources.add(ref)
      selectedServers.add(packageMcpServerRefFromTypedRef(ref, "resource", "shared package MCP resource"))
    }
    for (const ref of packageMcpRefsExpandedByServers(cap.packageMcpServerRefs, input.resources.mcpTools, "tool")) {
      selectedMcpTools.add(ref)
    }
    for (const ref of packageMcpRefsExpandedByServers(cap.packageMcpServerRefs, input.resources.mcpPrompts, "prompt")) {
      selectedMcpPrompts.add(ref)
    }
    for (const ref of packageMcpRefsExpandedByServers(
      cap.packageMcpServerRefs,
      input.resources.mcpResources,
      "resource",
    )) {
      selectedMcpResources.add(ref)
    }
  }

  const check = (available: Iterable<string>, selected: ReadonlySet<string>, kind: string) => {
    for (const ref of available) {
      if (ref.startsWith(sharedPrefix) && !selected.has(ref)) {
        throw new Error(`Shared package ${kind} "${ref}" is not projected`)
      }
    }
  }
  check(input.resources.skills.keys(), selectedSkills, "skill")
  check(input.resources.tools, selectedTools, "tool")
  check(input.resources.mcpDeclarations, selectedServers, "MCP server")
  check(input.resources.mcpTools, selectedMcpTools, "MCP tool")
  check(input.resources.mcpPrompts, selectedMcpPrompts, "MCP prompt")
  check(input.resources.mcpResources, selectedMcpResources, "MCP resource")
}

export function validateGenomeExpertSquadBundle(input: {
  squadID: string
  source: RsiScope
  files: Readonly<Record<string, string>>
}): ResolvedGenomeExpertSquad {
  const squadID = ExpertSquadIDSchema.parse(input.squadID)
  if (BUILTIN_ID_SET.has(squadID)) {
    throw new Error(`Genome Expert Squad id ${JSON.stringify(squadID)} collides with a built-in Expert Squad id`)
  }

  const normalizedFiles: Record<string, string> = {}
  let totalBytes = 0
  let highRiskByFile = false
  let hasLibOrAssets = false

  for (const [rawRel, content] of Object.entries(input.files).sort(([a], [b]) => a.localeCompare(b))) {
    const rel = rawRel.replaceAll("\\", "/").replace(/^\/+/, "")
    const segments = rel.split("/")
    if (!rel || segments.some((seg) => !seg || seg === "." || seg === ".." || RUNTIME_INTERNAL_ENTRIES.has(seg))) {
      throw new Error(`Expert Squad ${squadID}: illegal package relative path ${JSON.stringify(rawRel)}`)
    }
    if (content.includes("\0")) {
      throw new Error(`Expert Squad ${squadID}: file ${rel} contains NUL bytes`)
    }
    const bytes = Buffer.byteLength(content, "utf8")
    if (bytes > MAX_SQUAD_FILE_BYTES) {
      throw new Error(`Expert Squad ${squadID}: file ${rel} exceeds ${MAX_SQUAD_FILE_BYTES} bytes`)
    }
    totalBytes += bytes

    const top = segments[0]!
    if (segments.length === 1) {
      if (!TOP_LEVEL_FILES.has(top)) {
        throw new Error(`Expert Squad ${squadID}: unknown top-level file ${JSON.stringify(top)}`)
      }
    } else {
      if (!TOP_LEVEL_DIRECTORIES.has(top)) {
        throw new Error(`Expert Squad ${squadID}: unknown top-level directory ${JSON.stringify(top)}`)
      }
      if (top === "lib" || top === "assets") hasLibOrAssets = true
    }
    if (isHighRiskExpertSquadRelativePath(rel)) highRiskByFile = true
    normalizedFiles[rel] = content
  }

  const manifestText = normalizedFiles[MANIFEST_FILE]
  if (!manifestText?.trim()) {
    throw new Error(`Expert Squad ${squadID}: missing required ${MANIFEST_FILE}`)
  }
  const readmeText = normalizedFiles["README.md"]
  if (!readmeText?.trim()) {
    throw new Error(`Expert Squad ${squadID}: missing or blank README.md`)
  }
  const selectorText = normalizedFiles["selector.md"]
  if (!selectorText?.trim()) {
    throw new Error(`Expert Squad ${squadID}: missing or blank selector.md`)
  }

  const manifest = ExpertSquadManifestV2Schema.parse(
    parseJsoncStrict(manifestText, `expert-squads/${squadID}/${MANIFEST_FILE}`),
  )
  if (manifest.id !== squadID) {
    throw new Error(`Expert Squad manifest id "${manifest.id}" must match folder "${squadID}"`)
  }
  ExpertSquadNamespaceSchema.parse(manifest.namespace)
  if (manifest.namespace === BUILTIN_EXPERT_SQUAD_NAMESPACE) {
    throw new Error(`Genome Expert Squad ${squadID} cannot declare reserved namespace "${BUILTIN_EXPERT_SQUAD_NAMESPACE}"`)
  }

  for (const [agentID, projection] of Object.entries(manifest.capability_projection.agents)) {
    DynamicAgentIDSchema.parse(agentID)
    RuntimeTemplateID.parse(projection.base_role)
  }
  validateExpertSquadManifestDispatchTopology(manifest)

  const projections: Array<readonly [string, ExpertSquadManifestV2["capability_projection"]["scheduler"] | ExpertSquadManifestV2["capability_projection"]["agents"][string], string]> = [
    ["orchestrator", manifest.capability_projection.scheduler, "capability_projection.scheduler"],
    ...Object.entries(manifest.capability_projection.agents).map(
      ([agentID, projection]) => [agentID, projection, `capability_projection.agents.${agentID}`] as const,
    ),
  ]

  for (const [agentID, projection, context] of projections) {
    if (!projection.prompt) continue
    const expected = `agents/${agentID}/system.md`
    if (projection.prompt !== expected) {
      throw new Error(`${context}.prompt must be ${expected}`)
    }
    const promptText = normalizedFiles[expected]
    if (!promptText?.trim()) {
      throw new Error(`${context}.prompt references missing or blank file ${expected}`)
    }
  }

  const agentDirs = new Set<string>()
  for (const rel of Object.keys(normalizedFiles)) {
    if (!rel.startsWith("agents/")) continue
    const segments = rel.split("/")
    if (segments.length < 3) {
      throw new Error(`Expert Squad ${squadID}: unexpected direct file ${rel} under agents/`)
    }
    const agentID = segments[1]!
    const child = segments[2]!
    if (agentID !== "orchestrator") {
      DynamicAgentIDSchema.parse(agentID)
      if (!Object.hasOwn(manifest.capability_projection.agents, agentID)) {
        throw new Error(`agents.${agentID}: directory requires capability_projection.agents.${agentID}`)
      }
    }
    if (!AGENT_ALLOWED_CHILDREN.has(child)) {
      throw new Error(`agents.${agentID}.${child}: unexpected package entry`)
    }
    if (child === "system.md") {
      if (segments.length !== 3) throw new Error(`agents.${agentID}.system.md: expected file`)
      const proj =
        agentID === "orchestrator"
          ? manifest.capability_projection.scheduler
          : manifest.capability_projection.agents[agentID]
      if (!proj?.prompt) {
        throw new Error(`agents.${agentID}.system.md: file requires a prompt declaration on its capability projection`)
      }
    } else {
      if (segments.length < 4) throw new Error(`agents.${agentID}.${child}: expected directory`)
      if (child === "lib") hasLibOrAssets = true
    }
    agentDirs.add(agentID)
  }

  const resources: CollectedResources = {
    skills: new Map(),
    tools: new Set(),
    mcpDeclarations: new Set(),
    mcpTools: new Set(),
    mcpPrompts: new Set(),
    mcpResources: new Set(),
    hasLibOrAssets,
  }

  for (const agentID of [...agentDirs].sort()) {
    const base = `${manifest.id}/${agentID}`
    collectSkillsUnderPrefix({
      files: normalizedFiles,
      dirPrefix: `agents/${agentID}/skills/`,
      refBase: base,
      resources,
      context: `agents.${agentID}.skills`,
    })
    collectToolsUnderPrefix({
      files: normalizedFiles,
      dirPrefix: `agents/${agentID}/tools/`,
      refBase: base,
      resources,
      context: `agents.${agentID}.tools`,
    })
    collectMcpUnderPrefix({
      files: normalizedFiles,
      dirPrefix: `agents/${agentID}/mcp/`,
      refBase: base,
      resources,
      context: `agents.${agentID}.mcp`,
    })
  }

  collectSkillsUnderPrefix({
    files: normalizedFiles,
    dirPrefix: "skills/",
    refBase: `${manifest.id}/shared`,
    resources,
    context: "skills",
  })
  collectToolsUnderPrefix({
    files: normalizedFiles,
    dirPrefix: "tools/",
    refBase: `${manifest.id}/shared`,
    resources,
    context: "tools",
  })
  collectMcpUnderPrefix({
    files: normalizedFiles,
    dirPrefix: "mcp/",
    refBase: `${manifest.id}/shared`,
    resources,
    context: "mcp",
  })

  if (resources.hasLibOrAssets && resources.tools.size === 0) {
    throw new Error(`Expert Squad ${squadID}: lib/ and assets/ files require at least one projected package tool`)
  }

  const knownBuiltInToolIDs = coreBuiltInToolIDs()
  const knownDefaultHostToolIDs = allPackageProjectableDefaultHostToolIDs()
  const materialized: MaterializedExpertSquadCapabilities[] = []

  const schedulerCapabilities = materializeExpertSquadCapabilities({
    manifest,
    projection: manifest.capability_projection.scheduler,
    runtime: { kind: "scheduler" },
    context: "capability_projection.scheduler",
  })
  materialized.push(schedulerCapabilities)
  validateProjection({
    id: manifest.id,
    context: "capability_projection.scheduler",
    capabilities: schedulerCapabilities,
    ownerID: "orchestrator",
    resources,
    knownBuiltInToolIDs,
    projectableBuiltInToolIDs: orchestratorSchedulerProjectableToolIDs(),
    knownDefaultHostToolIDs,
    projectableDefaultHostToolIDs: packageProjectableDefaultHostToolIDsForRole("orchestrator"),
  })
  assertAgentLocalResourcesProjected({
    id: manifest.id,
    agentID: "orchestrator",
    context: "capability_projection.scheduler",
    capabilities: schedulerCapabilities,
    resources,
  })

  for (const [agentID, projection] of Object.entries(manifest.capability_projection.agents)) {
    const context = `capability_projection.agents.${agentID}`
    const baseRole = RuntimeTemplateID.parse(projection.base_role) as RuntimeTemplateIDValue
    const capabilities = materializeExpertSquadCapabilities({
      manifest,
      projection,
      runtime: { kind: "worker", baseRole },
      context,
    })
    materialized.push(capabilities)
    validateProjection({
      id: manifest.id,
      context,
      capabilities,
      ownerID: agentID,
      resources,
      knownBuiltInToolIDs,
      projectableBuiltInToolIDs: projectableRuntimeTemplateBuiltInToolIDs(baseRole),
      knownDefaultHostToolIDs,
      projectableDefaultHostToolIDs: packageProjectableDefaultHostToolIDsForRuntimeTemplate(baseRole),
    })
    assertAgentLocalResourcesProjected({ id: manifest.id, agentID, context, capabilities, resources })
  }

  assertSharedResourcesProjected({ id: manifest.id, capabilities: materialized, resources })

  const tier: RsiTier = highRiskByFile || isHighRiskExpertSquadManifest(manifest) ? 4 : 2
  const packageDigest = computeExpertSquadBundleDigest(normalizedFiles)

  return Object.freeze({
    id: manifest.id,
    namespace: manifest.namespace,
    source: input.source,
    manifest,
    files: Object.freeze(normalizedFiles),
    packageDigest,
    tier,
    skillRefs: Object.freeze([...resources.skills.keys()].sort()),
    toolRefs: Object.freeze([...resources.tools].sort()),
    mcpServerRefs: Object.freeze([...resources.mcpDeclarations].sort()),
    fileCount: Object.keys(normalizedFiles).length,
    totalBytes,
  })
}

export const EXPERT_SQUAD_V2_AUTHORING_CONTRACT_GUIDE = `## Expert Squad v2 Distillation Contract (module: \`expert_squad\`)
When recurring multi-step or multi-role daily workflows should be distilled into a reusable Expert Squad package, author ALL required and applicable files atomically under \`expert-squads/<id>/...\`:
- Required top-level files:
  - \`expert-squads/<id>/expert-squad.jsonc\` (\`schema_version: 2\`, \`namespace: "evolved"\` [NEVER \`"builtin"\`], \`id: "<id>"\` [kebab-case, never colliding with built-ins \`dynamic\`, \`base\`, \`advanced\`, \`research-studio\`, \`squad-sdk\`], \`name\`, \`label\`, \`description\`, \`version: "YYYY.MM.DD.N"\`, \`product_pillars: ["code"] | ["work"] | ["code", "work"]\` [canonically sorted], \`readme: "README.md"\`, \`selector: { summary, selection_guidance, instructions: "selector.md" }\`, optional \`configuration: { fields: [{ key, label, description?, type: "boolean"|"text"|"secret", required, placeholder? }] }\`, optional \`artifact_publishers\`, \`capability_sets\`, \`capability_projection: { scheduler, agents, virtual_workflows }\`).
  - \`expert-squads/<id>/README.md\` (concise operating charter appended to the scheduler prompt).
  - \`expert-squads/<id>/selector.md\` (selection criteria for when to activate this squad).
- Supported package directories:
  - \`agents/orchestrator/system.md\` and \`agents/<agent-id>/system.md\` (ONLY create \`system.md\` when the matching \`capability_projection\` declares \`"prompt": "agents/<agent-id>/system.md"\`, and vice versa).
  - \`skills/<skill-name>/SKILL.md\` (shared package skills referenced as \`capability:skill:package:<id>:<id>%2Fshared%2F<skill-name>\`, with valid YAML frontmatter \`name\`, \`description\`, optional \`required_tools\`; supporting files under \`skills/<skill-name>/references/...\`) or agent-local \`agents/<agent-id>/skills/<skill-name>/SKILL.md\`.
  - Optional executable package tools (Tier 4): \`tools/<tool-id>.ts\` (referenced as \`capability:tool:package:<id>:<id>%2Fshared%2F<tool-id>\`), plus helper modules under \`lib/**\` and templates under \`assets/**\` reachable from projected tools, and optional \`artifact_publishers\` mapping \`"<id>/<artifact-type>"\` keys to projected package tool refs.
  - Optional remote HTTP/HTTPS MCP declarations (Tier 4): \`mcp/<server-id>.jsonc\` (\`{"type":"remote","transport":"streamable-http"|"sse","url":"https://...","capabilities":{"tools":[...],"prompts":[...],"resources":[...]}}\`, referenced as \`capability:mcp_server:package:<id>:<id>%2Fshared%2F<server-id>\` or typed tool/prompt/resource refs).
- Canonical \`capability_projection\` rules:
  - \`scheduler\`: \`base_role: "orchestrator"\`, MUST include \`"capability:capability_set:platform:tool-registry:orchestrator-base"\`, \`"capability:capability_set:platform:tool-registry:scheduler-transport"\`, plus \`"capability:tool:platform:tool-registry:dispatch_agents"\` and \`"capability:tool:platform:tool-registry:manage_task"\` (and any scheduler-projected skills/tools).
  - \`agents\`: keyed by kebab-case dynamic agent IDs; each agent MUST declare \`label\`, \`description\`, \`base_role\` (one of: \`delegated-worker\`, \`intent-analysis\`, \`requirements\`, \`architect\`, \`goal-workload-analyst\`, \`build\`, \`explore\`, \`deep-research\`, \`frontend-research\`, \`frontend-design\`, \`visual-qa\`, \`integrity\`, \`fact-check\`), and \`capability_refs\` including \`"capability:capability_set:platform:tool-registry:<base_role>-base"\`.
  - \`virtual_workflows\`: named workflows with \`label\`, \`description\`, optional \`strategy\` (\`"adaptive" | "dag" | "loop" | "choice"\`), optional \`guidance\`, and \`nodes\` where each node specifies \`agent_id\`, \`description\`, \`depends_on\` (acyclic for \`dag\`), optional \`when\`, and optional \`repeat_until\`.
  - Every declared package skill/tool/MCP file MUST be projected by at least one agent or scheduler (zero orphan files).
  - Tiering: Pure declarative squads (manifest + README + selector + prompts + skills + workflows + configuration) are **Tier 2**; squads declaring \`tools/*.ts\`, \`mcp/*.jsonc\`, \`lib/**\`, \`assets/**\`, \`artifact_publishers\`, \`system_role\`, or \`execution_contract\` are **Tier 4**.`

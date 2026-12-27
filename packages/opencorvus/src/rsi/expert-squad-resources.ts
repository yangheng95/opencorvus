import { createHash } from "node:crypto"
import { parse as parseJsonc, printParseErrorCode, type ParseError } from "jsonc-parser"
import { transform as transformTypeScript } from "sucrase"
import { McpDefinition as PackageMcpDefinitionSchema, RefSegment as RefSegmentSchema, packageMcpRefsExpandedByServers } from "@/expert-squad/package-mcp"
import type { MaterializedExpertSquadCapabilities } from "@/expert-squad/capability-grants"
import { PackageDefinition } from "@/skill/definition"
import { parseFrontmatter } from "@/util/frontmatter"

const PACKAGE_TREE_DIGEST_ABI = "opencorvus.expert-squad.package-tree.v1"

export function parseJsoncStrict(text: string, source: string): unknown {
  const errors: ParseError[] = []
  const parsed = parseJsonc(text, errors, { allowTrailingComma: true })
  if (errors.length > 0) {
    const first = errors[0]!
    throw new Error(`${source}: invalid JSONC (${printParseErrorCode(first.error)} at offset ${first.offset})`)
  }
  return parsed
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

export interface CollectedResources {
  skills: Map<string, { requiredTools: string[] }>
  tools: Set<string>
  mcpDeclarations: Set<string>
  mcpTools: Set<string>
  mcpPrompts: Set<string>
  mcpResources: Set<string>
  hasLibOrAssets: boolean
}

export function collectSkillsUnderPrefix(input: {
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

export function collectToolsUnderPrefix(input: {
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

export function collectMcpUnderPrefix(input: {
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

export function assertAgentLocalResourcesProjected(input: {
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

import { parseFrontmatter } from "@/util/frontmatter"
import type { Skill } from "@/skill"
import { createHash } from "node:crypto"
import { isUtf8 } from "node:buffer"
import type { Dirent } from "fs"
import { readFile } from "fs/promises"
import path from "path"
import z from "zod"
import {
  PACKAGE_SKILL_ABI,
  type Immutable,
  type PreparedPackageSkill,
  type PreparedPackageMcpDeclaration,
  type PreparedPackageMcpCapability,
  McpDefinition,
  type Manifest,
  PACKAGE_MCP_DECLARATION_ABI,
} from "./contract"
import {
  parseJsoncText,
  readOptionalDirectoryEntries,
  relativeRefSegment,
  readRequiredDirectoryEntries,
  validatePackageSkillClosurePaths,
  putUnique,
  packageRelativeSource,
  sha256,
  encodedBundleFile,
  collectFileEntries,
  assertCanonicalRefSegment,
} from "./tree"
import { assertAgentID } from "./manifest"

function packageSkillClosureDigest(files: readonly { path: string; bytes: Uint8Array }[]) {
  const digest = createHash("sha256")
  digest.update(PACKAGE_SKILL_ABI, "utf8")
  for (const file of files) {
    const relativePath = Buffer.from(file.path, "utf8")
    const pathLength = Buffer.allocUnsafe(4)
    pathLength.writeUInt32BE(relativePath.byteLength)
    const byteLength = Buffer.allocUnsafe(8)
    byteLength.writeBigUInt64BE(BigInt(file.bytes.byteLength))
    digest.update(pathLength)
    digest.update(relativePath)
    digest.update(byteLength)
    digest.update(file.bytes)
  }
  return digest.digest("hex")
}

export function deepFreeze<T>(value: T): Immutable<T> {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value as Immutable<T>
}

class ImmutableMapView<Key, Value> implements ReadonlyMap<Key, Value> {
  readonly #values: Map<Key, Value>

  constructor(entries: Iterable<readonly [Key, Value]>) {
    this.#values = new Map(entries)
    Object.freeze(this)
  }

  get size() {
    return this.#values.size
  }

  get(key: Key) {
    return this.#values.get(key)
  }

  has(key: Key) {
    return this.#values.has(key)
  }

  entries() {
    return this.#values.entries()
  }

  keys() {
    return this.#values.keys()
  }

  values() {
    return this.#values.values()
  }

  [Symbol.iterator]() {
    return this.#values[Symbol.iterator]()
  }

  forEach(callback: (value: Value, key: Key, map: ReadonlyMap<Key, Value>) => void, thisArg?: unknown) {
    for (const [key, value] of this.#values) callback.call(thisArg, value, key, this)
  }

  get [Symbol.toStringTag]() {
    return "ImmutableMap"
  }
}

Object.freeze(ImmutableMapView.prototype)

export function immutableMap<Value>(source: ReadonlyMap<string, Value>): ReadonlyMap<string, Immutable<Value>> {
  return new ImmutableMapView([...source].map(([ref, value]) => [ref, deepFreeze(value)] as const))
}

interface DiscoveredPackageTool {
  readonly ref: string
  readonly owner: string
  readonly sourcePath: string
}

interface CollectedPackageResources {
  skills: Map<string, PreparedPackageSkill>
  tools: Map<string, DiscoveredPackageTool>
  mcpDeclarations: Map<string, PreparedPackageMcpDeclaration>
  mcpTools: Map<string, PreparedPackageMcpCapability>
  mcpPrompts: Map<string, PreparedPackageMcpCapability>
  mcpResources: Map<string, PreparedPackageMcpCapability>
}

export function parseMcpDefinitionText(text: string, source: string): McpDefinition {
  return McpDefinition.parse(parseJsoncText(text, source))
}

async function collectSkillRefs(input: {
  packageRoot: string
  root: string
  refBase: string
  resources: CollectedPackageResources
  packageSkillDefinition: z.ZodType<Skill.PackageDefinition>
  context: string
}) {
  const rootEntries = await readOptionalDirectoryEntries(input.root, input.context)
  if (!rootEntries.length) return

  async function walk(current: string, entries: Dirent[]) {
    const skillEntry = entries.find((entry) => entry.name === "SKILL.md")
    if (skillEntry && !skillEntry.isFile()) throw new Error(`${input.context}.SKILL.md: expected file`)
    if (skillEntry) {
      const ref = `${input.refBase}/${relativeRefSegment(input.root, current, input.context)}`
      const sourcePath = path.join(current, "SKILL.md")
      const closure: { path: string; bytes: Uint8Array }[] = []
      async function collectFiles(directory: string, directoryEntries: Dirent[], prefix = "") {
        await Promise.all(
          directoryEntries.map(async (entry) => {
            const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
            const source = path.join(directory, entry.name)
            if (entry.isDirectory()) {
              await collectFiles(
                source,
                await readRequiredDirectoryEntries(source, `Package skill ${ref}.${relativePath}`),
                relativePath,
              )
              return
            }
            if (!entry.isFile()) throw new Error(`Package skill ${ref}.${relativePath}: expected file`)
            closure.push({ path: relativePath, bytes: await readFile(source) })
          }),
        )
      }
      await collectFiles(current, entries)
      closure.sort((left, right) => left.path.localeCompare(right.path))
      validatePackageSkillClosurePaths(
        ref,
        closure.map((file) => file.path),
      )
      const skillFile = closure.find((file) => file.path === "SKILL.md")
      if (!skillFile) throw new Error(`Package skill ${ref}: missing SKILL.md`)
      if (!isUtf8(skillFile.bytes)) throw new Error(`Package skill ${ref}: SKILL.md must be UTF-8 text`)
      const raw = Buffer.from(skillFile.bytes).toString("utf8")
      const parsed = parseFrontmatter(raw)
      const definition = input.packageSkillDefinition.safeParse(parsed.data)
      if (!definition.success) {
        throw new Error(`Package skill ${ref}: invalid frontmatter: ${definition.error.message}`)
      }
      putUnique(
        input.resources.skills,
        ref,
        {
          snapshot: {
            domain: PACKAGE_SKILL_ABI,
            ref,
            source: packageRelativeSource(input.packageRoot, sourcePath, `Package skill ${ref}`),
            sha256: packageSkillClosureDigest(closure),
            files: closure.map((file) => ({
              path: file.path,
              bytes: file.bytes.byteLength,
              sha256: sha256(file.bytes),
            })),
          },
          definition: definition.data,
          content: parsed.content,
          bundle: {
            skill: raw,
            files: Object.fromEntries(
              closure
                .filter((file) => file.path !== "SKILL.md")
                .map((file) => [file.path, encodedBundleFile(file.bytes)]),
            ),
          },
        },
        input.context,
      )
      return
    }

    for (const entry of entries) {
      const child = path.join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(child, await readRequiredDirectoryEntries(child, `${input.context}.${entry.name}`))
        continue
      }
      throw new Error(`${input.context}.${entry.name}: unexpected file outside a named skill directory`)
    }
  }

  await walk(input.root, rootEntries)
}

async function collectRolePackageRefs(input: {
  packageRoot: string
  roleRoot: string
  refBase: string
  owner: string
  resources: CollectedPackageResources
  packageSkillDefinition: z.ZodType<Skill.PackageDefinition>
  context: string
}) {
  await collectSkillRefs({
    packageRoot: input.packageRoot,
    root: path.join(input.roleRoot, "skills"),
    refBase: input.refBase,
    resources: input.resources,
    packageSkillDefinition: input.packageSkillDefinition,
    context: `${input.context}.skills`,
  })
  for (const tool of await collectFileEntries(path.join(input.roleRoot, "tools"), `${input.context}.tools`)) {
    if (!/\.(?:js|ts)$/.test(tool)) throw new Error(`${input.context}.tools.${tool}: unsupported tool extension`)
    const toolID = tool.replace(/\.(?:js|ts)$/, "")
    assertCanonicalRefSegment(toolID, `${input.context}.tools.${tool}`)
    const ref = `${input.refBase}/${toolID}`
    putUnique(
      input.resources.tools,
      ref,
      { ref, owner: input.owner, sourcePath: path.join(input.roleRoot, "tools", tool) },
      `${input.context}.tools`,
    )
  }
  await collectMcpRefs({
    packageRoot: input.packageRoot,
    dir: path.join(input.roleRoot, "mcp"),
    refBase: input.refBase,
    resources: input.resources,
  })
}

export async function collectPackageResources(
  root: string,
  manifest: Manifest,
  packageSkillDefinition: z.ZodType<Skill.PackageDefinition>,
) {
  const resources: CollectedPackageResources = {
    skills: new Map<string, PreparedPackageSkill>(),
    tools: new Map<string, DiscoveredPackageTool>(),
    mcpDeclarations: new Map<string, PreparedPackageMcpDeclaration>(),
    mcpTools: new Map<string, PreparedPackageMcpCapability>(),
    mcpPrompts: new Map<string, PreparedPackageMcpCapability>(),
    mcpResources: new Map<string, PreparedPackageMcpCapability>(),
  }
  const id = manifest.id

  const agentRoot = path.join(root, "agents")
  for (const agentEntry of await readOptionalDirectoryEntries(agentRoot, "agents")) {
    if (!agentEntry.isDirectory()) throw new Error(`agents.${agentEntry.name}: expected directory`)
    const agentID = agentEntry.name
    if (agentID !== "orchestrator") assertAgentID(agentID, `agents.${agentID}`)
    if (agentID !== "orchestrator" && !Object.hasOwn(manifest.capability_projection.agents, agentID)) {
      throw new Error(`agents.${agentID}: directory requires capability_projection.agents.${agentID}`)
    }
    const base = `${id}/${agentID}`
    await collectRolePackageRefs({
      packageRoot: root,
      roleRoot: path.join(agentRoot, agentID),
      refBase: base,
      owner: agentID,
      resources,
      packageSkillDefinition,
      context: `agents.${agentID}`,
    })
  }

  await collectSkillRefs({
    packageRoot: root,
    root: path.join(root, "skills"),
    refBase: `${id}/shared`,
    resources,
    packageSkillDefinition,
    context: "skills",
  })
  for (const tool of await collectFileEntries(path.join(root, "tools"), "tools")) {
    if (!/\.(?:js|ts)$/.test(tool)) throw new Error(`tools.${tool}: unsupported tool extension`)
    const toolID = tool.replace(/\.(?:js|ts)$/, "")
    assertCanonicalRefSegment(toolID, `tools.${tool}`)
    const ref = `${id}/shared/${toolID}`
    putUnique(resources.tools, ref, { ref, owner: "shared", sourcePath: path.join(root, "tools", tool) }, "tools")
  }
  await collectMcpRefs({
    packageRoot: root,
    dir: path.join(root, "mcp"),
    refBase: `${id}/shared`,
    resources,
  })

  return resources
}

async function collectMcpRefs(input: {
  packageRoot: string
  dir: string
  refBase: string
  resources: CollectedPackageResources
}) {
  for (const file of await collectFileEntries(input.dir, input.dir)) {
    if (!/\.(?:json|jsonc)$/.test(file)) {
      throw new Error(`${input.dir}/${file}: unsupported MCP definition extension`)
    }
    const serverID = file.replace(/\.(?:json|jsonc)$/, "")
    assertCanonicalRefSegment(serverID, `${input.dir}/${file}`)
    const serverRef = `${input.refBase}/${serverID}`
    const sourcePath = path.join(input.dir, file)
    const bytes = await readFile(sourcePath)
    const raw = bytes.toString("utf8")
    const definition = parseMcpDefinitionText(raw, sourcePath)
    const declaration: PreparedPackageMcpDeclaration = {
      snapshot: {
        domain: PACKAGE_MCP_DECLARATION_ABI,
        ref: serverRef,
        source: packageRelativeSource(input.packageRoot, sourcePath, `Package MCP server ${serverRef}`),
        sha256: sha256(bytes),
      },
      definition,
    }
    putUnique(input.resources.mcpDeclarations, serverRef, declaration, input.dir)
    for (const tool of definition.capabilities.tools) {
      const ref = `${serverRef}/tool/${tool}`
      putUnique(input.resources.mcpTools, ref, { ref, kind: "tool", name: tool, declaration }, `${serverRef}.tools`)
    }
    for (const prompt of definition.capabilities.prompts) {
      const ref = `${serverRef}/prompt/${prompt}`
      putUnique(
        input.resources.mcpPrompts,
        ref,
        { ref, kind: "prompt", name: prompt, declaration },
        `${serverRef}.prompts`,
      )
    }
    for (const resource of definition.capabilities.resources) {
      const ref = `${serverRef}/resource/${resource}`
      putUnique(
        input.resources.mcpResources,
        ref,
        { ref, kind: "resource", name: resource, declaration },
        `${serverRef}.resources`,
      )
    }
  }
}

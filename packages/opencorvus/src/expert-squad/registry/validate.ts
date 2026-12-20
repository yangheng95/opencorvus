import { packageMcpServerRefFromTypedRef, packageMcpRefsExpandedByServers } from "../package-mcp"
import { PackageToolBundle } from "@/expert-squad/package-tool-bundle"
import { assertSkillProjectionExecutable } from "@/skill/eligibility"
import { assertCapabilityToolDefinitionBudget, NormalizedProviderToolDefinition } from "@/capability/reveal-receipt"
import { DefaultSkillRefSchema } from "@/skill/default-skill-ref"
import { type MaterializedExpertSquadCapabilities } from "@/expert-squad/capability-grants"
import { defaultToolNameFromRef, packageToolProviderName } from "@/expert-squad/provider-names"
import path from "path"
import { collectPackageResources } from "./resources"
import { type ParsedPackageMetadata, readOptionalDirectoryEntries } from "./tree"
import { type ValidatedPackageTool } from "./contract"

function assertDefaultRef(ref: string, kind: string, context: string) {
  const pattern = new RegExp(`^default/${kind}/[^/\\\\]+$`)
  if (!pattern.test(ref)) {
    throw new Error(`${context}: default ${kind} ref "${ref}" must match default/${kind}/<name>`)
  }
}

type PackageResourceIndex = ReadonlyMap<string, unknown>

function assertPackageRef(ref: string, id: string, available: PackageResourceIndex, context: string) {
  if (!ref.startsWith(`${id}/`)) throw new Error(`${context}: package ref "${ref}" must be namespaced by ${id}`)
  if (!available.has(ref)) throw new Error(`${context}: package ref "${ref}" is not declared in this package`)
}

function isSharedPackageRef(ref: string, id: string) {
  return ref.startsWith(`${id}/shared/`)
}

function assertProjectedPackageRef(input: {
  ref: string
  id: string
  available: PackageResourceIndex
  ownerID: string
  context: string
}) {
  const { ref, id, available, ownerID, context } = input
  assertPackageRef(ref, id, available, context)
  if (isSharedPackageRef(ref, id)) return
  if (!ref.startsWith(`${id}/${ownerID}/`)) {
    throw new Error(`${context}: package ref "${ref}" must be shared or owned by agents.${ownerID}`)
  }
}

function assertProjectedPackageMcpTypedRef(input: {
  ref: string
  kind: "tool" | "prompt" | "resource"
  id: string
  available: PackageResourceIndex
  ownerID: string
  context: string
}) {
  const { ref, kind, id, available, ownerID, context } = input
  assertPackageRef(ref, id, available, context)
  const serverRef = packageMcpServerRefFromTypedRef(ref, kind, context)
  if (isSharedPackageRef(serverRef, id)) return
  if (!serverRef.startsWith(`${id}/${ownerID}/`)) {
    throw new Error(`${context}: package MCP ${kind} ref "${ref}" must be shared or owned by agents.${ownerID}`)
  }
}

export function validateProjection(input: {
  id: string
  context: string
  capabilities: MaterializedExpertSquadCapabilities
  ownerID: string
  resources: Awaited<ReturnType<typeof collectPackageResources>>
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
  for (const ref of capabilities.packageSkillRefs) {
    assertProjectedPackageRef({
      ref,
      id,
      available: resources.skills,
      ownerID,
      context,
    })
    assertSkillProjectionExecutable({
      capabilityRef: ref,
      requiredTools: resources.skills.get(ref)!.definition.required_tools,
      projectedToolIDs: skillToolIDs,
      context,
    })
  }
  for (const ref of capabilities.packageToolRefs) {
    assertProjectedPackageRef({
      ref,
      id,
      available: resources.tools,
      ownerID,
      context,
    })
  }
  for (const ref of capabilities.packageMcpServerRefs) {
    assertProjectedPackageRef({
      ref,
      id,
      available: resources.mcpDeclarations,
      ownerID,
      context,
    })
  }
  const serverMountedMcpToolRefs = packageMcpRefsExpandedByServers(
    capabilities.packageMcpServerRefs,
    resources.mcpTools.keys(),
    "tool",
  )
  const serverMountedMcpPromptRefs = packageMcpRefsExpandedByServers(
    capabilities.packageMcpServerRefs,
    resources.mcpPrompts.keys(),
    "prompt",
  )
  const serverMountedMcpResourceRefs = packageMcpRefsExpandedByServers(
    capabilities.packageMcpServerRefs,
    resources.mcpResources.keys(),
    "resource",
  )
  for (const ref of capabilities.packageMcpToolRefs) {
    if (serverMountedMcpToolRefs.has(ref)) {
      throw new Error(`${context}: package MCP tool ref "${ref}" is already mounted by a server capability ref`)
    }
    assertProjectedPackageMcpTypedRef({
      ref,
      kind: "tool",
      id,
      available: resources.mcpTools,
      ownerID,
      context,
    })
  }
  for (const ref of capabilities.packageMcpPromptRefs) {
    if (serverMountedMcpPromptRefs.has(ref)) {
      throw new Error(`${context}: package MCP prompt ref "${ref}" is already mounted by a server capability ref`)
    }
    assertProjectedPackageMcpTypedRef({
      ref,
      kind: "prompt",
      id,
      available: resources.mcpPrompts,
      ownerID,
      context,
    })
  }
  for (const ref of capabilities.packageMcpResourceRefs) {
    if (serverMountedMcpResourceRefs.has(ref)) {
      throw new Error(`${context}: package MCP resource ref "${ref}" is already mounted by a server capability ref`)
    }
    assertProjectedPackageMcpTypedRef({
      ref,
      kind: "resource",
      id,
      available: resources.mcpResources,
      ownerID,
      context,
    })
  }
}

export function assertAgentLocalResourcesProjected(input: {
  id: string
  agentID: string
  context: string
  capabilities: MaterializedExpertSquadCapabilities
  resources: Awaited<ReturnType<typeof collectPackageResources>>
}) {
  const prefix = `${input.id}/${input.agentID}/`
  const assertSelected = (available: PackageResourceIndex, selected: ReadonlySet<string>, kind: string) => {
    for (const ref of available.keys()) {
      if (!ref.startsWith(prefix) || selected.has(ref)) continue
      throw new Error(`${input.context}: agent-local ${kind} "${ref}" is not projected`)
    }
  }

  assertSelected(input.resources.skills, new Set(input.capabilities.packageSkillRefs), "skill")
  assertSelected(input.resources.tools, new Set(input.capabilities.packageToolRefs), "tool")

  const selectedServers = new Set(input.capabilities.packageMcpServerRefs)
  const selectedTypedRefs = new Set([
    ...input.capabilities.packageMcpToolRefs,
    ...input.capabilities.packageMcpPromptRefs,
    ...input.capabilities.packageMcpResourceRefs,
  ])
  for (const serverRef of input.resources.mcpDeclarations.keys()) {
    if (!serverRef.startsWith(prefix) || selectedServers.has(serverRef)) continue
    const typedPrefix = `${serverRef}/`
    if ([...selectedTypedRefs].some((ref) => ref.startsWith(typedPrefix))) continue
    throw new Error(`${input.context}: agent-local MCP server "${serverRef}" is not projected`)
  }
  const selectedForKind = (
    explicit: readonly string[],
    available: PackageResourceIndex,
    kind: "tool" | "prompt" | "resource",
  ) => {
    const selected = new Set(explicit)
    for (const serverRef of selectedServers) {
      for (const ref of available.keys()) {
        if (ref.startsWith(`${serverRef}/${kind}/`)) selected.add(ref)
      }
    }
    assertSelected(available, selected, `MCP ${kind}`)
  }
  selectedForKind(input.capabilities.packageMcpToolRefs, input.resources.mcpTools, "tool")
  selectedForKind(input.capabilities.packageMcpPromptRefs, input.resources.mcpPrompts, "prompt")
  selectedForKind(input.capabilities.packageMcpResourceRefs, input.resources.mcpResources, "resource")
}

export function assertSharedResourcesProjected(input: {
  id: string
  capabilities: readonly MaterializedExpertSquadCapabilities[]
  resources: Awaited<ReturnType<typeof collectPackageResources>>
}) {
  const selectedSkills = new Set<string>()
  const selectedTools = new Set<string>()
  const selectedServers = new Set<string>()
  const selectedMcpTools = new Set<string>()
  const selectedMcpPrompts = new Set<string>()
  const selectedMcpResources = new Set<string>()
  for (const capabilities of input.capabilities) {
    for (const ref of capabilities.packageSkillRefs) selectedSkills.add(ref)
    for (const ref of capabilities.packageToolRefs) selectedTools.add(ref)
    for (const ref of capabilities.packageMcpServerRefs) selectedServers.add(ref)
    for (const ref of capabilities.packageMcpToolRefs) {
      selectedMcpTools.add(ref)
      selectedServers.add(packageMcpServerRefFromTypedRef(ref, "tool", "shared package MCP tool"))
    }
    for (const ref of capabilities.packageMcpPromptRefs) {
      selectedMcpPrompts.add(ref)
      selectedServers.add(packageMcpServerRefFromTypedRef(ref, "prompt", "shared package MCP prompt"))
    }
    for (const ref of capabilities.packageMcpResourceRefs) {
      selectedMcpResources.add(ref)
      selectedServers.add(packageMcpServerRefFromTypedRef(ref, "resource", "shared package MCP resource"))
    }
    for (const ref of packageMcpRefsExpandedByServers(
      capabilities.packageMcpServerRefs,
      input.resources.mcpTools.keys(),
      "tool",
    )) {
      selectedMcpTools.add(ref)
    }
    for (const ref of packageMcpRefsExpandedByServers(
      capabilities.packageMcpServerRefs,
      input.resources.mcpPrompts.keys(),
      "prompt",
    )) {
      selectedMcpPrompts.add(ref)
    }
    for (const ref of packageMcpRefsExpandedByServers(
      capabilities.packageMcpServerRefs,
      input.resources.mcpResources.keys(),
      "resource",
    )) {
      selectedMcpResources.add(ref)
    }
  }
  const assertSelected = (available: PackageResourceIndex, selected: ReadonlySet<string>, kind: string) => {
    for (const ref of available.keys()) {
      if (!isSharedPackageRef(ref, input.id) || selected.has(ref)) continue
      throw new Error(`Shared package ${kind} "${ref}" is not projected`)
    }
  }
  assertSelected(input.resources.skills, selectedSkills, "skill")
  assertSelected(input.resources.tools, selectedTools, "tool")
  assertSelected(input.resources.mcpDeclarations, selectedServers, "MCP server")
  assertSelected(input.resources.mcpTools, selectedMcpTools, "MCP tool")
  assertSelected(input.resources.mcpPrompts, selectedMcpPrompts, "MCP prompt")
  assertSelected(input.resources.mcpResources, selectedMcpResources, "MCP resource")
}

export async function preparePackageToolBundles(input: {
  metadata: ParsedPackageMetadata
  resources: Awaited<ReturnType<typeof collectPackageResources>>
}): Promise<ReadonlyMap<string, ValidatedPackageTool>> {
  const tools = [...input.resources.tools.values()].sort((left, right) =>
    left.ref < right.ref ? -1 : left.ref > right.ref ? 1 : 0,
  )
  const prepared = await PackageToolBundle.prepareMany(
    tools.map((tool) => ({
      packageID: input.metadata.id,
      packageRoot: input.metadata.root,
      ref: tool.ref,
      owner: tool.owner,
      sourcePath: tool.sourcePath,
    })),
  )
  const validated = new Map<string, ValidatedPackageTool>()
  for (const bundle of prepared) {
    const { introspectPackageToolForValidation } = await import("@/expert-squad/package-tool-capsule")
    const definition = await introspectPackageToolForValidation({ prepared: bundle, cwd: input.metadata.root })
    assertCapabilityToolDefinitionBudget(
      bundle.snapshot.ref,
      NormalizedProviderToolDefinition.parse({
        name: packageToolProviderName(bundle.snapshot.ref),
        description: definition.description,
        input_schema: definition.inputSchema,
        strict: false,
      }),
    )
    validated.set(bundle.snapshot.ref, { ...bundle, definition })
  }
  return validated
}

async function collectLibraryFiles(packageRoot: string): Promise<string[]> {
  const result: string[] = []
  const walk = async (root: string, current: string, context: string): Promise<void> => {
    for (const entry of await readOptionalDirectoryEntries(current, context)) {
      const target = path.join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(root, target, `${context}.${entry.name}`)
        continue
      }
      if (!entry.isFile()) throw new Error(`${context}.${entry.name}: expected file`)
      result.push(path.relative(packageRoot, target).split(path.sep).join("/"))
    }
  }
  await walk(packageRoot, path.join(packageRoot, "lib"), "lib")
  const agentRoot = path.join(packageRoot, "agents")
  for (const agent of await readOptionalDirectoryEntries(agentRoot, "agents")) {
    if (!agent.isDirectory()) continue
    await walk(packageRoot, path.join(agentRoot, agent.name, "lib"), `agents.${agent.name}.lib`)
  }
  return result.sort((left, right) => left.localeCompare(right))
}

export async function assertLibraryFilesReachable(
  packageRoot: string,
  bundles: ReadonlyMap<string, PackageToolBundle.Prepared>,
) {
  const reachable = new Set(
    [...bundles.values()].flatMap((bundle) =>
      bundle.snapshot.files
        .map((entry) => entry.path)
        .filter((relative) => relative.startsWith("lib/") || /\/lib\//.test(relative)),
    ),
  )
  for (const relative of await collectLibraryFiles(packageRoot)) {
    if (!reachable.has(relative))
      throw new Error(`${relative}: package library file is not reachable from a projected tool`)
  }
}

async function collectAssetFiles(packageRoot: string) {
  const assetsRoot = path.join(packageRoot, "assets")
  const result: string[] = []
  const walk = async (directory: string, context: string): Promise<void> => {
    for (const entry of await readOptionalDirectoryEntries(directory, context)) {
      const target = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        await walk(target, `${context}.${entry.name}`)
        continue
      }
      if (!entry.isFile()) throw new Error(`${context}.${entry.name}: expected file`)
      result.push(path.relative(packageRoot, target).split(path.sep).join("/"))
    }
  }
  await walk(assetsRoot, "assets")
  return result.sort((left, right) => left.localeCompare(right))
}

export async function assertAssetFilesReachable(
  packageRoot: string,
  bundles: ReadonlyMap<string, PackageToolBundle.Prepared>,
) {
  const reachable = new Set(
    [...bundles.values()].flatMap((bundle) =>
      bundle.snapshot.files.map((entry) => entry.path).filter((relative) => relative.startsWith("assets/")),
    ),
  )
  for (const relative of await collectAssetFiles(packageRoot)) {
    if (!reachable.has(relative)) throw new Error(`${relative}: package asset is not reachable from a projected tool`)
  }
}

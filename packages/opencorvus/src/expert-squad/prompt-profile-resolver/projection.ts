import { TASK_OWNER_REGISTRY_TOOL_IDS } from "@/agent/tool-pool-data"
import type { RuntimeTemplateID } from "@/agent/runtime-template-id"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { UNIVERSAL_BUILD_AGENT_ID } from "@/agent/universal-build"
import { Config } from "@/config/config"
import { builtInToolProviderState } from "@/tool/global-tools"
import { compareCanonicalStrings } from "../projection-hash"
import { CAPABILITY_SEARCH_TOOL_ID } from "@/tool/capability-search"
import { ExpertSquadRegistry } from "../registry"
import { type MaterializedExpertSquadCapabilities } from "../capability-grants"
import {
  type ConfigLike,
  type CapabilityProjectionPurpose,
  type ResolvedDefaultMcpProjection,
  type ResolvedProviderRef,
  type PackageMcpRefInventory,
  type ResolvedSchedulerCapability,
  type ActiveProfilePackage,
  type ResolvedPackageTool,
  type ResolvedPackageMcpRef,
} from "./contract"
import {
  defaultMcpToolProviderName,
  defaultMcpPromptProviderName,
  defaultMcpResourceProviderName,
  packageToolProviderName,
} from "./digest"
import { universalBuildProjection } from "./package"

type McpCapabilityKind = "tool" | "prompt" | "resource"

function defaultMcpTypedPartsFromRef(
  ref: string,
  expectedKind?: McpCapabilityKind,
): { serverName: string; kind: McpCapabilityKind; itemName: string } {
  const match = /^default\/mcp\/([^/\\]+)\/(tool|prompt|resource)\/([^/\\]+)$/.exec(ref)
  if (!match) throw new Error(`Invalid default MCP ref ${JSON.stringify(ref)}`)
  const kind = match[2]! as McpCapabilityKind
  if (expectedKind && kind !== expectedKind) {
    throw new Error(`Invalid default MCP ${expectedKind} ref ${JSON.stringify(ref)}`)
  }
  return { serverName: match[1]!, kind, itemName: match[3]! }
}

export function defaultMcpToolPartsFromRef(ref: string): { serverName: string; toolName: string } {
  const { serverName, itemName } = defaultMcpTypedPartsFromRef(ref, "tool")
  return { serverName, toolName: itemName }
}

export function resolveDefaultMcpProjection(
  config: ConfigLike,
  grants: MaterializedExpertSquadCapabilities,
  context: string,
  purpose: CapabilityProjectionPurpose,
): ResolvedDefaultMcpProjection {
  const tools = resolvedProviderRefs(grants.defaultMcpToolRefs, defaultMcpToolProviderName, context)
  const prompts = resolvedProviderRefs(grants.defaultMcpPromptRefs, defaultMcpPromptProviderName, context)
  const resources = resolvedProviderRefs(grants.defaultMcpResourceRefs, defaultMcpResourceProviderName, context)
  const servers = new Map<string, Config.Mcp>()
  const disabled = new Set<string>()
  for (const { ref } of [...tools, ...prompts, ...resources]) {
    const { serverName } = defaultMcpTypedPartsFromRef(ref)
    if (servers.has(serverName) || disabled.has(serverName)) continue
    const server = Object.hasOwn(config.mcp ?? {}, serverName) ? config.mcp?.[serverName] : undefined
    if (!server) throw new Error(`Active expert squad projects missing default MCP server default/mcp/${serverName}.`)
    if (purpose === "inspection" && server.enabled === false) {
      disabled.add(serverName)
      continue
    }
    if (server.enabled === false || !("type" in server)) {
      throw new Error(
        `Active expert squad projects default MCP server default/mcp/${serverName}, which configuration has disabled.`,
      )
    }
    servers.set(serverName, Config.Mcp.parse(server))
  }
  const available = (refs: ResolvedProviderRef[]) =>
    refs.filter(({ ref }) => servers.has(defaultMcpTypedPartsFromRef(ref).serverName))
  return {
    defaultMcpTools: available(tools),
    defaultMcpPrompts: available(prompts),
    defaultMcpResources: available(resources),
    defaultMcpServers: Object.fromEntries(servers),
    disabledDefaultMcpServers: [...disabled].sort(compareCanonicalStrings),
  }
}

function packageMcpKindRefs(
  pkg: PackageMcpRefInventory,
  kind: McpCapabilityKind,
): ReadonlyMap<string, ExpertSquadRegistry.PreparedPackageMcpCapability> {
  if (kind === "tool") return pkg.packageMcpTools
  if (kind === "prompt") return pkg.packageMcpPrompts
  return pkg.packageMcpResources
}

function projectionPackageMcpKindRefs(
  grants: MaterializedExpertSquadCapabilities,
  kind: McpCapabilityKind,
): readonly string[] {
  if (kind === "tool") return grants.packageMcpToolRefs
  if (kind === "prompt") return grants.packageMcpPromptRefs
  return grants.packageMcpResourceRefs
}

export function effectivePackageMcpRefs(input: {
  active:
    | { builtIn: true }
    | {
        builtIn: false
        pkg: PackageMcpRefInventory
      }
  grants: MaterializedExpertSquadCapabilities
  kind: McpCapabilityKind
  context: string
}): string[] {
  if (input.active.builtIn) return []
  const available = packageMcpKindRefs(input.active.pkg, input.kind)
  const result: string[] = []
  const seen = new Map<string, string>()
  const add = (ref: string, source: string) => {
    const previous = seen.get(ref)
    if (previous) {
      throw new Error(
        `${input.context}: package MCP ${input.kind} ref ${ref} is declared by both ${previous} and ${source}`,
      )
    }
    if (!available.has(ref)) {
      throw new Error(`${input.context}: package MCP ${input.kind} ref ${ref} is not declared in the active package`)
    }
    seen.set(ref, source)
    result.push(ref)
  }

  for (const serverRef of input.grants.packageMcpServerRefs) {
    if (!input.active.pkg.packageMcpDeclarations.has(serverRef)) {
      throw new Error(`${input.context}: package MCP server ref ${serverRef} is not declared in the active package`)
    }
    const prefix = `${serverRef}/${input.kind}/`
    const expanded = [...available.keys()].filter((item) => item.startsWith(prefix)).sort(compareCanonicalStrings)
    for (const ref of expanded) add(ref, `package MCP server capability ${serverRef}`)
  }
  for (const ref of projectionPackageMcpKindRefs(input.grants, input.kind)) {
    add(ref, `package_mcp_${input.kind}_refs`)
  }
  return result
}

export function activeProjectedSchedulerToolIDs(capability: ResolvedSchedulerCapability): string[] {
  return unique([
    ...capability.builtInToolIDs,
    ...capability.defaultTools.map((entry) => entry.providerName),
    ...capability.packageTools.map((entry) => entry.providerName),
    ...capability.defaultMcpTools.map((entry) => entry.providerName),
    ...capability.packageMcpTools.map((entry) => entry.providerName),
  ])
}

export function schedulerRuntimeToolIDs(capability: ResolvedSchedulerCapability): string[] {
  return [
    ...capability.builtInToolIDs.filter(
      (toolID) => toolID !== CAPABILITY_SEARCH_TOOL_ID && !TASK_OWNER_REGISTRY_TOOL_IDS.includes(toolID),
    ),
    ...capability.defaultTools.map((entry) => entry.providerName),
  ]
}

function assertProjectableBuiltInToolIDs(
  toolIDs: Iterable<string>,
  projectableToolIDs: ReadonlySet<string>,
  context: string,
) {
  for (const toolID of toolIDs) {
    if (!projectableToolIDs.has(toolID)) {
      throw new Error(`${context} cannot project built-in tool ${JSON.stringify(toolID)} from this runtime template`)
    }
  }
}

function expandedProjectedBuiltInToolIDs(input: {
  inheritedToolIDs: Iterable<string>
  explicitToolIDs: Iterable<string>
  projectableToolIDs: ReadonlySet<string>
  context: string
}): string[] {
  const toolIDs = new Set<string>()
  // Package grants describe the role. The live registry applies per-step configuration.
  for (const toolID of input.inheritedToolIDs) {
    if (builtInToolProviderState(toolID) !== "unavailable") toolIDs.add(toolID)
  }
  for (const toolID of input.explicitToolIDs) {
    if (builtInToolProviderState(toolID) === "unavailable") {
      throw new Error(`${input.context} cannot project unavailable built-in tool ${JSON.stringify(toolID)}`)
    }
    toolIDs.add(toolID)
  }
  assertProjectableBuiltInToolIDs(toolIDs, input.projectableToolIDs, input.context)
  return [...toolIDs]
}

export function expandedSchedulerBuiltInToolIDs(grants: MaterializedExpertSquadCapabilities): string[] {
  return expandedProjectedBuiltInToolIDs({
    inheritedToolIDs: grants.builtInToolIDs.filter((toolID) => !grants.explicitBuiltInToolIDs.includes(toolID)),
    explicitToolIDs: grants.explicitBuiltInToolIDs,
    projectableToolIDs: AgentToolPool.orchestratorSchedulerProjectableToolIDs(),
    context: "Orchestrator scheduler template",
  })
}

export function expandedWorkerBuiltInToolIDs(
  baseRole: RuntimeTemplateID,
  grants: MaterializedExpertSquadCapabilities,
): string[] {
  return expandedProjectedBuiltInToolIDs({
    inheritedToolIDs: grants.builtInToolIDs.filter((toolID) => !grants.explicitBuiltInToolIDs.includes(toolID)),
    explicitToolIDs: grants.explicitBuiltInToolIDs,
    projectableToolIDs: AgentToolPool.projectableRuntimeTemplateBuiltInToolIDs(baseRole),
    context: `Worker base-role template ${baseRole}`,
  })
}

export function workerProjectionForAgentID(
  active: ActiveProfilePackage,
  agentID: string,
): ExpertSquadRegistry.AgentProjectionEntry | undefined {
  if (agentID === UNIVERSAL_BUILD_AGENT_ID) {
    return { agentID, baseRole: "build", projection: universalBuildProjection }
  }
  return ExpertSquadRegistry.agentProjectionForID(
    active.pkg.manifest,
    agentID,
    `Active expert squad ${JSON.stringify(active.profileID)}`,
  )
}

export function resolvedProviderRefs(
  refs: readonly string[],
  providerNameForRef: (ref: string) => string,
  context: string,
): ResolvedProviderRef[] {
  const seenProviderNames = new Set<string>()
  return refs.map((ref) => {
    const providerName = providerNameForRef(ref)
    if (seenProviderNames.has(providerName)) {
      throw new Error(`${context} provider name collision for ${ref}: ${providerName}`)
    }
    seenProviderNames.add(providerName)
    return { ref, providerName }
  })
}

export function assertDefaultToolsDoNotRepeatBuiltIns(
  builtInToolIDs: readonly string[],
  defaultTools: readonly ResolvedProviderRef[],
  context: string,
): void {
  const builtIns = new Set(builtInToolIDs)
  for (const entry of defaultTools) {
    if (builtIns.has(entry.providerName)) {
      throw new Error(`${context} declares ${entry.ref} as both a built-in and default tool`)
    }
  }
}

export function assertProjectableDefaultHostTools(
  defaultTools: readonly ResolvedProviderRef[],
  baseRole: RuntimeTemplateID,
  context: string,
): void {
  const projectable = AgentToolPool.packageProjectableDefaultHostToolIDsForRuntimeTemplate(baseRole)
  for (const entry of defaultTools) {
    if (!projectable.has(entry.providerName)) {
      throw new Error(`${context} cannot project default host tool ${entry.ref} from base-role template ${baseRole}`)
    }
  }
}

export function assertProjectableSchedulerDefaultHostTools(
  defaultTools: readonly ResolvedProviderRef[],
  context: string,
): void {
  const projectable = AgentToolPool.packageProjectableDefaultHostToolIDs("orchestrator")
  for (const entry of defaultTools) {
    if (!projectable.has(entry.providerName)) {
      throw new Error(`${context} cannot project default host tool ${entry.ref} from scheduler template orchestrator`)
    }
  }
}

export function resolvedPackageTools(active: ActiveProfilePackage, refs: readonly string[]): ResolvedPackageTool[] {
  if (active.builtIn) return []
  return resolvedProviderRefs(
    refs,
    packageToolProviderName,
    `Active expert squad ${active.profileID} package tools`,
  ).map((entry) => {
    const prepared = active.pkg.packageToolBundles.get(entry.ref)
    if (!prepared) {
      throw new Error(`Active expert squad ${active.profileID} has no prepared package tool ${entry.ref}.`)
    }
    if (!active.pkg.installationScope) {
      throw new Error(`Active external expert squad ${active.profileID} is missing installation scope.`)
    }
    return {
      ...entry,
      prepared,
      configuration: active.pkg.manifest.configuration,
      installationScope: active.pkg.installationScope,
      namespace: active.pkg.namespace,
    }
  })
}

export function resolvedPackageMcpRefs(
  active: ActiveProfilePackage,
  refs: readonly string[],
  kind: McpCapabilityKind,
  providerNameForRef: (ref: string) => string,
  context: string,
): ResolvedPackageMcpRef[] {
  if (active.builtIn) return []
  const preparedByRef = packageMcpKindRefs(active.pkg, kind)
  return resolvedProviderRefs(refs, providerNameForRef, context).map((entry) => {
    const prepared = preparedByRef.get(entry.ref)
    if (!prepared) {
      throw new Error(`Active expert squad ${active.profileID} has no prepared package MCP ${kind} ${entry.ref}.`)
    }
    return { ...entry, prepared }
  })
}

function unique(input: Iterable<string>): string[] {
  return [...new Set(input)]
}

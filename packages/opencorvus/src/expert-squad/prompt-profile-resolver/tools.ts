import { isDeepStrictEqual } from "node:util"
import { createHash, randomUUID } from "node:crypto"
import { jsonSchema, tool, type Tool as AITool } from "ai"
import { Config } from "@/config/config"
import { Truncate } from "@/tool/truncation"
import { projectedMcpToolMetadata } from "@/tool/projected-task-tool-runtime-binding"
import { MCP } from "@/mcp"
import { materializeMcpToolResult } from "@/mcp/materialize"
import { toolResultFileParts } from "@/tool/result-attachment-materialization"
import { withTaskScopedPluginToolHost } from "@/tool/plugin-tool-host"
import {
  bindPackageToolRuntime,
  bindProjectedTaskToolRuntime,
  executionAuthorityFromTaskToolScope,
  resolvePackageTaskToolExecutionScope,
  resolveProjectedTaskToolExecutionScope,
  type PackageToolRuntimeBinding,
  type ProjectedTaskToolRuntimeBinding,
} from "@/tool/task-tool-execution-scope"
import { executePackageToolInCapsule, introspectPackageToolInCapsule } from "../package-tool-capsule"
import { ExpertSquadRegistry } from "../registry"
import { ExpertSquadConfigurationStore } from "../configuration"
import {
  type ResolvedSchedulerCapability,
  type ResolvedWorkerCapability,
  type PreparedPackageTool,
  type ResolvedPackageTool,
  type ResolvedPackageMcpRef,
} from "./contract"
import { defaultMcpToolPartsFromRef } from "./projection"
import { defaultToolNameFromRef } from "./digest"

function projectedTaskToolBinding(input: {
  capability: ResolvedSchedulerCapability | ResolvedWorkerCapability
  taskID: string
  projectDirectory: string
  ownerKind: ProjectedTaskToolRuntimeBinding["ownerKind"]
  providerKind: ProjectedTaskToolRuntimeBinding["providerKind"]
  toolRef: string
  providerName: string
  mcpServerConfigSHA256?: string
}): ProjectedTaskToolRuntimeBinding {
  return {
    taskID: input.taskID,
    projectDirectory: input.projectDirectory,
    ownerKind: input.ownerKind,
    expertSquadID: input.capability.expertSquadID,
    packageRevision: input.capability.packageRevision,
    agentID: input.capability.identity.agentID,
    projectionHash: input.capability.identity.projectionHash,
    providerKind: input.providerKind,
    toolRef: input.toolRef,
    providerName: input.providerName,
    runtimeToolID: randomUUID(),
    ...(input.mcpServerConfigSHA256 ? { mcpServerConfigSHA256: input.mcpServerConfigSHA256 } : {}),
  }
}

function mcpServerConfigSHA256(config: unknown): string {
  const stable = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`
    if (value && typeof value === "object") {
      return `{${Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
        .join(",")}}`
    }
    return JSON.stringify(value)
  }
  return createHash("sha256").update(stable(config)).digest("hex")
}

async function packageToolFromDefinition(input: {
  packageID: string
  ref: string
  providerName: string
  prepared: PreparedPackageTool
  configuration?: ExpertSquadRegistry.LoadedPackage["manifest"]["configuration"]
  installationScope: "project" | "global"
  namespace: string
  binding: PackageToolRuntimeBinding
  executionDirectory: string
}) {
  if (input.prepared.snapshot.ref !== input.ref) {
    throw new Error(
      `Active expert squad ${input.packageID} package tool ${input.ref} resolved bundle for ${input.prepared.snapshot.ref}.`,
    )
  }
  const definition = await introspectPackageToolInCapsule({
    prepared: input.prepared,
    taskID: input.binding.taskID,
    cwd: input.executionDirectory,
  })
  if (!isDeepStrictEqual(definition, input.prepared.definition)) {
    throw new Error(
      `Package Tool ${input.ref} runtime definition differs from its admitted frozen executable definition.`,
    )
  }
  const runtimeTool = tool({
    description: definition.description,
    inputSchema: jsonSchema(definition.inputSchema),
    async execute(args, options) {
      const scope = await resolvePackageTaskToolExecutionScope({ options, expected: input.binding })
      const abort = (options as { abortSignal?: AbortSignal } | undefined)?.abortSignal
      if (!abort) throw new Error(`Package tool ${input.ref} requires the current invocation abort signal.`)
      const result = await withTaskScopedPluginToolHost(
        scope,
        async (host) => {
          return executePackageToolInCapsule({
            prepared: input.prepared,
            taskID: scope.taskID,
            cwd: input.executionDirectory,
            args,
            abort,
            host,
            context: {
              sessionID: scope.sessionID,
              messageID: scope.messageID,
              agent: scope.owner.agentID,
              directory: input.executionDirectory,
              worktree: input.executionDirectory,
              configuration: await ExpertSquadConfigurationStore.values({
                identity: {
                  installationScope: input.installationScope,
                  projectID: input.installationScope === "project" ? scope.projectID : null,
                  namespace: input.namespace,
                  id: input.packageID,
                },
                configuration: input.configuration,
              }),
            },
          })
        },
        abort,
      )
      const truncated = await Truncate.output(
        result.output,
        { sessionID: scope.sessionID, executionAuthority: executionAuthorityFromTaskToolScope(scope) },
        scope.executionSurface,
      )
      const resultMetadata: Record<string, unknown> = {
        ...(Object.keys(result.metadata).length > 0 ? { package_metadata: result.metadata } : {}),
        package_tool_ref: input.ref,
        expert_squad_id: input.packageID,
        provider_tool_name: input.providerName,
        source_path: input.prepared.snapshot.entry,
        truncated: truncated.truncated,
      }
      if (truncated.truncated && truncated.outputPath) resultMetadata.outputPath = truncated.outputPath
      return {
        title: result.title,
        output: truncated.content,
        metadata: resultMetadata,
      }
    },
  })
  return bindPackageToolRuntime(runtimeTool, input.binding)
}

async function schedulerPackageTools<T>(
  capability: ResolvedSchedulerCapability,
  input: { taskID: string; projectDirectory: string },
  entries: readonly ResolvedPackageTool[] = capability.packageTools,
): Promise<Record<string, T>> {
  if (capability.builtIn || entries.length === 0) return {}
  const result: Record<string, T> = {}
  for (const packageTool of entries) {
    if (Object.hasOwn(result, packageTool.providerName)) {
      throw new Error(`Package tool provider name collision for ${packageTool.ref}: ${packageTool.providerName}`)
    }
    result[packageTool.providerName] = (await packageToolFromDefinition({
      packageID: capability.expertSquadID,
      ref: packageTool.ref,
      providerName: packageTool.providerName,
      prepared: packageTool.prepared,
      configuration: packageTool.configuration,
      installationScope: packageTool.installationScope,
      namespace: packageTool.namespace,
      binding: {
        ...projectedTaskToolBinding({
          capability,
          taskID: input.taskID,
          projectDirectory: input.projectDirectory,
          ownerKind: "projected-scheduler",
          providerKind: "package-tool",
          toolRef: packageTool.ref,
          providerName: packageTool.providerName,
        }),
        providerKind: "package-tool",
        compiledBundleSHA256: packageTool.prepared.snapshot.compiledBundleSHA256,
      },
      executionDirectory: input.projectDirectory,
    })) as T
  }
  return result
}

async function workerPackageTools<T>(
  capability: ResolvedWorkerCapability,
  input: {
    taskID: string
    projectDirectory: string
    toolDirectory: string
  },
  entries: readonly ResolvedPackageTool[] = capability.packageTools,
): Promise<Record<string, T>> {
  if (capability.builtIn || entries.length === 0) return {}
  const result: Record<string, T> = {}
  for (const packageTool of entries) {
    if (Object.hasOwn(result, packageTool.providerName)) {
      throw new Error(`Package tool provider name collision for ${packageTool.ref}: ${packageTool.providerName}`)
    }
    result[packageTool.providerName] = (await packageToolFromDefinition({
      packageID: capability.expertSquadID,
      ref: packageTool.ref,
      providerName: packageTool.providerName,
      prepared: packageTool.prepared,
      configuration: packageTool.configuration,
      installationScope: packageTool.installationScope,
      namespace: packageTool.namespace,
      binding: {
        ...projectedTaskToolBinding({
          capability,
          taskID: input.taskID,
          projectDirectory: input.projectDirectory,
          ownerKind: "projected-worker",
          providerKind: "package-tool",
          toolRef: packageTool.ref,
          providerName: packageTool.providerName,
        }),
        providerKind: "package-tool",
        compiledBundleSHA256: packageTool.prepared.snapshot.compiledBundleSHA256,
      },
      executionDirectory: input.toolDirectory,
    })) as T
  }
  return result
}

function mcpConfigFromDefinition(
  definition: ExpertSquadRegistry.PreparedPackageMcpDeclaration["definition"],
): Config.Mcp {
  const { capabilities: _capabilities, ...config } = definition
  return Config.Mcp.parse(config)
}

async function packageMcpToolFromDefinition(input: {
  packageID: string
  cwd: string
  prepared: ExpertSquadRegistry.PreparedPackageMcpCapability
  providerName: string
  binding: ProjectedTaskToolRuntimeBinding
  connectionOwner: MCP.ScopedConnectionOwner
  globalMcpTimeout?: number
}) {
  if (input.prepared.kind !== "tool") {
    throw new Error(`Prepared package MCP item ${input.prepared.ref} is not a tool.`)
  }
  const rawTool = await MCP.exactScopedTool({
    key: input.providerName,
    credentialAuthority: { kind: "independent" },
    mcp: mcpConfigFromDefinition(input.prepared.declaration.definition),
    toolName: input.prepared.name,
    cwd: input.cwd,
    globalTimeout: input.globalMcpTimeout,
    connectionOwner: input.connectionOwner,
    connectionIdentity: `package:${input.packageID}:${input.prepared.declaration.snapshot.ref}`,
    processAuthority: MCP.taskProcessAuthority(input.binding.taskID, input.cwd),
  })
  const execute = (rawTool as { execute?: (args: unknown, options?: unknown) => unknown }).execute
  if (typeof execute !== "function") throw new Error(`Package MCP tool ${input.prepared.ref} is not executable.`)
  const runtimeTool = {
    ...(rawTool as object),
    async execute(args: unknown, options: unknown) {
      const scope = await resolveProjectedTaskToolExecutionScope({ options, expected: input.binding })
      const result = (await execute(args, options)) as Awaited<ReturnType<typeof MCP.callScopedTool>>
      const materialized = await materializeMcpToolResult({
        projectID: scope.projectID,
        result,
      })
      const truncated = await Truncate.output(
        materialized.text,
        { sessionID: scope.sessionID, executionAuthority: executionAuthorityFromTaskToolScope(scope) },
        scope.executionSurface,
      )
      return MCP.bindAppToolResult(
        {
          title: "",
          output: truncated.content,
          metadata: {
            ...materialized.metadata,
            ...projectedMcpToolMetadata(input.binding),
            expert_squad_id: input.packageID,
            source_path: input.prepared.declaration.snapshot.source,
            truncated: truncated.truncated,
            ...(truncated.truncated && truncated.outputPath ? { outputPath: truncated.outputPath } : {}),
          },
          attachments: toolResultFileParts(materialized.attachments, scope),
          content: result.content,
        },
        result,
      )
    },
  }
  MCP.copyAppToolBinding(rawTool as object, runtimeTool)
  return bindProjectedTaskToolRuntime(runtimeTool, input.binding)
}

async function defaultMcpToolFromConfig(input: {
  ref: string
  mcpServers: Record<string, Config.Mcp>
  cwd: string
  binding: ProjectedTaskToolRuntimeBinding
  connectionOwner: MCP.ScopedConnectionOwner
  globalMcpTimeout?: number
}) {
  const { serverName, toolName } = defaultMcpToolPartsFromRef(input.ref)
  const mcp = input.mcpServers[serverName]
  if (!mcp) throw new Error(`Active expert squad projects missing default MCP server default/mcp/${serverName}.`)
  const rawTool = await MCP.exactScopedTool({
    key: serverName,
    credentialAuthority: { kind: "project", serverID: serverName },
    mcp,
    toolName,
    cwd: input.cwd,
    globalTimeout: input.globalMcpTimeout,
    connectionOwner: input.connectionOwner,
    connectionIdentity: `default/mcp/${serverName}`,
    processAuthority: MCP.taskProcessAuthority(input.binding.taskID, input.cwd),
  })
  const execute = (rawTool as { execute?: (args: unknown, options?: unknown) => unknown }).execute
  if (typeof execute !== "function") throw new Error(`Default MCP tool ${input.ref} is not executable.`)
  const runtimeTool = {
    ...(rawTool as object),
    async execute(args: unknown, options: unknown) {
      const scope = await resolveProjectedTaskToolExecutionScope({ options, expected: input.binding })
      const result = (await execute(args, options)) as Awaited<ReturnType<typeof MCP.callScopedTool>>
      const materialized = await materializeMcpToolResult({
        projectID: scope.projectID,
        result,
      })
      const truncated = await Truncate.output(
        materialized.text,
        { sessionID: scope.sessionID, executionAuthority: executionAuthorityFromTaskToolScope(scope) },
        scope.executionSurface,
      )
      return MCP.bindAppToolResult(
        {
          title: "",
          output: truncated.content,
          metadata: {
            ...materialized.metadata,
            ...projectedMcpToolMetadata(input.binding),
            default_mcp_server: serverName,
            truncated: truncated.truncated,
            ...(truncated.truncated && truncated.outputPath ? { outputPath: truncated.outputPath } : {}),
          },
          attachments: toolResultFileParts(materialized.attachments, scope),
          content: result.content,
        },
        result,
      )
    },
  }
  MCP.copyAppToolBinding(rawTool as object, runtimeTool)
  return bindProjectedTaskToolRuntime(runtimeTool, input.binding)
}

async function schedulerPackageMcpTools<T>(
  capability: ResolvedSchedulerCapability,
  input: { taskID: string; projectDirectory: string; connectionOwner: MCP.ScopedConnectionOwner },
  entries: readonly ResolvedPackageMcpRef[] = capability.packageMcpTools,
): Promise<Record<string, T>> {
  if (capability.builtIn || entries.length === 0) return {}
  const result: Record<string, T> = {}
  for (const entry of entries) {
    if (Object.hasOwn(result, entry.providerName)) {
      throw new Error(`Package MCP tool provider name collision for ${entry.ref}: ${entry.providerName}`)
    }
    result[entry.providerName] = (await packageMcpToolFromDefinition({
      packageID: capability.expertSquadID,
      cwd: input.projectDirectory,
      prepared: entry.prepared,
      providerName: entry.providerName,
      binding: projectedTaskToolBinding({
        capability,
        taskID: input.taskID,
        projectDirectory: input.projectDirectory,
        ownerKind: "projected-scheduler",
        providerKind: "package-mcp-tool",
        toolRef: entry.ref,
        providerName: entry.providerName,
        mcpServerConfigSHA256: entry.prepared.declaration.snapshot.sha256,
      }),
      connectionOwner: input.connectionOwner,
      globalMcpTimeout: capability.globalMcpTimeout,
    })) as T
  }
  return result
}

async function workerPackageMcpTools<T>(
  capability: ResolvedWorkerCapability,
  input: {
    taskID: string
    projectDirectory: string
    toolDirectory: string
    connectionOwner: MCP.ScopedConnectionOwner
  },
  entries: readonly ResolvedPackageMcpRef[] = capability.packageMcpTools,
): Promise<Record<string, T>> {
  if (capability.builtIn || entries.length === 0) return {}
  const result: Record<string, T> = {}
  for (const entry of entries) {
    if (Object.hasOwn(result, entry.providerName)) {
      throw new Error(`Package MCP tool provider name collision for ${entry.ref}: ${entry.providerName}`)
    }
    result[entry.providerName] = (await packageMcpToolFromDefinition({
      packageID: capability.expertSquadID,
      cwd: input.toolDirectory,
      prepared: entry.prepared,
      providerName: entry.providerName,
      binding: projectedTaskToolBinding({
        capability,
        taskID: input.taskID,
        projectDirectory: input.projectDirectory,
        ownerKind: "projected-worker",
        providerKind: "package-mcp-tool",
        toolRef: entry.ref,
        providerName: entry.providerName,
        mcpServerConfigSHA256: entry.prepared.declaration.snapshot.sha256,
      }),
      connectionOwner: input.connectionOwner,
      globalMcpTimeout: capability.globalMcpTimeout,
    })) as T
  }
  return result
}

/** Materialize one exact non-Registry Task projection leaf. */
export async function exactProjectedExtensionTool(input: {
  capability: ResolvedSchedulerCapability | ResolvedWorkerCapability
  providerName: string
  runtimeTools?: Readonly<Record<string, AITool>>
  runtimeTool?: (runtimeToolID: string) => AITool | undefined | Promise<AITool | undefined>
  taskID: string
  projectDirectory: string
  toolDirectory: string
  connectionOwner: MCP.ScopedConnectionOwner
}): Promise<AITool | undefined> {
  const defaultTool = input.capability.defaultTools.find((entry) => entry.providerName === input.providerName)
  if (defaultTool) {
    const runtimeName = defaultToolNameFromRef(defaultTool.ref)
    const exact = input.runtimeTools?.[runtimeName] ?? (await input.runtimeTool?.(runtimeName))
    if (!exact) {
      throw new Error(
        `Active expert squad ${JSON.stringify(input.capability.expertSquadID)} projects default Tool ${defaultTool.ref}, but runtime Tool ${runtimeName} is unavailable.`,
      )
    }
    return exact
  }

  const packageTool = input.capability.packageTools.find((entry) => entry.providerName === input.providerName)
  if (packageTool) {
    const record =
      "scheduler" in input.capability
        ? await schedulerPackageTools<AITool>(input.capability, input, [packageTool])
        : await workerPackageTools<AITool>(input.capability, input, [packageTool])
    return record[input.providerName]
  }

  const defaultMcp = input.capability.defaultMcpTools.find((entry) => entry.providerName === input.providerName)
  if (defaultMcp) {
    return (await defaultMcpToolFromConfig({
      ref: defaultMcp.ref,
      mcpServers: input.capability.defaultMcpServers,
      cwd: "scheduler" in input.capability ? input.projectDirectory : input.toolDirectory,
      binding: projectedTaskToolBinding({
        capability: input.capability,
        taskID: input.taskID,
        projectDirectory: input.projectDirectory,
        ownerKind: "scheduler" in input.capability ? "projected-scheduler" : "projected-worker",
        providerKind: "default-mcp-tool",
        toolRef: defaultMcp.ref,
        providerName: defaultMcp.providerName,
        mcpServerConfigSHA256: mcpServerConfigSHA256(
          input.capability.defaultMcpServers[defaultMcpToolPartsFromRef(defaultMcp.ref).serverName],
        ),
      }),
      connectionOwner: input.connectionOwner,
      globalMcpTimeout: input.capability.globalMcpTimeout,
    })) as AITool
  }

  const packageMcp = input.capability.packageMcpTools.find((entry) => entry.providerName === input.providerName)
  if (packageMcp) {
    const record =
      "scheduler" in input.capability
        ? await schedulerPackageMcpTools<AITool>(input.capability, input, [packageMcp])
        : await workerPackageMcpTools<AITool>(input.capability, input, [packageMcp])
    return record[input.providerName]
  }
  return undefined
}

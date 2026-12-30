import { scriptInputJsonSchema } from "@/provider/tool-execution-input"
import type { Tool as AITool, ToolExecutionOptions } from "ai"
import { Instance } from "@/project/instance"
import { materializeMcpToolResult } from "@/mcp/materialize"
import { McpAppResultFields } from "@/interactive-artifact/schema"
import { Plugin } from "@/plugin"
import { MCP } from "@/mcp"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { mcpToolProviderKind } from "@/mcp/provider-kind"
import { admitProviderToolName, type ProviderToolNameOwner } from "@/tool/provider-name-authority"
import { withTaskToolInvocation } from "@/tool/task-tool-invocation"
import { PermissionAuthority } from "@/permission/authority"
import { CapabilityRefCodec, type CapabilityRef } from "@opencorvus-ai/util/capability-ref"
import { Truncate } from "@/tool/truncation"
import { createToolExecutionSurface, type SurfaceDynamicTool } from "@/tool/execution-surface"
import { toolResultFileParts } from "@/tool/result-attachment-materialization"
import { createMcpAppToolLifecycle, mcpAppAuthorityForRuntimeTool } from "@/interactive-artifact/mcp-app-lifecycle"
import type { LiveCapabilityCatalog } from "@/capability/catalog-binding"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { annotateHookModifiedInput, runWithMcpAppFailureGuard, triggerToolBeforeHook } from "./dispatcher"
import { prepareProviderTool } from "./provider-tool"
import { createRegistryPreparation } from "./surface-registry"
import type { ResolveToolSurfaceInput } from "./surface-resolver"

export function createMcpSurface(
  input: ResolveToolSurfaceInput, includeMcpTools: boolean,
  executionAuthority: Awaited<ReturnType<typeof resolveSessionExecutionAuthority>>,
  tools: Record<string, AITool>, providerToolNameOwners: Map<string, ProviderToolNameOwner>,
  dynamicSurfaceTools: Map<string, SurfaceDynamicTool>,
  buildExecutionSurface: () => ReturnType<typeof createToolExecutionSurface>,
  prepareInvocation: ReturnType<typeof createRegistryPreparation>["prepareInvocation"],
) {
  const createAppLifecycle = (item: AITool) => {
    const binding = MCP.appToolBinding(item)
    if (binding) return createMcpAppToolLifecycle({
      sessionID: input.session.id,
      messageID: input.processor.message.id,
      binding,
      authority: mcpAppAuthorityForRuntimeTool(item),
    })
  }

  const defaultMcpProcessAuthority =
    executionAuthority.kind === "task"
      ? MCP.taskProcessAuthority(executionAuthority.taskID, executionAuthority.directory)
      : MCP.hostProcessAuthority(executionAuthority.directory)

  const materializeLiveMcp = async (ref: CapabilityRef, catalog: LiveCapabilityCatalog): Promise<AITool> => {
    if (ref.kind !== "mcp_tool") throw new Error(`MCP materializer received ${ref.kind}.`)
    if (!includeMcpTools) throw new Error(`MCP Tool ${CapabilityRefCodec.encode(ref)} is disabled for this session.`)
    if (ref.owner_ref.startsWith("host-session-mcp:")) {
      const encoded = CapabilityRefCodec.encode(ref)
      const parent = catalog.mcpToolParentBindings.find(
        (binding) => CapabilityRefCodec.encode(binding.tool_ref) === encoded,
      )
      const currentOwner = HostSessionMcpRuntime.catalogSnapshots(input.session.id).find(
        (snapshot) => HostSessionMcpRuntime.catalogOwnerRef(snapshot.owner.owner_id) === ref.owner_ref,
      )
      if (!currentOwner?.tool_bindings[ref.local_ref] && parent) {
        await HostSessionMcpRuntime.ensureCatalog(input.config, input.session.id, [parent.server_ref.local_ref])
      }
      return (await HostSessionMcpRuntime.exactTool(input.config, input.session.id, ref.local_ref)) as AITool
    }
    if (ref.owner_ref === "mcp-config") {
      const observed = await MCP.observedCatalogSnapshot(input.config)
      const binding = observed.tool_bindings[ref.local_ref]
      if (!binding) throw new Error(`MCP Catalog has no live binding for ${CapabilityRefCodec.encode(ref)}.`)
      return (await MCP.exactCatalogTool({
        config: input.config,
        binding,
        processAuthority: defaultMcpProcessAuthority,
      })) as AITool
    }
    throw new Error(`MCP Tool ${CapabilityRefCodec.encode(ref)} has no live materializer.`)
  }

  const mcpProviderBinding = (key: string, item: AITool) => {
    const authority = MCP.toolAuthorityBinding(item)
    if (!authority) throw new Error(`MCP Tool ${key} is missing its authorization binding`)
    const owner: ProviderToolNameOwner = {
      source: "mcp",
      ref: `${authority.serverID}:${authority.configDigest}:${authority.toolDigest}`,
    }
    return { authority, owner }
  }

  const prepareMcpTool = (key: string, item: AITool) => {
    const execute = item.execute
    if (!execute) return
    const { authority: mcpAuthorityBinding, owner } = mcpProviderBinding(key, item)
    const assertExactMcpCurrent = MCP.exactToolAssertion(item)
    let mcpAppLifecycle = createAppLifecycle(item)
    const mcpProviderKind = mcpToolProviderKind({
      serverID: mcpAuthorityBinding.serverID,
      isMcpApp: Boolean(mcpAppLifecycle),
    })
    const mcpTool = {
      ...item,
      async execute(args: Record<string, unknown>, opts: ToolExecutionOptions<Record<string, unknown>>) {
        const { effectiveArgs, toolPart } = await prepareInvocation(key, opts, args)
        const executionSurface = buildExecutionSurface()
        const invocationIdentity = {
          projectID: Instance.project.id,
          sessionID: input.session.id,
          messageID: input.processor.message.id,
          toolCallID: opts.toolCallId,
          toolPartID: toolPart.id,
          providerName: key,
          providerKind: mcpProviderKind,
          providerID: mcpAuthorityBinding.serverID,
          providerDigest: `${mcpAuthorityBinding.configDigest}:${mcpAuthorityBinding.toolDigest}`,
          args: effectiveArgs,
        }
        return withTaskToolInvocation(invocationIdentity, executionSurface, () =>
          runWithMcpAppFailureGuard({
            tool: key,
            sessionID: input.session.id,
            callID: opts.toolCallId,
            args: effectiveArgs,
            abortSignal: opts.abortSignal,
            assertExactMcpCurrent,
            mcpAppLifecycle,
            async execute() {
              const result = await execute(effectiveArgs, opts)
              const materialized = await materializeMcpToolResult({
                projectID: Instance.project.id,
                result,
                signal: opts.abortSignal,
              })
              const truncated = await Truncate.output(
                materialized.text,
                { sessionID: input.session.id, executionAuthority },
                executionSurface,
              )
              const hookOutput = await Plugin.trigger("tool.execute.after", {
                tool: key, sessionID: input.session.id, callID: opts.toolCallId, args: effectiveArgs, abortSignal: opts.abortSignal,
              }, {
                title: key,
                metadata: {
                  ...materialized.metadata,
                  truncated: truncated.truncated,
                  ...(truncated.truncated && truncated.outputPath ? { outputPath: truncated.outputPath } : {}),
                },
                output: truncated.content,
              })
              return {
                ...hookOutput,
                attachments: toolResultFileParts(materialized.attachments, {
                  sessionID: input.session.id,
                  messageID: input.processor.message.id,
                }),
                ...(mcpAppLifecycle ? McpAppResultFields.parse(result) : { content: result.content }),
              }
            },
          }),
          opts.abortSignal,
        )
      },
    } as AITool
    const prepared = prepareProviderTool({ name: key, source: "mcp", model: input.model, tool: mcpTool })
    const mount = () => {
      admitProviderToolName(providerToolNameOwners, key, owner)
      if (mcpAppLifecycle) mcpAppLifecycle = input.processor.registerMcpAppToolLifecycle(key, mcpAppLifecycle)
      tools[key] = prepared
      if (mcpAppLifecycle) {
        dynamicSurfaceTools.set(key, { name: key, source: "mcp", directOnly: true })
        return
      }
      const mcpInputSchema = scriptInputJsonSchema((item as { inputSchema?: unknown }).inputSchema)
      dynamicSurfaceTools.set(key, {
        name: key,
        source: "mcp",
        readonly: mcpAuthorityBinding.readOnlyHint === true,
        description: typeof item.description === "string" ? item.description : undefined,
        ...(mcpInputSchema ? { inputSchema: mcpInputSchema } : {}),
        async invoke(rawArgs, bridgedCallID, abort, parentOwner) {
          const hook = { tool: key, sessionID: input.session.id, callID: bridgedCallID, abortSignal: abort }
          const args = await triggerToolBeforeHook({ ...hook, args: rawArgs })
          return runWithMcpAppFailureGuard({
            ...hook, args, assertExactMcpCurrent,
            execute: async () => {
              const projectID = Instance.project.id
              const messageID = input.processor.message.id
              const result = await PermissionAuthority.authorizeAndExecute(
                {
                  projectID, sessionID: hook.sessionID, messageID, toolCallID: bridgedCallID,
                  ...(parentOwner ? { parentToolCallID: parentOwner.toolCallID, parentToolName: parentOwner.toolName } : {}),
                  providerKind: mcpProviderKind,
                  providerID: mcpAuthorityBinding.serverID,
                  providerDigest: `${mcpAuthorityBinding.configDigest}:${mcpAuthorityBinding.toolDigest}`,
                  toolName: key, args,
                },
                async () => execute(args, { toolCallId: bridgedCallID, messages: [], abortSignal: abort, context: undefined }),
                abort,
              )
              // Preserve the complete intermediate text for the script to parse.
              const materialized = await materializeMcpToolResult({ projectID, result, signal: abort })
              const annotated = annotateHookModifiedInput({
                requestedArgs: rawArgs,
                effectiveArgs: args,
                result: {
                  title: key,
                  output: materialized.text,
                  metadata: { ...materialized.metadata, truncated: false },
                },
              })
              const hookOutput = await Plugin.trigger("tool.execute.after", { ...hook, args }, annotated)
              return {
                ...hookOutput,
                attachments: toolResultFileParts(materialized.attachments, { sessionID: hook.sessionID, messageID }),
              }
            },
          })
        },
      })
    }
    return { tool: prepared, mount }
  }
  return { createAppLifecycle, materializeLiveMcp, mcpProviderBinding, prepareMcpTool }
}

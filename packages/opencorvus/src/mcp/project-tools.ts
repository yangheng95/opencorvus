import { Config } from "../config/config"
import { type CatalogToolBinding, type ProcessAuthority, CatalogBindingStaleError, effectiveTimeout } from "./contracts"
import { type Tool } from "ai"
import { runtimeToolName } from "./catalog-bindings"
import { requireMcpEntry, isMcpConfigured, mcpConfigDigest } from "./identity"
import { observedCatalogSnapshot } from "./project-catalog"
import { exactScopedCatalogTool } from "./scoped-tools"
import { exactToolAssertion, bindExactToolAssertion, toolDefinitionDigest, convertMcpTool } from "./tool-binding"
import { state, runInOwningProject, owningProjectDirectory } from "./instance-state"
import { ensureConfiguredConnections, exactConnectedRuntime } from "./project-connections"
import { refreshConnectionCapabilityInventory } from "./inventory"

/** Materialize one exact Tool from an immutable observed catalog binding. */
export async function exactCatalogTool(input: {
  config: Config.Info
  binding: CatalogToolBinding
  processAuthority: ProcessAuthority
  expectedOwnerRevision?: string
}): Promise<Tool> {
  return runInOwningProject(async () => {
    const directory = owningProjectDirectory()
    const binding = input.binding
    if (runtimeToolName(binding.server_id, binding.tool_name) !== binding.runtime_name) {
      throw new Error(`MCP Catalog Tool binding ${binding.runtime_name} has a noncanonical runtime name.`)
    }
    const config = (input.config.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
    const configured = requireMcpEntry(config, binding.server_id)
    if (!isMcpConfigured(configured) || configured.enabled === false) {
      throw new CatalogBindingStaleError([`tool_binding.${binding.runtime_name}.server_enabled`])
    }
    if (mcpConfigDigest(binding.server_id, configured) !== binding.config_digest) {
      throw new CatalogBindingStaleError([`tool_binding.${binding.runtime_name}.config_digest`])
    }
    const assertOwnerRevision = async () => {
      if (input.expectedOwnerRevision === undefined) return
      const current = await observedCatalogSnapshot(input.config)
      if (current.owner_revision !== input.expectedOwnerRevision) {
        throw new CatalogBindingStaleError(["owner_revision_vector.mcp-config"])
      }
    }
    await assertOwnerRevision()
    if (input.processAuthority.kind === "task") {
      const tool = await exactScopedCatalogTool({
        key: binding.server_id,
        credentialAuthority: { kind: "project", serverID: binding.server_id },
        mcp: configured,
        binding,
        cwd: input.processAuthority.cwd,
        globalTimeout: input.config.experimental?.mcp_timeout,
        processAuthority: input.processAuthority,
      })
      await assertOwnerRevision()
      const scopedAssertion = exactToolAssertion(tool)
      bindExactToolAssertion(tool, async () => {
        await scopedAssertion?.()
        await assertOwnerRevision()
      })
      return tool
    }
    const s = await state()
    await ensureConfiguredConnections(s, { [binding.server_id]: configured }, true, true, false, input.processAuthority.cwd)
    const runtime = exactConnectedRuntime(s, binding.server_id, configured)
    if (!runtime) throw new Error(`MCP Catalog Tool ${binding.runtime_name} server is not connected.`)
    await refreshConnectionCapabilityInventory(
      runtime.connection,
      effectiveTimeout(runtime.mcp, input.config.experimental?.mcp_timeout),
      "tool",
    )
    const definition = runtime.connection.capabilitySnapshot.tool_definitions.find(
      (candidate) => candidate.name === binding.tool_name,
    )
    if (!definition || toolDefinitionDigest(definition) !== binding.tool_digest) {
      throw new CatalogBindingStaleError([`tool_binding.${binding.runtime_name}.tool_digest`])
    }
    const currentClient = () => {
      if (exactConnectedRuntime(s, binding.server_id, configured)?.connection !== runtime.connection) {
        throw new CatalogBindingStaleError([`tool_binding.${binding.runtime_name}.connection`])
      }
      return runtime.client
    }
    const tool = convertMcpTool(
      definition,
      currentClient,
      effectiveTimeout(runtime.mcp, input.config.experimental?.mcp_timeout),
      {
        serverID: binding.server_id,
        configDigest: binding.config_digest,
        type: configured.type,
        processAuthority: input.processAuthority,
      },
    )
    await assertOwnerRevision()
    currentClient()
    bindExactToolAssertion(tool, async () => {
      return runInOwningProject(async () => {
      const currentConfig = (input.config.mcp ?? {}) as NonNullable<Config.Info["mcp"]>
        const currentConfigured = requireMcpEntry(currentConfig, binding.server_id)
        if (
          !isMcpConfigured(currentConfigured) ||
          currentConfigured.enabled === false ||
          mcpConfigDigest(binding.server_id, currentConfigured) !== binding.config_digest
        ) {
          throw new CatalogBindingStaleError([`tool_binding.${binding.runtime_name}.config_digest`])
        }
        const currentState = await state()
        await ensureConfiguredConnections(currentState, { [binding.server_id]: currentConfigured }, true, true, false, input.processAuthority.cwd)
        const currentRuntime = exactConnectedRuntime(currentState, binding.server_id, currentConfigured)
        if (currentRuntime?.connection !== runtime.connection) {
          throw new CatalogBindingStaleError([`tool_binding.${binding.runtime_name}.connection`])
        }
        await refreshConnectionCapabilityInventory(
          currentRuntime.connection,
          effectiveTimeout(currentRuntime.mcp, input.config.experimental?.mcp_timeout),
          "tool",
        )
        const currentDefinition = currentRuntime.connection.capabilitySnapshot.tool_definitions.find(
          (candidate) => candidate.name === binding.tool_name,
        )
        if (!currentDefinition || toolDefinitionDigest(currentDefinition) !== binding.tool_digest) {
          throw new CatalogBindingStaleError([`tool_binding.${binding.runtime_name}.tool_digest`])
        }
        await assertOwnerRevision()
        currentClient()
    }, directory)
    })
    return tool
  })
}

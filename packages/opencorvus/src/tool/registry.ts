import { ProjectInstanceContext } from "@/project/instance-context"
import { isExtensionToolProviderWithDynamicTools } from "@/runtime/extension-host"
import { createRunScriptTool } from "./run-script-execution"
import { Tool } from "./tool"
import { Config } from "../config/config"
import { Plugin } from "../plugin"
import { Log } from "@/util/log"
import { builtInGlobalTools, builtInToolProviderState } from "./global-tools"
import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { EffectiveGenome } from "@/rsi/effective-genome"

export namespace ToolRegistry {
  const log = Log.create({ service: "tool.registry" })

  export class InvalidDynamicToolError extends Error {
    override readonly name = "InvalidDynamicToolError"

    constructor(
      readonly providerID: string,
      readonly index: number,
      readonly toolID?: string,
    ) {
      super(
        `Tool provider ${JSON.stringify(providerID)} published an invalid entry at index ${index}: ${JSON.stringify(toolID)}. Expected a non-empty Tool ID and callable init.`,
      )
    }
  }

  export async function all(): Promise<readonly Tool.Info[]> {
    const builtins = await builtInGlobalTools(RunScriptTool)
    if (!ProjectInstanceContext.tryUse()) return builtins
    const providers = (await Plugin.extensionHost()).listToolProviders()
    const seenBuiltin = new Set(builtins.map((item) => item.id))
    const seenDynamic = new Set<string>()
    const merged: Tool.Info[] = [...builtins]
    for (const [providerID, provider] of providers) {
      if (!isExtensionToolProviderWithDynamicTools<Tool.Info>(provider)) continue
      const entries = await provider.resolveTools()
      if (!Array.isArray(entries)) throw new InvalidDynamicToolError(providerID, 0)
      for (const [index, candidate] of entries.entries()) {
        if (
          !candidate ||
          typeof candidate.id !== "string" ||
          !candidate.id.trim() ||
          candidate.id !== candidate.id.trim() ||
          typeof candidate.init !== "function"
        ) {
          throw new InvalidDynamicToolError(
            providerID,
            index,
            typeof candidate?.id === "string" ? candidate.id : undefined,
          )
        }
        if (seenBuiltin.has(candidate.id)) {
          throw new Error(
            `ExtensionHost dynamic tool ${JSON.stringify(candidate.id)} collides with a built-in global Tool ID`,
          )
        }
        if (seenDynamic.has(candidate.id)) {
          throw new Error(`Duplicate ExtensionHost dynamic tool ID ${JSON.stringify(candidate.id)}`)
        }
        seenDynamic.add(candidate.id)
        merged.push(candidate)
      }
    }
    return merged
  }

  export async function ids() {
    return all().then((x) => x.map((t) => t.id))
  }

  export async function initialize(item: Tool.Info, options: Tool.InitContext) {
    using _ = log.timeDebug(item.id)
    const tool = await item.init(options)
    const output = {
      description: EffectiveGenome.resolveToolDescription(item.id, tool.description),
      parameters: tool.parameters,
    }
    await Plugin.trigger("tool.definition", { toolID: item.id }, output)
    return { ...tool, id: item.id, description: output.description, parameters: output.parameters }
  }

  async function materialize(
    items: readonly Tool.Info[],
    config: Config.Info,
    options: Pick<Tool.InitContext, "agentID" | "artifactSnapshotSource"> = {},
  ) {
    // Skill loaders are deferred until the role's exact skill surface is known.
    return Promise.all(
      items
        .filter((item) => builtInToolProviderState(item.id, config) === "available")
        .map((item) => initialize(item, { ...options, config })),
    )
  }

  export async function tools(_model: { providerID: string; modelID: string }, config?: Config.Info) {
    return materialize(await all(), config ?? (await Config.get()))
  }

  /** Resolve available registry identity without initializing definitions. */
  export async function projectableRuntimeToolIDs(
    _model: { providerID: string; modelID: string },
    _agent: SessionAgentRuntime,
    config: Config.Info,
    requestedToolIDs: readonly string[],
  ): Promise<string[]> {
    const known = new Set((await all()).map((item) => item.id))
    const result: string[] = []
    for (const toolID of requestedToolIDs) {
      if (!known.has(toolID)) continue
      const state = builtInToolProviderState(toolID, config)
      if (state === "unavailable") continue
      result.push(toolID)
    }
    return [...new Set(result)]
  }

  /** Materialize only the exact requested built-in leaf definitions. */
  export async function exactRuntimeTools(
    _model: { providerID: string; modelID: string },
    _agent: SessionAgentRuntime,
    agentID: string,
    config: Config.Info,
    toolIDs: readonly string[],
    options?: { artifactSnapshotSource?: "current_task_project" | "merged_primary_commit" },
  ) {
    const requested = new Set(toolIDs)
    if (requested.size !== toolIDs.length) throw new Error("Exact registry Tool IDs must be unique")
    if (!requested.size) return []
    // Resolve each requested name once against the same extension snapshot.
    const selected = (await all()).filter((item) => requested.has(item.id))
    if (selected.length !== requested.size) {
      const known = new Set(selected.map((item) => item.id))
      const missing = toolIDs.find((name) => !known.has(name))
      if (missing !== undefined) throw new Error(`Unknown exact registry Tool ${JSON.stringify(missing)}`)
      throw new Error("Projected worker registry tool IDs must be unique")
    }
    return materialize(selected, config, {
      agentID,
      artifactSnapshotSource: options?.artifactSnapshotSource ?? "current_task_project",
    })
  }
}

export const RunScriptTool = createRunScriptTool(ToolRegistry)

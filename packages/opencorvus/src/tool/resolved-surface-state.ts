import { type Tool as AITool, type ToolExecutionOptions } from "ai"
import { Message } from "@/session/message"
import type { Provider } from "@/provider/provider"
import { ConversationCapability } from "@/conversation/capability"
import { ToolRegistry } from "@/tool/registry"
import type { SkillManager } from "@/skill/manager"
import { MCP } from "@/mcp"
import { MissionSkillTool, SkillTool } from "@/tool/skill"
import { admitProviderToolName, type ProviderToolNameOwner } from "@/tool/provider-name-authority"
import type { ResolvedSkillSurface } from "@/skill/surface"
import { skillLoaderAvailable } from "@/skill/eligibility"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { type CapabilityRef } from "@opencorvus-ai/util/capability-ref"
import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import type { Config } from "@/config/config"
import { type SessionRuntimeContract } from "@/session/runtime-contract"
import { visibleComposerReferences } from "@opencorvus-ai/transport-protocol"
import { isUserTextPart } from "@opencorvus-ai/util/conversation-history"
import type { LiveCapabilityCatalog } from "@/capability/catalog-binding"
import { type SearchReceiptCache, type TurnCapabilityProjectionV3 } from "@/capability/reveal-receipt"
import {
  copyToolCoordinationBindings,
  ToolTurnExecutionCoordinator,
  toolDecisionDeclarationOf,
  toolExecutionModeOf,
} from "@/tool/execution-mode"

export interface ResolvedToolSurfaceState {
  coordinator: ToolTurnExecutionCoordinator
  coordinatedTools: WeakSet<object>
  providerToolNameOwners: Map<string, ProviderToolNameOwner>
  skillSurface?: ResolvedSkillSurface
  skillFinalizer?: (availableToolNames: Iterable<string>) => Promise<ResolvedSkillSurface | undefined>
  capabilityProjection?: TurnCapabilityProjectionV3
  routine?: {
    catalog?: LiveCapabilityCatalog
    permanentRefs: readonly CapabilityRef[]
    visibleToolIDs: readonly string[]
    explicitSkillNames: readonly string[]
  }
}

export const resolvedToolSurfaces = new WeakMap<Record<string, AITool>, ResolvedToolSurfaceState>()

export function visibleChatSkillNames(messages: readonly Message.WithParts[], turn?: Message.Assistant): string[] {
  const accepted = turn && new Set(Message.acceptedInputMessageIDs(turn))
  const names = new Set<string>()
  for (const message of messages) {
    if (message.info.role !== "user" || (accepted && !accepted.has(message.info.id))) continue
    for (const part of message.parts) {
      if (!isUserTextPart(part)) continue
      for (const name of visibleComposerReferences(part.text).skillNames) names.add(name)
    }
  }
  return [...names]
}

export function toolExecutionExtra(input: { messageExtra?: Record<string, unknown>; model: Provider.Model }) {
  const { taskID: _untrustedTaskID, ...messageExtra } = input.messageExtra ?? {}
  return {
    ...messageExtra,
    model: input.model,
  }
}

export async function finalizeResolvedToolSkillSurface(
  tools: Record<string, AITool>,
  availableToolNames: Iterable<string>,
) {
  const surface = resolvedToolSurfaces.get(tools)
  if (!surface?.skillFinalizer) return surface?.skillSurface
  return await surface.skillFinalizer(availableToolNames)
}

export function skillSurfaceForResolvedTools(tools: Record<string, AITool>) {
  return resolvedToolSurfaces.get(tools)?.skillSurface
}

export function capabilityProjectionForResolvedTools(tools: Record<string, AITool>) {
  return resolvedToolSurfaces.get(tools)?.capabilityProjection
}

export function routineSurfaceForResolvedTools(tools: Record<string, AITool>) {
  const routine = resolvedToolSurfaces.get(tools)?.routine
  if (!routine) throw new Error("Resolved tool surface is missing its routine definitions")
  return routine
}

export function executionCoordinatorForResolvedTools(tools: Record<string, AITool>) {
  return resolvedToolSurfaces.get(tools)?.coordinator
}

export function bindReservedProviderTool(
  tools: Record<string, AITool>,
  name: string,
  owner: ProviderToolNameOwner,
  value: AITool,
): void {
  const owners = resolvedToolSurfaces.get(tools)?.providerToolNameOwners
  if (!owners) throw new Error("Resolved Tool surface is missing its Provider name authority")
  admitProviderToolName(owners, name, owner)
  tools[name] = value
}

export function coordinateResolvedToolExecutionSurface(tools: Record<string, AITool>): void {
  const surface = resolvedToolSurfaces.get(tools)
  if (!surface) throw new Error("Resolved Tool surface is missing its execution coordinator")
  for (const [name, current] of Object.entries(tools)) {
    if (surface.coordinatedTools.has(current as object)) continue
    const execute = current.execute
    if (!execute) continue
    const declaration = toolDecisionDeclarationOf(current as object)
    const coordinated = {
      ...current,
      execute(args: unknown, options: ToolExecutionOptions<Record<string, unknown>>) {
        const mode = toolExecutionModeOf(current as object, args)
        const decision = declaration
          ? {
              command: declaration.command,
              ...(declaration.allowMultipleSameCommand ? { allowMultipleSameCommand: true } : {}),
              ...(declaration.completionCommits
                ? { completionCommits: (result: unknown) => declaration.completionCommits!(args, result) }
                : {}),
              commits: (() => {
                try {
                  return declaration.commits(args)
                } catch {
                  return false
                }
              })(),
            }
          : undefined
        return surface.coordinator.run(mode, () => execute(args, options), decision)
      },
    } as AITool
    copyToolCoordinationBindings(current as object, coordinated as object)
    MCP.copyAppToolBinding(current as object, coordinated as object)
    surface.coordinatedTools.add(coordinated as object)
    tools[name] = coordinated
  }
}

export interface TurnToolSurfaceCache {
  readonly searchReceipts: SearchReceiptCache
  baseToolsKey?: string
  baseTools?: Awaited<ReturnType<typeof ToolRegistry.exactRuntimeTools>>
  skillSurfaceKey?: string
  skillSurface?: {
    surface: ResolvedSkillSurface
    tool: Awaited<ReturnType<typeof resolveSkillTool>>["tool"]
  }
  clear(): void
}

export function createTurnToolSurfaceCache(): TurnToolSurfaceCache {
  return {
    searchReceipts: new Map(),
    clear() {
      this.searchReceipts.clear()
      this.baseToolsKey = undefined
      this.baseTools = undefined
      this.skillSurfaceKey = undefined
      this.skillSurface = undefined
    },
  }
}

export function isSkillLoader(id: string) {
  return id === SkillTool.id || id === MissionSkillTool.id
}

export async function resolveSkillTool(input: {
  agent: SessionAgentRuntime
  agentID: string
  sessionKind: string
  config: Config.Info
  runtimeContract?: SessionRuntimeContract
  availableToolNames: Iterable<string>
  explicitSkillNames?: Iterable<string>
  activeSkillNames: readonly string[]
  missionSurface?: Extract<ResolvedSkillSurface, { family: "mission" }>
  installedSkills?: readonly SkillManager.Installed[]
}) {
  const skillRuntime = input.agent
  let surface: ResolvedSkillSurface
  const runtimeIdentity = input.runtimeContract?.identity
  if (runtimeIdentity) {
    const { SkillMount } = await import("@/skill/mounts")
    const skillProjection = input.runtimeContract?.skillProjection
    if (!skillProjection) {
      throw new Error(`Projected skill owner ${runtimeIdentity.agentID} is missing its turn-owned skill projection.`)
    }
    const projectDirectory = input.runtimeContract?.projectDirectory
    if (!projectDirectory) {
      throw new Error(`Projected skill owner ${runtimeIdentity.agentID} is missing its project directory.`)
    }
    surface = await SkillMount.resolve({
      identity: runtimeIdentity,
      runtime: skillRuntime,
      scope: "session",
      projectDirectory,
      skillProjection,
      availableToolNames: input.availableToolNames,
      explicitSkillNames: input.explicitSkillNames,
      activeSkillNames: input.activeSkillNames,
    })
  } else if (input.agentID === "mission") {
    if (!input.missionSurface) throw new Error("Mission Skill catalog is missing its runtime eligibility snapshot.")
    const active = new Set(input.activeSkillNames)
    surface = {
      ...input.missionSurface,
      skills: input.missionSurface.skills.filter((row) => active.has(row.name)),
    }
  } else if (ConversationCapability.isAgentID(input.agentID)) {
    surface = await ConversationCapability.resolveSkillSurface({
      agentID: input.agentID,
      config: input.config,
      runtime: skillRuntime,
      scope: "session",
      availableToolNames: input.availableToolNames,
      explicitSkillNames: input.explicitSkillNames,
      activeSkillNames: input.activeSkillNames,
      installedSkills: input.installedSkills,
    })
  } else {
    if (input.activeSkillNames.length) {
      throw new Error(`Native ${input.agentID} has no Skill catalog owner for the requested Skill scope.`)
    }
    surface = {
      family: "production",
      tool_id: "skill",
      agent: input.agentID,
      base_role: input.agentID,
      scope: "session",
      unmounted_pool_count: 0,
      skills: [],
      tool_available: skillLoaderAvailable({
        runtime: skillRuntime,
        toolID: "skill",
        allowedToolIDs: AgentToolPool.visibleToolIDs(skillRuntime.tools),
        availableToolNames: new Set(input.availableToolNames),
      }),
    }
  }
  const loader = surface.family === "mission" ? MissionSkillTool : SkillTool
  const tool = await ToolRegistry.initialize(loader, { config: input.config, skillSurface: surface })
  return { surface, tool }
}

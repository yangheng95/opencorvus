import type { AgentRoleID } from "./role-contract"
import { RuntimeTemplateID, type RuntimeTemplateID as RuntimeTemplateIDValue } from "./runtime-template-id"
import { EffectiveGenome } from "@/rsi/effective-genome"
import {
  ORCHESTRATOR_SCHEDULER_ROLE_BASE_TOOL_IDS,
  allPackageProjectableDefaultHostToolIDs as collectPackageProjectableDefaultHostToolIDs,
  coreBuiltInToolIDs as collectCoreBuiltInToolIDs,
  createToolPool,
  orchestratorSchedulerProjectableToolIDs as collectOrchestratorSchedulerProjectableToolIDs,
  packageProjectableDefaultHostToolIDsForRole,
  packageProjectableDefaultHostToolIDsForRuntimeTemplate as collectPackageProjectableDefaultHostToolIDsForRuntimeTemplate,
  projectableRuntimeTemplateBuiltInToolIDs as collectProjectableRuntimeTemplateBuiltInToolIDs,
  reservedCoreToolIDs as collectReservedCoreToolIDs,
  roleAssignments as configuredRoleAssignments,
  runtimeTemplateAssignments as configuredRuntimeTemplateAssignments,
  uniqueToolIDs,
  visibleToolIDsFromAssignment,
  type ToolPoolAssignment,
} from "./tool-pool-data"

export type { ToolPoolAssignment } from "./tool-pool-data"

export namespace AgentToolPool {
  export const roleAssignments = configuredRoleAssignments
  export const runtimeTemplateAssignments = configuredRuntimeTemplateAssignments

  export function assignment(role: AgentRoleID): ToolPoolAssignment {
    const base = clone(roleAssignments[role])
    if (role === "coding" || role === "chat" || role === "work") {
      const microToolIDs = EffectiveGenome.resolveMicroTools().map((item) => item.spec.id)
      if (microToolIDs.length > 0) {
        return createToolPool({
          global: [...base.global, ...microToolIDs],
          private: base.private,
          defaultRuntimeToolSwitches: base.defaultRuntimeToolSwitches,
        })
      }
    }
    return base
  }

  export function runtimeTemplateAssignment(templateID: RuntimeTemplateIDValue): ToolPoolAssignment {
    const exactID = RuntimeTemplateID.get(templateID)
    return clone(runtimeTemplateAssignments[exactID])
  }

  export function orchestratorSchedulerRoleBaseToolIDs(): string[] {
    return uniqueToolIDs(ORCHESTRATOR_SCHEDULER_ROLE_BASE_TOOL_IDS)
  }

  export function orchestratorSchedulerProjectableToolIDs(): Set<string> {
    return collectOrchestratorSchedulerProjectableToolIDs()
  }

  export function projectableRuntimeTemplateBuiltInToolIDs(templateID: RuntimeTemplateIDValue): Set<string> {
    return collectProjectableRuntimeTemplateBuiltInToolIDs(templateID)
  }

  export function packageProjectableDefaultHostToolIDs(role: AgentRoleID): Set<string> {
    return packageProjectableDefaultHostToolIDsForRole(role)
  }

  export function packageProjectableDefaultHostToolIDsForRuntimeTemplate(
    templateID: RuntimeTemplateIDValue,
  ): Set<string> {
    return collectPackageProjectableDefaultHostToolIDsForRuntimeTemplate(templateID)
  }

  export function allPackageProjectableDefaultHostToolIDs(): Set<string> {
    return collectPackageProjectableDefaultHostToolIDs()
  }

  export function normalize(input: Partial<ToolPoolAssignment> | undefined): ToolPoolAssignment {
    return createToolPool({
      global: input?.global ?? [],
      private: input?.private ?? [],
    })
  }

  export function clone(input: ToolPoolAssignment): ToolPoolAssignment {
    return createToolPool(input)
  }

  export function defaultRuntimeToolSwitchesForRuntimeTemplate(
    templateID: RuntimeTemplateIDValue,
  ): Record<string, boolean> {
    return {
      ...(runtimeTemplateAssignments[RuntimeTemplateID.get(templateID)].defaultRuntimeToolSwitches ?? {}),
    }
  }

  export function visibleToolIDs(input: Partial<ToolPoolAssignment> | undefined): Set<string> {
    return visibleToolIDsFromAssignment(input)
  }

  export function hasTool(input: Partial<ToolPoolAssignment> | undefined, toolID: string): boolean {
    return visibleToolIDs(input).has(toolID)
  }

  export function coreBuiltInToolIDs(): Set<string> {
    return collectCoreBuiltInToolIDs()
  }

  export function reservedCoreToolIDs(): Set<string> {
    return collectReservedCoreToolIDs()
  }
}

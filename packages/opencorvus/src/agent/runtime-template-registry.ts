import ARCHITECT_CORE from "@/prompt/core/architect-core.txt"
import BUILD_CORE from "@/prompt/core/build-core.txt"
import DEEP_RESEARCH_CORE from "@/prompt/core/deep-research-core.txt"
import DELEGATED_WORKER_CORE from "@/prompt/core/delegated-worker-core.txt"
import FACT_CHECK_CORE from "@/prompt/core/fact-check-core.txt"
import FRONTEND_DESIGN_CORE from "@/prompt/core/frontend-design-core.txt"
import FRONTEND_RESEARCH_CORE from "@/prompt/core/frontend-research-core.txt"
import GOAL_WORKLOAD_ANALYST_CORE from "@/prompt/core/goal-workload-analyst-core.txt"
import INTEGRITY_CORE from "@/prompt/core/integrity-team-core.txt"
import INTENT_ANALYSIS_CORE from "@/prompt/core/intent-analysis-core.txt"
import REQUIREMENTS_CORE from "@/prompt/core/requirements-core.txt"
import VISUAL_QA_CORE from "@/prompt/core/visual-qa-core.txt"
import EXPLORE_CORE from "./prompt/explore.txt"
import ENGINEERING_CRAFT from "@/prompt/core/engineering-craft.txt"
import { BUILD_RUNTIME_DISCIPLINE } from "@/prompt/fragments/build-runtime-discipline"
import { withFactCheckRegistration } from "@/prompt/fragments/fact-check-registration"
import { withObservableWorkNarrative } from "@/prompt/fragments/observable-work-narrative"
import { withProjectMutationOwnership } from "@/prompt/fragments/project-mutation-ownership"
import { DispatchAdapterContractRegistry, type AgentDispatchAdapterID } from "./dispatch-adapter-contract"
import { RuntimeTemplateID, type RuntimeTemplateID as RuntimeTemplateIDValue } from "./runtime-template-id"
import { AgentToolPool, type ToolPoolAssignment } from "./tool-pool-contract"
import { GenomeOverlayResolver } from "@/rsi/overlay-resolver"

export interface RuntimeTemplateContract {
  readonly id: RuntimeTemplateIDValue
  /** Runtime-template Application Binary Interface (ABI) version. */
  readonly templateABIVersion: 1
  readonly dispatchAdapterID: AgentDispatchAdapterID
  readonly corePromptSeed: string
  readonly description: string
  readonly skillMountable: boolean
  readonly exactRuntimeContract: boolean
  readonly broadProjectSourceWork: boolean
  readonly baseToolPool: ToolPoolAssignment
}

interface RuntimeTemplateDefinition {
  adapterID: AgentDispatchAdapterID
  corePromptSeed: string
  description: string
  skillMountable: boolean
  exactRuntimeContract: boolean
  broadProjectSourceWork: boolean
}

const definitions = {
  "delegated-worker": {
    adapterID: "delegated_worker",
    corePromptSeed: DELEGATED_WORKER_CORE,
    description: "General development worker that returns visible facts and stable references.",
    skillMountable: true,
    exactRuntimeContract: false,
    broadProjectSourceWork: true,
  },
  "intent-analysis": {
    adapterID: "analyze_intent",
    corePromptSeed: withFactCheckRegistration(INTENT_ANALYSIS_CORE),
    description: "Structured request-intent and missing-input analysis runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: false,
  },
  requirements: {
    adapterID: "requirements",
    corePromptSeed: withFactCheckRegistration(REQUIREMENTS_CORE),
    description: "Structured requirement and foundational-decision registration runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: false,
  },
  architect: {
    adapterID: "architect",
    corePromptSeed: withFactCheckRegistration(ARCHITECT_CORE),
    description: "Typed goal graph, requirement-sourced acceptance, assembly, and contract registration runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: false,
  },
  "goal-workload-analyst": {
    adapterID: "workload_analysis",
    corePromptSeed: withFactCheckRegistration(GOAL_WORKLOAD_ANALYST_CORE),
    description: "Structured workload sizing and execution-inventory review runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: false,
  },
  build: {
    adapterID: "build",
    corePromptSeed: withFactCheckRegistration([BUILD_CORE, ENGINEERING_CRAFT, BUILD_RUNTIME_DISCIPLINE].join("\n\n")),
    description:
      "Scoped development execution runtime with durable Session references and Host-observed delivery facts.",
    skillMountable: true,
    exactRuntimeContract: false,
    broadProjectSourceWork: true,
  },
  explore: {
    adapterID: "explore",
    corePromptSeed: EXPLORE_CORE,
    description: "Read-oriented repository exploration runtime.",
    skillMountable: true,
    exactRuntimeContract: false,
    broadProjectSourceWork: false,
  },
  "deep-research": {
    adapterID: "deep_research",
    corePromptSeed: withFactCheckRegistration(DEEP_RESEARCH_CORE),
    description: "Durable multi-source evidence collection runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: false,
  },
  "frontend-research": {
    adapterID: "frontend_research",
    corePromptSeed: withFactCheckRegistration(FRONTEND_RESEARCH_CORE),
    description: "Structured interface investigation and evidence handoff runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: false,
  },
  "frontend-design": {
    adapterID: "frontend_design",
    corePromptSeed: withFactCheckRegistration(FRONTEND_DESIGN_CORE),
    description: "Structured interface design and implementation-handoff runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: false,
  },
  "visual-qa": {
    adapterID: "visual_qa",
    corePromptSeed: withFactCheckRegistration(VISUAL_QA_CORE),
    description: "Rendered interface evidence and VisualReview runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: true,
  },
  integrity: {
    adapterID: "integrity",
    corePromptSeed: withFactCheckRegistration(INTEGRITY_CORE),
    description: "Session-bound integrity evidence and consensus review runtime.",
    skillMountable: true,
    exactRuntimeContract: false,
    broadProjectSourceWork: true,
  },
  "fact-check": {
    adapterID: "fact_check",
    corePromptSeed: FACT_CHECK_CORE,
    description: "Evidence-backed factual claim verification runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: false,
  },
} as const satisfies Record<RuntimeTemplateIDValue, RuntimeTemplateDefinition>

function createContract(id: RuntimeTemplateIDValue): RuntimeTemplateContract {
  const definition = definitions[id]
  return Object.freeze({
    id,
    templateABIVersion: 1,
    dispatchAdapterID: definition.adapterID,
    corePromptSeed: withObservableWorkNarrative(withProjectMutationOwnership(definition.corePromptSeed)),
    description: definition.description,
    skillMountable: definition.skillMountable,
    exactRuntimeContract: definition.exactRuntimeContract,
    broadProjectSourceWork: definition.broadProjectSourceWork,
    baseToolPool: AgentToolPool.runtimeTemplateAssignment(id),
  })
}

let cachedContracts: Readonly<Record<RuntimeTemplateIDValue, RuntimeTemplateContract>> | undefined

function getContracts(): Readonly<Record<RuntimeTemplateIDValue, RuntimeTemplateContract>> {
  return (cachedContracts ??= Object.freeze(
    Object.fromEntries(RuntimeTemplateID.ids.map((id) => [id, createContract(id)])) as Record<
      RuntimeTemplateIDValue,
      RuntimeTemplateContract
    >,
  ))
}

function resolveDynamicCoreSeed(id: RuntimeTemplateIDValue): string | undefined {
  switch (id) {
    case "delegated-worker": {
      const resolved = GenomeOverlayResolver.resolveText("prompts/core/delegated-worker-core.txt", {
        fallback: DELEGATED_WORKER_CORE,
      })
      return resolved.source === "factory" ? undefined : resolved.content
    }
    case "intent-analysis": {
      const resolved = GenomeOverlayResolver.resolveText("prompts/core/intent-analysis-core.txt", {
        fallback: INTENT_ANALYSIS_CORE,
      })
      return resolved.source === "factory" ? undefined : withFactCheckRegistration(resolved.content)
    }
    case "requirements": {
      const resolved = GenomeOverlayResolver.resolveText("prompts/core/requirements-core.txt", {
        fallback: REQUIREMENTS_CORE,
      })
      return resolved.source === "factory" ? undefined : withFactCheckRegistration(resolved.content)
    }
    case "architect": {
      const resolved = GenomeOverlayResolver.resolveText("prompts/core/architect-core.txt", {
        fallback: ARCHITECT_CORE,
      })
      return resolved.source === "factory" ? undefined : withFactCheckRegistration(resolved.content)
    }
    case "goal-workload-analyst": {
      const resolved = GenomeOverlayResolver.resolveText("prompts/core/goal-workload-analyst-core.txt", {
        fallback: GOAL_WORKLOAD_ANALYST_CORE,
      })
      return resolved.source === "factory" ? undefined : withFactCheckRegistration(resolved.content)
    }
    case "build": {
      const buildCore = GenomeOverlayResolver.resolveText("prompts/core/build-core.txt", { fallback: BUILD_CORE })
      const craft = GenomeOverlayResolver.resolveText("prompts/core/engineering-craft.txt", {
        fallback: ENGINEERING_CRAFT,
      })
      if (buildCore.source === "factory" && craft.source === "factory") return undefined
      return withFactCheckRegistration([buildCore.content, craft.content, BUILD_RUNTIME_DISCIPLINE].join("\n\n"))
    }
    case "explore": {
      const resolved = GenomeOverlayResolver.resolveText("prompts/modes/explore.txt", { fallback: EXPLORE_CORE })
      return resolved.source === "factory" ? undefined : resolved.content
    }
    case "deep-research": {
      const resolved = GenomeOverlayResolver.resolveText("prompts/core/deep-research-core.txt", {
        fallback: DEEP_RESEARCH_CORE,
      })
      return resolved.source === "factory" ? undefined : withFactCheckRegistration(resolved.content)
    }
    case "frontend-research": {
      const resolved = GenomeOverlayResolver.resolveText("prompts/core/frontend-research-core.txt", {
        fallback: FRONTEND_RESEARCH_CORE,
      })
      return resolved.source === "factory" ? undefined : withFactCheckRegistration(resolved.content)
    }
    case "frontend-design": {
      const resolved = GenomeOverlayResolver.resolveText("prompts/core/frontend-design-core.txt", {
        fallback: FRONTEND_DESIGN_CORE,
      })
      return resolved.source === "factory" ? undefined : withFactCheckRegistration(resolved.content)
    }
    case "visual-qa": {
      const resolved = GenomeOverlayResolver.resolveText("prompts/core/visual-qa-core.txt", {
        fallback: VISUAL_QA_CORE,
      })
      return resolved.source === "factory" ? undefined : withFactCheckRegistration(resolved.content)
    }
    case "integrity": {
      const resolved = GenomeOverlayResolver.resolveText("prompts/core/integrity-team-core.txt", {
        fallback: INTEGRITY_CORE,
      })
      return resolved.source === "factory" ? undefined : withFactCheckRegistration(resolved.content)
    }
    case "fact-check": {
      const resolved = GenomeOverlayResolver.resolveText("prompts/core/fact-check-core.txt", {
        fallback: FACT_CHECK_CORE,
      })
      return resolved.source === "factory" ? undefined : resolved.content
    }
  }
}

export const RuntimeTemplateRegistry = Object.freeze({
  ids: RuntimeTemplateID.ids,
  get(id: string): RuntimeTemplateContract {
    const exactID = RuntimeTemplateID.get(id)
    const base = getContracts()[exactID]
    const dynamicSeed = resolveDynamicCoreSeed(exactID)
    if (dynamicSeed === undefined) return base
    return Object.freeze({
      ...base,
      corePromptSeed: withObservableWorkNarrative(withProjectMutationOwnership(dynamicSeed)),
    })
  },
  isWorkerSessionKind(kind: string): boolean {
    return DispatchAdapterContractRegistry.ids.some(
      (adapterID) => DispatchAdapterContractRegistry.get(adapterID).sessionKind === kind,
    )
  },
})

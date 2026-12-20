import { BUILD_RUNTIME_DISCIPLINE } from "@/prompt/fragments/build-runtime-discipline"
import { withFactCheckRegistration } from "@/prompt/fragments/fact-check-registration"
import { withObservableWorkNarrative } from "@/prompt/fragments/observable-work-narrative"
import { withProjectMutationOwnership } from "@/prompt/fragments/project-mutation-ownership"
import { DispatchAdapterContractRegistry, type AgentDispatchAdapterID } from "./dispatch-adapter-contract"
import { RuntimeTemplateID, type RuntimeTemplateID as RuntimeTemplateIDValue } from "./runtime-template-id"
import { AgentToolPool, type ToolPoolAssignment } from "./tool-pool-contract"
import { EffectiveGenome } from "@/rsi/effective-genome"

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
  corePromptSeed: () => string
  description: string
  skillMountable: boolean
  exactRuntimeContract: boolean
  broadProjectSourceWork: boolean
}

const definitions = {
  "delegated-worker": {
    adapterID: "delegated_worker",
    corePromptSeed: () => EffectiveGenome.resolvePrompt("prompts/core/delegated-worker-core.txt"),
    description: "General development worker that returns visible facts and stable references.",
    skillMountable: true,
    exactRuntimeContract: false,
    broadProjectSourceWork: true,
  },
  "intent-analysis": {
    adapterID: "analyze_intent",
    corePromptSeed: () =>
      withFactCheckRegistration(EffectiveGenome.resolvePrompt("prompts/core/intent-analysis-core.txt"), "intent"),
    description: "Structured request-intent and missing-input analysis runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: false,
  },
  requirements: {
    adapterID: "requirements",
    corePromptSeed: () =>
      withFactCheckRegistration(EffectiveGenome.resolvePrompt("prompts/core/requirements-core.txt")),
    description: "Structured requirement and foundational-decision registration runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: false,
  },
  architect: {
    adapterID: "architect",
    corePromptSeed: () => withFactCheckRegistration(EffectiveGenome.resolvePrompt("prompts/core/architect-core.txt")),
    description: "Typed goal graph, requirement-sourced acceptance, assembly, and contract registration runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: false,
  },
  "goal-workload-analyst": {
    adapterID: "workload_analysis",
    corePromptSeed: () =>
      withFactCheckRegistration(EffectiveGenome.resolvePrompt("prompts/core/goal-workload-analyst-core.txt")),
    description: "Structured workload sizing and execution-inventory review runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: false,
  },
  build: {
    adapterID: "build",
    corePromptSeed: () =>
      withFactCheckRegistration(
        [
          EffectiveGenome.resolvePrompt("prompts/core/build-core.txt"),
          EffectiveGenome.resolvePrompt("prompts/core/engineering-craft.txt"),
          BUILD_RUNTIME_DISCIPLINE,
        ].join("\n\n"),
      ),
    description:
      "Scoped development execution runtime with durable Session references and Host-observed delivery facts.",
    skillMountable: true,
    exactRuntimeContract: false,
    broadProjectSourceWork: true,
  },
  explore: {
    adapterID: "explore",
    corePromptSeed: () => EffectiveGenome.resolvePrompt("prompts/modes/explore.txt"),
    description: "Read-oriented repository exploration runtime.",
    skillMountable: true,
    exactRuntimeContract: false,
    broadProjectSourceWork: false,
  },
  "deep-research": {
    adapterID: "deep_research",
    corePromptSeed: () =>
      withFactCheckRegistration(EffectiveGenome.resolvePrompt("prompts/core/deep-research-core.txt")),
    description: "Durable multi-source evidence collection runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: false,
  },
  "frontend-research": {
    adapterID: "frontend_research",
    corePromptSeed: () =>
      withFactCheckRegistration(EffectiveGenome.resolvePrompt("prompts/core/frontend-research-core.txt")),
    description: "Structured interface investigation and evidence handoff runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: false,
  },
  "frontend-design": {
    adapterID: "frontend_design",
    corePromptSeed: () =>
      withFactCheckRegistration(EffectiveGenome.resolvePrompt("prompts/core/frontend-design-core.txt")),
    description: "Structured interface design and implementation-handoff runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: false,
  },
  "visual-qa": {
    adapterID: "visual_qa",
    corePromptSeed: () => withFactCheckRegistration(EffectiveGenome.resolvePrompt("prompts/core/visual-qa-core.txt"), "visual"),
    description: "Rendered interface evidence and VisualReview runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: true,
  },
  integrity: {
    adapterID: "integrity",
    corePromptSeed: () =>
      withFactCheckRegistration(EffectiveGenome.resolvePrompt("prompts/core/integrity-team-core.txt"), "integrity"),
    description: "Session-bound integrity evidence and consensus review runtime.",
    skillMountable: true,
    exactRuntimeContract: false,
    broadProjectSourceWork: true,
  },
  "fact-check": {
    adapterID: "fact_check",
    corePromptSeed: () => EffectiveGenome.resolvePrompt("prompts/core/fact-check-core.txt"),
    description: "Evidence-backed factual claim verification runtime.",
    skillMountable: true,
    exactRuntimeContract: true,
    broadProjectSourceWork: false,
  },
} as const satisfies Record<RuntimeTemplateIDValue, RuntimeTemplateDefinition>

function identity(id: RuntimeTemplateIDValue) {
  return { id, templateABIVersion: 1 as const, dispatchAdapterID: definitions[id].adapterID }
}

function metadata(value: string) {
  const id = RuntimeTemplateID.get(value)
  const definition = definitions[id]
  return Object.freeze({
    ...identity(id),
    description: definition.description,
    skillMountable: definition.skillMountable,
    exactRuntimeContract: definition.exactRuntimeContract,
    broadProjectSourceWork: definition.broadProjectSourceWork,
  })
}

function createContract(value: string): RuntimeTemplateContract {
  const contract = metadata(value)
  return Object.freeze({
    ...contract,
    corePromptSeed: withObservableWorkNarrative(withProjectMutationOwnership(definitions[contract.id].corePromptSeed())),
    baseToolPool: AgentToolPool.runtimeTemplateAssignment(contract.id),
  })
}

export const RuntimeTemplateRegistry = Object.freeze({
  ids: RuntimeTemplateID.ids,
  identity,
  metadata,
  get: createContract,
  isWorkerSessionKind(kind: string): boolean {
    return DispatchAdapterContractRegistry.ids.some(
      (adapterID) => DispatchAdapterContractRegistry.get(adapterID).sessionKind === kind,
    )
  },
})

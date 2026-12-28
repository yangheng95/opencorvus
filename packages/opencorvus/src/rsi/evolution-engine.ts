import { RsiConversation } from "./conversation"
import { RsiBudgetLedger } from "./budget-ledger"
import { Log } from "@/util/log"
import { packContext } from "./context-packing"
import { reflectiveLessons } from "./reflective-lessons"
import { inspectionSnapshot, inspectionTools } from "./inspection-tools"
import { collectDecisionStream } from "./decision-stream"
import { decisionLimits, KernelLimits } from "./kernel-limits"
import { GenomeRepository } from "./genome-repo"
import { GenomeTreeCache } from "./tree-cache"
import { runtimeProfileID } from "@/snapshot/materialize"
import { verifierRevision } from "./evaluation-plan"
import { EffectiveGenome } from "./effective-genome"
import { EXPERT_SQUAD_V2_AUTHORING_CONTRACT_GUIDE } from "./expert-squad-genome"
import { Database } from "@/storage/db"
import { QualityDiversity } from "./quality-diversity"
import { evolutionPolicy, pointer as readPointer } from "./operator-policy"
import { SkillCrystallizer, skillDecisionGuidance } from "./skill-crystallizer"
import { developmentEvidence, parentWindow, type ObservationWindow } from "./trace-projection"
import {
  RsiDomainError, RsiAssetKindSchema, type RsiCurationBrief, type RsiEvolveRequest, rsiScopeKey,
  type RsiAssetKind, type RsiScope, type RsiTier,
} from "./types"
import type { Proposal } from "./generation-basis"
import * as critic from "./evolution-critic"
import { ProposerResponseSchema, type ProposerDecision, type CriticDecision } from "./evolution-critic"
export type { CriticDecision } from "./evolution-critic"

const log = Log.create({ service: "rsi.evolution-engine" })

export function deterministicAntiOverfittingCheck(input: {
  capsuleRevisionIDs: readonly string[]
  changedEntries: ReadonlyArray<[string, string | null]>
}): CriticDecision | undefined {
  for (const [assetPath, content] of input.changedEntries) {
    if (content === null) continue
    if (input.capsuleRevisionIDs.some((id) => content.includes(id))) {
      return {
        verdict: "rejected",
        notes: `Rejected overfitting artifact in ${assetPath}: references literal evaluation capsule identifiers`,
      }
    }
  }
  return undefined
}

export namespace RsiEvolutionEngine {
  async function prune(input: RsiEvolveRequest) {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const pointer = await GenomeRepository.ensureInitialized({ scope: input.scope, projectID })

    const activeTree = await GenomeRepository.readTree({
      scope: input.scope,
      commitSha: pointer.activeCommit,
      projectID,
    })

    const pruneSkills = SkillCrystallizer.listSkills({ projectID })
      .filter((s) => s.scopeKey === scopeKey && s.lifecycle === "prune_candidate")
      .slice(0, EffectiveGenome.resolveMetaPolicy({ projectID, ignoreAmbientPin: true }).max_changed_assets_per_cycle)
      .map((s) => s.skillName)
    const draft = new Map(activeTree)
    const removedDescriptions: string[] = []

    for (const skillName of pruneSkills) {
      let removedAny = false
      for (const key of [...draft.keys()]) {
        if (key.startsWith(`skills/${skillName}/`)) {
          draft.delete(key)
          removedAny = true
        }
      }
      if (removedAny) removedDescriptions.push(`skill:${skillName}`)
    }

    if (!removedDescriptions.length) return null
    return {
      title: "Ablation pruning",
      hypothesis: input.curation?.hypothesis
        ? `${input.curation.hypothesis} (${removedDescriptions.join(", ")})`
        : removedDescriptions.join(", "),
      edits: [...activeTree.keys()].filter((key) => !draft.has(key)).map((path) => ({ path, content: null })),
    }
  }

  export async function propose(
    input: RsiEvolveRequest,
    abort: AbortSignal,
    modelFamily: string,
    admitted?: ObservationWindow,
  ): Promise<Proposal | null> {
    const { scope, projectID, maxTier, curation } = input
    const pointer = await GenomeRepository.ensureInitialized(input)
    const operator = Database.use((db) => readPointer(db, pointer.scopeKey))
    const policy = evolutionPolicy(
      operator.policy,
      operator.daily_micro,
      EffectiveGenome.resolveMetaPolicy({ projectID, ignoreAmbientPin: true }),
    )
    const targetModules = policy.allowedModules.filter(
      (kind) => !input.targetModules || input.targetModules.includes(kind),
    )
    if (!targetModules.length || (input.mode === "prune" && !targetModules.includes("skill")))
      throw new RsiDomainError("module_scope_exceeded")
    let searchParent = input.expected.commitSha
    const proposal = await (async () => {
      if (input.mode === "prune") return prune(input)
      const accounting = RsiBudgetLedger.current()
      if (!accounting || accounting.scopeKey !== pointer.scopeKey) throw new RsiDomainError("evaluation_incomplete")
      const { correlationID, operationID, scopeKey } = accounting
      const conversation = { correlationID, operationID, scopeKey }
      const window = curation
        ? parentWindow(curation.curationOperationID, pointer.scopeKey, accounting.correlationID)
        : admitted
      const evidence = developmentEvidence({
        ...input,
        window,
        focusFingerprints: curation?.focusFingerprints,
      })
      if (input.mode === "crystallize") {
        if (!projectID) throw new RsiDomainError("invalid_request")
        const [source] = evidence
        if (!source) return null
        const result = await SkillCrystallizer.propose({
          conversation,
          note: input.note,
          allowedModules: targetModules,
          projectID,
          sessionID: source.sessionID,
          training: evidence,
          curation,
          abort,
        })
        const refs = [...new Set(evidence.flatMap((item) => [item.id, item.occurrenceID]))].slice(0, 16)
        return result ? { ...result, evidenceRefs: refs } : null
      }
      const response = await streamMetaProposal({
        conversation,
        note: input.note,
        scope,
        projectID,
        maxTier,
        targetModules,
        curation,
        training: evidence,
        resolveParent(model) {
          searchParent = Database.transaction((db) =>
            QualityDiversity.parent(db, pointer.scopeKey, modelFamily, pointer.cycleCounter, pointer.activeCommit, {
              ...model,
              runtimeProfileID: runtimeProfileID(),
              factoryRevision: GenomeTreeCache.factoryRevision(),
              verifierRevision,
            }),
          )
          return GenomeRepository.readTreeSync({ scope, projectID, commitSha: searchParent })
        },
        allowBuiltinToolEvolution: pointer.allowBuiltinToolEvolution,
        abort,
      })
      return response.action === "propose" ? response : null
    })()
    if (!proposal) return null
    return {
      kind: "propose",
      origin: input.mode === "prune" ? "ablation_prune" : input.mode === "crystallize" ? "fast_compile" : "slow_evolve",
      ...proposal,
      searchParent,
      maxTier,
      targetModules,
      evidenceRefs: "evidenceRefs" in proposal ? (proposal.evidenceRefs ?? []) : [],
    }
  }

  export function parseProposalResponse(raw: string): ProposerDecision {
    try {
      return ProposerResponseSchema.parse(JSON.parse(raw.trim()))
    } catch (error) {
      log.warn("meta-proposer returned non-conforming JSON", {
        error: error instanceof Error ? error.message : String(error),
      })
      throw new RsiDomainError("invalid_genome")
    }
  }

  export async function streamMetaProposal(input: {
    conversation: RsiConversation.Context
    note?: string
    training: ReturnType<typeof developmentEvidence>
    genome?: EffectiveGenome.Compiled
    scope: RsiScope
    projectID: string | null
    resolveParent(model: { modelProviderID: string; modelID: string; apiModelID: string }): ReadonlyMap<string, string>
    maxTier: RsiTier
    targetModules?: readonly RsiAssetKind[]
    curation?: RsiCurationBrief
    allowBuiltinToolEvolution?: boolean
    abort?: AbortSignal
  }): Promise<ProposerDecision> {
    const evidence = input.training
    if (!evidence.length) return { action: "noop", reason: "No authorized development evidence" }
    const accounting = RsiBudgetLedger.current()
    const key = rsiScopeKey(input.scope, input.projectID)
    if (!accounting || accounting.scopeKey !== key) throw new RsiDomainError("evaluation_incomplete")
    const [
      { Config },
      { EffectiveConfig },
      { HelperAgentRegistry },
      { configuredDefaultModelRef },
      { sessionRuntimeFromNativeAgent },
      { Provider },
      { LLM },
      { collectLLMText, NonReplayableLLMActivityPolicy },
    ] = await Promise.all([
      import("@/config/config"),
      import("@/config/effective"),
      import("@/agent/helper-agent-registry"),
      import("@/agent/model"),
      import("@/agent/session-agent-runtime"),
      import("@/provider/provider"),
      import("@/session/llm"),
      import("@/llm/activity"),
    ])

    const config = input.scope === "global" ? await Config.getGlobal() : await EffectiveConfig.effective()
    const helper = await HelperAgentRegistry.get("memory", { config })
    const modelRef = configuredDefaultModelRef(config)
    const model =
      input.scope === "global"
        ? await Provider.getModelGlobal(modelRef.providerID, modelRef.modelID, config)
        : await Provider.getModel(modelRef.providerID, modelRef.modelID, { config })
    const systemPrompt = input.genome
      ? input.genome.files.get("meta/proposer.md")!
      : EffectiveGenome.resolveText("meta/proposer.md", {
          projectID: input.projectID,
          ignoreAmbientPin: true,
        }).content

    const allowBuiltinToolEvolution = input.allowBuiltinToolEvolution === true
    const parentTree = input.resolveParent({
      modelProviderID: model.providerID,
      modelID: model.id,
      apiModelID: model.api.id,
    })
    const deployed = input.genome ?? EffectiveGenome.current({ projectID: input.projectID, ignoreAmbientPin: true })
    const policy = deployed.policy
    const authorizedModules = input.targetModules?.length ? input.targetModules : RsiAssetKindSchema.options
    const allowExpertSquad = authorizedModules.includes("expert_squad")
    const snapshot = inspectionSnapshot({
      ...(input.scope === "global"
        ? { scope: "global", projectID: null }
        : { scope: "project", projectID: input.projectID! }),
      searchParent: parentTree,
      deployed,
      allowedModules: authorizedModules,
      allowBuiltinToolEvolution,
      evidence,
    })
    if (!snapshot.evidence.length) throw new RsiDomainError("insufficient_evidence")
    const tools = input.genome ? {} : inspectionTools(snapshot)
    const skillTelemetry =
      !input.genome && authorizedModules.includes("skill")
        ? SkillCrystallizer.listSkills({ projectID: input.projectID })
            .filter((item) => item.scopeKey === key)
            .map(({ skillName, lifecycle, invocations, contribution, winRate }) => ({
              skillName,
              lifecycle,
              invocations,
              contribution,
              winRate,
            }))
        : []
    const moduleConstraint = input.targetModules?.length
      ? `Authorized Modules: [${input.targetModules.join(", ")}] (ONLY edit assets belonging to these modules)`
      : `Authorized Modules: ALL (prompt, skill, micro_tool, hook, meta, expert_squad) within maxTier=${input.maxTier} — you MAY coordinate edits across multiple modules in ONE atomic commit (up to ${policy.max_changed_assets_per_cycle} logical assets; one expert-squads/<id>/** package counts as 1 logical asset)`
    const builtinToolConstraint = allowBuiltinToolEvolution
      ? "Built-in system tool prompts (prompts/tools/*.txt): explicitly enabled by operator policy (Tier 3)."
      : "Built-in system tool prompts (prompts/tools/*.txt, e.g. bash, read, edit, write, apply_patch, glob, grep, ls): PROTECTED and EXCLUDED by default — DO NOT edit them; express tool-usage conventions via Skills (skills/<name>/SKILL.md), read-only QuickJS micro-tools, Expert Squads (expert-squads/<id>/**), or mode/core prompts."

    const userPrompt = [
      `Target Scope: ${input.scope} (maxTier=${input.maxTier})`,
      moduleConstraint,
      ...(authorizedModules.includes("skill") ? [skillDecisionGuidance] : []),
      builtinToolConstraint,
      ...(allowExpertSquad ? ["", EXPERT_SQUAD_V2_AUTHORING_CONTRACT_GUIDE] : []),
      "Return ONLY valid JSON matching either:",
      '{"action":"noop","reason":"..."}',
      "or",
      '{"action":"propose","title":"...","hypothesis":"...","versionNotes":"Concise release notes detailing each modified module, why it changed, and expected impact.","tier":2,"evidenceRefs":["revision-or-occurrence-id"],"edits":[{"path":"expert-squads/example-workflow/expert-squad.jsonc","content":"..."},{"path":"expert-squads/example-workflow/README.md","content":"..."}]}',
      "",
      "Edit search_parent. Use deployed_effective for comparison only. Cite evidence by id or occurrenceID.",
      ...(input.note ? ["", "## Operator Guidance", input.note, ""] : []),
      ...(input.curation ? ["", "## Gateway Long-Term Window Curation Brief", JSON.stringify(input.curation)] : []),
    ].join("\n")
    const { messages } = packContext({
      config,
      model,
      tools,
      system: systemPrompt,
      required: userPrompt,
      reserve: input.genome ? 0 : decisionLimits.totalToolTokens,
      groups: {
        evidence: { weight: 4, items: snapshot.evidence },
        evidenceIndex: {
          weight: 1,
          items: snapshot.evidence.map(({ id, occurrenceID, fingerprint }) => ({ id, occurrenceID, fingerprint })),
        },
        search_parent: { weight: 4, items: snapshot.search_parent },
        deployed_effective: { weight: 2, items: snapshot.deployed_effective },
        deployedSkillTelemetry: { weight: 1, items: skillTelemetry },
        lessons: { weight: 1, items: input.genome ? [] : reflectiveLessons(key, accounting.correlationID) },
      },
    })

    const external = input.abort ?? new AbortController().signal
    const requestID = `rsi-propose:${accounting.operationID}:${crypto.randomUUID()}`
    const context = { sessionID: requestID, provider: model.providerID, model: model.id }
    const request = {
      usagePurpose: "rsi" as const,
      agentID: "memory",
      agent: sessionRuntimeFromNativeAgent({ ...helper, prompt: systemPrompt }),
      requestID,
      system: [systemPrompt],
      systemPrecomposed: true,
      globalScope: input.scope === "global",
      small: false,
      model,
      config,
      messages,
      tools,
    }
    const decision = {
      decisionID: "propose:" + accounting.operationID,
      maxModelCalls: decisionLimits.maxModelCalls,
      deadlineMs: Date.now() + KernelLimits.timeout,
    }
    return RsiConversation.observeDecision(input.conversation, "proposer", model, async (observer) => {
      const raw = input.genome
        ? await collectLLMText({
            ...observer,
            policy: NonReplayableLLMActivityPolicy,
            context,
            external,
            start: (run) =>
              LLM.stream({
                ...request,
                rsiAccounting: accounting,
                toolChoice: "none",
                activity: { id: run.id, attempt: run.attempt },
                abort: run.signal,
              }),
          })
        : await collectDecisionStream({
            ...observer,
            context,
            external,
            maxSteps: decision.maxModelCalls,
            start: (run, stopWhen) =>
              LLM.stream({
                ...request,
                rsiAccounting: { ...accounting, decision },
                toolsPreResolved: true,
                toolChoice: "auto",
                stopWhen,
                activity: { id: run.id, attempt: run.attempt },
                abort: run.signal,
              }),
          })

      const parsed = parseProposalResponse(raw)
      const refs = new Set(snapshot.evidence.flatMap((row) => [row.id, row.occurrenceID]))
      if (parsed.action === "propose" && parsed.evidenceRefs?.some((ref) => !refs.has(ref)))
        throw new RsiDomainError("insufficient_evidence")
      return parsed
    })
  }

  export const serializeCriticInspection = critic.serializeCriticInspection
  export const partitionCriticInspection = critic.partitionCriticInspection
  export const streamIndependentCritic = critic.streamIndependentCritic
}

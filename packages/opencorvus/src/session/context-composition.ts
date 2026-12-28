
import { toolExecutionStatus } from "@opencorvus-ai/transport-protocol"

import {
  isPostCompactionAssistantStep,
  lastFinishedRequest,
  latestActiveCompactionCheckpoint,
} from "@/runtime/turn-budget"

import { AssistantDiagnostics } from "./assistant-diagnostics"
import { CompactionCoverage } from "./compaction-coverage"
import { CompactionHandoff } from "./compaction-handoff"
import { Message } from "./message"
import { isOrdinaryAssistantInfo } from "./message-schema"

import { RequestBudget } from "./request-budget"

import { SessionRuntimeContext } from "./runtime-context"

import { toolFailureModelText } from "./tool-failure-cause"
import {
  type ContextCategoryBreakdown,
  type LoadedSkillContextBreakdown,
  type ActiveToolContextBreakdown,
  type SubagentContextBreakdown,
  type SessionContextComposition,
  type ContextCompositionAnalysisInput,
  HOST_CONTROL_USER_AUTHORS,
  MAX_ACTIVE_TOOLS_REPORTED,
  round1,
  classifyContextToolKind,
  textWeightAndChars,
  jsonValueWeightAndChars,
  apportionIntegerTokens,
  partitionSystem0Slices,
  type LeafAccumulator,
  createLeaf,
  addLeaf,
  runtimeContextPartKind,
  extractSkillLoadIdentity,
  resolveSubagentTargetsForToolPart,
  cleanSubagentDisplayTitle,
} from "./context-analysis"
export {
  SessionContextCompositionSchema,
  type SubagentContextStatus,
  type SessionContextComposition,
  type SubagentContextSeed,
  type ContextCompositionAnalysisInput,
  round1,
  classifyContextToolKind,
  apportionIntegerTokens,
  asRecord,
  nonEmptyTrimmed,
} from "./context-analysis"

export function buildContextComposition(input: {
  allMessagesCompactionCount: number
  outputText: (part: Message.ToolPart, text: string) => string
  options?: ContextCompositionAnalysisInput
  activeMessages: readonly Message.WithParts[]
}): SessionContextComposition {
  const options = input.options
  const activeMessages = input.activeMessages.filter((msg) => !Message.isPendingInput(msg))
  const coveredDiagnostics = CompactionCoverage.coveredDiagnostics([...activeMessages])

  // Locate the latest post-compaction non-summary assistant step with positive single-request prompt tokens.
  const activeCheckpoint = latestActiveCompactionCheckpoint(activeMessages)
  let anchorAssistantIndex = -1
  let anchorStepStartPartIndex = 0
  let anchorPromptTokens: number | undefined
  for (let i = activeMessages.length - 1; i >= 0; i -= 1) {
    const msg = activeMessages[i]!
    if (!isPostCompactionAssistantStep(msg, activeCheckpoint) || !isOrdinaryAssistantInfo(msg.info)) continue
    const request = lastFinishedRequest(msg)
    const reqTokens = request?.tokens ?? msg.info.tokens
    const promptTok = reqTokens.input + reqTokens.cache.read + reqTokens.cache.write
    if (promptTok > 0) {
      anchorAssistantIndex = i
      // A later step may already be streaming without a new prompt measurement.
      const end = request?.index ?? msg.parts.length
      anchorStepStartPartIndex = Math.max(0, msg.parts.findLastIndex((part, index) =>
        index < end && (part.type === "step-start" || part.type === "step-finish"),
      ))
      anchorPromptTokens = promptTok
      break
    }
  }

  const hasAnchor = anchorAssistantIndex >= 0 && anchorPromptTokens !== undefined && anchorPromptTokens > 0
  const isMessagePostAnchor = (msgIndex: number) => hasAnchor && msgIndex > anchorAssistantIndex
  const isAssistantPartPostAnchor = (msgIndex: number, partIndex: number) =>
    hasAnchor && (msgIndex > anchorAssistantIndex || (msgIndex === anchorAssistantIndex && partIndex >= anchorStepStartPartIndex))

  // Leaf accumulators (disjoint partition of the active context window).
  const systemCore = createLeaf()
  const systemUserPreference = createLeaf()
  const systemMemory = createLeaf()
  const systemRuntime = createLeaf()
  const userText = createLeaf()
  const userMedia = createLeaf()
  const assistantText = createLeaf()
  const assistantReasoning = createLeaf()
  const compactionSummary = createLeaf()
  const skillCatalog = createLeaf()
  const skillSchema = createLeaf()
  const toolSchema = createLeaf()
  const subagentSchema = createLeaf()
  const subagentCoordinationOverhead = createLeaf()

  const loadedSkills = new Map<
    string,
    { leaf: LeafAccumulator; calls: number; filesLoaded: number }
  >()
  const activeTools = new Map<
    string,
    { leaf: LeafAccumulator; calls: number; errors: number }
  >()

  const subagentSeeds = options?.subagents ?? []
  const subagentHandoffs = new Map<string, LeafAccumulator>()
  const knownSubagentsByKey = new Map<string, string>()
  const knownSubagentsByAgentID = new Map<string, string[]>()

  for (const seed of subagentSeeds) {
    subagentHandoffs.set(seed.sessionID, createLeaf())
    knownSubagentsByKey.set(seed.sessionID, seed.sessionID)
    for (const alias of seed.aliases ?? []) {
      if (alias.trim()) knownSubagentsByKey.set(alias.trim(), seed.sessionID)
    }
    const list = knownSubagentsByAgentID.get(seed.agentID) ?? []
    if (!list.includes(seed.sessionID)) list.push(seed.sessionID)
    knownSubagentsByAgentID.set(seed.agentID, list)
  }

  // 1. Prefix attribution (System0 + Wire Tools) — always pre-anchor when an anchor exists.
  const activePrefix = options?.activePrefix
  const hasActivePrefix = Boolean(activePrefix)
  let exposedRegularToolCount = 0

  if (activePrefix) {
    const slices = partitionSystem0Slices({
      system0: activePrefix.system0,
      skillStableSection: options?.skillBaseline?.stableSection,
      memoryRange: activePrefix.projectMemoryRange,
    })
    const coreMeasure = textWeightAndChars(slices.coreText)
    const prefMeasure = textWeightAndChars(slices.userPreferenceText)
    const memMeasure = textWeightAndChars(slices.memoryText)
    const skillMeasure = textWeightAndChars(slices.skillText)
    addLeaf(systemCore, coreMeasure.weight, coreMeasure.chars, false)
    addLeaf(systemUserPreference, prefMeasure.weight, prefMeasure.chars, false)
    addLeaf(systemMemory, memMeasure.weight, memMeasure.chars, false)
    addLeaf(skillCatalog, skillMeasure.weight, skillMeasure.chars, false)

    for (const [toolName, toolDef] of Object.entries(activePrefix.tools)) {
      const cached = RequestBudget.cachedToolPayload(toolName, toolDef)
      const kind = classifyContextToolKind(toolName)
      if (kind === "skill") {
        addLeaf(skillSchema, cached.tokensEst, cached.chars, false)
      } else if (kind === "subagent") {
        addLeaf(subagentSchema, cached.tokensEst, cached.chars, false)
      } else {
        exposedRegularToolCount += 1
        addLeaf(toolSchema, cached.tokensEst, cached.chars, false)
      }
    }
  }

  // 2. Active Message & Part attribution.
  let activeUserMessageCount = 0
  let activeUserMediaParts = 0
  let activeAssistantSteps = 0
  let activeCompactionSummaries = 0

  const ensureRegularTool = (toolName: string) => {
    let entry = activeTools.get(toolName)
    if (!entry) {
      entry = { leaf: createLeaf(), calls: 0, errors: 0 }
      activeTools.set(toolName, entry)
    }
    return entry
  }

  // App context and process notifications consume space without invoking a tool.
  const toolText = (part: Message.TextPart) =>
    part.source === "mcp_app" || part.source === "task_tool" ? ensureRegularTool(part.source).leaf : undefined

  for (let msgIndex = 0; msgIndex < activeMessages.length; msgIndex += 1) {
    const msg = activeMessages[msgIndex]!

    if (msg.info.role === "user") {
      const postAnchor = isMessagePostAnchor(msgIndex)
      const wakeup = SessionRuntimeContext.backgroundHandoff(msg.info)
      const isSubagentWake = msg.info.author === "subagent"
      const isProcessWake = msg.info.author === "process"
      const isHostControlAuthor =
        !options?.sessionIsDelegatedChild && HOST_CONTROL_USER_AUTHORS.has(msg.info.author)

      const canonicalWakeupChild = wakeup?.kind === "subagent" ? knownSubagentsByKey.get(wakeup.childSessionID) : undefined

      let hasActualUserContent = false

      for (const part of msg.parts) {
        const rcKind = runtimeContextPartKind(part)
        if (rcKind !== undefined && part.type === "text") {
          const measure = textWeightAndChars(part.text)
          if (rcKind === "skills_catalog") {
            addLeaf(skillCatalog, measure.weight, measure.chars, postAnchor)
          } else {
            addLeaf(systemRuntime, measure.weight, measure.chars, postAnchor)
          }
          continue
        }

        if (part.type === "text") {
          const measure = textWeightAndChars(part.text)
          const context = toolText(part)
          if (context) {
            addLeaf(context, measure.weight, measure.chars, postAnchor)
          } else if (part.kind === "control" || part.source === "system" || isHostControlAuthor) {
            addLeaf(systemRuntime, measure.weight, measure.chars, postAnchor)
          } else if (isSubagentWake) {
            if (canonicalWakeupChild && subagentHandoffs.has(canonicalWakeupChild)) {
              addLeaf(subagentHandoffs.get(canonicalWakeupChild)!, measure.weight, measure.chars, postAnchor)
            } else {
              addLeaf(subagentCoordinationOverhead, measure.weight, measure.chars, postAnchor)
            }
          } else if (isProcessWake) {
            addLeaf(ensureRegularTool("process").leaf, measure.weight, measure.chars, postAnchor)
          } else {
            hasActualUserContent = true
            addLeaf(userText, measure.weight, measure.chars, postAnchor)
          }
          continue
        }

        if (part.type === "file") {
          hasActualUserContent = true
          activeUserMediaParts += 1
          const mediaTokens = RequestBudget.estimateMediaPartTokens(part as unknown as Record<string, unknown>)
          const labelChars = (part.filename ?? part.mime).length
          addLeaf(userMedia, mediaTokens, labelChars, postAnchor)
        }
      }

      if (hasActualUserContent) activeUserMessageCount += 1
      continue
    }

    // Assistant message
    const isSummary = CompactionHandoff.isCheckpoint(msg)
    if (!coveredDiagnostics.has(msg.info.id)) {
      const diagnostics = AssistantDiagnostics.project(msg.info)
      if (diagnostics) {
        const diagText = `<assistant-diagnostics>${JSON.stringify(diagnostics)}</assistant-diagnostics>`
        const measure = textWeightAndChars(diagText)
        addLeaf(systemRuntime, measure.weight, measure.chars, isAssistantPartPostAnchor(msgIndex, 0))
      }
    }

    if (isSummary) {
      activeCompactionSummaries += 1
      const continuationParts = Message.compactionContinuationTextParts(msg.parts)
      const postAnchor = isMessagePostAnchor(msgIndex)
      for (const part of continuationParts) {
        const measure = textWeightAndChars(part.text)
        addLeaf(compactionSummary, measure.weight, measure.chars, postAnchor)
      }
      continue
    }

    if (CompactionHandoff.isRejectedAttemptMessage(msg.info)) {
      continue
    }

    activeAssistantSteps += 1
    for (let partIndex = 0; partIndex < msg.parts.length; partIndex += 1) {
      const part = msg.parts[partIndex]!
      const postAnchor = isAssistantPartPostAnchor(msgIndex, partIndex)

      if (part.type === "text") {
        const measure = textWeightAndChars(part.text)
        addLeaf(toolText(part) ?? assistantText, measure.weight, measure.chars, postAnchor)
        continue
      }

      if (part.type === "reasoning") {
        const measure = textWeightAndChars(part.text)
        addLeaf(assistantReasoning, measure.weight, measure.chars, postAnchor)
        continue
      }

      if (part.type === "source-url") {
        const measure = textWeightAndChars(`${part.title ?? ""} ${part.url}`)
        addLeaf(assistantText, measure.weight, measure.chars, postAnchor)
        continue
      }

      if (part.type === "source-document") {
        const measure = textWeightAndChars(`${part.title} ${part.filename ?? ""}`)
        addLeaf(assistantText, measure.weight, measure.chars, postAnchor)
        continue
      }

      if (part.type === "source-file") {
        const measure = textWeightAndChars(`<source-file path=${JSON.stringify(part.path)} />`)
        addLeaf(assistantText, measure.weight, measure.chars, postAnchor)
        continue
      }

      if (part.type === "tool") {
        if (part.metadata?.origin === "mcp-app") continue

        const inputMeasure = jsonValueWeightAndChars(part.state.input ?? {})
        let outputWeight = 0
        let outputChars = 0

        if (part.state.status === "completed") {
          const outMeasure = textWeightAndChars(input.outputText(part, part.state.output))
          outputWeight += outMeasure.weight
          outputChars += outMeasure.chars
          for (const attachment of part.state.attachments ?? []) {
            outputWeight += RequestBudget.estimateMediaPartTokens(attachment as unknown as Record<string, unknown>)
            outputChars += (attachment.filename ?? attachment.mime).length
          }
        } else if (part.state.status === "error") {
          const errText = toolFailureModelText(part, part.state, Message.observedFileChanges(part))
          const errMeasure = textWeightAndChars(errText)
          outputWeight += errMeasure.weight
          outputChars += errMeasure.chars
        }

        const totalPartWeight = inputMeasure.weight + outputWeight
        const totalPartChars = inputMeasure.chars + outputChars
        const isFailed =
          (part.state.status === "error" || part.state.status === "completed") &&
          toolExecutionStatus(part.state, part.tool) === "error"

        const toolCategory = classifyContextToolKind(part.tool)
        if (toolCategory === "skill") {
          const { name: skillName, hasFile } = extractSkillLoadIdentity(part)
          if (skillName) {
            let entry = loadedSkills.get(skillName)
            if (!entry) {
              entry = { leaf: createLeaf(), calls: 0, filesLoaded: 0 }
              loadedSkills.set(skillName, entry)
            }
            entry.calls += 1
            if (hasFile) entry.filesLoaded += 1
            addLeaf(entry.leaf, totalPartWeight, totalPartChars, postAnchor)
          } else {
            addLeaf(skillCatalog, totalPartWeight, totalPartChars, postAnchor)
          }
        } else if (toolCategory === "subagent") {
          const targets = resolveSubagentTargetsForToolPart({
            part,
            knownSubagentsByKey,
            knownSubagentsByAgentID,
            explicitTargets: options?.subagentToolTargets,
          })
          if (targets.length > 0) {
            const splitWeight = totalPartWeight / targets.length
            const baseChars = Math.floor(totalPartChars / targets.length)
            const extraChars = totalPartChars - baseChars * targets.length
            for (let idx = 0; idx < targets.length; idx += 1) {
              const targetID = targets[idx]!
              const leaf = subagentHandoffs.get(targetID)
              if (leaf) {
                addLeaf(leaf, splitWeight, baseChars + (idx < extraChars ? 1 : 0), postAnchor)
              } else {
                addLeaf(
                  subagentCoordinationOverhead,
                  splitWeight,
                  baseChars + (idx < extraChars ? 1 : 0),
                  postAnchor,
                )
              }
            }
          } else {
            addLeaf(subagentCoordinationOverhead, totalPartWeight, totalPartChars, postAnchor)
          }
        } else {
          const bucket = ensureRegularTool(part.tool)
          bucket.calls += 1
          if (isFailed) bucket.errors += 1
          addLeaf(bucket.leaf, totalPartWeight, totalPartChars, postAnchor)
        }
      }
    }
  }

  // 3. Calibration & exact integer apportionment across all atomic leaves.
  const orderedLeaves: LeafAccumulator[] = [
    systemCore,
    systemUserPreference,
    systemMemory,
    systemRuntime,
    userText,
    userMedia,
    assistantText,
    assistantReasoning,
    compactionSummary,
    skillCatalog,
    skillSchema,
    toolSchema,
    subagentSchema,
    subagentCoordinationOverhead,
  ]
  const skillEntries = [...loadedSkills.entries()]
  for (const [, entry] of skillEntries) orderedLeaves.push(entry.leaf)
  const toolEntries = [...activeTools.entries()]
  for (const [, entry] of toolEntries) orderedLeaves.push(entry.leaf)
  const subagentHandoffEntries = [...subagentHandoffs.entries()]
  for (const [, leaf] of subagentHandoffEntries) orderedLeaves.push(leaf)

  let rawWeightTotal = 0
  let preWeightTotal = 0
  let postWeightTotal = 0
  for (const leaf of orderedLeaves) {
    rawWeightTotal += leaf.preWeight + leaf.postWeight
    preWeightTotal += leaf.preWeight
    postWeightTotal += leaf.postWeight
  }
  const rawEstimatedTokens = Math.round(rawWeightTotal)

  const leafTokens = new Map<LeafAccumulator, number>()
  let calibrated = false
  let unattributedPrefixTokens = 0

  if (hasAnchor && anchorPromptTokens !== undefined && anchorPromptTokens > 0) {
    calibrated = true
    let preTokens: number[]
    if (hasActivePrefix || preWeightTotal >= anchorPromptTokens) {
      preTokens = apportionIntegerTokens(
        anchorPromptTokens,
        orderedLeaves.map((leaf) => leaf.preWeight),
      )
    } else {
      // Without a recorded prefix, only the size of the residual is known.
      const msgTarget = Math.min(anchorPromptTokens, Math.round(preWeightTotal))
      preTokens = apportionIntegerTokens(
        msgTarget,
        orderedLeaves.map((leaf) => leaf.preWeight),
      )
      unattributedPrefixTokens = anchorPromptTokens - msgTarget
    }

    const postTarget = Math.round(postWeightTotal)
    const postTokens = apportionIntegerTokens(
      postTarget,
      orderedLeaves.map((leaf) => leaf.postWeight),
    )

    for (let i = 0; i < orderedLeaves.length; i += 1) {
      leafTokens.set(orderedLeaves[i]!, (preTokens[i] ?? 0) + (postTokens[i] ?? 0))
    }
  } else {
    const rawTokens = apportionIntegerTokens(
      rawEstimatedTokens,
      orderedLeaves.map((leaf) => leaf.preWeight + leaf.postWeight),
    )
    for (let i = 0; i < orderedLeaves.length; i += 1) {
      leafTokens.set(orderedLeaves[i]!, rawTokens[i] ?? 0)
    }
  }

  const tok = (leaf: LeafAccumulator) => leafTokens.get(leaf) ?? 0

  // 4. Roll up detail structs and top-level categories (exact integer sums by construction).
  const systemCoreTokens = tok(systemCore)
  const systemUserPreferenceTokens = tok(systemUserPreference)
  const systemMemoryTokens = tok(systemMemory)
  const systemRuntimeTokens = tok(systemRuntime)
  const systemTokens = systemCoreTokens + systemUserPreferenceTokens + systemMemoryTokens + systemRuntimeTokens
  const systemChars = systemCore.chars + systemUserPreference.chars + systemMemory.chars + systemRuntime.chars

  const userTextTokens = tok(userText)
  const userMediaTokens = tok(userMedia)
  const userTokens = userTextTokens + userMediaTokens
  const userChars = userText.chars + userMedia.chars

  const assistantTextTokens = tok(assistantText)
  const assistantReasoningTokens = tok(assistantReasoning)
  const assistantTokens = assistantTextTokens + assistantReasoningTokens
  const assistantChars = assistantText.chars + assistantReasoning.chars

  const compactionTokens = tok(compactionSummary)
  const compactionChars = compactionSummary.chars

  const skillCatalogTokens = tok(skillCatalog)
  const skillSchemaTokens = tok(skillSchema)
  let skillLoadedTokens = 0
  let skillLoadedChars = 0
  for (const [, entry] of skillEntries) {
    skillLoadedTokens += tok(entry.leaf)
    skillLoadedChars += entry.leaf.chars
  }
  const skillTokens = skillCatalogTokens + skillSchemaTokens + skillLoadedTokens
  const skillChars = skillCatalog.chars + skillSchema.chars + skillLoadedChars

  const toolSchemaTokens = tok(toolSchema)
  let activeRegularToolCalls = 0
  let activeFailedRegularToolCalls = 0
  let toolCallTokens = 0
  let toolCallChars = 0
  for (const [, entry] of toolEntries) {
    activeRegularToolCalls += entry.calls
    activeFailedRegularToolCalls += entry.errors
    toolCallTokens += tok(entry.leaf)
    toolCallChars += entry.leaf.chars
  }
  const toolTokens = toolSchemaTokens + toolCallTokens
  const toolChars = toolSchema.chars + toolCallChars

  const subagentSchemaTokens = tok(subagentSchema)
  let subagentHandoffTokens = tok(subagentCoordinationOverhead)
  let subagentHandoffChars = subagentCoordinationOverhead.chars
  for (const [, leaf] of subagentHandoffEntries) {
    subagentHandoffTokens += tok(leaf)
    subagentHandoffChars += leaf.chars
  }
  const subagentTokens = subagentSchemaTokens + subagentHandoffTokens
  const subagentChars = subagentSchema.chars + subagentHandoffChars

  const totalTokens =
    unattributedPrefixTokens +
    systemTokens +
    userTokens +
    assistantTokens +
    compactionTokens +
    skillTokens +
    toolTokens +
    subagentTokens

  const pctOfTotal = (value: number) => (totalTokens > 0 ? round1((value / totalTokens) * 100) : 0)

  const mountedSkills = options?.skillBaseline
    ? SessionRuntimeContext.visibleContext(activeMessages, options.skillBaseline).skills.length
    : 0

  const skillsBreakdown: LoadedSkillContextBreakdown[] = skillEntries
    .map(([name, entry]) => {
      const itemTokens = tok(entry.leaf)
      return {
        name,
        calls: entry.calls,
        filesLoaded: entry.filesLoaded,
        tokens: itemTokens,
        chars: entry.leaf.chars,
        sharePct: skillTokens > 0 ? round1((itemTokens / skillTokens) * 100) : 0,
      }
    })
    .sort((a, b) => b.tokens - a.tokens || b.calls - a.calls || a.name.localeCompare(b.name))

  const toolsBreakdown: ActiveToolContextBreakdown[] = toolEntries
    .map(([tool, entry]) => {
      const itemTokens = tok(entry.leaf)
      return {
        tool,
        calls: entry.calls,
        errors: entry.errors,
        tokens: itemTokens,
        chars: entry.leaf.chars,
        sharePct: toolTokens > 0 ? round1((itemTokens / toolTokens) * 100) : 0,
      }
    })
    .sort((a, b) => b.tokens - a.tokens || b.calls - a.calls || a.tool.localeCompare(b.tool))
    .slice(0, MAX_ACTIVE_TOOLS_REPORTED)

  let runningSubagents = 0
  let ownContextPeakTokens = 0
  let ownTotalTokens = 0
  const subagentsBreakdown: SubagentContextBreakdown[] = subagentSeeds.map((seed) => {
    if (seed.status === "running") runningSubagents += 1
    if (seed.ownContextTokens > ownContextPeakTokens) ownContextPeakTokens = seed.ownContextTokens
    ownTotalTokens += seed.totalTokens
    const handoffLeaf = subagentHandoffs.get(seed.sessionID)
    return {
      sessionID: seed.sessionID,
      agentID: seed.agentID,
      kind: seed.kind,
      title: cleanSubagentDisplayTitle(seed.title, seed.agentID),
      status: seed.status,
      model: seed.model,
      steps: seed.steps,
      parentContextTokens: handoffLeaf ? tok(handoffLeaf) : 0,
      parentContextChars: handoffLeaf ? handoffLeaf.chars : 0,
      ownContextTokens: seed.ownContextTokens,
      totalPromptTokens: seed.totalPromptTokens,
      outputTokens: seed.outputTokens,
      totalTokens: seed.totalTokens,
      cacheReadTokens: seed.cacheReadTokens,
      cacheHitRatePct: seed.cacheHitRatePct,
    }
  })

  const includeCompactionCategory =
    compactionTokens > 0 || activeCompactionSummaries > 0 || input.allMessagesCompactionCount > 0

  const categories: ContextCategoryBreakdown[] = [
    {
      key: "system",
      tokens: systemTokens,
      chars: systemChars,
      sharePct: pctOfTotal(systemTokens),
      itemCount:
        (systemCoreTokens > 0 ? 1 : 0) +
        (systemUserPreferenceTokens > 0 ? 1 : 0) +
        (systemMemoryTokens > 0 ? 1 : 0) +
        (systemRuntimeTokens > 0 ? 1 : 0),
    },
    {
      key: "user",
      tokens: userTokens,
      chars: userChars,
      sharePct: pctOfTotal(userTokens),
      itemCount: activeUserMessageCount,
    },
    {
      key: "assistant",
      tokens: assistantTokens,
      chars: assistantChars,
      sharePct: pctOfTotal(assistantTokens),
      itemCount: activeAssistantSteps,
    },
    ...(includeCompactionCategory
      ? [
          {
            key: "compaction" as const,
            tokens: compactionTokens,
            chars: compactionChars,
            sharePct: pctOfTotal(compactionTokens),
            itemCount: Math.max(activeCompactionSummaries, input.allMessagesCompactionCount),
          },
        ]
      : []),
    {
      key: "skill",
      tokens: skillTokens,
      chars: skillChars,
      sharePct: pctOfTotal(skillTokens),
      itemCount: skillEntries.length,
    },
    {
      key: "tool",
      tokens: toolTokens,
      chars: toolChars,
      sharePct: pctOfTotal(toolTokens),
      itemCount: activeRegularToolCalls,
    },
    {
      key: "subagent",
      tokens: subagentTokens,
      chars: subagentChars,
      sharePct: pctOfTotal(subagentTokens),
      itemCount: subagentsBreakdown.length,
    },
  ]

  if (unattributedPrefixTokens > 0) {
    categories.push({
      key: "unattributed_prefix",
      tokens: unattributedPrefixTokens,
      chars: 0,
      sharePct: pctOfTotal(unattributedPrefixTokens),
      itemCount: 1,
    })
  }
  const contextLimitTokens =
    options?.modelLimits?.contextLimitTokens && options.modelLimits.contextLimitTokens > 0
      ? options.modelLimits.contextLimitTokens
      : null
  const usableLimitTokens =
    options?.modelLimits?.usableLimitTokens && options.modelLimits.usableLimitTokens > 0
      ? options.modelLimits.usableLimitTokens
      : null

  return {
    completeness: hasActivePrefix || calibrated ? "complete" : "partial",
    provenance: {
      source: calibrated ? "request_calibrated" : hasActivePrefix ? "prefix_estimate" : "message_estimate",
      ...(activeCheckpoint && { checkpointMessageID: activeCheckpoint.info.id }),
      ...(hasAnchor && { anchorMessageID: activeMessages[anchorAssistantIndex]!.info.id, anchorPromptTokens }),
    },
    totalTokens,
    rawEstimatedTokens,
    calibrated,
    hasActivePrefix,
    contextLimitTokens,
    usableLimitTokens,
    categories,
    systemDetail: {
      coreTokens: systemCoreTokens,
      userPreferenceTokens: systemUserPreferenceTokens,
      memoryTokens: systemMemoryTokens,
      runtimeTokens: systemRuntimeTokens,
    },
    userDetail: {
      activeMessages: activeUserMessageCount,
      textTokens: userTextTokens,
      mediaTokens: userMediaTokens,
      mediaParts: activeUserMediaParts,
    },
    assistantDetail: {
      activeSteps: activeAssistantSteps,
      textTokens: assistantTextTokens,
      reasoningTokens: assistantReasoningTokens,
    },
    skillDetail: {
      prerequisiteWarnings: options?.skillWarnings ?? [],
      mountedSkills,
      loadedSkillsCount: skillEntries.length,
      catalogTokens: skillCatalogTokens,
      schemaTokens: skillSchemaTokens,
      loadedTokens: skillLoadedTokens,
      skills: skillsBreakdown,
    },
    toolDetail: {
      exposedTools: exposedRegularToolCount,
      activeToolCalls: activeRegularToolCalls,
      failedToolCalls: activeFailedRegularToolCalls,
      schemaTokens: toolSchemaTokens,
      callTokens: toolCallTokens,
      tools: toolsBreakdown,
    },
    subagentDetail: {
      totalSubagents: subagentsBreakdown.length,
      runningSubagents,
      schemaTokens: subagentSchemaTokens,
      handoffTokens: subagentHandoffTokens,
      ownContextPeakTokens,
      ownTotalTokens,
      subagents: subagentsBreakdown,
    },
  }
}

import { isExecutionCancellationError } from "./prompt/cancellation"
import { writeCompactionPreparation } from "./assistant-commits"
import { MessageTable } from "./session.sql"
import { sql } from "@/storage/db"
import { clampMessagesToTokenBudget, isSummaryNotSmaller, missingSummary, summaryError, foldCompactionChunksBounded } from "./compaction-fold"
import { DISPATCH_ANCHOR_REFERENCE_MAX_CHARS, userText, compactTranscriptField, renderDispatchAnchorReference, renderTranscript, createCompactionTranscript } from "./compaction-transcript"
import * as transcriptParts from "./compaction-transcript"
import { patchEvidence, formatDeterministicExecutionLedger } from "./compaction-ledger"
import * as ledger from "./compaction-ledger"
import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import { Session } from "."
import { Identifier } from "../id/id"
import { Instance } from "../project/instance"
import { Provider } from "../provider/provider"
import { Message } from "./message"
import { attachmentIndexText, typedFileLocator } from "./attachment-index"
import { MessageStore } from "./message-store"
import z from "zod"
import { Log } from "../util/log"
import { SessionProcessor } from "./processor"
import { LLM } from "./llm"
import { SystemPrompt } from "./system"
import { CapabilityRules } from "@/capability/rules"
import { visibleExecutionToolIDs } from "@/tool/execution-surface"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Plugin } from "@/plugin"
import { Config } from "@/config/config"
import { EffectiveConfig } from "@/config/effective"
import { resolveAgentModel } from "@/agent/model"
import { ContextBudget } from "./context-budget"
import { RequestBudget } from "./request-budget"
import { compactionAnchorIndex, compactionSourceEnd, completedCompactionForSource } from "@/runtime/turn-budget"
import { CompactionCoverage } from "./compaction-coverage"
import { CompactionRetainedUsers } from "./compaction-retained-users"
import { InstructionPrompt } from "./instruction"
import { SessionMemory } from "@/memory/session-memory"
import { isStepCount, type ModelMessage } from "ai"
import { TodoStore } from "./todo-store"
import { SessionControl } from "./control"
import { assertToolOutputFiles } from "./tool-output-authority"
import { NamedError } from "@opencorvus-ai/util/error"
import { ToolContextPruning } from "./tool-context-pruning"
import { lazy } from "@opencorvus-ai/util/lazy"
import * as inputs from "./compaction-input"

declare module "./compaction-input" {
  interface CompactionInputTypes {
    operations: typeof inputOperations
    message: Message.WithParts
    anchor: transcriptParts.DispatchAnchorReference
    config: Config.Info
    memory: SessionMemory.Document
    model: Provider.Model
    prefix: SystemPrompt.ActivePrefixSnapshot
    agent: LLM.StreamInput["agent"]
    user: Message.User
    session: Session.Info
  }
}
const log = Log.create({ service: "session.compaction" })
const inputOperations = {
  Message, Session, Instance, SessionControl, NamedError, log, ContextBudget, CapabilityRules, visibleExecutionToolIDs,
  completedCompactionForSource, InstructionPrompt, TodoStore, SessionMemory, patchEvidence, formatDeterministicExecutionLedger,
  extractDeterministicExecutionLedger: ledger.extractDeterministicExecutionLedger, compactTranscriptField, userText,
  renderDispatchAnchorReference, DISPATCH_ANCHOR_REFERENCE_MAX_CHARS,
}

export namespace SessionCompaction {
  export const EmptySessionCompactionError = NamedError.create(
    "EmptySessionCompactionError",
    z.object({ sessionID: z.string(), message: z.string() }),
  )
  export type DispatchAnchorReference = transcriptParts.DispatchAnchorReference
  export import projectToolInputForCompaction = transcriptParts.projectToolInputForCompaction
  export interface DeterministicExecutionLedger extends ledger.DeterministicExecutionLedger {}
  export import extractDeterministicExecutionLedger = ledger.extractDeterministicExecutionLedger
  export type ProcessFailure = inputs.ProcessFailure
  export type ProcessNoReduction = inputs.ProcessNoReduction
  export type ProcessSuccess = inputs.ProcessSuccess
  export type ProcessResult = inputs.ProcessResult
  const helpers = inputs.compactionInput(inputOperations)
  export const { samePrefixCompactionBudget, create, buildPrompt } = helpers
  const { processFailureError, compactionBudget, COMPACTION_BUDGET_SAFETY_FACTOR, runtimeContext,
    retainedBoundary, coveredRequest, uploadProvenance, selectCompactionInput, repeatedCompactionInput,
    prefixToolsAllowed } = helpers

  export const Event = {
    Compacted: BusEvent.define(
      "session.compacted",
      z.object({
        sessionID: z.string(),
      }),
    ),
  }

  export async function process(input: {
    parentID: string
    sessionID: string
    abort: AbortSignal
    leaseSignal?: AbortSignal
    controlAttempt?: Session.CompactionControlAttempt
    auto: boolean
    overflow?: boolean
    focus?: string
    model?: {
      providerID: string
      modelID: string
    }
    prefixContext?: SystemPrompt.ActivePrefixSnapshot
  }) {
    const abort = input.leaseSignal ? AbortSignal.any([input.abort, input.leaseSignal]) : input.abort
    const session = await Session.getInProject({ sessionID: input.sessionID, projectID: Instance.project.id })
    abort.throwIfAborted()
    const history = await Message.filterCompacted(MessageStore.stream(input.sessionID))
    abort.throwIfAborted()
    const parent = history.findLast((m) => m.info.id === input.parentID)
    if (!parent || parent.info.role !== "user") {
      throw new Error(`Compaction parent must be a user message: ${input.parentID}`)
    }
    const userMessage = parent.info as Message.User
    const completedSummary = completedCompactionForSource(history, input.parentID)
    const end = compactionSourceEnd(history, input.parentID)
    const replaceableHistory = end === history.length ? history : history.slice(0, end)
    const repeated = repeatedCompactionInput(replaceableHistory, input.parentID)
    const anchorIndex = compactionAnchorIndex(replaceableHistory)
    // Tail pricing always leaves the first post-anchor row. A queued input
    // there protects the entire remaining batch, even on overflow.
    if (!repeated && (anchorIndex < 0 || Message.isPendingInput(replaceableHistory[anchorIndex + 1]!))) {
      if (completedSummary) {
        return {
          status: "completed",
          disposition: input.auto ? "continue" : "stop",
          summaryMessageID: completedSummary.info.id,
        } satisfies ProcessSuccess
      }
      log.info("skipping compaction because no post-anchor head is compactable", {
        sessionID: input.sessionID,
        parentID: input.parentID,
      })
      const error = new EmptySessionCompactionError({
        sessionID: input.sessionID,
        message: `Session ${input.sessionID} has no compactable material or reusable summary for source ${input.parentID}`,
      })
      return { status: "failed", error } satisfies ProcessFailure
    }

    const compactionPart = completedSummary?.parts.find(
      (part): part is Message.CompactionPart => part.type === "compaction",
    )
    const config = await EffectiveConfig.effective({ sessionID: input.sessionID })
    const agent = await HelperAgentRegistry.get("compaction", { config })
    const runtimeAgent = sessionRuntimeFromNativeAgent(agent)
    const model = input.model
      ? await Provider.getModel(input.model.providerID, input.model.modelID, { config })
      : await resolveAgentModel(agent.name, { sessionID: input.sessionID })
    const continuationModel = await Provider.getModel(userMessage.model.providerID, userMessage.model.modelID, {
      config,
    })
    abort.throwIfAborted()
    const selected = repeated ?? await selectCompactionInput({
      messages: replaceableHistory,
      anchorIndex,
      config,
      model: continuationModel,
      overflow: input.overflow === true,
      signal: abort,
    })
    abort.throwIfAborted()
    // Queued inputs have not yet been delivered to the answering model.
    // Preserve the whole batch, including on overflow and repeated folds.
    const pending = selected.head.findIndex(Message.isPendingInput)
    if (pending >= 0) {
      selected.tail_start_id = selected.head[pending]!.info.id
      selected.head.length = pending
    }
    if (end < history.length) selected.tail_start_id ??= history[end]!.info.id
    const dispatchAnchorMessage = selected.anchor_id
      ? history.find((msg) => msg.info.id === selected.anchor_id)
      : undefined
    const dispatchAnchor = dispatchAnchorMessage
      ? {
          id: dispatchAnchorMessage.info.id,
          text: userText(dispatchAnchorMessage),
        }
      : undefined
    const replacedTailEnd = selected.tail_start_id
      ? replaceableHistory.findIndex((message) => message.info.id === selected.tail_start_id)
      : replaceableHistory.length
    const replacedStart = repeated && anchorIndex >= 0 ? anchorIndex + 1 : -1
    const replacedHistory =
      replacedStart >= 0 && replacedTailEnd > replacedStart
        ? replaceableHistory.slice(replacedStart, replacedTailEnd)
        : selected.head
    const source = await Message.toModelProjection(selected.head, continuationModel, { signal: abort })
    const replacedProjection =
      replacedHistory === selected.head
        ? source
        : await Message.toModelProjection(replacedHistory, continuationModel, { signal: abort })
    const sourceTokens = RequestBudget.estimate({ messages: replacedProjection.messages }).totalTokensEst
    const coveredParts = CompactionCoverage.snapshot(selected.head)
    const replacedIDs = new Set(replacedHistory.map((message) => message.info.id))
    const wholeRetainedIDs = new Set(
      history.filter((message) => !replacedIDs.has(message.info.id)).map((message) => message.info.id),
    )
    wholeRetainedIDs.add(input.parentID)
    const hostRetainedUsers = CompactionRetainedUsers.select({
      // Only durable users in the replacement interval can add excerpts.
      chronological: MessageStore.matching({
        sessionID: input.sessionID,
        condition: sql`json_extract(${MessageTable.data}, '$.role') = 'user'
          AND (${MessageTable.time_created}, ${MessageTable.id}) <= (${parent.info.time.created}, ${input.parentID})
          AND (${MessageTable.time_created}, ${MessageTable.id}) > (${dispatchAnchorMessage?.info.time.created ?? 0}, ${selected.anchor_id ?? ""})`,
      }),
      anchorID: selected.anchor_id,
      cutoffMessageID: input.parentID,
      alreadyIncludedIDs: wholeRetainedIDs,
    })

    abort.throwIfAborted()
    const withOwner = Session.processorWrites(input.sessionID, input.abort)
    const save = (info: Message.Assistant) => withOwner(() => writeCompactionPreparation(info, input.controlAttempt))
    const msg = save({
      id: Identifier.ascending("message"),
      role: "assistant",
      author: "compaction",
      parentID: input.parentID,
      sessionID: input.sessionID,
      agent: "compaction",
      variant: userMessage.variant,
      summary: false,
      path: {
        cwd: Instance.directory,
        root: Instance.worktree,
      },
      cost: 0,
      tokens: {
        total: 0,
        output: 0,
        input: 0,
        reasoning: 0,
        cache: { read: 0, write: 0 },
      },
      modelID: model.id,
      protocol: model.api.protocol,
      providerID: model.providerID,
      time: {
        created: Date.now(),
      },
    })

    const marker = {
      messageID: msg.id,
      sessionID: input.sessionID,
      type: "compaction",
      auto: input.auto,
      overflow: input.overflow ?? compactionPart?.overflow,
      focus: input.focus ?? compactionPart?.focus,
      tail_start_id: selected.tail_start_id,
      anchor_id: selected.anchor_id,
      covered_parts: coveredParts,
    } satisfies Omit<Message.CompactionPart, "id">

    const checkpoint = {
      ...marker,
      controlAttempt: input.controlAttempt && { ...input.controlAttempt, signal: abort },
    }
    let noReduction: { sourceTokens: number; summaryTokens: number } | undefined
    const processor = SessionProcessor.create({
      assistantMessage: msg,
      compactionCheckpoint: checkpoint,
      sessionID: input.sessionID,
      model,
      abort,
      promptGenerationOwner: input.abort,
      beforeAssistantCompletion: async (assistant) => {
        assistant.summary = false
        noReduction = undefined
        if (assistant.error) return
        const parts = await MessageStore.parts(assistant.id)
        if (assistant.finish === "tool-calls" || !Message.compactionContinuationTextParts(parts).some(part => part.text.trim())) {
          assistant.finish = "error"
          assistant.error = missingSummary(input.sessionID, assistant.id, "final").toObject()
          return
        }
        const replacement = await Message.toModelMessages(
          [...hostRetainedUsers, { info: { ...assistant, summary: true }, parts }],
          continuationModel,
          { signal: abort },
        )
        // Replay keeps the covered source verbatim immediately before the checkpoint.
        if (source.lastUserID === input.parentID) {
          const retained = source.messages.findLast(message => message.role === "user")
          if (retained) replacement.splice(-1, 0, retained)
        }
        const summaryTokens = RequestBudget.estimate({ messages: replacement }).totalTokensEst
        const error = summaryError({
          sessionID: input.sessionID, assistantMessageID: assistant.id, finish: assistant.finish, sourceTokens, summaryTokens,
        })
        if (error) {
          assistant.finish = "error"
          assistant.error = error.toObject()
          return
        }
        if (isSummaryNotSmaller(sourceTokens, summaryTokens)) {
          noReduction = { sourceTokens, summaryTokens }
          return
        }
        assistant.summary = true
      },
    })

    let request: Pick<LLM.StreamInput, "system" | "tools" | "messages" | "toolChoice"> | undefined
    // Preparation owns this assistant until the final stream takes over.
    try {
      const compacting = await Plugin.trigger(
        "experimental.session.compacting",
        { sessionID: input.sessionID, abortSignal: abort },
        { context: [] as string[] },
      )
      abort.throwIfAborted()
      const runtime = await runtimeContext({
        sessionID: input.sessionID,
        // The summary and its memory excerpt must use the same local tool
        // identities when a copied checkpoint is compacted again.
        sessionMemory: await SessionMemory.fromMessages(history.toReversed()),
        config,
        selectedHead: selected.head,
        focus: input.focus ?? compactionPart?.focus,
      })
      const checkpoint = {
        // Budget the entire contribution together, including many short hook results.
        context: compacting.context.filter(item => typeof item === "string" && item.length > 0).join("\n\n"),
        hasUploads: selected.head.some(({ info, parts }) =>
          info.role === "user" && parts.some(part => attachmentIndexText(part) !== undefined || typedFileLocator(part) !== undefined)),
        runtime: runtime(),
        retainedBoundary: retainedBoundary(history, selected.tail_start_id),
        coveredRequest: coveredRequest(replaceableHistory, parent, selected),
      }
      const staticPromptText = buildPrompt({ ...checkpoint, dispatchAnchor })

      await assertToolOutputFiles(selected.head)
      // Media and tool projections are model-specific. Reuse the exact projection
      // priced above when both roles resolved the same catalog entry.
      const projectedHead = model === continuationModel ? source : await Message.toModelProjection(selected.head, model, { signal: abort })

      const usableBudget = ContextBudget.usable({ config, model })
      const inputBudget = compactionBudget(usableBudget, COMPACTION_BUDGET_SAFETY_FACTOR)
      const samePrefixBudget = samePrefixCompactionBudget(usableBudget)
      const isOverflow = input.overflow === true || compactionPart?.overflow === true
      const transcriptForHead = lazy(() => {
        const prunedToolText = new Map<string, string>()
        for (const [id, { part, result }] of projectedHead.toolResults) {
          if (part.contextPruning) prunedToolText.set(id, ToolContextPruning.textBlocks(result.output).join("\n\n"))
        }
        return createCompactionTranscript(selected.head, prunedToolText)
      })

      // Reuse the live prefix only when its full request fits the summary budget.
      let samePrefixCandidateTokensEst: number | undefined
      let coldTranscript: ReturnType<typeof renderTranscript> | undefined
      const prefixContext = input.prefixContext
      if (
        !isOverflow &&
        prefixContext &&
        prefixContext.providerID === model.providerID &&
        prefixContext.modelID === model.id &&
        prefixContext.system0.trim().length > 0 &&
        selected.head.length > 0 &&
        prefixToolsAllowed(prefixContext, runtimeAgent, userMessage, session) &&
        (!prefixContext.projectMemoryRange?.length ||
          SystemPrompt.projectMemoryWindow({
            sessionID: session.id, projectID: session.projectID, config,
          })?.allowsCompaction(prefixContext.projectMemoryRange.key))
      ) {
        const anchorMessages =
          dispatchAnchorMessage && selected.head[0]?.info.id !== dispatchAnchorMessage.info.id
            ? await Message.toModelMessages([dispatchAnchorMessage], model, { signal: abort })
            : []
        if ((anchorMessages[0] ?? projectedHead.messages[0])?.role === "user") {
          const samePrefixStaticPrompt = dispatchAnchorMessage ? buildPrompt(checkpoint) : staticPromptText
          const samePrefixPrompt = [
            ...(agent.prompt ? [agent.prompt.trim(), ""] : []),
            samePrefixStaticPrompt,
            "",
            "Respond directly with the structured plain-text continuation checkpoint only. Do not call any tools.",
          ].join("\n")
          const candidateMessages: ModelMessage[] = [
            ...anchorMessages,
            ...projectedHead.messages,
            { role: "user", content: [{ type: "text", text: samePrefixPrompt }] },
          ]
          const candidate = {
            system: [prefixContext.system0],
            tools: prefixContext.tools,
            messages: candidateMessages,
          }
          samePrefixCandidateTokensEst = RequestBudget.estimate(candidate).totalTokensEst
          // A copied prefix can be cold. Only carry its tools and media when
          // the request already competes with the transcript on input size.
          if (prefixContext.inherited && samePrefixCandidateTokensEst <= samePrefixBudget) {
            coldTranscript = transcriptForHead().render({
              system: [], promptText: staticPromptText, maxTokens: inputBudget,
            })
          }
          if (samePrefixCandidateTokensEst <= samePrefixBudget &&
            (!coldTranscript?.fits || samePrefixCandidateTokensEst <= coldTranscript.totalTokens)) {
            request = candidate
            if (Object.keys(candidate.tools).length) request.toolChoice = "none"
          }
        }
      }

      let compactionMode: "same-prefix" | "xml-single-pass" | "xml-chunked-map-reduce" = "same-prefix"
      let chunkCount = 1
      if (!request) {
        compactionMode = "xml-single-pass"
        const { system: systemPrompt } = await LLM.prepareSystem({
          agentID: agent.name,
          agent: runtimeAgent,
          model,
          user: userMessage,
          sessionID: input.sessionID,
          system: [],
        })
        const transcript = transcriptForHead()
        const singlePass = coldTranscript?.fits &&
          coldTranscript.totalTokens + RequestBudget.estimateSystemPayload(systemPrompt).tokensEst <= inputBudget
          ? coldTranscript
          : transcript.render({ system: systemPrompt, promptText: staticPromptText, maxTokens: inputBudget })

        let finalMessages = singlePass.messages
        if (!singlePass.fits) {
          compactionMode = "xml-chunked-map-reduce"
          const chunkFoldPrompt = [
            "Summarize this chronological segment of conversation history concisely for progressive folding into a final continuation checkpoint. Preserve exact requirements, user corrections, identifiers, file paths, errors, and unresolved items.",
            ...(checkpoint.hasUploads ? [uploadProvenance] : []),
          ].join("\n")
          const renderPrompt = (maxChars: number) =>
            buildPrompt({ ...checkpoint, dispatchAnchor, runtime: runtime(maxChars), excerptChars: maxChars })
          const chunks = transcript.partition({
            checkpointPrompt: renderPrompt(128),
            system: systemPrompt,
            promptText: chunkFoldPrompt,
            maxTokens: inputBudget,
          })
          chunkCount = chunks.length

          const runningDigest = await foldCompactionChunksBounded({
            assistantMessageID: msg.id,
            chunks: chunks.slice(0, -1),
            system: systemPrompt,
            chunkFoldPrompt,
            maxTokens: inputBudget,
            user: userMessage,
            agentID: agent.name,
            agent: runtimeAgent,
            abort,
            sessionID: input.sessionID,
            model,
          })

          const finalRendered = renderTranscript(chunks.at(-1)!, {
            system: systemPrompt,
            promptText: staticPromptText,
            maxTokens: inputBudget,
            priorDigest: runningDigest,
          })
          finalMessages = clampMessagesToTokenBudget(finalRendered.messages, systemPrompt, inputBudget, {
            priorDigest: runningDigest,
            prompt: renderPrompt,
          })
        }
        request = { system: systemPrompt, messages: finalMessages, tools: {} }
      }

      log.info("compaction-mode-selected", {
        sessionID: input.sessionID,
        mode: compactionMode,
        overflow: isOverflow,
        usableBudget,
        samePrefixBudget,
        inputBudget,
        ...(samePrefixCandidateTokensEst !== undefined ? { samePrefixCandidateTokensEst } : {}),
        ...(coldTranscript ? { inheritedTranscriptBodyTokensEst: coldTranscript.totalTokens } : {}),
        chunkCount,
      })
    } catch (error) {
      save({
        ...msg,
        finish: "error",
        error: Message.fromError(error, { providerID: model.providerID }),
        time: { ...msg.time, completed: Date.now() },
      })
      return { status: "failed", error: processFailureError(error) } satisfies ProcessFailure
    }

    const result = await processor.process({
      user: userMessage,
      agentID: agent.name,
      agent: runtimeAgent,
      abort,
      sessionID: input.sessionID,
      ...request,
      systemPrecomposed: true,
      toolsPreResolved: true,
      model,
      stopWhen: isStepCount(1),
    })

    if (result === "deferred") {
      return {
        status: "failed",
        error: new Error("Compaction request was deferred without an owning preparation check"),
      } satisfies ProcessFailure
    }
    if (processor.message.error) {
      if (
        Message.AbortedError.isInstance(processor.message.error) &&
        input.abort.aborted &&
        isExecutionCancellationError(input.abort.reason)
      ) {
        return { status: "failed", error: input.abort.reason } satisfies ProcessFailure
      }
      return { status: "failed", error: processFailureError(processor.message.error) } satisfies ProcessFailure
    }
    if (noReduction) {
      return {
        status: "no_reduction",
        disposition: input.auto ? "continue" : "stop",
        summaryMessageID: processor.message.id,
        sourceTokens: noReduction.sourceTokens,
        summaryTokens: noReduction.summaryTokens,
      } satisfies ProcessNoReduction
    }
    await Bus.publishAfterCommit(Event.Compacted, { sessionID: input.sessionID })

    return {
      status: "completed",
      disposition: input.auto ? "continue" : "stop",
      summaryMessageID: processor.message.id,
      publishedByAttempt: input.controlAttempt ? true : undefined,
    } satisfies ProcessSuccess
  }

  export const TestHooks = {
    selectCompactionInput,
    runtimeContext,
    createCompactionTranscript,
    renderTranscript,
    repeatedCompactionInput,
    extractDeterministicExecutionLedger,
    clampMessagesToTokenBudget,
    foldCompactionChunksBounded,
    samePrefixCompactionBudget,
  }
}

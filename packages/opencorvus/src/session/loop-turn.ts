import { LLM } from "./llm"
import { Identifier } from "../id/id"
import { Message } from "./message"
import { MessageStore } from "./message-store"
import { Session } from "."
import type { Provider } from "../provider/provider"
import { SessionCompaction } from "./compaction"
import { SessionObservationMicroCompactor } from "./observation-micro-compaction"
import { controlPromptProjection, controlToolContext } from "@/control/prompt"
import { COMPUTER_TOOL, isComputerDeclaration } from "@/provider/computer-tool"
import { Instance } from "../project/instance"
import { ProjectReplayContext } from "../project/instance-context"
import { Bus } from "../bus"
import { ConversationCapability } from "@/conversation/capability"
import type { RuntimeContextMetadata } from "@opencorvus-ai/transport-protocol"
import { SystemPrompt } from "./system"
import { EffectiveConfig } from "@/config/effective"
import { InstructionPrompt } from "./instruction"
import { Plugin } from "../plugin"
import { Env } from "../env"
import { SessionProcessor } from "./processor"
import { SessionStatus, sessionLifecycleOrderKey } from "./status"
import { MemoryInjection } from "@/memory/injection"
import * as SessionRolloutMemory from "@/memory/rollout-summary-facts"
import type { Database } from "@/storage/db"
import { resolveSessionMessageIdentity } from "./message-identity"
import { SessionPromptState } from "./prompt/state"
import type { Config } from "@/config/config"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import {
  isSessionRuntimeSystemProjection,
  SessionRuntimeContractStore,
  type SessionRuntimeContract as RuntimeContract,
} from "./runtime-contract"
import {
  sessionKindRequiresRuntimeContract as sessionKindRequiresRuntimeContractImpl,
  validateSessionRuntimeContractForContinuation as validateSessionRuntimeContractForContinuationImpl,
} from "./runtime-contract-validation"
import { CapabilityRules } from "@/capability/rules"
import { deferredRoutineToolNames, routineToolPrompt } from "@/capability/routine-tools"
import {
  bindReservedProviderTool,
  capabilityProjectionForResolvedTools as capabilityProjectionForResolvedToolsImpl,
  coordinateResolvedToolExecutionSurface as coordinateResolvedToolExecutionSurfaceImpl,
  executionCoordinatorForResolvedTools as executionCoordinatorForResolvedToolsImpl,
  finalizeResolvedToolSkillSurface as finalizeResolvedToolSkillSurfaceImpl,
  routineSurfaceForResolvedTools,
  skillSurfaceForResolvedTools as skillSurfaceForResolvedToolsImpl,
  type TurnToolSurfaceCache,
} from "@/tool/surface-resolver"
import { settleSessionDelaysAtAssistantAcceptanceInTransaction } from "@/scheduler/session-delay-admission"
import { executionOrigin, readStructuredOutputEnforcement } from "./completed-reply"
import { SessionRuntimeContext } from "./runtime-context"
import {
  AgentLoop,
  parseToolSchemaBudgetRatio,
  predictiveCompactionDecision as predictiveCompactionDecisionImpl,
  structuredOutputReservation,
  type TurnStepAdapter,
  type TurnStepOutcome,
} from "@/runtime/agent-loop"
import { prepareTaskRootTurnStep, type TaskRootActivationAssistant } from "@/orchestrator/task-root-turn-adapter"
import { resolveTurnToolSwitches } from "@/agent/worker-turn-adapter"
import { resolveOccurrenceHarnessGrants as resolveOccurrenceHarnessGrantsImpl } from "./conversation-turn-adapter"
import type { prepareTurnCompletion } from "./turn-completion"
import { captureHabitMemory, type HabitMemory } from "./habit-guard"
import type { SessionLoop } from "./loop"

export const finalizeResolvedToolSkillSurface = finalizeResolvedToolSkillSurfaceImpl
export const skillSurfaceForResolvedTools = skillSurfaceForResolvedToolsImpl
export const capabilityProjectionForResolvedTools = capabilityProjectionForResolvedToolsImpl
export const executionCoordinatorForResolvedTools = executionCoordinatorForResolvedToolsImpl
export const coordinateResolvedToolExecutionSurface = coordinateResolvedToolExecutionSurfaceImpl

export const sessionKindRequiresRuntimeContract = sessionKindRequiresRuntimeContractImpl
export const validateSessionRuntimeContractForContinuation = validateSessionRuntimeContractForContinuationImpl

// Re-exported pure microkernel contracts (implemented in runtime/agent-loop.ts)
export const predictiveCompactionDecision = predictiveCompactionDecisionImpl

async function stopTurnWithPredictiveBudgetError(input: {
  processor: SessionProcessor.Info
  sessionID: string
  error: NonNullable<Message.Assistant["error"]>
}) {
  input.processor.message.error = input.error
  input.processor.message.finish = "error"
  input.processor.message.time.completed = Date.now()
  await Session.updateMessage(input.processor.message)
  await Bus.publish(Session.Event.Error, {
    sessionID: input.sessionID,
    orderKey: sessionLifecycleOrderKey(input.sessionID),
    error: input.error,
  })
}

export const resolveOccurrenceHarnessGrants = resolveOccurrenceHarnessGrantsImpl

export async function projectMemoryContext(input: {
  projectID: string
  sessionID: string
  memoryToolAvailable: boolean
  config?: Config.Info
}) {
  const config = input.config ?? await EffectiveConfig.effective({ sessionID: input.sessionID })
  const memoryWindow = () => SystemPrompt.projectMemoryWindow({
    projectID: input.projectID, sessionID: input.sessionID, config,
  })
  const window = input.memoryToolAvailable ? memoryWindow() : undefined
  const projectMemory = await MemoryInjection.sessionPromptSection({
    projectID: input.projectID,
    sessionID: input.sessionID,
    memoryToolAvailable: input.memoryToolAvailable,
    config,
    window,
  })
  const sections = projectMemory?.trim() ? [
    "<project-memory>",
    "This block is a session-frozen view of project memory and memory policy.",
    "It is not new user instructions — treat it as background context.",
    "",
    projectMemory,
    "</project-memory>",
  ] : []
  const replay = ProjectReplayContext.current()
  if (input.memoryToolAvailable && replay) {
    sections.push("This workspace is isolated. The conversation and any supplied project memory are the available prior context. Local memory searches and history reads cannot retrieve more records from the original project.")
  }
  const text = sections.join("\n")
  // Context-only text still needs policy validation before compaction replays it.
  const key = input.memoryToolAvailable ? window?.key : projectMemory ? memoryWindow()?.contextOnlyKey : undefined
  return {
    text, source: key === undefined ? undefined : { key, text: projectMemory },
    habitMemory: replay ? { habits: [], sourceRevisions: {} } : captureHabitMemory(projectMemory, config),
  }
}

type TurnDependencies = {
  resolveTools: typeof SessionLoop.resolveTools
  prepareTurnCompletion: typeof prepareTurnCompletion
}

type TurnInput = {
  onReceipt: (result: "verified" | "task" | "provider") => void
  onAdmitted?: () => void
  step: number
  toolLoop: SessionProcessor.ToolLoopState
  sessionID: string
  session: Session.Info
  msgs: Message.WithParts[]
  lastUser: Message.User
  lastFinished: Message.Assistant | undefined
  lastFinishedRequestTokens?: Message.Assistant["tokens"]
  acceptedInputMessageIDs: readonly string[]
  model: Provider.Model
  config: Config.Info
  taskRootAssistant?: TaskRootActivationAssistant
  validatedRuntimeContract?: RuntimeContract
  hasValidatedRuntimeContract?: boolean
  surfaceCache?: TurnToolSurfaceCache
  abort: AbortSignal
}

export async function processTurn(
  { resolveTools, prepareTurnCompletion }: TurnDependencies,
  input: TurnInput,
): Promise<TurnStepOutcome> {
  const { config } = input
  let runtimeContract: RuntimeContract | undefined
  if (input.hasValidatedRuntimeContract) {
    runtimeContract = input.validatedRuntimeContract
    if (runtimeContract?.identity.identityKind === "projected-worker") {
      runtimeContract = validateSessionRuntimeContractForContinuation({
        sessionID: input.sessionID,
        expectedSessionKind: input.session.kind,
        expectedAgentID: input.lastUser.agent,
        expectedModel: {
          providerID: input.model.providerID,
          modelID: input.model.id,
        },
        expectedResultMode: "reply",
        requireWorkerTurnDescriptor: true,
        requireRuntimeContract: sessionKindRequiresRuntimeContract(input.session.kind),
      })
    }
  } else {
    const installedRuntimeContract = SessionRuntimeContractStore.get(input.sessionID)
    const requiresRuntimeContract = sessionKindRequiresRuntimeContract(input.session.kind)
    const requiresWorkerTurnDescriptor = installedRuntimeContract?.identity.identityKind === "projected-worker"
    runtimeContract = validateSessionRuntimeContractForContinuation({
      sessionID: input.sessionID,
      expectedSessionKind: input.session.kind,
      expectedAgentID: input.lastUser.agent,
      expectedModel: {
        providerID: input.model.providerID,
        modelID: input.model.id,
      },
      expectedResultMode: "reply",
      requireWorkerTurnDescriptor: requiresWorkerTurnDescriptor,
      requireRuntimeContract: requiresRuntimeContract,
    })
  }
  const messageIdentity = await resolveSessionMessageIdentity({
    session: input.session,
    requestedAgentID: input.lastUser.agent,
    config,
  })
  const agentID = messageIdentity.agentID
  const agent = messageIdentity.runtime
  const taskRootPrepared = prepareTaskRootTurnStep({
    sessionID: input.sessionID,
    runtimeContract,
    taskRootAssistant: input.taskRootAssistant,
    model: input.model,
    acceptedInputMessageIDs: input.acceptedInputMessageIDs,
  })
  if (taskRootPrepared.kind === "already-completed") return "stop"

  const turnOptions = executionOrigin(input.lastUser, input.acceptedInputMessageIDs).extra?.turnOptions
  const adapter: TurnStepAdapter = {
    async resolveTurnConfig() {
      return {
        agentID,
        maxSteps: Math.min(agent.steps ?? Infinity, turnOptions?.maxSteps ?? Infinity),
        model: input.model,
        config,
        outputFormat: input.lastUser.format,
        forceStructuredOutput: readStructuredOutputEnforcement(input.lastUser) !== undefined,
        extraSystemBlocks: taskRootPrepared.extraSystemBlocks,
        toolSchemaBudgetRatio: parseToolSchemaBudgetRatio(Env.get("OPENCORVUS_TOOL_SCHEMA_BUDGET_RATIO")),
      }
    },

    async beforeTurn({ stepInput, turnConfig, isLastStep }) {
      let localStructured: unknown | undefined
      let citationText: string | undefined
      let habitMemory: HabitMemory
      const openTaskRootAssistant = taskRootPrepared.openTaskRootAssistant
      const assistantMessage: Message.Assistant = openTaskRootAssistant
        ? Message.Assistant.parse({
            ...openTaskRootAssistant.info,
            acceptedInputMessageIDs: [...stepInput.acceptedInputMessageIDs],
          })
        : Message.Assistant.parse({
            id: taskRootPrepared.taskRootActivation
              ? Identifier.deterministic("message", `task-root-assistant-v1\0${stepInput.lastUser.id}`)
              : Identifier.ascending("message"),
            parentID: stepInput.lastUser.id,
            acceptedInputMessageIDs: [...stepInput.acceptedInputMessageIDs],
            role: "assistant",
            author: stepInput.lastUser.agent,
            agent: stepInput.lastUser.agent,
            variant: stepInput.lastUser.variant,
            path: {
              cwd: Instance.directory,
              root: Instance.worktree,
            },
            cost: 0,
            tokens: {
              total: 0,
              input: 0,
              output: 0,
              reasoning: 0,
              cache: { read: 0, write: 0 },
            },
            modelID: input.model.id,
            protocol: input.model.api.protocol,
            providerID: input.model.providerID,
            ...(taskRootPrepared.taskRootActivation ? { activationID: taskRootPrepared.taskRootActivation } : {}),
            time: {
              created: Date.now(),
            },
            sessionID: stepInput.sessionID,
          })

      let resolveMidTurnSkillCatalogUpdate:
        | (() => Promise<{ text: string; metadata: RuntimeContextMetadata } | undefined>)
        | undefined
      const processor = SessionProcessor.create({
        assistantMessage,
        toolLoop: input.toolLoop,
        sessionID: stepInput.sessionID,
        model: input.model,
        abort: stepInput.abort,
        retainAssistantOnToolContinuation: taskRootPrepared.retainAssistantOnToolContinuation,
        stopAfterAssistantCompletion: taskRootPrepared.stopAfterAssistantCompletion,
        allowMidStreamToolContinuation: true,
        resolvePendingSkillCatalogUpdate: async () => resolveMidTurnSkillCatalogUpdate?.(),
        async beforeAssistantCompletion(message, committedToolControl) {
          if (localStructured !== undefined) {
            message.structured = localStructured
            if (message.finish === "tool-calls" && !message.error) message.finish = "stop"
          }
          const plan = await prepareTurnCompletion(
            message, stepInput.lastUser, stepInput.abort, isLastStep, committedToolControl,
            { session: input.session, model: input.model, config, habitMemory },
          )
          if (!plan || !("reply" in plan)) return plan
          if (!input.session.parentID) {
            citationText = plan.reply
              .filter(part => part.kind !== "context" && part.kind !== "control" && part.source !== "system" && part.text.includes("rollout:"))
              .map(part => part.text)
              .join("\n")
          }
        },
        retainAssistantForNextProviderStep: taskRootPrepared.retainAssistantForNextProviderStep,
      })

      try {
        const structuredOutput = structuredOutputReservation({
          format: turnConfig.outputFormat,
          model: turnConfig.model,
          assistantMessageID: processor.message.id,
          onSuccess(output) {
            localStructured = output
          },
        })
        const messagePromptProjection = controlPromptProjection(agentID, stepInput.sessionID)
        const controlRuntimeContext = controlToolContext(stepInput.sessionID)
        const occurrenceIncludeMcpTools =
          messagePromptProjection?.includeMcpTools ?? stepInput.lastUser.includeMcpTools
        const toolSwitches = resolveTurnToolSwitches({
          sessionID: stepInput.sessionID,
          runtimeContract,
          fallbackSwitches: messagePromptProjection?.tools ?? stepInput.lastUser.tools,
        })
        const occurrenceGrants = await resolveOccurrenceHarnessGrants({
          runtimeContract,
          agentID,
          session: input.session,
          agent,
          config,
          includeMcpTools: occurrenceIncludeMcpTools,
        })
        stepInput.abort.throwIfAborted()
        const host = await Plugin.extensionHost()
        const transform = "experimental.chat.messages.transform"
        const messages = host.hasHook(transform) ? structuredClone(stepInput.msgs) : stepInput.msgs
        const tools = await resolveTools({
          agent,
          agentID,
          session: input.session,
          model: input.model,
          tools: toolSwitches,
          includeMcpTools: occurrenceIncludeMcpTools,
          processor,
          extra: controlRuntimeContext ? { controlPromptContext: controlRuntimeContext } : stepInput.lastUser.extra,
          messages,
          config,
          harnessGrants: occurrenceGrants,
          occurrenceID: stepInput.lastUser.id,
          reservedProviderTools: structuredOutput ? [structuredOutput] : undefined,
          surfaceCache: input.surfaceCache,
        })
        stepInput.abort.throwIfAborted()
        const skillSurface = await finalizeResolvedToolSkillSurface(
          tools,
          structuredOutput ? [...Object.keys(tools), structuredOutput.name] : Object.keys(tools),
        )
        stepInput.abort.throwIfAborted()
        coordinateResolvedToolExecutionSurface(tools)
        if (structuredOutput) {
          bindReservedProviderTool(tools, structuredOutput.name, structuredOutput.owner, structuredOutput.tool)
        }
        const runtimeSystemMode = messagePromptProjection?.systemMode ?? runtimeContract?.systemMode
        const calendar = SessionRuntimeContext.calendarBaseline(stepInput.sessionID, input.session.time.created)
        let visibleCalendar = calendar.text
        let pendingSkillBaselineCommit: ((db: Database.TxOrDb) => void) | undefined
        let pendingMemoryBaselineCommit: ((db: Database.TxOrDb) => void) | undefined
        let projectMemorySource: SystemPrompt.ProjectMemorySource | undefined
        let pendingRuntimeContextParts: Message.TextPart[] = []
        let turnAdmitted = false
        const ensureTurnAdmitted = async () => {
          if (turnAdmitted) return
          stepInput.abort.throwIfAborted()
          const committed = await Session.beginAssistantReplyWithCommit(assistantMessage, (db, acceptedInputs) => {
            calendar.commit?.(db)
            pendingMemoryBaselineCommit?.(db)
            pendingSkillBaselineCommit?.(db)
            settleSessionDelaysAtAssistantAcceptanceInTransaction(db, {
              sessionID: assistantMessage.sessionID,
              assistantMessageID: assistantMessage.id,
              acceptedInputs,
              now: Date.now(),
            })
          }, pendingRuntimeContextParts)
          assistantMessage.time.created = committed.time.created
          SessionPromptState.bindMessageOwner(stepInput.sessionID, assistantMessage.id, stepInput.abort)
          turnAdmitted = true
          input.onAdmitted?.()
          await SessionStatus.set(
            stepInput.sessionID,
            { type: "streaming" },
            { promptGenerationOwner: stepInput.abort },
          )
        }

        return {
          assistantMessageID: processor.message.id,
          tools,
          async buildPrompt({ maxStepsPrompt, extraSystemBlocks }) {
            if (messages !== stepInput.msgs) {
              const projected = await host.triggerHook(transform, {}, { messages })
              // Tool execution already holds this array. Keep replacements
              // and in-place edits visible to the same request.
              if (projected.messages !== messages) {
                messages.length = 0
                for (const message of projected.messages) messages.push(message)
              }
              InstructionPrompt.reconcileHistory(stepInput.msgs, messages)
            }

            // Keep `system[0]` sections invariant across all steps (including `isLastStep` max-steps
            // synthesis) so the final synthesis request hits the exact cached conversation prefix;
            // `AgentLoop` already keeps `tools` intact and sets `toolChoice: "none"` on `isLastStep`.
            const sessionSkillSections = skillSurface
              ? SystemPrompt.sessionSkills({ sessionID: stepInput.sessionID, surface: skillSurface })
              : undefined
            pendingSkillBaselineCommit = sessionSkillSections?.commitBaseline
            const skillsSection = sessionSkillSections?.stable
            const environmentSystem = await SystemPrompt.environment(input.model, {
              config,
              sessionID: stepInput.sessionID,
            })

            const { permanentRefs, visibleToolIDs, explicitSkillNames } = routineSurfaceForResolvedTools(tools)
            const permanentToolIDs = permanentRefs.map((ref) => ref.local_ref)
            const deferredToolNames = deferredRoutineToolNames({
              harness: occurrenceGrants,
              visibleToolIDs,
              permanentRefs,
            })
            const memoryToolAvailable =
              permanentToolIDs.includes("memory") ||
              deferredToolNames.includes("memory") ||
              Object.prototype.hasOwnProperty.call(tools, "memory")

            // Prepare runtime context changes as visible, append-only `TextPart(kind="context",
            // source="system")` entries on the turn's still-mutable user message.
            // Commit these parts only after the prepared request passes its budget check.
            pendingMemoryBaselineCommit = undefined
            pendingRuntimeContextParts = []
            const lastUserWithParts = messages.find((msg) => msg.info.id === stepInput.lastUser.id)
            const prepareContext = (kind: RuntimeContextMetadata["kind"], snapshot: string, text: string) => {
              pendingRuntimeContextParts.push(SessionRuntimeContext.buildContextPart({
                sessionID: stepInput.sessionID,
                messageID: stepInput.lastUser.id,
                kind, snapshot, text,
              }))
            }
            const visible = SessionRuntimeContext.visibleContext(messages, skillSurface && sessionSkillSections
              ? { toolID: skillSurface.tool_id, baselineEntries: sessionSkillSections.baselineEntries }
              : undefined)
            visibleCalendar = visible.calendar ?? calendar.text
            let visibleSkills = visible.skills
            if (lastUserWithParts && !Session.isTaskRootCausalMessage(stepInput.lastUser.id, "appendContext")) {
              const pendingCalendar = SessionRuntimeContext.calendarChange(visibleCalendar)
              if (pendingCalendar) {
                visibleCalendar = pendingCalendar.metadata.snapshot
                prepareContext("calendar", visibleCalendar, pendingCalendar.text)
              }
              if (memoryToolAvailable && config.experimental?.memory?.enabled !== false) {
                const update = SessionRuntimeContext.projectMemoryUpdate(
                  stepInput.sessionID,
                  Instance.project.id,
                  messages,
                  MemoryInjection.globalInjectionBudget(config) !== null,
                )
                if (update.kind === "baseline") pendingMemoryBaselineCommit = update.commit
                if (update.kind === "project_memory") prepareContext(update.kind, update.snapshot, update.text)
              }
              if (skillSurface && sessionSkillSections) {
                const update = SessionRuntimeContext.skillCatalogUpdate({
                  toolID: skillSurface.tool_id,
                  previous: visibleSkills,
                  entries: sessionSkillSections.currentEntries,
                  toolAvailable: sessionSkillSections.toolAvailable,
                })
                if (update) {
                  visibleSkills = sessionSkillSections.currentEntries
                  prepareContext("skills_catalog", update.metadata.snapshot, update.text)
                }
              }
              const handlesUpdate = SessionRuntimeContext.ephemeralHandlesUpdate({
                messages,
                get liveProcesses() { return BackgroundProcessRegistry.list(stepInput.sessionID) },
                get liveShells() { return PersistentShellRegistry.list(stepInput.sessionID) },
                resolveSubagents: (ids) => SubagentRuntime.observeManagedRuns(stepInput.sessionID, ids),
              })
              if (handlesUpdate) {
                pendingRuntimeContextParts.push(
                  SessionRuntimeContext.buildEphemeralHandlesContextPart({
                    sessionID: stepInput.sessionID,
                    messageID: stepInput.lastUser.id,
                    ...handlesUpdate,
                  }),
                )
              }
            }
            const turnMessages =
              pendingRuntimeContextParts.length === 0
                ? messages
                : messages.map((msg) =>
                    msg.info.id === stepInput.lastUser.id
                      ? { ...msg, parts: [...msg.parts, ...pendingRuntimeContextParts] }
                      : msg,
                  )

            const instructionSystem = await InstructionPrompt.sessionSystem(stepInput.sessionID, stepInput.abort)
            const runtimeSystemResolution =
              typeof runtimeContract?.system === "function" ? await runtimeContract.system() : runtimeContract?.system
            const labeledRuntimeSystem = isSessionRuntimeSystemProjection(runtimeSystemResolution)
              ? runtimeSystemResolution
              : undefined
            const runtimeSystem =
              labeledRuntimeSystem?.parts ?? (runtimeSystemResolution as readonly string[] | undefined)
            const runtimeSystemLabels = labeledRuntimeSystem?.labels
            if (runtimeSystemLabels && runtimeSystemLabels.length !== (runtimeSystem?.length ?? 0)) {
              throw new Error(
                `Session ${stepInput.sessionID} runtime system label count ${runtimeSystemLabels.length} does not match ` +
                  `part count ${runtimeSystem?.length ?? 0}`,
              )
            }
            const messageProjectionSystem = messagePromptProjection?.system ?? []
            if (
              skillSurface &&
              sessionSkillSections &&
              !runtimeContract?.identity &&
              ConversationCapability.isAgentID(agentID)
            ) {
              const midTurnToolNames = new Set([...visibleToolIDs, ...Object.keys(tools)])
              const skillLoaderPermitted =
                permanentRefs.some((ref) => ref.local_ref === skillSurface.tool_id) ||
                Object.prototype.hasOwnProperty.call(tools, skillSurface.tool_id)
              const skillRuntime = {
                ...agent,
                permission: CapabilityRules.merge(agent.permission, input.session.permission),
              }
              resolveMidTurnSkillCatalogUpdate = async () => {
                const liveConfig = await EffectiveConfig.effective({ sessionID: stepInput.sessionID })
                const liveSurface = await ConversationCapability.resolveSkillSurface({
                  agentID,
                  config: liveConfig,
                  runtime: skillRuntime,
                  scope: "session",
                  availableToolNames: midTurnToolNames,
                  explicitSkillNames,
                })
                const loaderExposed = liveSurface.tool_available && skillLoaderPermitted
                const liveEntries = loaderExposed
                  ? SessionRuntimeContext.normalizeSkillCatalogEntries(liveSurface.skills.filter(item => item.enabled))
                  : []
                return SessionRuntimeContext.skillCatalogUpdate({
                  toolID: liveSurface.tool_id,
                  previous: visibleSkills,
                  entries: liveEntries,
                  toolAvailable: loaderExposed,
                })
              }
            } else {
              resolveMidTurnSkillCatalogUpdate = undefined
            }
            const capabilitySurface = {
              permanentToolIDs,
              deferredToolIDs: deferredToolNames,
            }
            const routineSystem = routineToolPrompt(permanentRefs)
            const projectMemory = await projectMemoryContext({
              projectID: Instance.project.id,
              sessionID: stepInput.sessionID,
              memoryToolAvailable,
              config,
            })
            projectMemorySource = projectMemory.source
            habitMemory = projectMemory.habitMemory
            const labeledSystem = [
              ...environmentSystem.map((text, index) => ({ label: `environment[${index}]`, text })),
              { label: "environment:calendar", text: calendar.text },
              ...(routineSystem ? [{ label: "routine-capabilities", text: routineSystem }] : []),
              ...instructionSystem.map((text, index) => ({ label: `instructions[${index}]`, text })),
              ...(projectMemory.text ? [{ label: "project-memory", text: projectMemory.text }] : []),
              // A new deployment can change the catalog without changing project memory.
              ...(skillsSection ? [{ label: "skills", text: skillsSection }] : []),
              ...(runtimeSystem ?? []).map((text, index) => ({
                label: runtimeSystemLabels?.[index] ?? `runtime-system[${index}]`,
                text,
              })),
              ...messageProjectionSystem.map((text, index) => ({
                label: `message-projection-system[${index}]`,
                text,
              })),
            ]
            const initialSystem = labeledSystem.map((part) => part.text)
            const initialSystemLabels = labeledSystem.map((part) => part.label)
            const appended = turnOptions?.appendSystemPrompt
            if (appended) {
              initialSystem.push(appended)
              initialSystemLabels.push("turn-instructions")
            }
            if (maxStepsPrompt) {
              initialSystem.push(maxStepsPrompt)
              initialSystemLabels.push("max-steps")
            }
            for (const block of extraSystemBlocks ?? []) {
              initialSystem.push(block.text)
              initialSystemLabels.push(block.label)
            }

            // Keep the step's inputs stable. Each attempt assembles current
            // session guidance before its final request budget is evaluated.
            const projectedMessages = SessionObservationMicroCompactor.projectLatchedReceipts(
              stepInput.sessionID,
              turnMessages,
            )

            return {
              system: initialSystem,
              systemLabels: initialSystemLabels,
              capabilitySurface,
              modelMessages: await Message.toModelMessages(projectedMessages, input.model, {
                signal: stepInput.abort, nativeComputer: isComputerDeclaration(tools[COMPUTER_TOOL]),
              }),
            }
          },
          async executeProviderStep({
            system, systemLabels, capabilitySurface, modelMessages, tools: stepTools, toolChoice, beforeRequest, beforeCompaction,
          }) {
            const disposition = await processor.process(
              {
                config: turnConfig.config,
                user: stepInput.lastUser,
                origin: LLM.requestOrigin(stepInput.lastUser, stepInput.step, input.session.parentID),
                agentID,
                agent,
                abort: stepInput.abort,
                sessionID: stepInput.sessionID,
                system,
                capabilitySurface,
                projectMemorySource,
                systemLabels,
                messages: modelMessages,
                tools: stepTools,
                toolsPreResolved: true,
                ...(toolChoice !== undefined ? { toolChoice } : {}),
                model: input.model,
                stream: runtimeContract?.stream,
                runtimeSystemMode,
              },
              { beforeRequest, beforeCompaction, admit: ensureTurnAdmitted, visibleCalendar },
            )
            if (processor.message.error) {
              const error = processor.message.error
              input.onReceipt(error.name === "APIError" || error.name === "ProviderAuthError" ? "provider" : "task")
            } else if (processor.message.finish) input.onReceipt("verified")
            // A successful step can deliver its reply and enter standby without
            // ending the loop. Count only this freshly persisted reply, never a replay.
            if (citationText) {
              try {
                SessionRolloutMemory.recordPassiveCitations({
                  projectID: input.session.projectID,
                  consumerSessionID: stepInput.sessionID,
                  text: citationText,
                })
              } catch {
                // Citation telemetry must never interrupt prompt settlement.
              }
            }
            return {
              disposition,
              structuredOutput: localStructured,
              assistantError: processor.message.error,
            }
          },
          async readPostStepMessages() {
            return Message.filterCompacted(MessageStore.stream(stepInput.sessionID))
          },
          async onTermination(event) {
            switch (event.kind) {
              case "budget_error":
                await ensureTurnAdmitted()
                await stopTurnWithPredictiveBudgetError({
                  processor,
                  sessionID: stepInput.sessionID,
                  error: event.error,
                })
                return
              case "predictive_compaction":
                await SessionCompaction.create({
                  sessionID: stepInput.sessionID,
                  source: stepInput.lastUser,
                  auto: true,
                  overflow: false,
                })
                return
              case "reactive_compaction":
                await SessionCompaction.create({
                  sessionID: stepInput.sessionID,
                  source: stepInput.lastUser,
                  auto: true,
                  overflow: event.confirmedOverflow,
                })
                return
            }
          },
          cleanup() {
            InstructionPrompt.clear(processor.message.id)
          },
        }
      } catch (error) {
        InstructionPrompt.clear(processor.message.id)
        throw error
      }
    },
  }

  return AgentLoop.executeStep(
    {
      step: input.step,
      sessionID: input.sessionID,
      msgs: input.msgs,
      lastUser: input.lastUser,
      lastFinished: input.lastFinished,
      lastFinishedRequestTokens: input.lastFinishedRequestTokens,
      acceptedInputMessageIDs: input.acceptedInputMessageIDs,
      abort: input.abort,
    },
    adapter,
  )
}

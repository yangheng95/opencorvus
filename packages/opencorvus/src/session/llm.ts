import { isChatGptTokenSharingCredential } from "@/plugin/openai/codex"
import { mergeProviderHeaders } from "@/provider/provider-fetch"
import { isOriginalUserMessage } from "@opencorvus-ai/util/conversation-history"
import { Provider } from "@/provider/provider"
import { ProviderLLM } from "@/provider/llm"
import { COMPUTER_TOOL, isComputerDeclaration } from "@/provider/computer-tool"
import { protocolCapabilities } from "@/provider/protocol-resolver"
import { Log } from "@/util/log"
import type { ModelMessage, PrepareStepFunction, StopCondition, Tool, ToolSet } from "ai"
import { streamText, type TextHooks } from "@/llm/api"
import { mergeDeep, pipe } from "remeda"
import { ProviderTransform } from "@/provider/transform"
import { EffectiveConfig } from "@/config/effective"
import type { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { Message } from "./message"
import { Session } from "./index"
import { Identifier } from "@/id/id"
import { Plugin, type ChatParamsOutput } from "@/plugin"
import { assembleRequestSystemPrompt, captureSessionUsageHook, composeSystemPrompt, type ComposeSystemPromptInput } from "./prompt-assembler"
import { SystemPrompt } from "./system"
import { Flag } from "@/flag/flag"
import { visibleExecutionToolIDs } from "@/tool/execution-surface"
import { Auth } from "@/auth"
import { AgentTrace } from "@/trace"
import { fingerprintPromptComposition, toolPayloadTexts } from "@/session/prompt-composition"
import { sessionParentID, taskIDForSession } from "@/engine/task-session-lineage"
import { RequestBudget } from "./request-budget"
import { ContextBudget } from "./context-budget"
import { StreamRequestIdentity } from "./stream-request"
import type { ProviderRequestContext } from "@/util/provider-response-observation"

export namespace LLM {
  const log = Log.create({ service: "llm" })

  export type PreparedRequest = {
    messages: ModelMessage[]
    system: string[]
    tools: Record<string, Tool>
    contextBudget: ContextBudget.Request
    maxOutputTokens: number | undefined
    /** Record a pre-validated total token estimate computed over this exact prepared request so step-0 `prepareStep` avoids a redundant full scan. */
    recordValidatedBudget?: (estimate: {
      totalTokensEst: number
      systemTokensEst: number
      toolSchemaTokensEst: number
      messagePayloadTokensEst: number
      mediaTokensEst: number
    }) => void
  }

  export function requestOrigin(user?: Message.User, step?: number, parentID?: string | null): "user" | "agent" {
    return user && !parentID && step === 1 && isOriginalUserMessage(user) ? "user" : "agent"
  }

  export type StreamInput = {
    /** Real transcript user message when this stream belongs to a conversation turn. */
    user?: Message.User
    origin?: "user" | "agent"
    /** Real non-message occurrence identity for an internal, tool-free participant request. */
    requestID?: string
    /** Real owning processor occurrence; absent for callers without this boundary. */
    activity?: ProviderRequestContext["activity"]
    /** Reuse an already-resolved effective snapshot for one coherent internal attempt. */
    config?: Config.Info
    model: Provider.Model
    agentID: string
    agent: SessionAgentRuntime
    system: string[]
    /** Logical labels aligned with `system`; observability only. */
    systemLabels?: string[]
    abort: AbortSignal
    messages: ModelMessage[]
    small?: boolean
    tools: Record<string, Tool>
    stopWhen?: StopCondition<ToolSet> | Array<StopCondition<ToolSet>>
    /**
     * Optional provider-level tool selection passed through to streamText.
     * Session completion never pins or requires a terminal tool; a selected
     * tool is only an explicit caller preference for that provider turn.
     */
    toolChoice?: "auto" | "required" | "none" | { type: "tool"; toolName: string }
    stream?: TextHooks
    /** Persist the Session step boundary before the SDK starts its Provider request. */
    onPreparedPrefix?:(system:string[],tools:Record<string,Tool>,capacity:number)=>void
    rsiAccounting?:import("@/rsi/budget-ledger").RsiAccountingContext
    accountingStep?: () => { stepKey: string; attempt: number }
    prepareStep?: PrepareStepFunction<ToolSet>
    runtimeSystemMode?: "complete"
    /** The caller supplied final system blocks, including the plugin transform. */
    systemPrecomposed?: boolean
    projectMemorySource?: SystemPrompt.ProjectMemorySource
    /** Caller already resolved and policy-filtered tools (e.g. `ToolSurfaceResolver`) so `LLM.prepare` skips redundant re-filtering. */
    toolsPreResolved?: boolean
    /** The step's routine and deferred tools stay fixed across physical attempts. */
    capabilitySurface?: ComposeSystemPromptInput["capabilitySurface"]
    /** Resolve provider/language via global scope without requiring an ambient ProjectInstanceContext. */
    globalScope?: boolean
    /** Override provider usage purpose (defaults to "session"). */
    usagePurpose?: import("@/usage/usage.sql").UsagePurpose
    /** Immutable owning project identifier captured at stream admission so usage retains project scope even without session attribution or after physical session deletion. */
    projectID?: string
    /** Omit session/agent usage attribution for cross-project global helper calls. */
    omitSessionAttribution?: boolean
  } & (
    | { sessionID: string }
    | { sessionID?: string; requestID: string; usagePurpose: "rsi" | "project_memory" }
  )

  export type StreamResult = ReturnType<typeof streamText<ToolSet>>

  export type PreparedStream = PreparedRequest & {
    start(): Promise<StreamResult>
  }

  export async function applyRequestHooks(
    input: {
      sessionID: string
      requestID: string
      affinity?: string
      agentID: string
      model: Provider.Model
      provider: Provider.Info
      message?: Message.User
    },
    baseParams: ChatParamsOutput,
    triggers: {
      message: typeof Plugin.trigger
      physical: typeof Plugin.triggerPhysicalProvider
    } = { message: Plugin.trigger, physical: Plugin.triggerPhysicalProvider },
  ) {
    const physicalInput = {
      sessionID: input.sessionID,
      requestID: input.requestID,
      affinity: input.affinity,
      agent: input.agentID,
      model: input.model,
      provider: input.provider,
      message: input.message,
    }
    let messageParams = baseParams
    let messageHeaders = { headers: {} as Record<string, string> }
    if (input.message) {
      const messageInput = {
        sessionID: input.sessionID,
        agent: input.agentID,
        model: input.model,
        provider: input.provider,
        message: input.message,
      }
      messageParams = await triggers.message("chat.params", messageInput, messageParams)
      messageHeaders = await triggers.message("chat.headers", messageInput, messageHeaders)
    }
    const params = await triggers.physical("provider.chat.params", physicalInput, messageParams)
    const headers = (await triggers.physical("provider.chat.headers", physicalInput, messageHeaders)).headers
    return { params, headers }
  }

  export function telemetryConfig(input: {
    enabled: boolean | undefined
    username: string | undefined
    sessionID: string
  }) {
    return {
      isEnabled: input.enabled,
      recordInputs: false,
      recordOutputs: false,
      metadata: {
        userId: input.username ?? "unknown",
        sessionId: input.sessionID,
      },
    }
  }

  export const composeSystem = composeSystemPrompt

  export function streamRequestIdentity(input: Pick<StreamInput, "user" | "requestID" | "agentID" | "model">) {
    const requestID = input.user?.id ?? input.requestID
    if (!requestID) throw new Error("LLM.stream requires a real user Message or request occurrence identity")
    return StreamRequestIdentity.parse({
      requestID,
      agentID: input.agentID,
      providerID: input.model.providerID,
      modelID: input.model.id,
      apiModelID: input.model.api.id,
    })
  }

  export async function stream(input: StreamInput): Promise<StreamResult> {
    return (await prepare(input)).start()
  }

  /** Finish the system blocks once, before pricing this request or its compaction chunks. */
  export async function prepareSystem(input: ComposeSystemPromptInput) {
    const assembled = await assembleRequestSystemPrompt(input)
    const header = assembled[0]
    const { system } = await Plugin.trigger(
      "experimental.chat.system.transform",
      { sessionID: input.sessionID, model: input.model },
      { system: assembled },
    )
    const headerChanged = system[0] !== header
    return {
      system: !headerChanged && system.length > 2 ? [system[0]!, system.slice(1).join("\n")] : system,
      headerChanged,
    }
  }

  /** Prepare once; budget inspection and transmission consume this exact request. */
  export async function prepare(input: StreamInput): Promise<PreparedStream> {
    const config = input.config ?? (await EffectiveConfig.effective({ sessionID: input.sessionID }))
    const streamRequest = streamRequestIdentity(input)
    const requestID = streamRequest.requestID
    const owner = input.omitSessionAttribution ? undefined : input.sessionID
    const correlationID = input.sessionID ?? requestID
    const agent = input.agent
    const l = log
      .clone()
      .tag("providerID", input.model.providerID)
      .tag("modelID", input.model.id)
      .tag(input.sessionID ? "sessionID" : "requestID", correlationID)
      .tag("small", (input.small ?? false).toString())
      .tag("agent", input.agentID)
    const current =
      input.globalScope || !input.sessionID || !Identifier.isCanonical("session", input.sessionID)
        ? undefined
        : await Session.get(input.sessionID).catch(() => undefined)
    const projectID = input.projectID ?? current?.projectID
    const parent =
      current?.parentID && Identifier.isCanonical("session", current.parentID)
        ? await Session.get(current.parentID).catch(() => undefined)
        : undefined
    const cacheSessionID = current ? Session.cacheAffinityKey(current, parent) : correlationID
    const requestContext: ProviderRequestContext = {
      affinity: cacheSessionID,
      interaction: input.agentID === "compaction" ? "conversation-compaction" :
        input.small || !input.user || HelperAgentRegistry.isID(input.agentID) ? "conversation-background" :
        current?.parentID ? "conversation-subagent" : "conversation-agent",
      sessionID: correlationID,
      origin: input.origin ?? requestOrigin(),
      streamRequest,
      ...(input.activity ? { activity: input.activity } : {}),
    }
    const [language, provider, auth] = await Promise.all([
      input.globalScope
        ? Provider.getLanguageGlobal(input.model, config, requestContext)
        : Provider.getLanguage(input.model, { config, requestContext }),
      input.globalScope
        ? Provider.getProviderGlobal(input.model.providerID, config)
        : Provider.getProvider(input.model.providerID, { config }),
      Auth.get(input.model.providerID),
    ])

    const tools = !input.model.capabilities.toolcall
      ? {}
      : input.toolsPreResolved
        ? input.tools
        : resolveTools(input)
    const nativeComputer = isComputerDeclaration(tools[COMPUTER_TOOL])
    if (nativeComputer && !protocolCapabilities(input.model).tools.nativeComputer) {
      throw new Error("Native computer declaration does not match the resolved protocol")
    }
    const toolKeys = Object.keys(tools)
    const { system, headerChanged } = input.systemPrecomposed
      ? { system: input.system, headerChanged: false }
      : await prepareSystem({
          ...input,
          sessionID: correlationID,
          capabilitySurface: input.capabilitySurface ?? { permanentToolIDs: toolKeys },
        })

    const variant =
      !input.small && input.model.variants && input.user?.variant ? input.model.variants[input.user.variant] : {}
    const base = input.small
      ? mergeDeep(ProviderTransform.smallOptions(input.model), input.model.options)
      : ProviderTransform.modelOptions({
          model: input.model,
          sessionID: cacheSessionID,
          providerOptions: provider.options,
        })
    const systemText = system.length === 1 ? system[0]! : system.join("\n")
    const { instructions, options } = ProviderTransform.instructionOptions(input.model, {
      text: systemText,
      parts: system,
      oauth: auth?.type === "oauth" && !isChatGptTokenSharingCredential(auth),
      options: pipe(base, mergeDeep(agent.options), mergeDeep(variant)),
    })

    const maxOutputTokens = ProviderTransform.maxOutputTokens(input.model, config)
    const baseParams = {
      temperature: input.model.capabilities.temperature
        ? (agent.temperature ?? ProviderTransform.temperature(input.model))
        : undefined,
      topP: agent.topP ?? ProviderTransform.topP(input.model),
      topK: ProviderTransform.topK(input.model),
      maxOutputTokens,
      options,
    }
    const { params, headers } = input.globalScope
      ? { params: baseParams, headers: {} as Record<string, string> }
      : await applyRequestHooks(
          {
            sessionID: correlationID,
            requestID,
            affinity: cacheSessionID,
            agentID: input.agentID,
            model: input.model,
            provider,
            message: input.user,
          },
          baseParams,
        )

    const toolChoice = toolKeys.length === 0 ? undefined : input.toolChoice
    const requestOptions = ProviderTransform.optionsForToolRequest(
      input.model,
      nativeComputer ? { ...params.options, store: false } : params.options,
      {
        toolChoice,
      },
    )
    const requested = params.maxOutputTokens
    const effectiveOutputTokens = requested !== undefined && Number.isFinite(requested) && requested >= 1
      ? Math.min(Math.floor(requested), maxOutputTokens ?? Infinity) : maxOutputTokens
    const sdkOutput = ProviderTransform.sdkOutputBudget(input.model, effectiveOutputTokens, requestOptions)
    const providerOptions = ProviderTransform.providerOptions(input.model, sdkOutput.options)
    const requestHeaders = mergeProviderHeaders({
      ...(input.model.providerID.startsWith("opencorvus")
        ? {
            "x-opencorvus-project": input.globalScope ? "global" : Instance.project.id,
            ...(owner ? { "x-opencorvus-session": owner } : {}),
            "x-opencorvus-request": requestID,
            "x-opencorvus-client": Flag.OPENCORVUS_CLIENT,
          }
        : ProviderLLM.baseHeaders(input.model, cacheSessionID)),
    }, headers)
    const contextBudget = ContextBudget.forRequest({
      config,
      model: input.model,
      effectiveOutputTokens,
    })
    const requestMessages = input.messages
    let prevalidatedBudget:
      | {
          totalTokensEst: number
          systemTokensEst: number
          toolSchemaTokensEst: number
          messagePayloadTokensEst: number
          mediaTokensEst: number
        }
      | undefined
    const assertWithinCapacity = (estimate: {
      totalTokensEst: number
      systemTokensEst: number
      toolSchemaTokensEst: number
      messagePayloadTokensEst: number
      mediaTokensEst: number
    }) => {
      if (estimate.totalTokensEst > contextBudget.usableBudget) {
        if (!contextBudget.hasExplicitCap) {
          l.warn("final-request-estimate-exceeds-model-capacity", {
            totalTokensEst: estimate.totalTokensEst,
            capacityTokens: contextBudget.usableBudget,
            systemTokensEst: estimate.systemTokensEst,
            toolSchemaTokensEst: estimate.toolSchemaTokensEst,
            messagePayloadTokensEst: estimate.messagePayloadTokensEst,
            mediaTokensEst: estimate.mediaTokensEst,
          })
          return
        }
        throw new Message.ContextOverflowError({
          message: `Final request exceeds configured prompt capacity: estimated ${estimate.totalTokensEst} tokens, capacity ${contextBudget.usableBudget}; system=${estimate.systemTokensEst}, tools=${estimate.toolSchemaTokensEst}, messages=${estimate.messagePayloadTokensEst}, media=${estimate.mediaTokensEst}.`,
        })
      }
    }
    const checkCapacity = (messages: ModelMessage[], activeTools = tools, stepSystem = system) => {
      const estimate = RequestBudget.estimate({ system: stepSystem, messages, tools: activeTools })
      assertWithinCapacity(estimate)
    }

    return {
      messages: requestMessages,
      system,
      tools,
      contextBudget,
      maxOutputTokens: effectiveOutputTokens,
      recordValidatedBudget(estimate) {
        prevalidatedBudget = estimate
      },
      async start() {
        l.info("stream", {
          modelID: input.model.id,
          providerID: input.model.providerID,
        })
        if (input.sessionID && AgentTrace.isEnabled()) {
          const parentSessionID = sessionParentID(input.sessionID)
          const taskID = taskIDForSession(input.sessionID)
          if (taskID) {
            // Composed here rather than in the caller: this is the one place that
            // holds the exact system array, message array and Tool table that go
            // out, so a fingerprint taken anywhere else could describe a request
            // that was never sent. Divergence against the previous call is derived
            // offline from consecutive trace events, which keeps this hot path
            // stateless — a per-Session cache of the last fingerprint would be one
            // more thing to bound and to clean up on Session disposal.
            const useLogicalParts = input.runtimeSystemMode === "complete" && !headerChanged
            const promptComposition = fingerprintPromptComposition({
              // `composeSystem` intentionally joins the request into the one physical
              // system string the Provider receives. Keep the pre-join logical parts
              // here as the diagnostic view, and fingerprint the final joined string
              // separately so plugins/provider modes cannot create an invisible
              // physical divergence.
              system: useLogicalParts ? input.system : system,
              systemLabels: useLogicalParts ? input.systemLabels : undefined,
              physicalSystemText: systemText,
              messages: requestMessages,
              toolPayloads: toolPayloadTexts(tools),
            })
            AgentTrace.recordLLMRequest({
              promptComposition,
              sessionID: input.sessionID,
              parentSessionID,
              taskID,
              agentName: input.agentID,
              agentMode: "runtime",
              model: { providerID: input.model.providerID, modelID: input.model.id },
              small: input.small,
              toolChoice,
              requestMessageID: requestID,
              tools: toolKeys,
            })
          }
        }

        const { RsiBudgetLedger } = await import("@/rsi/budget-ledger")
        const accounting = input.rsiAccounting ?? (owner ? RsiBudgetLedger.forSession(owner) : undefined)
        const reservations = new Map<number, string>()
        const result = streamText({
          reservationForStep: accounting ? (step) => reservations.get(step) : undefined,
          prepareStep: async (step) => {
            let prepared = await input.prepareStep?.(step)
            // One streamed response can span multiple provider calls and worker
            // handoffs. Rebuild only the volatile allowance for this exact step.
            if (input.sessionID && accounting?.runID && accounting.stepRoot && !HelperAgentRegistry.isID(input.agentID)) {
              const blocks = SystemPrompt.replayStepInstructions(input.sessionID, prepared?.instructions ?? instructions)
              if (blocks) prepared = { ...prepared, instructions: blocks }
            }
            const activeTools = prepared?.activeTools
              ? Object.fromEntries(
                  prepared.activeTools
                    .filter((name) => Object.prototype.hasOwnProperty.call(tools, name))
                    .map((name) => [name, tools[name]!]),
                )
              : tools
            const stepSystem =
              prepared?.instructions === undefined
                ? system
                : typeof prepared.instructions === "string"
                  ? [prepared.instructions]
                  : (Array.isArray(prepared.instructions) ? prepared.instructions : [prepared.instructions]).map(
                      (message) => message.content,
                    )
            if (
              step.stepNumber === 0 &&
              prepared?.messages === undefined &&
              prepared?.instructions === undefined &&
              prepared?.activeTools === undefined &&
              prevalidatedBudget !== undefined &&
              step.messages.length === requestMessages.length
            ) {
              assertWithinCapacity(prevalidatedBudget)
            } else {
              checkCapacity(prepared?.messages ?? step.messages, activeTools, stepSystem)
            }

            // Budget inspection can defer a request without ever starting it.
            // Helpers share a session for accounting, not its conversation prefix.
            if (input.sessionID && !input.abort.aborted && !HelperAgentRegistry.isID(input.agentID)) {
              input.onPreparedPrefix?.(stepSystem,activeTools,contextBudget.usableBudget)
              SystemPrompt.recordActivePrefix(input.sessionID, {
                providerID: input.model.providerID,
                modelID: input.model.id,
                system0: stepSystem[0] ?? "",
                tools: activeTools,
              }, input.projectMemorySource)
            }
            if (accounting) {
              input.abort.throwIfAborted()
              const identity = input.accountingStep?.() ?? {
                stepKey: requestID + ":" + step.stepNumber,
                attempt: (input.activity?.attempt ?? 0) + 1,
              }
              const quote = RsiBudgetLedger.quote(input.model, effectiveOutputTokens)
              const callID = RsiBudgetLedger.reserve(accounting, identity.stepKey, identity.attempt, quote)
              input.abort.throwIfAborted()
              RsiBudgetLedger.sent(accounting, callID)
              reservations.set(step.stepNumber, callID)
            }
            return prepared
          },
          async onError(event) {
            if (input.abort.aborted) return
            await input.stream?.onError?.(event)
            // Physical attempts (including helpers without a Session row) are
            // diagnostics. Only the assistant owner publishes a terminal error.
            const error = Message.fromError(event.error, { providerID: input.model.providerID })
            l.error("stream error", { error, streamRequest, attempt: input.activity?.attempt })
          },
          // The shared stream wrapper handles unambiguous tool name corrections.
          temperature: params.temperature,
          topP: params.topP,
          topK: params.topK,
          providerOptions,
          activeTools: toolKeys,
          tools,
          toolChoice,
          instructions,
          maxOutputTokens: sdkOutput.maxOutputTokens,
          abortSignal: input.abort,
          usagePurpose: input.usagePurpose ?? "session",
          usageAttribution:
            projectID || owner || input.activity?.id
              ? {
                  ...(projectID ? { projectID } : {}),
                  ...(owner ? { sessionID: owner, agentID: input.agentID } : {}),
                  ...(input.activity?.id ? { providerActivityID: input.activity.id } : {}),
                }
              : undefined,
          // Admission and retries can outlive the goal seen during preparation.
          onUsageRecorded:
            !owner || input.agentID === "prediction" ? undefined : captureSessionUsageHook(owner, input.agentID),
          headers: requestHeaders,
          stopWhen: input.stopWhen,
          messages: requestMessages,
          model: ProviderLLM.wrapModel(language, input.model),
          telemetry: telemetryConfig({
            enabled: config.experimental?.openTelemetry,
            username: config.username,
            sessionID: correlationID,
          }),
        })
        return result
      },
    }
  }

  export function resolveTools(input: Pick<StreamInput, "tools" | "agent" | "user"> & { model?: Provider.Model }) {
    if (input.model?.capabilities.toolcall === false) return {}
    const toolIDs = Object.keys(input.tools)
    const visible = visibleExecutionToolIDs({ toolIDs, permission: input.agent.permission ?? [], switches: input.user?.tools })
    if (visible.length === toolIDs.length) return input.tools
    return Object.fromEntries(visible.map((id) => [id, input.tools[id]]))
  }
}

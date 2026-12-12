import { Provider } from "@/provider/provider"
import { ProviderLLM } from "@/provider/llm"
import { Log } from "@/util/log"
import { Bus } from "@/bus"
import type { ModelMessage, PrepareStepFunction, StopCondition, Tool, ToolSet } from "ai"
// Use the wrapped streamText from @/llm/api — its Proxy returns
// `abortableIterable(stream, composed)`, which is the only thing that
// rescues a Bun-fetch-backed reader.read() from parking forever when the
// LLM-activity gate fires its abort signal. Importing the raw "ai" form
// bypassed the Proxy and silently parked sub-agents (architect, requirements,
// build) for 14–25 min during alibaba-coding-plan-cn streams (audit §12,
// 2026-04-30 r5/r6/r7 bench evidence). Rule 8 — single source.
import { streamText } from "@/llm/api"
import type { TextHooks } from "@/llm/api"
import { mergeDeep, pipe } from "remeda"
import { ProviderTransform } from "@/provider/transform"
import { EffectiveConfig } from "@/config/effective"
import type { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { withObservableWorkNarrative } from "@/prompt/fragments/observable-work-narrative"
import { VERIFICATION_DISCIPLINE } from "@/prompt/fragments/verification-discipline"
import { Message } from "./message"
import { SessionEvents } from "./events"
import { sessionLifecycleOrderKey } from "./status"
import { Plugin, type ChatParamsOutput } from "@/plugin"
import { SystemPrompt } from "./system"
import { Flag } from "@/flag/flag"
import { CapabilityRules } from "@/capability/rules"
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
  export const OUTPUT_TOKEN_MAX = ProviderTransform.OUTPUT_TOKEN_MAX

  export type PreparedRequest = {
    messages: ModelMessage[]
    system: string[]
    tools: Record<string, Tool>
    capacityTokens: number
    maxOutputTokens: number
  }

  export type StreamInput = {
    /** Real transcript user message when this stream belongs to a conversation turn. */
    user?: Message.User
    /** Real non-message occurrence identity for an internal, tool-free participant request. */
    requestID?: string
    /** Real owning processor occurrence; absent for callers without this boundary. */
    activity?: ProviderRequestContext["activity"]
    sessionID: string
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
    /** Pack source-derived messages against the final system, Tools and output reservation. */
    prepareMessages?: (request: PreparedRequest) => ModelMessage[] | Promise<ModelMessage[]>
    small?: boolean
    tools: Record<string, Tool>
    retries?: number
    stopWhen?: StopCondition<ToolSet> | Array<StopCondition<ToolSet>>
    /**
     * Optional provider-level tool selection passed through to streamText.
     * Session completion never pins or requires a terminal tool; a selected
     * tool is only an explicit caller preference for that provider turn.
     */
    toolChoice?: "auto" | "required" | "none" | { type: "tool"; toolName: string }
    stream?: TextHooks
    /** Persist the Session step boundary before the SDK starts its Provider request. */
    prepareStep?: PrepareStepFunction<ToolSet>
    runtimeSystemMode?: "complete"
  }

  export type StreamOutput = ReturnType<typeof streamText<ToolSet>>

  export type StreamResult = ReturnType<typeof streamText<ToolSet>>

  export type PreparedStream = PreparedRequest & {
    start(): Promise<StreamResult>
  }

  export async function applyRequestHooks(
    input: {
      sessionID: string
      requestID: string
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

  const VOLATILE_SYSTEM_LABELS = new Set([
    "session-state",
    "continued-user-input",
    "max-steps",
    "runtime:calendar",
    "runtime:orchestrator-live-task-render",
    "runtime:orchestrator-live-task-delta",
    "runtime:orchestrator-current-ingress",
    "runtime:orchestrator-attachment-inventory",
    "runtime:orchestrator-current-task-execution",
  ])

  function isVolatileSystemBlock(text: string, label?: string): boolean {
    if (label && VOLATILE_SYSTEM_LABELS.has(label)) return true
    const trimmed = text.trimStart()
    return trimmed.startsWith("<session-state>")
  }

  export async function composeSystem(input: {
    agentID: string
    agent: SessionAgentRuntime
    model: Provider.Model
    system: string[]
    systemLabels?: string[]
    user?: Message.User
    sessionID?: string
    runtimeSystemMode?: "complete"
  }) {
    const agent = input.agent
    const completeSystemMode = input.runtimeSystemMode === "complete"
    const providerPrompt = completeSystemMode
      ? []
      : agent.prompt
        ? [[agent.prompt, agent.promptAppend].filter(Boolean).join("\n")]
        : await SystemPrompt.provider(input.model, { sessionID: input.sessionID })

    const stableCallerSystem: string[] = []
    const volatileCallerSystem: string[] = []
    input.system.forEach((text, index) => {
      if (!text) return
      const label = input.systemLabels?.[index]
      if (isVolatileSystemBlock(text, label)) {
        volatileCallerSystem.push(text)
      } else {
        stableCallerSystem.push(text)
      }
    })

    const sideChatBlocks = await (await import("@/chat/side-chat")).sideChatSystem(input.sessionID)
    const continuousGoalBlocks = (await import("@/continuous-goal/store")).continuousGoalSystem(input.sessionID)
    const dynamicRuntimeBlocks = volatileCallerSystem.filter((x) => x)

    const composedStable = [
      // use agent prompt otherwise provider prompt, unless caller supplied
      // a complete system prompt for this turn
      ...providerPrompt,
      // side-chat identity is immutable for the lifetime of the session
      ...sideChatBlocks,
      // continuous-goal contract omits per-turn counters (Step 05b-1) and stays
      // byte-stable across turns inside the leading cached system[0] prefix
      ...continuousGoalBlocks,
      // session-stable custom prompt blocks
      ...stableCallerSystem,
    ]
      .filter((x) => x)
      .join("\n")
    const executionPrompt =
      !completeSystemMode && HelperAgentRegistry.isID(input.agentID)
        ? composedStable
        : [composedStable, VERIFICATION_DISCIPLINE].filter(Boolean).join("\n\n")
    const primaryHeader =
      !completeSystemMode && PrimaryAssistantRegistry.isID(input.agentID)
        ? withObservableWorkNarrative(executionPrompt)
        : executionPrompt

    if (dynamicRuntimeBlocks.length === 0) {
      return [primaryHeader]
    }
    return [primaryHeader, dynamicRuntimeBlocks.join("\n\n")]
  }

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

  /** Prepare once; budget inspection and transmission consume this exact request. */
  export async function prepare(input: StreamInput): Promise<PreparedStream> {
    const onUsageRecorded = (await import("@/continuous-goal/store")).captureContinuousGoalUsage(input.sessionID)
    const streamRequest = streamRequestIdentity(input)
    const requestID = streamRequest.requestID
    const config = input.config ?? (await EffectiveConfig.effective({ sessionID: input.sessionID }))
    const agent = input.agent
    const l = log
      .clone()
      .tag("providerID", input.model.providerID)
      .tag("modelID", input.model.id)
      .tag("sessionID", input.sessionID)
      .tag("small", (input.small ?? false).toString())
      .tag("agent", input.agentID)
    const [language, cfg, provider, auth] = await Promise.all([
      Provider.getLanguage(input.model, {
        config,
        requestContext: {
          sessionID: input.sessionID,
          streamRequest,
          ...(input.activity ? { activity: input.activity } : {}),
        },
      }),
      Promise.resolve(config),
      Provider.getProvider(input.model.providerID, { config }),
      Auth.get(input.model.providerID),
    ])

    const system = await composeSystem({ ...input, agent, sessionID: input.sessionID })
    system[0] = [system[0], SystemPrompt.requestLanguage()].filter(Boolean).join("\n\n")

    const header = system[0]
    await Plugin.trigger(
      "experimental.chat.system.transform",
      { sessionID: input.sessionID, model: input.model },
      { system },
    )
    // rejoin to maintain 2-part structure for caching if header unchanged
    if (system.length > 2 && system[0] === header) {
      const rest = system.slice(1)
      system.length = 0
      system.push(header, rest.join("\n"))
    }

    const variant =
      !input.small && input.model.variants && input.user?.variant ? input.model.variants[input.user.variant] : {}
    const base = input.small
      ? ProviderTransform.smallOptions(input.model)
      : ProviderTransform.options({
          model: input.model,
          sessionID: input.sessionID,
          providerOptions: provider.options,
        })
    const { instructions, options } = ProviderTransform.instructionOptions(input.model, {
      text: system.join("\n"),
      parts: system,
      oauth: auth?.type === "oauth",
      options: pipe(base, mergeDeep(input.model.options), mergeDeep(agent.options), mergeDeep(variant)),
    })

    const maxOutputTokens = ProviderTransform.maxOutputTokens(input.model)
    const baseParams = {
      temperature: input.model.capabilities.temperature
        ? (agent.temperature ?? ProviderTransform.temperature(input.model))
        : undefined,
      topP: agent.topP ?? ProviderTransform.topP(input.model),
      topK: ProviderTransform.topK(input.model),
      maxOutputTokens,
      options,
    }
    const { params, headers } = await applyRequestHooks(
      {
        sessionID: input.sessionID,
        requestID,
        agentID: input.agentID,
        model: input.model,
        provider,
        message: input.user,
      },
      baseParams,
    )

    const tools = await resolveTools({ ...input, agent })
    const toolChoice = input.toolChoice
    const providerOptions = ProviderTransform.providerOptions(
      input.model,
      ProviderTransform.optionsForToolRequest(input.model, params.options, {
        toolChoice,
        activeToolCount: Object.keys(tools).length,
      }),
    )
    const requestHeaders = {
      ...(input.model.providerID.startsWith("opencorvus")
        ? {
            "x-opencorvus-project": Instance.project.id,
            "x-opencorvus-session": input.sessionID,
            "x-opencorvus-request": requestID,
            "x-opencorvus-client": Flag.OPENCORVUS_CLIENT,
          }
        : ProviderLLM.baseHeaders(input.model, input.sessionID)),
      ...headers,
    }
    const systemText = system.join("\n")
    const capacity = ContextBudget.capacity({
      config,
      model: input.model,
      effectiveOutputTokens: params.maxOutputTokens,
    })
    const requestMessages = input.prepareMessages
      ? await input.prepareMessages({
          messages: input.messages,
          system,
          tools,
          capacityTokens: capacity.tokens,
          maxOutputTokens: params.maxOutputTokens ?? maxOutputTokens,
        })
      : input.messages
    const checkCapacity = (messages: ModelMessage[], activeTools = tools, stepSystem = system) => {
      const estimate = RequestBudget.estimate({ system: stepSystem, messages, tools: activeTools })
      if (estimate.totalTokensEst > capacity.tokens) {
        throw new Message.ContextOverflowError({
          message: `Final request exceeds configured prompt capacity: estimated ${estimate.totalTokensEst} tokens, capacity ${capacity.tokens}; system=${estimate.systemTokensEst}, tools=${estimate.toolSchemaTokensEst}, messages=${estimate.messagePayloadTokensEst}, media=${estimate.mediaTokensEst}.`,
        })
      }
    }

    return {
      messages: requestMessages,
      system,
      tools,
      capacityTokens: capacity.tokens,
      maxOutputTokens: params.maxOutputTokens ?? maxOutputTokens,
      async start() {
        l.info("stream", {
          modelID: input.model.id,
          providerID: input.model.providerID,
        })
        if (AgentTrace.isEnabled()) {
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
            const promptComposition = fingerprintPromptComposition({
              // `composeSystem` intentionally joins the request into the one physical
              // system string the Provider receives. Keep the pre-join logical parts
              // here as the diagnostic view, and fingerprint the final joined string
              // separately so plugins/provider modes cannot create an invisible
              // physical divergence.
              system: input.runtimeSystemMode === "complete" ? input.system : system,
              systemLabels: input.runtimeSystemMode === "complete" ? input.systemLabels : undefined,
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
              tools: Object.keys(tools),
            })
          }
        }

        const result = streamText({
          prepareStep: async (step) => {
            const prepared = await input.prepareStep?.(step)
            const activeTools = prepared?.activeTools
              ? Object.fromEntries(prepared.activeTools.map((name) => [name, tools[name]!]))
              : tools
            const stepSystem =
              prepared?.instructions === undefined
                ? system
                : typeof prepared.instructions === "string"
                  ? [prepared.instructions]
                  : (Array.isArray(prepared.instructions) ? prepared.instructions : [prepared.instructions]).map(
                      (message) => message.content,
                    )
            checkCapacity(prepared?.messages ?? step.messages, activeTools, stepSystem)
            return prepared
          },
          onError(event) {
            void input.stream?.onError?.(event)
            const error = Message.fromError(event.error, { providerID: input.model.providerID })
            Bus.publishOwned(SessionEvents.Error, {
              sessionID: input.sessionID,
              orderKey: sessionLifecycleOrderKey(input.sessionID),
              error,
              streamRequest,
            })
            l.error("stream error", {
              error,
            })
          },
          // Tool-call repair (name-normalization + discriminated-union legal-value
          // enumeration) is installed once at the `@/llm/api` streamText wrapper —
          // single source for every caller (see llm/repair-hint.ts
          // createToolCallRepair). Do not re-add a per-call repair here.
          temperature: params.temperature,
          topP: params.topP,
          topK: params.topK,
          providerOptions,
          activeTools: Object.keys(tools),
          tools,
          toolChoice,
          instructions,
          maxOutputTokens: params.maxOutputTokens,
          abortSignal: input.abort,
          // Disable the wrapper's 5 s default soft timeout — every production
          // caller owns an LLM-activity boundary (the full Session processor or
          // collectLLMText for text-only helpers) and composes its signal into
          // `input.abort`. A second timeout here would race that authority.
          timeoutMs: false,
          usagePurpose: "session",
          usageAttribution: { sessionID: input.sessionID, agentID: input.agentID },
          onUsageRecorded,
          headers: requestHeaders,
          maxRetries: input.retries ?? 0,
          stopWhen: input.stopWhen,
          messages: requestMessages,
          model: ProviderLLM.wrapModel(language, input.model, options),
          telemetry: telemetryConfig({
            enabled: cfg.experimental?.openTelemetry,
            username: cfg.username,
            sessionID: input.sessionID,
          }),
        })
        return result
      },
    }
  }

  export async function resolveTools(input: Pick<StreamInput, "tools" | "agent" | "user">) {
    const disabled = CapabilityRules.disabled(Object.keys(input.tools), input.agent.permission)
    // Preserve exact caller insertion order ([...deterministicBaseTools, ...monotonicRevealedTools])
    // so dynamic capability_search reveals remain strictly append-only for KV Cache prefix stability.
    const entries = Object.entries(input.tools).filter(
      ([tool]) => input.user?.tools?.[tool] !== false && !disabled.has(tool),
    )
    return Object.fromEntries(entries)
  }
}

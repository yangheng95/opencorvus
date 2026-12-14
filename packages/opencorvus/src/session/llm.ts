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
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { Message } from "./message"
import { Session } from "./index"
import { SessionEvents } from "./events"
import { sessionLifecycleOrderKey } from "./status"
import { Plugin, type ChatParamsOutput } from "@/plugin"
import { assembleRequestSystemPrompt, captureSessionUsageHook, composeSystemPrompt } from "./prompt-assembler"
import { SystemPrompt } from "./system"
import { Flag } from "@/flag/flag"
import { CapabilityRules } from "@/capability/rules"
import { toolSwitchAllows } from "@/tool/execution-surface"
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
    /** Record a pre-validated total token estimate computed over this exact prepared request so step-0 `prepareStep` avoids a redundant full scan. */
    recordValidatedBudget?: (estimate: {
      totalTokensEst: number
      systemTokensEst: number
      toolSchemaTokensEst: number
      messagePayloadTokensEst: number
      mediaTokensEst: number
    }) => void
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
    /** Caller already ran PromptAssembler (`assembleRequestSystemPrompt`) so `LLM.prepare` skips re-assembly. */
    systemPrecomposed?: boolean
    projectMemorySource?: SystemPrompt.ProjectMemorySource
    /** Caller already resolved and policy-filtered tools (e.g. `ToolSurfaceResolver`) so `LLM.prepare` skips redundant re-filtering. */
    toolsPreResolved?: boolean
    /** Logical pre-join system blocks retained strictly for AgentTrace prompt-composition diagnostics. */
    diagnosticSystem?: string[]
    /** Optional usage accounting hook supplied explicitly by the owning caller. */
    onUsageRecorded?: (usageID: string) => void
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

  /** Prepare once; budget inspection and transmission consume this exact request. */
  export async function prepare(input: StreamInput): Promise<PreparedStream> {
    const onUsageRecorded = input.onUsageRecorded ?? captureSessionUsageHook(input.sessionID)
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

    const tools = input.toolsPreResolved === true ? input.tools : await resolveTools({ ...input, agent })
    const toolKeys = Object.keys(tools)
    const activeToolCount = toolKeys.length
    const system = input.systemPrecomposed
      ? [...input.system]
      : await assembleRequestSystemPrompt({ ...input, agent, capabilitySurface: { permanentToolIDs: toolKeys } })

    const header = system[0]
    await Plugin.trigger(
      "experimental.chat.system.transform",
      { sessionID: input.sessionID, model: input.model },
      { system },
    )
    const systemHeaderMutatedByPlugin = system[0] !== header
    // rejoin to maintain 2-part structure for caching if header unchanged
    if (system.length > 2 && system[0] === header) {
      const rest = system.slice(1)
      system.length = 0
      system.push(header, rest.join("\n"))
    }

    const variant =
      !input.small && input.model.variants && input.user?.variant ? input.model.variants[input.user.variant] : {}
    const cacheSessionID = input.small
      ? input.sessionID
      : await (async () => {
          try {
            const current = await Session.get(input.sessionID)
            const parent = current.parentID ? await Session.get(current.parentID).catch(() => undefined) : undefined
            return Session.cacheAffinityKey(current, parent)
          } catch {
            return input.sessionID
          }
        })()
    const base = input.small
      ? ProviderTransform.smallOptions(input.model)
      : ProviderTransform.options({
          model: input.model,
          sessionID: cacheSessionID,
          providerOptions: provider.options,
        })
    const systemText = system.length === 1 ? system[0]! : system.join("\n")
    const { instructions, options } = ProviderTransform.instructionOptions(input.model, {
      text: systemText,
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

    const toolChoice = input.toolChoice
    const providerOptions = ProviderTransform.providerOptions(
      input.model,
      ProviderTransform.optionsForToolRequest(input.model, params.options, {
        toolChoice,
        activeToolCount,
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
      if (estimate.totalTokensEst > capacity.tokens) {
        if (!capacity.hasExplicitCap) {
          l.warn("final-request-estimate-exceeds-model-capacity", {
            totalTokensEst: estimate.totalTokensEst,
            capacityTokens: capacity.tokens,
            systemTokensEst: estimate.systemTokensEst,
            toolSchemaTokensEst: estimate.toolSchemaTokensEst,
            messagePayloadTokensEst: estimate.messagePayloadTokensEst,
            mediaTokensEst: estimate.mediaTokensEst,
          })
          return
        }
        throw new Message.ContextOverflowError({
          message: `Final request exceeds configured prompt capacity: estimated ${estimate.totalTokensEst} tokens, capacity ${capacity.tokens}; system=${estimate.systemTokensEst}, tools=${estimate.toolSchemaTokensEst}, messages=${estimate.messagePayloadTokensEst}, media=${estimate.mediaTokensEst}.`,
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
      capacityTokens: capacity.tokens,
      maxOutputTokens: params.maxOutputTokens ?? maxOutputTokens,
      recordValidatedBudget(estimate) {
        prevalidatedBudget = estimate
      },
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
              system:
                input.runtimeSystemMode === "complete" && !systemHeaderMutatedByPlugin
                  ? (input.diagnosticSystem ?? input.system)
                  : system,
              systemLabels:
                input.runtimeSystemMode === "complete" && !systemHeaderMutatedByPlugin
                  ? input.systemLabels
                  : undefined,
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

        const result = streamText({
          prepareStep: async (step) => {
            const prepared = await input.prepareStep?.(step)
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
            if (!input.abort.aborted && !HelperAgentRegistry.isID(input.agentID)) {
              SystemPrompt.recordActivePrefix(input.sessionID, {
                providerID: input.model.providerID,
                modelID: input.model.id,
                system0: stepSystem[0] ?? "",
                tools: activeTools,
              }, input.projectMemorySource)
            }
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
          activeTools: toolKeys,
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
    // Preserve exact caller insertion order ([...deterministicBaseTools, ...monotonicRevealedTools])
    // so dynamic capability_search reveals remain strictly append-only for KV Cache prefix stability.
    const entries = Object.entries(input.tools).filter(
      ([tool]) =>
        toolSwitchAllows(tool, input.user?.tools) &&
        CapabilityRules.evaluate(tool, "*", input.agent.permission).action !== "deny",
    )
    return Object.fromEntries(entries)
  }
}

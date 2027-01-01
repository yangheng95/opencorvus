import { baseMediaType, mediaInputModality } from "@opencorvus-ai/util/mime"
import { createImageProjection, REPLAY_ATTACHMENT_WINDOW } from "./model-image-projection"
import { attachmentNameFromUrl, LOCAL_DIRECTORY_REFERENCE_MIME, mcpToolResultMetadata } from "@opencorvus-ai/transport-protocol"
import { convertToModelMessages, type ModelMessage, type UIMessage } from "ai"
import type { Provider } from "@/provider/provider"
import { CompactionHandoff } from "./compaction-handoff"
import { CompactionCoverage } from "./compaction-coverage"
import { indexedUserParts, isTextAttachment, typedFileNote } from "./attachment-index"
import { projectAttachmentReceipt } from "./read-receipt"
import { publishedMcpApps } from "./interactive-artifact-evidence"
import { AssistantDiagnostics } from "./assistant-diagnostics"
import { toolFailureModelText } from "./tool-failure-cause"
import { normalizeToolInput } from "./tool-input-norm"
import { ModelImagePreparationError, prepareModelImageInput } from "./model-image-input"
import { ToolContextPruning } from "./tool-context-pruning"
import type { ToolResultPart } from "@ai-sdk/provider-utils"
import { HostProcessingFaultError } from "@/llm/host-fault"
import { toolText, projectToolResult } from "./tool-result-projection"
import { COMPUTER_TOOL, computerBinding, parseComputerCall } from "@/provider/computer-tool"
import { protocolCapabilities } from "@/provider/protocol-resolver"
import * as schema from "./message-schema"
import * as history from "./message-history"
import { projectCompactionAnchor } from "./compaction-context"
import { appSourceArtifact, projectMcpAppContexts } from "@/interactive-artifact/mcp-app-interaction"
import * as errors from "./message-errors"

export {
  HabitGuardReviewSchema,
  type HabitGuardReview,
} from "./assistant-contract"

function replayToolInput(raw: unknown): Record<string, unknown> {
  const normalized = normalizeToolInput(raw)
  if (normalized.ok) return normalized.value
  // The persisted part keeps the raw invalid value for diagnostics. The model
  // replay path must still emit object-shaped tool arguments; the paired
  // tool-error result carries the exact validation failure back to the model.
  return {}
}

export namespace Message {
  export const OutputLengthError = schema.OutputLengthError
  export const AbortedError = schema.AbortedError
  export const ProcessExecutionInterruptedError = schema.ProcessExecutionInterruptedError
  export const StructuredOutputPayloadError = schema.StructuredOutputPayloadError
  export const StructuredOutputUnsupportedModelError = schema.StructuredOutputUnsupportedModelError
  export const AuthError = schema.AuthError
  export const APIError = schema.APIError
  export const CatalogOccurrenceStaleError = schema.CatalogOccurrenceStaleError
  export type APIError = schema.APIError
  export const ContextOverflowError = schema.ContextOverflowError
  export const CompactionTaskAuthorityError = schema.CompactionTaskAuthorityError
  export const CompactionContinuationMissingError = schema.CompactionContinuationMissingError
  export const CompactionSummaryInvalidError = schema.CompactionSummaryInvalidError
  export const PromptBudgetOverflowError = schema.PromptBudgetOverflowError
  export const ToolSchemaBudgetError = schema.ToolSchemaBudgetError
  export const OutputFormatText = schema.OutputFormatText
  export const OutputFormatJsonSchema = schema.OutputFormatJsonSchema
  export const Format = schema.Format
  export type OutputFormat = schema.OutputFormat
  export const SnapshotPart = schema.SnapshotPart
  export type SnapshotPart = schema.SnapshotPart
  export const PatchPart = schema.PatchPart
  export type PatchPart = schema.PatchPart
  export const TextPart = schema.TextPart
  export type TextPart = schema.TextPart
  export const ReasoningPart = schema.ReasoningPart
  export type ReasoningPart = schema.ReasoningPart
  export const PartErrorIssue = schema.PartErrorIssue
  export type PartErrorIssue = schema.PartErrorIssue
  export const PartErrorPart = schema.PartErrorPart
  export type PartErrorPart = schema.PartErrorPart
  export const SourceUrlPayload = schema.SourceUrlPayload
  export type SourceUrlPayload = schema.SourceUrlPayload
  export const SourceDocumentPayload = schema.SourceDocumentPayload
  export type SourceDocumentPayload = schema.SourceDocumentPayload
  export const SourceFileRange = schema.SourceFileRange
  export const SourceFilePayload = schema.SourceFilePayload
  export type SourceFilePayload = schema.SourceFilePayload
  export const SourcePayload = schema.SourcePayload
  export type SourcePayload = schema.SourcePayload
  export const SourceUrlPart = schema.SourceUrlPart
  export type SourceUrlPart = schema.SourceUrlPart
  export const SourceDocumentPart = schema.SourceDocumentPart
  export type SourceDocumentPart = schema.SourceDocumentPart
  export const SourceFilePart = schema.SourceFilePart
  export type SourceFilePart = schema.SourceFilePart
  export const SourcePart = schema.SourcePart
  export type SourcePart = schema.SourcePart
  export const FileSource = schema.FileSource
  export const SymbolSource = schema.SymbolSource
  export const ResourceSource = schema.ResourceSource
  export const FilePartSource = schema.FilePartSource
  export const FilePart = schema.FilePart
  export type FilePart = schema.FilePart
  export const InteractiveArtifactPart = schema.InteractiveArtifactPart
  export type InteractiveArtifactPart = schema.InteractiveArtifactPart
  export const CompactionPart = schema.CompactionPart
  export type CompactionPart = schema.CompactionPart
  export const RetryPart = schema.RetryPart
  export type RetryPart = schema.RetryPart
  export const StepStartPart = schema.StepStartPart
  export type StepStartPart = schema.StepStartPart
  export const TokenUsage = schema.TokenUsage
  export type TokenUsage = schema.TokenUsage
  export const BillingCoverage = schema.BillingCoverage
  export type BillingCoverage = schema.BillingCoverage
  export const StepTiming = schema.StepTiming
  export type StepTiming = schema.StepTiming
  export const StepFinishPart = schema.StepFinishPart
  export type StepFinishPart = schema.StepFinishPart
  export const ToolInput = schema.ToolInput
  export type ToolInput = schema.ToolInput
  export const ToolStatePending = schema.ToolStatePending
  export type ToolStatePending = schema.ToolStatePending
  export const ToolStateRunning = schema.ToolStateRunning
  export type ToolStateRunning = schema.ToolStateRunning
  export const completedToolTime = schema.completedToolTime
  export const ToolStateCompleted = schema.ToolStateCompleted
  export type ToolStateCompleted = schema.ToolStateCompleted
  export const ToolStateError = schema.ToolStateError
  export type ToolStateError = schema.ToolStateError
  export const ToolState = schema.ToolState
  export const ToolPart = schema.ToolPart
  export type ToolPart = schema.ToolPart
  export const observedFileChanges = schema.observedFileChanges
  export const User = schema.User
  export type User = schema.User
  export const Part = schema.Part
  export type Part = schema.Part
  export const compactionContinuationTextParts = schema.compactionContinuationTextParts
  export const VisiblePart = schema.VisiblePart
  export type VisiblePart = schema.VisiblePart
  export const Assistant = schema.Assistant
  export type Assistant = schema.Assistant
  export const acceptedInputMessageIDs = schema.acceptedInputMessageIDs
  export const acceptsInputMessage = schema.acceptsInputMessage
  export const Info = schema.Info
  export type Info = schema.Info
  export const VisibleInfo = schema.VisibleInfo
  export type VisibleInfo = schema.VisibleInfo
  export const DeltaPartType = schema.DeltaPartType
  export type DeltaPartType = schema.DeltaPartType
  export const Event = schema.Event
  export const checkPartIdentities = schema.checkPartIdentities
  export const WithParts = schema.WithParts
  export type WithParts = schema.WithParts
  export const VisibleWithParts = schema.VisibleWithParts
  export type VisibleWithParts = schema.VisibleWithParts

  export interface ToModelMessagesOptions {
    signal?: AbortSignal
    /** A resolved turn can have a narrower tool surface than its model. */
    nativeComputer?: boolean
    stripMedia?: boolean
    omitAssistantReasoning?: boolean
  }

  /**
   * Converts both live tool execution results and persisted tool-result replay
   * through the same provider-aware multimodal path.
   */
  export async function toolResultToModelOutput(args: unknown, model: Provider.Model, tool?: string) {
    return projectToolResult(args, model, tool)
  }

  export async function toModelMessages(
    input: WithParts[],
    model: Provider.Model,
    options: ToModelMessagesOptions = {},
  ): Promise<ModelMessage[]> {
    return (await toModelProjection(input, model, options)).messages
  }

  export async function toModelProjection(
    input: WithParts[],
    model: Provider.Model,
    options: ToModelMessagesOptions = {},
  ): Promise<{
    messages: ModelMessage[]
    lastUserID?: string
    toolResults: Map<string, { part: ToolPart; result: ToolResultPart }>
  }> {
    const { signal } = options
    signal?.throwIfAborted()
    const result: UIMessage[] = []
    let lastUserID: string | undefined
    const toolNames = new Set<string>()
    const toolSources = new Map<string, ToolPart[]>()
    const publishedApps = publishedMcpApps(input)
    const sourceKey = (name: string, callID: string) => JSON.stringify([name, callID])
    const coveredDiagnostics = CompactionCoverage.coveredDiagnostics(input)
    const replay = createImageProjection(signal, options.stripMedia ? [] : input)

    // Persisted file parts have one source: a canonical AttachmentStore URL.
    // Bytes are read on demand and converted to the AI SDK (Artificial
    // Intelligence Software Development Kit) data URL only at the provider
    // boundary. Live tool-result attachments have their own conversion path
    // above and may still carry process-local data URLs before persistence.
    const modelBoundFilePart = async (part: {
      mime: string
      url: string
      filename?: string
    }): Promise<{ url: string; mime: string; note?: string }> => {
      if (!attachmentNameFromUrl(part.url)) {
        throw new Error(
          `Persisted file part ${part.filename ?? part.mime} must use a canonical AttachmentStore URL; received ${part.url}`,
        )
      }
      const { reference, bytes } = await replay.readOriginal(part)
      replay.batch.signal.throwIfAborted()
      const prepared = await prepareModelImageInput({
        mime: part.mime,
        bytes,
        source: part.filename ?? part.url,
        verifiedURL: reference.url,
        needsImage: replay.needsImage,
      }, replay.batch.signal)
      replay.batch.signal.throwIfAborted()
      const mime = baseMediaType(prepared.mime)
      return {
        url: `data:${mime};base64,${replay.encode(prepared.bytes)}`,
        mime,
        ...(prepared.note ? { note: prepared.note } : {}),
      }
    }

    // The SDK awaits toModelOutput serially. Prepare independent historical
    // results first, leaving ordering and error conversion to the SDK.
    const pending: { width: number; prepare: () => Promise<void> }[] = []
    const userSegments = new Map<UIMessage, UIMessage["parts"][]>()
    const toModelOutput = ({ output }: { output: ToolResultPart["output"] }) => output
    let compactionCheckpoint: { id: string; created: number } | undefined

    for (const msg of projectMcpAppContexts(input)) {
      const diagnostics = msg.info.role === "assistant" && !coveredDiagnostics.has(msg.info.id)
        ? AssistantDiagnostics.project(msg.info) : undefined
      if (msg.parts.length === 0 && !diagnostics) continue

      if (msg.info.role === "user") {
        // The App participant's tool evidence belongs to the transcript only.
        // Its current context is the only input sent on the next provider turn.
        const app = appSourceArtifact(msg.info)
        const userMessage: UIMessage = {
          id: msg.info.id,
          role: "user",
          parts: [],
        }
        const segments: UIMessage["parts"][] = []
        for (const { part, index } of indexedUserParts(msg.parts)) {
          if (app && !(part.type === "text" && part.source === "mcp_app" && part.kind === "context")) continue
          if (part.type === "text")
            userMessage.parts.push({
              type: "text",
              text: part.text,
            })
          // Manual uploads explicitly choose index presentation. Persistence
          // retains the real canonical file part, while provider replay gets
          // the numbered index with its link and a read/write locator for
          // stored files. Programmatic evidence without this marker retains its typed
          // multimodal behavior.
          if (index !== undefined) {
            userMessage.parts.push({ type: "text", text: index })
            continue
          }
          // Canonical text attachments remain concise refs for the historical
          // API path. Noncanonical text inputs are handled by SessionPrompt.
          if (part.type === "file" && isTextAttachment(part)) {
            if (attachmentNameFromUrl(part.url)) {
              userMessage.parts.push({
                type: "text",
                text: `[Attached ${part.mime}: ${part.filename ?? "file"} (${part.url})]`,
              })
            }
            continue
          }
          if (part.type !== "file" || part.mime === LOCAL_DIRECTORY_REFERENCE_MIME) continue
          // Preserve file-only turns even when this request cannot carry bytes.
          // A declared modality alone does not enable an unimplemented transport.
          const modality = mediaInputModality(part.mime)
          const supported = modality && model.capabilities.input[modality]
          if (options.stripMedia || !supported || (modality !== "image" && modality !== "pdf")) {
            const reason = options.stripMedia ? "omitted from compaction context"
              : modality && !supported ? `this model does not support ${modality} input`
              : `no native user file transport for ${part.mime}`
            const note = typedFileNote(part) ?? `[Attached ${part.mime}: ${part.filename ?? "file"}]`
            userMessage.parts.push({ type: "text", text: `${note} (original reference only; ${reason})` })
            continue
          }
          // End the current segment with this file and its note. Later text
          // starts the next segment even if the reads finish in reverse order.
          replay.observe(part)
          const segment = userMessage.parts
          segments.push(segment)
          userMessage.parts = []
          pending.push({
            width: 1,
            async prepare() {
              const file = await modelBoundFilePart(part).catch((error: unknown) => {
                if (!(error instanceof ModelImagePreparationError)) throw error
                return error
              })
              if (!(file instanceof ModelImagePreparationError)) {
                segment.push({ type: "file", url: file.url, mediaType: file.mime, filename: part.filename })
              }
              const note = typedFileNote(part, file instanceof ModelImagePreparationError ? file.message : file.note)
              if (note) segment.push({ type: "text", text: note })
            },
          })
        }
        if (segments.length) {
          segments.push(userMessage.parts)
          userSegments.set(userMessage, segments)
        }
        if (segments.length || userMessage.parts.length) {
          if (!app) lastUserID = msg.info.id
          result.push(userMessage)
        }
      }

      if (msg.info.role === "assistant") {
        const differentModel = model.providerID !== msg.info.providerID || model.id !== msg.info.modelID ||
          !msg.info.protocol || model.api.protocol !== msg.info.protocol
        const assistantMessage: UIMessage = {
          id: msg.info.id,
          role: "assistant",
          parts: [],
        }
        if (diagnostics) {
          const json = JSON.stringify(diagnostics)
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
          assistantMessage.parts.push({
            type: "text",
            text: `<assistant-diagnostics>${json}</assistant-diagnostics>`,
          })
        }
        const continuation = CompactionHandoff.isValidSummaryMessage(msg.info)
        if (continuation) {
          compactionCheckpoint = { id: msg.info.id, created: msg.info.time.created }
        }
        // Bedrock Converse requires byte-identical preceding history before any
        // assistant turn carrying a signed reasoning block. Historical turns
        // retained after a compaction checkpoint had their prefix rewritten;
        // fresh turns created after the checkpoint start a valid new chain.
        const omitCompactedBedrockReasoning =
          model.api.protocol === "bedrock-converse" &&
          compactionCheckpoint !== undefined &&
          !continuation &&
          (msg.info.time.created < compactionCheckpoint.created ||
            (msg.info.time.created === compactionCheckpoint.created && msg.info.id < compactionCheckpoint.id))
        const continuationMetadata = continuation
          ? (await import("@/provider/transform")).ProviderTransform.compactionContinuationMetadata(model)
          : undefined
        const rejectedCompaction = CompactionHandoff.isRejectedAttemptMessage(msg.info)
        const parts = continuation
          ? compactionContinuationTextParts(msg.parts)
          : rejectedCompaction
            ? []
            : msg.parts
        for (const part of parts) {
          if (part.type === "text") {
            const metadata = continuation ? continuationMetadata : differentModel ? undefined : part.metadata
            assistantMessage.parts.push({
              type: "text",
              text: part.text,
              ...(metadata ? { providerMetadata: metadata } : {}),
            })
          }
          if (part.type === "source-url")
            assistantMessage.parts.push({
              type: "source-url",
              sourceId: part.sourceId,
              url: part.url,
              title: part.title,
              ...(differentModel ? {} : { providerMetadata: part.providerMetadata }),
            })
          if (part.type === "source-document")
            assistantMessage.parts.push({
              type: "source-document",
              sourceId: part.sourceId,
              mediaType: part.mediaType,
              title: part.title,
              filename: part.filename,
              ...(differentModel ? {} : { providerMetadata: part.providerMetadata }),
            })
          if (part.type === "source-file")
            assistantMessage.parts.push({
              type: "text",
              text: `<source-file path=${JSON.stringify(part.path)}${
                part.range
                  ? ` start-line=${JSON.stringify(part.range.startLine)} end-line=${JSON.stringify(part.range.endLine)}${
                      part.range.startColumn === undefined ? "" : ` start-column=${JSON.stringify(part.range.startColumn)}`
                    }`
                  : ""
              } />`,
            })
          if (part.type === "step-start")
            assistantMessage.parts.push({
              type: "step-start",
            })
          if (part.type === "tool") {
            // Published App evidence can also predate the separate participant.
            // Only provider-authored invocations have a provider tool_call_id.
            if (part.metadata?.origin === "mcp-app") continue
            const binding = computerBinding(part.tool, part.callID, part.metadata)
            const nativeRoute = part.tool === COMPUTER_TOOL && options.nativeComputer !== false &&
              protocolCapabilities(model).tools.nativeComputer
            // The SDK selects the history codec by the active tool name alone.
            // A failed or archived pair has no legal computer_call_output. Keep
            // the actual request and receipt together in its assistant turn.
            const archived = replay.omitted.get(part.id)?.has(0)
            if ((part.state.status === "completed" || part.state.status === "error") &&
                (binding ? !nativeRoute || options.stripMedia || archived || part.state.status === "error" : nativeRoute)) {
              assistantMessage.parts.push({ type: "text", text: JSON.stringify({
                tool: part.tool, callID: part.callID, binding, input: part.state.input, status: part.state.status,
                ...(part.state.status === "error" ? { failure: part.state.failure } : {
                  output: part.state.output, attachments: part.state.attachments?.map(file => file.url),
                  delivery: "reference_only", reason: archived ? "historical_screenshot_budget" :
                    options.stripMedia ? "media_stripped" : "protocol_change",
                }),
              }) })
              continue
            }
            toolNames.add(part.tool)
            if (part.state.status === "completed" || part.state.status === "error") {
              const key = sourceKey(part.tool, part.callID)
              const queue = toolSources.get(key) ?? []
              queue.push(part)
              toolSources.set(key, queue)
            }
            if (part.state.status === "completed") {
              const receipt = projectAttachmentReceipt(part.id, part.tool, part.state) ?? part.state
              const app = publishedApps.get(msg.info.id)?.get(part.callID)
              const outputText = app ? [receipt.output, app].filter(Boolean).join("\n\n") : receipt.output
              const attachments = options.stripMedia ? [] : (part.state.attachments ?? [])
              const { metadata } = receipt

              const completed: UIMessage["parts"][number] = {
                type: ("tool-" + part.tool) as `tool-${string}`,
                state: "output-available",
                toolCallId: part.callID,
                input: replayToolInput(part.state.input),
                output: toolText(outputText),
                ...(binding ? { callProviderMetadata: { openai: { itemId: binding.itemId } } } :
                  differentModel ? {} : { callProviderMetadata: part.metadata }),
              }
              if (binding || attachments.length || mcpToolResultMetadata(metadata)) {
                attachments.forEach((file, index) => {
                  if (!replay.omitted.get(part.id)?.has(index)) replay.observe(file)
                })
                pending.push({
                  width: Math.max(1, attachments.length),
                  async prepare() {
                    completed.output = await projectToolResult({
                      text: outputText,
                      attachments,
                      metadata,
                    }, model, part.tool, replay, part.id, binding ? await parseComputerCall(binding, part.state.input) : undefined)
                  },
                })
              }
              assistantMessage.parts.push(completed)
            }
            if (part.state.status === "error") {
              const errorText = toolFailureModelText(part, part.state, observedFileChanges(part))
              assistantMessage.parts.push({
                type: ("tool-" + part.tool) as `tool-${string}`,
                state: "output-error",
                toolCallId: part.callID,
                input: replayToolInput(part.state.input),
                errorText,
                ...(differentModel ? {} : { callProviderMetadata: part.metadata }),
              })
            }
          }
          if (part.type === "reasoning" && !options.omitAssistantReasoning && !omitCompactedBedrockReasoning) {
            assistantMessage.parts.push({
              type: "reasoning",
              text: part.text,
              ...(differentModel ? {} : { providerMetadata: part.metadata }),
            })
          }
        }
        // Structural validity check for provider replay. The chat-completion
        // contract (OpenAI / DeepSeek / vLLM / etc.) requires every assistant
        // message to carry `content` or `tool_calls`. When a stream early-dies
        // â€” provider truncates the response after opening a reasoning block,
        // socket dies, model returns nothing â€” the persisted assistant turn
        // ends up with only [step-start, reasoning("")] and `finish=null,
        // error=null`. Replaying it serialises to {role:"assistant",
        // content:"", tool_calls:undefined}; the provider rejects with HTTP
        // 4xx. Before restart recovery became passive, `monitorRuns` kept
        // replaying the same broken history, burning a deterministic retry storm
        // (orchestrator-stream-error artifact loop, 2026-05-08, see
        // stream early-death retry-fuse contract).
        // A step marker or reasoning alone has no visible chat-completion content.
        const hasProviderVisibleContent = assistantMessage.parts.some(
          (part) =>
            (part.type === "text" && typeof part.text === "string" && part.text.length > 0) ||
            (typeof part.type === "string" && part.type.startsWith("tool-")),
        )
        if (hasProviderVisibleContent) result.push(assistantMessage)
      }
    }

    for (let start = 0; start < pending.length;) {
      signal?.throwIfAborted()
      let end = start + 1
      let width = pending[start]!.width
      while (end < pending.length && width + pending[end]!.width <= REPLAY_ATTACHMENT_WINDOW) {
        width += pending[end++]!.width
      }
      await replay.batch.join(pending.slice(start, end).map(job => job.prepare()))
      start = end
    }
    signal?.throwIfAborted()
    for (const [message, segments] of userSegments) message.parts = segments.flat()
    const tools = Object.fromEntries(Array.from(toolNames).map((toolName) => [toolName, { inputSchema: ToolInput, toModelOutput }]))

    // Reasoning blocks intentionally pass through unchanged. An earlier
    // attempt stripped reasoning from every assistant message except the
    // last to "save context" â€” that miscarried (rule 14: æ€€ç–‘è‡ªå·±ï¼Œæ²¡
    // æ•°æ®æ”¯æ’‘å°±æ˜¯èƒ¡è¯´):
    //   1. Stripping reasoning from messages BEFORE the cache breakpoint
    //      (provider/transform.ts:applyCaching marks system[0], system[-1],
    //      messages[-2], messages[-1]) changes the cache-prefix bytes
    //      every turn â€” every request would cache-miss and pay full input
    //      price for the entire history. Anthropic 5-min cache hit is
    //      0.1Ã— input price; cache write is 1.25Ã— â€” even a 50%-reasoning
    //      history costs ~80% MORE under the strip strategy than under
    //      pass-through with cache hits.
    //   2. Anthropic's thinking + tool_use protocol requires the
    //      immediately-prior assistant's thinking blocks to remain when
    //      the current request is a tool_result follow-up; "last assistant"
    //      in our store may not coincide with that protocol position.
    // Net: pass-through wins on cost AND correctness. Don't strip.

    const messages = await convertToModelMessages(result, {
      tools,
    })
    signal?.throwIfAborted()
    const toolResults = new Map<string, { part: ToolPart; result: ToolResultPart }>()
    for (const message of messages) {
      if (!Array.isArray(message.content)) continue
      for (const result of message.content) {
        if (result.type !== "tool-result") continue
        const part = toolSources.get(sourceKey(result.toolName, result.toolCallId))?.shift()
        if (!part) throw new HostProcessingFaultError(`Tool result ${result.toolName}/${result.toolCallId} has no source Part`)
        if (part.contextPruning) {
          const projection = ToolContextPruning.project(
            result.output,
            part.contextPruning.policy,
            part.contextPruning.version,
          )
          result.output = projection.output
        }
        toolResults.set(part.id, { part, result })
      }
    }
    return { messages, lastUserID, toolResults }
  }

  export const isPendingInput = history.isPendingInput
  export const isCompactionTailBoundary = history.isCompactionTailBoundary
  export const retainedUserInputs = history.retainedUserInputs
  const projection = history.createHistoryProjection(projectCompactionAnchor)

  export async function filterCompacted(stream: AsyncIterable<WithParts> | Iterable<WithParts>) {
    return projectMcpAppContexts(await projection.filterCompacted(stream))
  }

  export async function compactedHistory(stream: AsyncIterable<WithParts> | Iterable<WithParts>) {
    const view = await projection.compactedHistory(stream)
    // Turn admission uses the last input as the reply target. App interactions
    // become context when the next actual input arrives, never a prompt by themselves.
    const messages = projectMcpAppContexts(view.messages)
    const lastInput = messages.findLastIndex(row => row.info.role === "user" && !appSourceArtifact(row.info))
    return {
      ...view,
      messages: messages.filter((row, index) =>
        !appSourceArtifact(row.info) || index < lastInput),
      inputHistory: view.inputHistory.filter(row => !appSourceArtifact(row.info)),
    }
  }

  export const fromError = errors.fromError
}

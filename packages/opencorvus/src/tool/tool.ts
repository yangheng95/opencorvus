import z from "zod"
import { assertSessionNotDeleted } from "../session/retention-read"
import { InstructionPrompt } from "../session/instruction"
import { FileTime } from "../file/time"
import type { Message } from "../session/message"
import type { CapabilityRules } from "../capability/rules"
import type { Config } from "../config/config"
import { EffectiveConfig } from "../config/effective"
import type { ResolvedSkillSurface } from "../skill/surface"
import type { PromptInput } from "../session/prompt/schema"
import { toolOutputRecoveryHint } from "@/session/tool-output-authority"
import { Truncate } from "./truncation"
import { createToolExecutionSurface, type ToolExecutionSurface } from "./execution-surface"
import { materializeToolResultInlineAttachments } from "./result-attachment-materialization"
import { Instance } from "@/project/instance"
import { toolFailureText } from "./diagnostic-value"
import type { SessionExecutionAuthority } from "@/engine/task-session-lineage"
import type { ToolExecutionModeDeclaration, ToolRepeatCallPolicyResolver, ToolResultDelivery } from "./execution-mode"

export namespace Tool {
  export function executionSurface(
    toolIDs: Iterable<string>,
    permission: CapabilityRules.Ruleset,
  ): ToolExecutionSurface {
    return createToolExecutionSurface({ toolIDs, permission })
  }

  interface Metadata {
    [key: string]: unknown
  }

  export interface InitContext {
    agentID?: string
    config?: Config.Info
    skillSurface?: ResolvedSkillSurface
    artifactSnapshotSource?: "current_task_project" | "merged_primary_commit"
    resultConsumer?: "model" | "script"
  }

  export type Context<M extends Metadata = Metadata> = {
    sessionID: string
    messageID: string
    agent: string
    abort: AbortSignal
    callID?: string
    delivery?: Pick<ToolResultDelivery, "onDelivered">
    extra?: {
      [key: string]: unknown
      projectID?: string
      toolPartID?: string
      source?: string
      invocationAuthority?: unknown
      model?: import("@/provider/provider").Provider.Model
      requestID?: string
    }
    messages: Message.WithParts[]
    executionAuthority?: SessionExecutionAuthority
    executionSurface: ToolExecutionSurface
    prompt?(input: PromptInput): Promise<Message.WithParts>
    metadata(input: { title?: string; metadata?: M }): void
  }

  /** Read at invocation so cached definitions and nested calls see the same session policy. */
  export async function sessionOptions(ctx: Context) {
    return { config: await EffectiveConfig.effective({ sessionID: ctx.sessionID }), signal: ctx.abort }
  }

  export function requireExecutionAuthority(ctx: Pick<Context, "executionAuthority">): SessionExecutionAuthority {
    if (!ctx.executionAuthority) {
      throw new Error("This tool requires a Session-bound execution authority.")
    }
    return ctx.executionAuthority
  }
  export interface Info<Parameters extends z.ZodType = z.ZodType, M extends Metadata = Metadata, C extends Context = Context> {
    id: string
    init: (ctx?: InitContext) => Promise<{
      description: string
      parameters: Parameters
      executionMode?: ToolExecutionModeDeclaration
      repeatCallPolicy?: ToolRepeatCallPolicyResolver
      selfCommittedCompletion?: boolean
      previewDirection?: Truncate.Options["direction"]
      previewMaxBytes?: Truncate.Options["maxBytes"]
      previewSamplePath?: Truncate.Options["samplePath"]
      execute(
        args: z.infer<Parameters>,
        ctx: C,
      ): Promise<{
        title: string
        metadata: M
        output: string
        /** Producer-owned summary for oversized structured results. Consumed before delivery. */
        summarize?: Truncate.Options["summarize"]
        /** Logical line count when output escapes inner newlines (e.g. shell JSON receipts). */
        logicalLines?: number
        /** Producer-dropped prefix bytes before truncation so recovery hints stay factual. */
        earlierDroppedBytes?: number
        /** Host-only paths from completed reads, consumed after the outer preview. */
        observedFiles?: string[]
        /** Captured with the page. Publish only when its consumer can receive it. */
        observedRevisions?: { key: string; revision: string }[]
        attachments?: Omit<Message.FilePart, "id" | "sessionID" | "messageID">[]
        sources?: Message.SourcePayload[]
        publications?: import("@/interactive-artifact/schema").InteractiveArtifactRecord[]
        display?: Omit<Message.InteractiveArtifactPart, "id" | "sessionID" | "messageID" | "orderKey">[]
      }>
      formatValidationError?(error: z.ZodError): string
    }>
  }

  export type InferParameters<T extends Info> = T extends Info<infer P> ? z.infer<P> : never

  type PublicationContext = Context & { extra: NonNullable<Context["extra"]> & { toolPartID: string } }

  export function define<Parameters extends z.ZodType, Result extends Metadata>(
    id: "publish_interactive_artifact" | "work_artifact_deliver",
    init: Awaited<ReturnType<Info<Parameters, Result, PublicationContext>["init"]>>,
  ): Info<Parameters, Result, PublicationContext>
  export function define<Parameters extends z.ZodType, Result extends Metadata>(
    id: string,
    init: Info<Parameters, Result>["init"] | Awaited<ReturnType<Info<Parameters, Result>["init"]>>,
  ): Info<Parameters, Result>
  export function define<Parameters extends z.ZodType, Result extends Metadata>(
    id: string,
    init: Info<Parameters, Result>["init"] | Awaited<ReturnType<Info<Parameters, Result>["init"]>>,
  ): Info<Parameters, Result> {
    return {
      id,
      init: async (initCtx) => {
        const toolInfo = init instanceof Function ? await init(initCtx) : init
        const execute = toolInfo.execute
        const wrappedExecute: typeof toolInfo.execute = async (args, ctx) => {
          let parsed: typeof args
          try {
            // The declared field schemas own conversion; literal strings must
            // reach them intact, including values such as "true" and "false".
            parsed = toolInfo.parameters.parse(args)
          } catch (error) {
            if (error instanceof z.ZodError && toolInfo.formatValidationError) {
              throw new Error(toolInfo.formatValidationError(error), { cause: error })
            }
            throw new Error(
              `The ${id} tool was called with invalid arguments: ${toolFailureText(error)}.\nPlease rewrite the input so it satisfies the expected schema.`,
              { cause: error },
            )
          }
          // A bound definition can outlive its owning session, including inside a script.
          if (ctx.executionAuthority) {
            const { sessionID, projectID } = ctx.executionAuthority
            if (sessionID !== ctx.sessionID || projectID !== Instance.project.id) {
              throw new Error("Tool execution authority does not match the current Session and Project.")
            }
            assertSessionNotDeleted(sessionID)
          }
          let result: Awaited<ReturnType<typeof execute>>
          try {
            // Use parsed args (with preprocessed/transformed values) instead of raw args.
            // The AI SDK may pass strings for numbers (e.g. x: "500" instead of x: 500);
            // Zod preprocess/coerce transforms fix these, but only in the parse result.
            result = await materializeToolResultInlineAttachments({
              owner: ctx,
              signal: ctx.abort,
              projectID: () => (typeof ctx.extra?.projectID === "string" ? ctx.extra.projectID : Instance.project.id),
              value: await execute(parsed, ctx),
            })
          } catch (e) {
            // Preserve the caller's exact cancellation. Only normalize other
            // non-Error throws from tools and native addons.
            if (e instanceof Error || (ctx.abort.aborted && Object.is(e, ctx.abort.reason))) throw e
            throw new Error(`Tool ${id} failed: ${toolFailureText(e)}`, { cause: e })
          }
          // Search continuation belongs to the collection. Apply the preview budget
          // independently, including the omission notice and any recovery hint.
          const script = initCtx?.resultConsumer === "script"
          if (script) {
            if (result.metadata.truncated === undefined) result.metadata = { ...result.metadata, truncated: false }
          } else if (result.metadata.truncated === undefined) {
            const earlierDroppedBytes =
              typeof result.earlierDroppedBytes === "number" && result.earlierDroppedBytes > 0
                ? result.earlierDroppedBytes
                : undefined
            const preview = await Truncate.modelResult(
              result,
              {
                sessionID: ctx.sessionID,
                executionAuthority: ctx.executionAuthority,
                direction: toolInfo.previewDirection,
                maxBytes: toolInfo.previewMaxBytes,
                samplePath: toolInfo.previewSamplePath,
                ...(typeof result.logicalLines === "number" ? { logicalLines: result.logicalLines } : {}),
                ...(earlierDroppedBytes !== undefined ? { earlierDroppedBytes } : {}),
              },
              ctx.executionSurface,
            )
            if (
              typeof result.metadata.hasMore === "boolean" &&
              Buffer.byteLength(preview.output) > Truncate.MAX_BYTES
            ) {
              // The shared preview budgets its content. Charge the actual UTF-8 notice and
              // recovery path to the same budget for producer-paged search results.
              const suffix = preview.metadata.outputPath
                ? "\n\n" + toolOutputRecoveryHint(preview.metadata.outputPath)
                : ""
              let budget = Truncate.MAX_BYTES - Buffer.byteLength(suffix)
              while (budget > 0) {
                const text =
                  Truncate.headTailPreview(result.output, { maxBytes: budget, recoverable: !!suffix }) + suffix
                const excess = Buffer.byteLength(text) - Truncate.MAX_BYTES
                if (excess <= 0) {
                  preview.output = text
                  break
                }
                budget -= excess
              }
              if (budget <= 0) throw new Error("Search recovery notice exceeds the model output budget")
            }
            result = { ...result, ...preview }
          }
          if (result.summarize) delete result.summarize
          if (result.logicalLines !== undefined) delete result.logicalLines
          if (result.earlierDroppedBytes !== undefined) delete result.earlierDroppedBytes
          if (!script && result.observedFiles && InstructionPrompt.carriesFileInstructions(id)) {
            const delivered = await InstructionPrompt.deliver(ctx, result.observedFiles, result.output)
            const { observedFiles, ...page } = result
            result = { ...page, output: delivered.output, metadata: { ...page.metadata, ...delivered.metadata } }
          }
          if (id === "read" && result.observedRevisions) {
            const { observedRevisions, ...page } = result
            const { sessionID, messageID } = ctx
            const publish = () => {
              for (const { key, revision } of observedRevisions) FileTime.recordRevision(sessionID, key, revision, messageID)
            }
            // A script consumes the page here, before its next nested write.
            // A streamed read is still tentative until its result is accepted.
            if (ctx.delivery && !script) ctx.delivery.onDelivered(publish)
            else publish()
            const revisions = observedRevisions.map(({ revision }) => revision)
            return { ...page, metadata: { ...page.metadata, revisions } }
          }
          return result
        }
        return {
          ...toolInfo,
          execute: wrappedExecute,
        }
      },
    }
  }
}

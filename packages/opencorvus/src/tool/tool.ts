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
import { Truncate } from "./truncation"
import { createToolExecutionSurface, type ToolExecutionSurface } from "./execution-surface"
import { materializeToolResultInlineAttachments } from "./result-attachment-materialization"
import { Instance } from "@/project/instance"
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
    [key: string]: any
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
    extra?: { [key: string]: any }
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
  export interface Info<Parameters extends z.ZodType = z.ZodType, M extends Metadata = Metadata> {
    id: string
    init: (ctx?: InitContext) => Promise<{
      description: string
      parameters: Parameters
      executionMode?: ToolExecutionModeDeclaration
      repeatCallPolicy?: ToolRepeatCallPolicyResolver
      selfCommittedCompletion?: boolean
      previewDirection?: Truncate.Options["direction"]
      previewSamplePath?: Truncate.Options["samplePath"]
      execute(
        args: z.infer<Parameters>,
        ctx: Context,
      ): Promise<{
        title: string
        metadata: M
        output: string
        /** Producer-owned summary for oversized structured results. Consumed before delivery. */
        summarize?: Truncate.Options["summarize"]
        /** Host-only paths from completed reads, consumed after the outer preview. */
        observedFiles?: string[]
        /** Captured with the page. Publish only when its consumer can receive it. */
        observedRevisions?: { key: string; revision: string }[]
        attachments?: Omit<Message.FilePart, "id" | "sessionID" | "messageID">[]
        sources?: Message.SourcePayload[]
        display?: Omit<Message.InteractiveArtifactPart, "id" | "sessionID" | "messageID" | "orderKey">[]
      }>
      formatValidationError?(error: z.ZodError): string
    }>
  }

  export type InferParameters<T extends Info> = T extends Info<infer P> ? z.infer<P> : never
  export type InferMetadata<T extends Info> = T extends Info<any, infer M> ? M : never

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
          const asError = (e: unknown) => {
            if (e instanceof Error) return e
            return new Error(typeof e === "string" ? e : JSON.stringify(e))
          }
          let parsed: typeof args
          try {
            // The declared field schemas own conversion; literal strings must
            // reach them intact, including values such as "true" and "false".
            parsed = toolInfo.parameters.parse(args)
          } catch (error) {
            if (error instanceof z.ZodError && toolInfo.formatValidationError) {
              throw new Error(toolInfo.formatValidationError(error), { cause: error })
            }
            const err = asError(error)
            throw new Error(
              `The ${id} tool was called with invalid arguments: ${err.message}.\nPlease rewrite the input so it satisfies the expected schema.`,
              { cause: err },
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
              projectID: () => (typeof ctx.extra?.projectID === "string" ? ctx.extra.projectID : Instance.project.id),
              value: await execute(parsed, ctx),
            })
          } catch (e) {
            // Ensure thrown value is always a proper Error object.
            // Some native addons throw non-Error values which causes
            // "TypeError: First argument must be an Error object" in Bun/Node.
            if (e instanceof Error) throw e
            throw new Error(`Tool ${id} failed: ${asError(e).message}`)
          }
          // Producer-owned pages keep their own cursor. A script consumes the
          // actual payload, and its final result gets the model preview once.
          const summarize = result.summarize
          if (summarize) delete result.summarize
          const script = initCtx?.resultConsumer === "script"
          if (script) {
            if (result.metadata.truncated === undefined) result.metadata = { ...result.metadata, truncated: false }
          } else if (result.metadata.truncated === undefined) {
            const preview = await Truncate.output(
              result.output,
              {
                sessionID: ctx.sessionID,
                executionAuthority: ctx.executionAuthority,
                direction: toolInfo.previewDirection,
                samplePath: toolInfo.previewSamplePath,
                summarize,
              },
              ctx.executionSurface,
            )
            result = {
              ...result,
              output: preview.content,
              metadata: {
                ...result.metadata,
                truncated: preview.truncated,
                ...(preview.truncated && preview.outputPath ? { outputPath: preview.outputPath } : {}),
              },
            }
          }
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

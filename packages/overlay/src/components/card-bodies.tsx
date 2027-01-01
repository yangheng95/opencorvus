import { For, Index, Switch, Match, Show, type JSX } from "solid-js"
import type { ToolPart, PartErrorPart, TextPart as TextMessagePart } from "@opencorvus-ai/sdk"
import { isUserTextPart } from "@opencorvus-ai/util/conversation-history"
import {
  LOCAL_FILE_CONTEXT_METADATA_KEY,
  LocalFileContextMetadataSchema,
  RUNTIME_CONTEXT_METADATA_KEY,
  RuntimeContextMetadataSchema,
  type LocalFileContextMetadata,
  type RuntimeContextMetadata,
} from "@opencorvus-ai/transport-protocol"
import type { CardNode } from "../store/card-tree"
import { TextPart } from "./TextPart"
import { InteractionCard } from "./InteractionCard"
import { activeDialogInteractionID } from "./InteractionDialogHost"
import { PermissionRequestContent } from "./PermissionRequestContent"
import { QuestionRequestContent } from "./QuestionRequestContent"
import {
  FilePart,
  isImageFilePart,
  type FilePartMessageRole,
  type FilePartPresentation,
  type MessageFilePart,
} from "./FilePart"
import { shortRelativePath } from "../utils/tool"
import { selectedConversationDirectory } from "../store/board"
import { toolToCardNode } from "../utils/tool-card-node"
import { t } from "../utils/i18n"
import { interactionResponseText } from "../utils/transcript"
import { type CardPart, type InteractionPart, isCardRenderableMessagePartType } from "../utils/message-part"
import { Icon } from "./ui/Icon"
import { Disclosure } from "./ui/Disclosure"
import { InteractiveArtifactPart } from "./InteractiveArtifactPart"
import { SourceParts } from "./SourceParts"
import { isConversationSourcePart, type ConversationSourcePart } from "../utils/conversation-source"
import { ViewportContent } from "./ViewportContent"

function unsupportedPartFallback(part: CardPart) {
  const type = String(part?.type || "")
  if (isCardRenderableMessagePartType(type)) return null
  throw new Error(t("chat.part_unsupported", { type: type || t("chat.part_error_unknown") }))
}

function partErrorSummary(part: PartErrorPart): string {
  const message = String(part?.message || "").trim()
  if (message) return message
  const id = String(part?.id || "").trim()
  return id ? t("chat.part_error_message", { id }) : t("chat.part_error_unknown")
}

function partErrorMeta(part: PartErrorPart): string {
  const originalType = String(part?.originalType || "").trim()
  const originalTool = String(part?.originalTool || "").trim()
  return [originalType ? `type=${originalType}` : "", originalTool ? `tool=${originalTool}` : ""]
    .filter(Boolean)
    .join(" · ")
}

export function workPartKind(part: CardPart): "tool" | "patch" {
  if (part?.type === "patch") return "patch"
  return "tool"
}

function interactionHistoryResponseText(part: InteractionPart): string {
  if (part.phase === "response") return interactionResponseText(part.interaction)
  throw new Error(t("chat.interaction_phase_unknown", { id: part.interaction.id, phase: String(part.phase) }))
}

/** The card has one session lifecycle, but it can contain persisted history
 * from several message turns. Only the final visible part may own its live
 * activity treatment; applying it to every text part makes historical output
 * look as though it is still streaming. */
export function trailingLiveTextPart(parts: CardPart[], streaming?: boolean): TextMessagePart | undefined {
  if (!streaming) return undefined
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]
    const type = String(part?.type || "")
    if (type === "boundary" || type === "reasoning" || type === "step-start" || type === "step-finish") continue
    return part?.type === "text" && String(part?.text || "").trim() ? part : undefined
  }
  return undefined
}

export function RenderableCardPart(props: {
  part: CardPart
  imageGroup: PartCollectionProps["parts"]
  attachmentLabel: (part: MessageFilePart) => string | undefined
  depth: number
  streaming?: boolean
  streamingTextPart?: TextMessagePart
  filePresentation?: FilePartPresentation
  fileMessageRole?: FilePartMessageRole
  userInput?: boolean
  renderNestedCard: (node: CardNode, depth: number) => JSX.Element
}) {
  function variant<K extends CardPart["type"]>(kind: K) {
    const value = props.part
    return value?.type === kind ? (value as Extract<CardPart, { type: K }>) : undefined
  }
  const interaction = () => {
    const value = props.part
    return value?.type === "interaction-permission" || value?.type === "interaction-question" ? value : undefined
  }
  return (
    <Switch fallback={unsupportedPartFallback(props.part)}>
      <Match when={variant("text")?.text?.trim() && variant("text")}>
        {(part) => (
          <div data-quotation-message={part().messageID} data-quotation-session={part().sessionID}>
            <TextPart
              text={part().text || ""}
              streaming={props.streaming && part() === props.streamingTextPart}
              userInput={props.userInput && isUserTextPart(part())}
            />
          </div>
        )}
      </Match>
      <Match when={variant("part-error")}>
        {(part) => (
          <div class="msg-tool-error" data-part-error-id={part().id || undefined}>
            <div>{part().title || t("chat.part_error_title")}</div>
            <div>{partErrorSummary(part())}</div>
            <Show when={partErrorMeta(part())}>{(meta) => <div>{meta()}</div>}</Show>
          </div>
        )}
      </Match>
      <Match when={variant("tool")}>{(part) => props.renderNestedCard(toolToCardNode(part()), props.depth + 1)}</Match>
      <Match when={variant("patch")?.files?.length > 0 && variant("patch")}>
        {(part) => (
          <div class="msg-patch">
            <Icon name="edit" class="msg-patch__icon" />
            <span class="msg-patch__text">
              {(part().files || [])
                .map((f: string) => shortRelativePath(f, selectedConversationDirectory()))
                .join(", ")}
            </span>
          </div>
        )}
      </Match>
      <Match when={variant("file")}>
        {(part) => (
          <ViewportContent estimate={48} filePartID={part().id}>
            <FilePart
              part={part()}
              imageGroup={props.imageGroup}
              presentation={props.filePresentation}
              messageRole={part().fileMessageRole ?? props.fileMessageRole}
              displayLabel={props.attachmentLabel(part())}
            />
          </ViewportContent>
        )}
      </Match>
      <Match when={variant("interactive-artifact")}>
        {(part) => (
          <div class="msg-artifact-anchor" data-artifact-anchor={part().artifactID}>
            <ViewportContent estimate={128}>
              <InteractiveArtifactPart part={part()} />
            </ViewportContent>
          </div>
        )}
      </Match>
      <Match
        when={
          interaction()?.type === "interaction-permission" &&
          interaction().phase !== "pending" &&
          interaction().interaction
        }
      >
        <Show
          when={interaction().phase === "request"}
          fallback={<div class="permission-response">{interactionHistoryResponseText(interaction())}</div>}
        >
          <PermissionRequestContent interaction={interaction().interaction} compact />
        </Show>
      </Match>
      <Match
        when={
          interaction()?.type === "interaction-question" &&
          interaction().phase !== "pending" &&
          interaction().interaction
        }
      >
        <Show
          when={interaction().phase === "request"}
          fallback={
            <div class="question-response">
              <TextPart text={interactionHistoryResponseText(interaction())} />
            </div>
          }
        >
          <QuestionRequestContent interaction={interaction().interaction} />
        </Show>
      </Match>
      <Match
        when={
          (interaction()?.type === "interaction-question" || interaction()?.type === "interaction-permission") &&
          interaction().phase === "pending" &&
          interaction().interaction?.status === "pending" &&
          interaction().interaction
        }
      >
        <Show
          when={activeDialogInteractionID() !== interaction().interaction.id}
          fallback={
            <div class="interaction-card__status" role="status" data-ui="interaction-active-in-dialog">
              {t("interaction.open_in_dialog")}
            </div>
          }
        >
          <InteractionCard interaction={interaction().interaction} />
        </Show>
      </Match>
    </Switch>
  )
}

/** Render a card's user-facing parts and optionally place each chronological
 * execution run behind its own disclosure without introducing a second tool renderer. */

export interface PartCollectionProps {
  parts: CardPart[]
  contextSources: ConversationSourcePart[]
  sourceTools: ReadonlyMap<string, ToolPart>
  attachmentLabel: (part: MessageFilePart) => string | undefined
  depth: number
  streaming?: boolean
  streamingTextPart?: TextMessagePart
  collapseWorkDetails?: boolean
  filePresentation?: FilePartPresentation
  fileMessageRole?: FilePartMessageRole
  userInput?: boolean
  renderNestedCard: (node: CardNode, depth: number) => JSX.Element
  turnArtifacts?: NonNullable<CardNode["turnArtifacts"]>
}

type FileContextRenderRun = {
  kind: "file-context"
  capture: LocalFileContextMetadata
  messageID?: string
  parts: { text: string }[]
}
type RuntimeContextRenderRun = {
  kind: "runtime-context"
  runtime: RuntimeContextMetadata
  messageID?: string
  parts: { text: string }[]
}
type BodyRenderRun =
  | { kind: "source"; parts: ConversationSourcePart[] }
  | { kind: "images"; parts: MessageFilePart[] }
  | { kind: "part"; parts: CardPart[] }
  | FileContextRenderRun
  | RuntimeContextRenderRun

function runtimeContextLabelKey(kind: RuntimeContextMetadata["kind"]) {
  switch (kind) {
    case "calendar":
      return "chat.runtime_context_calendar" as const
    case "project_memory":
      return "chat.runtime_context_project_memory" as const
    case "skills_catalog":
      return "chat.runtime_context_skills_catalog" as const
    case "skills_delta":
      return "chat.runtime_context_skills" as const
    case "continued_user_input":
      return "chat.runtime_context_steered_input" as const
    case "scheduler_execution":
      return "chat.runtime_context_scheduler_execution" as const
  }
}

export function sourceParts(parts: readonly unknown[]): ConversationSourcePart[] {
  return parts.filter(isConversationSourcePart)
}

function bodyRenderRuns(parts: CardPart[], role: FilePartMessageRole | undefined): BodyRenderRun[] {
  const runs: BodyRenderRun[] = []
  for (const part of parts) {
    const previous = runs.at(-1)
    if (role === "user" && isImageFilePart(part)) {
      if (previous?.kind === "images" && previous.parts[0]?.messageID === part.messageID) previous.parts.push(part)
      else runs.push({ kind: "images", parts: [part] })
      continue
    }
    if (isConversationSourcePart(part)) {
      if (previous?.kind === "source") previous.parts.push(part)
      else runs.push({ kind: "source", parts: [part] })
      continue
    }
    if (part?.type === "text" && part.kind === "context" && part.source === "system" && typeof part.text === "string") {
      const capture = LocalFileContextMetadataSchema.safeParse(part.metadata?.[LOCAL_FILE_CONTEXT_METADATA_KEY])
      if (capture.success) {
        if (previous?.kind === "file-context" && previous.messageID === part.messageID &&
          previous.capture.captureID === capture.data.captureID && previous.capture.kind === capture.data.kind) {
          previous.parts.push(part)
        } else {
          runs.push({ kind: "file-context", capture: capture.data, messageID: part.messageID, parts: [part] })
        }
        continue
      }
      const runtime = RuntimeContextMetadataSchema.safeParse(part.metadata?.[RUNTIME_CONTEXT_METADATA_KEY])
      if (runtime.success) {
        if (
          previous?.kind === "runtime-context" &&
          previous.messageID === part.messageID &&
          previous.runtime.kind === runtime.data.kind &&
          previous.runtime.snapshot === runtime.data.snapshot
        ) {
          previous.parts.push(part)
        } else {
          runs.push({ kind: "runtime-context", runtime: runtime.data, messageID: part.messageID, parts: [part] })
        }
        continue
      }
    }
    if (previous?.kind === "part") previous.parts.push(part)
    else runs.push({ kind: "part", parts: [part] })
  }
  return runs
}

export function BodyParts(props: PartCollectionProps) {
  return (
    <Index each={bodyRenderRuns(props.parts, props.fileMessageRole)}>
      {(run) => {
        const body = () => {
          const current = run()
          return current.kind === "part" ? current.parts : undefined
        }
        const images = () => {
          const current = run()
          if (current.kind === "images") return current.parts
        }
        const fileContext = () => {
          const current = run()
          if (current.kind === "file-context") return current
        }
        const runtimeContext = () => {
          const current = run()
          if (current.kind === "runtime-context") return current
        }
        return (
          <Switch>
            <Match when={run().kind === "source"}>
              <SourceParts sources={sourceParts(run().parts)} contextSources={props.contextSources} sourceTools={props.sourceTools} />
            </Match>
            <Match when={images()}>
              {(items) => (
                <div class="chat-bubble__image-strip" data-ui="message-image-attachment-strip">
                  <For each={items()}>
                    {(part) => (
                      <FilePart
                        part={part}
                        thumbnailPartID={part.id}
                        imageGroup={props.parts}
                        presentation="thumbnail"
                        messageRole="user"
                        displayLabel={props.attachmentLabel(part)}
                      />
                    )}
                  </For>
                </div>
              )}
            </Match>
            <Match when={fileContext()}>
              {(context) => (
                <Disclosure.Root class="msg-local-file-context" variant="surface">
                  <Disclosure.Trigger indicatorPosition="end">
                    {t(context().capture.kind === "directory" ? "chat.captured_folder_context" : "chat.captured_file_context")}
                  </Disclosure.Trigger>
                  <Disclosure.Content class="msg-local-file-context__content">
                    <Index each={context().parts}>
                      {(part) => <pre class="msg-local-file-context__text">{part().text}</pre>}
                    </Index>
                  </Disclosure.Content>
                </Disclosure.Root>
              )}
            </Match>
            <Match when={runtimeContext()}>
              {(context) => (
                <Disclosure.Root class="msg-local-file-context" variant="surface">
                  <Disclosure.Trigger indicatorPosition="end">
                    {t(runtimeContextLabelKey(context().runtime.kind))}
                  </Disclosure.Trigger>
                  <Disclosure.Content class="msg-local-file-context__content">
                    <Index each={context().parts}>
                      {(part) => <pre class="msg-local-file-context__text">{part().text}</pre>}
                    </Index>
                  </Disclosure.Content>
                </Disclosure.Root>
              )}
            </Match>
            <Match when={body()}>
              <Index each={body()}>
                {(part) => (
                  <RenderableCardPart
                    part={part()}
                    imageGroup={props.parts}
                    attachmentLabel={props.attachmentLabel}
                    depth={props.depth}
                    streaming={props.streaming}
                    streamingTextPart={props.streamingTextPart}
                    filePresentation={props.filePresentation}
                    fileMessageRole={props.fileMessageRole}
                    userInput={props.userInput}
                    renderNestedCard={props.renderNestedCard}
                  />
                )}
              </Index>
            </Match>
          </Switch>
        )
      }}
    </Index>
  )
}

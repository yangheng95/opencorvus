import { For, Index, Switch, Match, Show, createMemo, type JSX } from "solid-js"
import { Key } from "@solid-primitives/keyed"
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
import type { CardPart, InteractionPart } from "../utils/message-part"
import type { CardNode } from "../store/card-tree"
import { TextPart } from "./TextPart"
import { MarkdownAttachmentFilename } from "./MarkdownDocumentImages"
import { InteractionCard } from "./InteractionCard"
import { PermissionRequestContent } from "./PermissionRequestContent"
import { QuestionRequestContent } from "./QuestionRequestContent"
import {
  FilePart,
  isImageFilePart,
  messageAttachmentDisplayLabel,
  type FilePartMessageRole,
  type FilePartPresentation,
  type MessageFilePart,
} from "./FilePart"
import { describeToolPart, shortRelativePath, toolInputProgress, type ToolDisplayModel } from "../utils/tool"
import { selectedConversationDirectory } from "../store/board"
import { toolToCardNode } from "../utils/tool-card-node"
import { localeTag, t, tc } from "../utils/i18n"
import { interactionResponseText } from "../utils/transcript"
import {
  cardAttachmentFilename,
  isCardRenderableMessagePartType,
  executionDisclosureKey,
  partitionMessagePartRenderRuns,
  structuredResponseDisplayKey,
  type MessagePartRenderRun,
} from "../utils/message-part"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { Disclosure } from "./ui/Disclosure"
import { InteractiveArtifactPart } from "./InteractiveArtifactPart"
import { cardExpanded, setCardExpanded } from "../store/conversation-ui"
import { messageIDsForCardRuns } from "../utils/card-message-run"
import { resolveTurnProcessFold, type CardDisplayGroup } from "../utils/turn-process-fold"
import type { CardStatus } from "../store/card-tree"
import { DelegatedContextDisclosure } from "./DelegatedContextDisclosure"
import { pauseAutoScrollForReading } from "../utils/dom-utils"
import type { ContextKind } from "../utils/message-origin"
import { ConversationTurnArtifactSummary } from "./ConversationTurnArtifactSummary"
import { SourceParts } from "./SourceParts"
import { isProjectImageRead } from "../utils/read-source-images"
import { conversationSourceIdentity, isConversationSourcePart, type ConversationSourcePart } from "../utils/conversation-source"
import { ViewportContent } from "./ViewportContent"
import { InlineToolPart } from "./InlineToolPart"
import { AssistantMessageFailure } from "./AssistantMessageFailure"
import { ToolPayload } from "./ToolPayload"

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

function workPartKind(part: CardPart): "tool" | "patch" {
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
function trailingLiveTextPart(parts: CardPart[], streaming?: boolean): TextMessagePart | undefined {
  if (!streaming) return undefined
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]
    const type = String(part?.type || "")
    if (type === "boundary" || type === "reasoning" || type === "step-start" || type === "step-finish") continue
    return part?.type === "text" && String(part?.text || "").trim() ? part : undefined
  }
  return undefined
}

function RenderableCardPart(props: {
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
          <ViewportContent estimate={48}>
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
          <ViewportContent estimate={128}>
            <InteractiveArtifactPart part={part()} />
          </ViewportContent>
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
        <InteractionCard interaction={interaction().interaction} />
      </Match>
    </Switch>
  )
}

/** Render a card's user-facing parts and optionally place each chronological
 * execution run behind its own disclosure without introducing a second tool renderer. */

interface PartCollectionProps {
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
  }
}

function sourceParts(parts: readonly unknown[]): ConversationSourcePart[] {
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

function BodyParts(props: PartCollectionProps) {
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

function toolIdentityDetail(tool: ToolDisplayModel): string {
  // Incomplete streamed arguments belong to the expanded payload, not the
  // invocation identity. The existing pending status describes this phase.
  if (tool.status === "pending") return ""
  return tool.detail.toLowerCase() === tool.name.toLowerCase() ? "" : tool.detail
}

function toolIdentitySummary(tool: ToolDisplayModel): string {
  return [tool.label, toolIdentityDetail(tool)].filter(Boolean).join(t("card.meta_separator"))
}

function ExecutionToolIdentity(props: {
  tool: ToolDisplayModel
  commandCodeInStatus?: boolean
  hideLeadingIcon?: boolean
}) {
  const detail = () => props.commandCodeInStatus && props.tool.command !== undefined
    ? props.tool.command.input
    : toolIdentityDetail(props.tool)
  return (
    <>
      <Show when={!props.hideLeadingIcon}>
        <span class="msg-work-details__tool-icon" aria-hidden="true">
          <Icon name={props.tool.icon} size="compact" />
        </span>
      </Show>
      <span class="msg-transcript-disclosure__label msg-work-details__tool-name">{props.tool.label}</span>
      <Show when={detail()}>
        <span class="msg-disclosure-dot" aria-hidden="true" />
        <span class="msg-work-details__tool-detail" data-tool={props.tool.name} data-status={props.tool.status}>{detail()}</span>
      </Show>
    </>
  )
}

function ExecutionEventRun(props: PartCollectionProps) {
  let section!: HTMLElement
  const key = createMemo(() => executionDisclosureKey(props.parts))
  const expanded = () => cardExpanded(key(), false)
  const directory = selectedConversationDirectory
  const tools = createMemo(() =>
    props.parts.map((part) => describeToolPart(part, directory())).filter((tool) => tool !== null),
  )
  // Identity follows chronology; an earlier pending call must not rename the
  // latest call. Activity and errors still represent every result in the run.
  const latest = () => tools().at(-1)
  const multiple = () => tools().length > 1
  const number = (count: number) => count.toLocaleString(localeTag())
  const total = () => multiple() ? t("card.activity.tools", { count: number(tools().length) }) : ""
  const active = () => props.streaming && tools().some((tool) => tool.status === "pending" || tool.status === "running")
  const statuses = createMemo(() => {
    const entries: { kind: string; text: string }[] = []
    // A single stopped command already names the reason next to its observed exit code.
    if (!multiple() && latest()?.command?.termination) return entries
    function add(kind: string, calls: ToolDisplayModel[], label: (count: string) => string) {
      if (!calls.length) return
      const status = label(number(calls.length))
      const owner = calls.length === 1 && calls[0] !== latest() ? calls[0] : undefined
      if (!owner) {
        entries.push({ kind, text: status })
        return
      }
      const tool = tools().some((entry) => entry !== owner && entry.label === owner.label)
        ? t("tool.group_action_position", { position: number(tools().indexOf(owner) + 1) })
        : owner.label
      entries.push({ kind, text: t("tool.group_status_owner", { status, tool }) })
    }

    const pending = tools().filter((tool) => tool.status === "pending")
    add("pending", pending, (count) => toolInputProgress(
      t("tool.group_receiving_input", { count }),
      pending.reduce((sum, tool) => sum + (tool.pendingInputChars ?? 0), 0),
    ))
    add("running", tools().filter((tool) => tool.status === "running"), (count) => t("tool.group_running", { count }))
    const errors = tools().filter((tool) => tool.status === "error")
    add("error", errors.filter((tool) => tool.command?.termination === "timeout"), (count) => t("tool.group_timeouts", { count }))
    add("error", errors.filter((tool) => tool.command?.termination !== "timeout"), (count) => t("tool.group_errors", { count }))
    add("cancelled", tools().filter((tool) => tool.status === "cancelled"), (count) => t("tool.group_cancelled", { count }))
    add("skipped", tools().filter((tool) => tool.status === "skipped"), (count) => t("tool.group_skipped", { count }))
    add("nonzero", tools().filter((tool) => tool.command?.nonzeroProgramExit),
      (count) => t("tool.group_nonzero_exit", { count }))
    return entries
  })
  const summary = () => {
    const tool = latest()
    if (!tool) return t("transcript.execution_patch", { count: props.parts.length })
    const identity = toolIdentitySummary(tool)
    const labels = statuses().map(({ text }) => text)
    if (!multiple()) return [identity, ...labels].join(t("card.meta_separator"))
    return [total(), ...labels, labels.length ? t("tool.group_latest", { action: identity }) : identity].join(t("card.meta_separator"))
  }
  const Status = () => (
    <Show when={statuses().length}>
      <span class="msg-disclosure-dot" aria-hidden="true" />
      <span class="msg-work-details__status">
        <Index each={statuses()}>
          {(entry) => <span data-status={entry().kind}>{entry().text}</span>}
        </Index>
      </span>
    </Show>
  )
  return (
    <section
      ref={section}
      class="msg-work-details"
      data-expanded={expanded() ? "true" : "false"}
      data-multiple-tools={multiple() ? "true" : undefined}
      data-active={active() ? "true" : undefined}
    >
      <Button
        type="button"
        variant="ghost"
        size="mini"
        tone="neutral"
        data-chrome="text-disclosure"
        data-ui="work-details-toggle"
        aria-expanded={expanded()}
        aria-label={summary()}
        onClick={(event) => {
          if (!expanded()) pauseAutoScrollForReading(event.currentTarget, section)
          setCardExpanded(key(), !expanded())
        }}
      >
        <span class="msg-disclosure-leading msg-work-details__tool-icon" aria-hidden="true">
          <Icon name={latest()?.icon ?? "edit"} size="compact" />
        </span>
        <Show when={multiple()}>
          <span class="msg-work-details__count">{total()}</span>
          <Status />
          <span class={statuses().length ? "msg-work-details__divider" : "msg-disclosure-dot"} aria-hidden="true" />
        </Show>
        <Show when={latest()} fallback={<span class="msg-transcript-disclosure__label">{summary()}</span>}>
          {(tool) => <ExecutionToolIdentity tool={tool()} hideLeadingIcon />}
        </Show>
        <Show when={!multiple()}><Status /></Show>
        <span class="msg-disclosure-chevron" aria-hidden="true">
          <Icon name="chevron" size="compact" />
        </span>
      </Button>
      <Show when={expanded()}>
        <div class="msg-work-details__body">
          <Index each={props.parts}>
            {(part) => {
              const tool = createMemo(() => {
                const value = part()
                if (value.type !== "tool") return
                const display = describeToolPart(value, directory())
                return display && { ...display, part: value }
              })
              return (
                <div
                  class="msg-work-details__event"
                  data-event-kind={workPartKind(part())}
                  data-status={tool()?.status}
                  data-message-id={part().messageID || undefined}
                >
                  <Show
                    when={tool()}
                    fallback={
                      <Show when={isConversationSourcePart(part())} fallback={
                        <RenderableCardPart
                          part={part()}
                          imageGroup={props.parts}
                          attachmentLabel={props.attachmentLabel}
                          depth={props.depth}
                          streaming={props.streaming}
                          filePresentation={props.filePresentation}
                          fileMessageRole={props.fileMessageRole}
                          userInput={props.userInput}
                          renderNestedCard={props.renderNestedCard}
                        />
                      }>
                        <SourceParts sources={sourceParts([part()])} contextSources={props.contextSources} sourceTools={props.sourceTools} />
                      </Show>
                    }
                  >
                    {(display) => (
                      <>
                        <Show when={props.parts.length > 1}>
                          <div class="msg-work-details__event-header">
                            <ExecutionToolIdentity tool={display()} commandCodeInStatus />
                            <span
                              class="msg-work-details__status"
                              data-status={display().status}
                              data-command-exit={display().command?.nonzeroProgramExit ? "nonzero" : undefined}
                            >
                              <Show
                                when={display().status === "completed" && !display().command}
                                fallback={toolInputProgress(display().statusLabel, display().pendingInputChars)}
                              >
                                <Icon
                                  name="status-completed"
                                  class="msg-tool-complete"
                                  size="compact"
                                  ariaLabel={t("task.status.completed")}
                                  decorative={false}
                                />
                              </Show>
                            </span>
                          </div>
                        </Show>
                        <div class="msg-work-details__event-content">
                          <InlineToolPart
                            part={display().part}
                            sources={props.contextSources}
                            mode="body"
                            headerDetail={props.parts.length > 1 ? toolIdentityDetail(display()) : undefined}
                          />
                        </div>
                      </>
                    )}
                  </Show>
                </div>
              )
            }}
          </Index>
        </div>
      </Show>
    </section>
  )
}

function ExecutionOverview(props: PartCollectionProps) {
  const key = createMemo(() => executionDisclosureKey(props.parts))
  const summary = createMemo(() => {
    if (cardExpanded(key(), false)) return
    const seen = new Set<string>()
    const repeated: string[] = []
    const sources = sourceParts(props.parts).filter((source) => {
      // A repeated read of the same file is one location in the overview.
      // Saved excerpts and images retain their individual read identities.
      if (source.type !== "source-file" || !source.sessionID || !source.sourceId || !source.path ||
          source.snippet !== undefined || isProjectImageRead(source)) return true
      const location = JSON.stringify([
        source.sessionID, source.sourceId, source.path, source.range, source.origin, source.provider, source.title,
      ])
      if (seen.has(location)) {
        repeated.push(conversationSourceIdentity(source))
        return false
      }
      seen.add(location)
      return true
    })
    return { sources, repeated }
  })
  return (
    <div class="msg-execution-overview"
      data-turn-process-key={summary()?.repeated.length ? key() : undefined}
      data-turn-process-source-identities={summary()?.repeated.length ? JSON.stringify(summary()?.repeated) : undefined}>
      <ExecutionEventRun {...props} />
      <Show when={summary()?.sources.length}>
        <SourceParts sources={summary()!.sources} contextSources={props.contextSources} sourceTools={props.sourceTools} />
      </Show>
    </div>
  )
}

function ChronologicalCollapsedParts(props: PartCollectionProps & { runs: MessagePartRenderRun[] }) {
  const runs = createMemo(() => {
    const output: MessagePartRenderRun[] = []
    for (const run of props.runs) {
      const previous = output.at(-1)
      if (previous?.kind === "execution" && run.kind === "body" && run.parts.every(isConversationSourcePart)) {
        previous.parts.push(...run.parts)
      } else output.push({ ...run, parts: [...run.parts] })
    }
    return output
  })
  return (
    <Index each={runs()}>
      {(run) => (
        <Show when={run().kind === "execution"} fallback={<BodyParts {...props} parts={run().parts} />}>
          <ExecutionOverview {...props} parts={run().parts} />
        </Show>
      )}
    </Index>
  )
}

function PartCollection(props: PartCollectionProps) {
  // Only image-only attachments precede the prompt. Mixed attachments stay
  // in place, with adjacent images sharing a row and the whole message gallery.
  const body = createMemo(() => {
    if (props.fileMessageRole !== "user") return props.parts
    const files = props.parts.filter((part) => part.type === "file")
    if (!files.length || !files.every(isImageFilePart)) return props.parts
    return [...files, ...props.parts.filter((part) => part.type !== "file")]
  })
  const runs = createMemo(() => partitionMessagePartRenderRuns(body(), Boolean(props.collapseWorkDetails)))

  return (
    <Show when={Boolean(props.collapseWorkDetails)} fallback={<BodyParts {...props} parts={body()} />}>
      <ChronologicalCollapsedParts {...props} parts={body()} runs={runs()} />
    </Show>
  )
}

function StructuredResponses(props: { messageID: string; structuredResponses?: CardNode["structuredResponses"] }) {
  return (
    <Key each={(props.structuredResponses || []).filter((response) => response.messageID === props.messageID)} by="messageID">
      {(response) => <ToolPayload
        stateKey={structuredResponseDisplayKey(response().messageID)}
        messageID={response().messageID}
        label={t("chat.structured_response")}
        value={response().text}
      />}
    </Key>
  )
}

function DelegatedContextParts(
  props: PartCollectionProps & {
    messageID: string
    contextKind?: ContextKind
    structuredResponses?: CardNode["structuredResponses"]
  },
) {
  return (
    <DelegatedContextDisclosure
      id={`delegated-context:message:${props.messageID}`}
      kind={
        props.contextKind === "compaction" || props.contextKind === "automation"
          ? props.contextKind
          : props.parts.some((part) => part.type === "text" && part.kind === "control")
            ? "control"
            : "message"
      }
    >
      <PartCollection {...props} />
      <StructuredResponses {...props} />
    </DelegatedContextDisclosure>
  )
}

export interface CardTurnProcessMeta {
  cardID: string
  status?: CardStatus
  terminalReason?: string
  isUser?: boolean
  durationText?: string
}

function RenderDisplayGroupList(props: PartCollectionProps & {
  groups: CardDisplayGroup[]
  collapsedContexts?: CardNode["collapsedContexts"]
  messageFailures?: CardNode["messageFailures"]
  structuredResponses?: CardNode["structuredResponses"]
}) {
  return (
    <Key each={props.groups} by={(group) => group.runs[0]!.key}>
      {(group) => (
        <Show
          when={group().execution}
          fallback={
            <Index each={group().runs}>
              {(run) => (
                <section class="card-message-run" data-message-ids={JSON.stringify(messageIDsForCardRuns([run()]))}>
                  <Show
                    when={run().collapsedContext}
                    fallback={<>
                      <PartCollection {...props} parts={run().parts} />
                      <StructuredResponses messageID={run().messageID} structuredResponses={props.structuredResponses} />
                    </>}
                  >
                    <DelegatedContextParts
                      {...props}
                      parts={run().parts}
                      messageID={run().messageID}
                      contextKind={props.collapsedContexts?.find((entry) => entry.messageID === run().messageID)?.kind}
                    />
                  </Show>
                  <Key each={(props.messageFailures || []).filter((failure) => failure.messageID === run().messageID)} by="messageID">
                    {(failure) => <AssistantMessageFailure {...failure()} />}
                  </Key>
                  <Index each={(props.turnArtifacts || []).filter((summary) => summary.messageID === run().messageID)}>
                    {(summary) => <ConversationTurnArtifactSummary summary={summary()} />}
                  </Index>
                </section>
              )}
            </Index>
          }
        >
          <div class="card-message-run card-message-run--execution" data-message-ids={JSON.stringify(messageIDsForCardRuns(group().runs))}>
            <ExecutionOverview
              {...props}
              parts={group().runs.flatMap((run) => run.parts)}
            />
          </div>
        </Show>
      )}
    </Key>
  )
}

/** Render a card without splitting transcript ownership. Context delegation
 * changes only the default disclosure state of the matching message runs. */
export function CardParts(props: Omit<PartCollectionProps, "contextSources" | "sourceTools" | "attachmentLabel"> & {
  collapsedContexts?: CardNode["collapsedContexts"]
  messageFailures?: CardNode["messageFailures"]
  structuredResponses?: CardNode["structuredResponses"]
  turnProcess?: CardTurnProcessMeta
}) {
  const displayParts = createMemo(() => props.parts)
  const contextSources = createMemo(() => sourceParts(displayParts()))
  const sourceTools = createMemo(() => {
    const tools = new Map<string, ToolPart>()
    if (contextSources().some(isProjectImageRead)) {
      for (const part of displayParts()) if (part.type === "tool") tools.set(part.id, part)
    }
    return tools
  })
  const attachmentLabel = (part: MessageFilePart) => messageAttachmentDisplayLabel(part, props.parts)
  const streamingTextPart = createMemo(() => trailingLiveTextPart(displayParts(), props.streaming))
  const turnFold = createMemo(() =>
    resolveTurnProcessFold({
      cardID: props.turnProcess?.cardID,
      status: props.turnProcess?.status,
      terminalReason: props.turnProcess?.terminalReason,
      isUser: props.turnProcess?.isUser,
      parts: props.parts,
      collapsedContextMessageIDs: props.collapsedContexts?.map((entry) => entry.messageID),
      turnArtifacts: props.turnArtifacts,
      messageFailures: props.messageFailures,
      structuredResponses: props.structuredResponses,
      collapseWorkDetails: props.collapseWorkDetails,
    }),
  )
  const processOpen = () => {
    const fold = turnFold()
    return fold.foldable ? cardExpanded(fold.foldKey, false) : true
  }
  const turnProcessLabel = () => {
    const duration = props.turnProcess?.durationText?.trim()
    if (duration) return t("chat.turn_process.worked_duration", { duration })
    const count = turnFold().stepCount
    if (count > 0) return tc("chat.turn_process.worked_steps", count, { count })
    return t("chat.turn_process.worked")
  }
  return (
    <MarkdownAttachmentFilename.Provider value={(url, label) => cardAttachmentFilename(displayParts(), url, label)}>
      <Show when={turnFold().foldable}>
        <section
          class="turn-process"
          data-ui="turn-process"
          data-open={processOpen() ? "true" : "false"}
          data-turn-process-key={turnFold().foldKey}
          data-turn-process-message-ids={JSON.stringify(turnFold().processMessageIDs)}
          data-turn-process-source-identities={JSON.stringify(turnFold().processSourceIdentities)}
          data-turn-process-tool-calls={turnFold().toolCallCount}
          data-turn-process-steps={turnFold().stepCount}
        >
          <button
            type="button"
            class="turn-process__toggle"
            data-ui="turn-process-toggle"
            aria-expanded={processOpen()}
            aria-label={`${turnProcessLabel()} · ${t(processOpen() ? "chat.turn_process.toggle_collapse" : "chat.turn_process.toggle_expand")}`}
            onClick={() => setCardExpanded(turnFold().foldKey, !processOpen())}
          >
            <span class="turn-process__label">{turnProcessLabel()}</span>
            <span class="turn-process__chevron" aria-hidden="true">
              <Icon name="chevron" size="compact" />
            </span>
          </button>
          <Show when={processOpen()}>
            <div class="turn-process__body">
              <RenderDisplayGroupList
                {...props}
                groups={turnFold().processGroups}
                contextSources={contextSources()}
                sourceTools={sourceTools()}
                attachmentLabel={attachmentLabel}
                streamingTextPart={streamingTextPart()}
              />
            </div>
          </Show>
        </section>
      </Show>
      <RenderDisplayGroupList
        {...props}
        groups={turnFold().answerGroups}
        contextSources={contextSources()}
        sourceTools={sourceTools()}
        attachmentLabel={attachmentLabel}
        streamingTextPart={streamingTextPart()}
      />
    </MarkdownAttachmentFilename.Provider>
  )
}

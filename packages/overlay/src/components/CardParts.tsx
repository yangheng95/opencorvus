import { For, Index, Switch, Match, Show, createMemo, type JSX } from "solid-js"
import { Key } from "@solid-primitives/keyed"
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
  isCollapsedExecutionMessagePart,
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
import { conversationSourceIdentity, isConversationSourcePart, type ConversationSourcePart } from "../utils/conversation-source"
import { InlineToolPart } from "./InlineToolPart"
import { AssistantMessageFailure } from "./AssistantMessageFailure"
import { ToolPayload } from "./ToolPayload"

function unsupportedPartFallback(part: any) {
  const type = String(part?.type || "")
  if (isCardRenderableMessagePartType(type)) return null
  throw new Error(`CardParts unsupported part type: ${type || "<missing>"}`)
}

function partErrorSummary(part: any): string {
  const message = String(part?.message || "").trim()
  if (message) return message
  const id = String(part?.id || "").trim()
  return id ? t("chat.part_error_message", { id }) : t("chat.part_error_unknown")
}

function partErrorMeta(part: any): string {
  const originalType = String(part?.originalType || "").trim()
  const originalTool = String(part?.originalTool || "").trim()
  return [originalType ? `type=${originalType}` : "", originalTool ? `tool=${originalTool}` : ""]
    .filter(Boolean)
    .join(" · ")
}

function workPartKind(part: any): "tool" | "patch" {
  if (part?.type === "patch") return "patch"
  return "tool"
}

function interactionHistoryResponseText(part: any): string {
  if (part.phase === "response") return interactionResponseText(part.interaction)
  throw new Error(`interaction ${part.interaction.id} has unknown history phase ${String(part.phase)}`)
}

/** The card has one session lifecycle, but it can contain persisted history
 * from several message turns. Only the final visible part may own its live
 * activity treatment; applying it to every text part makes historical output
 * look as though it is still streaming. */
function trailingLiveTextPart(parts: any[], streaming?: boolean): any | undefined {
  if (!streaming) return undefined
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]
    const type = String(part?.type || "")
    if (type === "boundary" || type === "reasoning" || type === "step-start" || type === "step-finish") continue
    return type === "text" && String(part?.text || "").trim() ? part : undefined
  }
  return undefined
}

function RenderableCardPart(props: {
  part: any
  attachmentLabel: (part: MessageFilePart) => string | undefined
  depth: number
  streaming?: boolean
  streamingTextPart?: any
  filePresentation?: FilePartPresentation
  fileMessageRole?: FilePartMessageRole
  renderNestedCard: (node: CardNode, depth: number) => JSX.Element
}) {
  const part = () => props.part
  return (
    <Switch fallback={unsupportedPartFallback(part())}>
      <Match when={part()?.type === "text" && (part().text || "").trim()}>
        <div data-quotation-message={part().messageID} data-quotation-session={part().sessionID}>
          <TextPart text={part().text || ""} streaming={props.streaming && part() === props.streamingTextPart} />
        </div>
      </Match>
      <Match when={part()?.type === "part-error"}>
        <div class="msg-tool-error" data-part-error-id={part().id || undefined}>
          <div>{part().title || t("chat.part_error_title")}</div>
          <div>{partErrorSummary(part())}</div>
          <Show when={partErrorMeta(part())}>{(meta) => <div>{meta()}</div>}</Show>
        </div>
      </Match>
      <Match when={part()?.type === "tool"}>{props.renderNestedCard(toolToCardNode(part()), props.depth + 1)}</Match>
      <Match when={part()?.type === "patch" && (part().files || []).length > 0}>
        <div class="msg-patch">
          <Icon name="edit" class="msg-patch__icon" />
          <span class="msg-patch__text">
            {(part().files || []).map((f: string) => shortRelativePath(f, selectedConversationDirectory())).join(", ")}
          </span>
        </div>
      </Match>
      <Match when={part()?.type === "file"}>
        <FilePart
          part={part()}
          presentation={props.filePresentation}
          messageRole={part().fileMessageRole ?? props.fileMessageRole}
          displayLabel={props.attachmentLabel(part())}
        />
      </Match>
      <Match when={part()?.type === "interactive-artifact"}>
        <InteractiveArtifactPart part={part()} />
      </Match>
      <Match
        when={
          part()?.type === "interaction-permission" && part().phase !== "pending" && part().interaction
        }
      >
        <Show when={part().phase === "request"} fallback={
          <div class="permission-response">{interactionHistoryResponseText(part())}</div>
        }>
          <PermissionRequestContent interaction={part().interaction} compact />
        </Show>
      </Match>
      <Match
        when={
          part()?.type === "interaction-question" &&
          part().phase !== "pending" &&
          part().interaction
        }
      >
        <Show when={part().phase === "request"} fallback={
          <div class="question-response"><TextPart text={interactionHistoryResponseText(part())} /></div>
        }>
          <QuestionRequestContent interaction={part().interaction} />
        </Show>
      </Match>
      <Match
        when={
          (part()?.type === "interaction-question" || part()?.type === "interaction-permission") &&
          part().phase === "pending" && part().interaction?.status === "pending" && part().interaction
        }
      >
        <InteractionCard interaction={part().interaction} />
      </Match>
    </Switch>
  )
}

/** Render a card's user-facing parts and optionally place each chronological
 * execution run behind its own disclosure without introducing a second tool renderer. */
interface PartCollectionProps {
  parts: any[]
  contextSources: ConversationSourcePart[]
  attachmentLabel: (part: MessageFilePart) => string | undefined
  depth: number
  streaming?: boolean
  streamingTextPart?: any
  collapseWorkDetails?: boolean
  filePresentation?: FilePartPresentation
  fileMessageRole?: FilePartMessageRole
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
  | { kind: "part"; parts: any[] }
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

function sourceParts(parts: any[]) {
  return parts.filter(isConversationSourcePart)
}

function bodyRenderRuns(parts: any[]): BodyRenderRun[] {
  const runs: BodyRenderRun[] = []
  for (const part of parts) {
    const previous = runs.at(-1)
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
    <Index each={bodyRenderRuns(props.parts)}>
      {(run) => {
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
              <SourceParts sources={sourceParts(run().parts)} contextSources={props.contextSources} />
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
            <Match when={run().kind === "part"}>
              <Index each={run().parts}>
                {(part) => (
                  <RenderableCardPart
                    part={part()}
                    attachmentLabel={props.attachmentLabel}
                    depth={props.depth}
                    streaming={props.streaming}
                    streamingTextPart={props.streamingTextPart}
                    filePresentation={props.filePresentation}
                    fileMessageRole={props.fileMessageRole}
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
    ? props.tool.command
    : toolIdentityDetail(props.tool)
  return (
    <>
      <Show when={!props.hideLeadingIcon}>
        <span class="msg-work-details__tool-icon" aria-hidden="true">
          <Icon name={props.tool.icon} size="compact" />
        </span>
      </Show>
      <span class="msg-transcript-disclosure__label msg-work-details__tool-name" title={props.tool.name}>{props.tool.label}</span>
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
  const pendingCount = () => tools().filter((tool) => tool.status === "pending").length
  const runningCount = () => tools().filter((tool) => tool.status === "running").length
  const activeCount = () => pendingCount() + runningCount()
  const errorCount = () => tools().filter((tool) => tool.status === "error").length
  const cancelledCount = () => tools().filter((tool) => tool.status === "cancelled").length
  const skippedCount = () => tools().filter((tool) => tool.status === "skipped").length
  const nonzeroExitCount = () => tools().filter((tool) => tool.commandExitCode !== undefined && tool.commandExitCode !== 0).length
  const number = (count: number) => count.toLocaleString(localeTag())
  const pendingLabel = createMemo(() => {
    const count = pendingCount()
    if (!count) return ""
    const chars = tools().reduce((total, tool) => total + (tool.pendingInputChars ?? 0), 0)
    return toolInputProgress(t("tool.group_receiving_input", { count: number(count) }), chars)
  })
  const active = () => Boolean(props.streaming && activeCount() > 0)
  const hasVisibleStatus = () => Boolean(pendingCount() || runningCount() || errorCount() || cancelledCount() || skippedCount() || nonzeroExitCount())
  const summary = () => [
    tools().length > 1 ? t("card.activity.tools", { count: number(tools().length) }) : "",
    latest() ? toolIdentitySummary(latest()!) : t("transcript.execution_patch", { count: props.parts.length }),
    pendingLabel(),
    runningCount() ? t("tool.group_running", { count: number(runningCount()) }) : "",
    errorCount() ? t("tool.group_errors", { count: number(errorCount()) }) : "",
    cancelledCount() ? t("tool.group_cancelled", { count: number(cancelledCount()) }) : "",
    skippedCount() ? t("tool.group_skipped", { count: number(skippedCount()) }) : "",
    nonzeroExitCount() ? t("tool.group_nonzero_exit", { count: number(nonzeroExitCount()) }) : "",
  ].filter(Boolean).join(t("card.meta_separator"))
  return (
    <section
      ref={section}
      class="msg-work-details"
      data-expanded={expanded() ? "true" : "false"}
      data-multiple-tools={tools().length > 1 ? "true" : undefined}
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
        title={summary()}
        onClick={(event) => {
          if (!expanded()) pauseAutoScrollForReading(event.currentTarget, section)
          setCardExpanded(key(), !expanded())
        }}
      >
        <span class="msg-disclosure-leading msg-work-details__tool-icon" aria-hidden="true">
          <Icon name={latest()?.icon ?? "edit"} size="compact" />
        </span>
        <Show when={tools().length > 1}>
          <span class="msg-work-details__count">{t("card.activity.tools", { count: number(tools().length) })}</span>
          <span class="msg-disclosure-dot" aria-hidden="true" />
        </Show>
        <Show when={latest()} fallback={<span class="msg-transcript-disclosure__label">{summary()}</span>}>
          {(tool) => <ExecutionToolIdentity tool={tool()} hideLeadingIcon />}
        </Show>
        <Show when={hasVisibleStatus()}>
          <span class="msg-disclosure-dot" aria-hidden="true" />
          <span class="msg-work-details__status">
            <Show when={pendingCount()}>
              <span data-status="pending">{pendingLabel()}</span>
            </Show>
            <Show when={runningCount()}>
              <span data-status="running">{t("tool.group_running", { count: number(runningCount()) })}</span>
            </Show>
            <Show when={errorCount()}>
              <span data-status="error">{t("tool.group_errors", { count: number(errorCount()) })}</span>
            </Show>
            <Show when={cancelledCount()}>
              <span>{t("tool.group_cancelled", { count: number(cancelledCount()) })}</span>
            </Show>
            <Show when={skippedCount()}>
              <span>{t("tool.group_skipped", { count: number(skippedCount()) })}</span>
            </Show>
            <Show when={nonzeroExitCount()}>
              <span data-command-exit="nonzero">{t("tool.group_nonzero_exit", { count: number(nonzeroExitCount()) })}</span>
            </Show>
          </span>
        </Show>
        <span class="msg-disclosure-chevron" aria-hidden="true">
          <Icon name="chevron" size="compact" />
        </span>
      </Button>
      <Show when={expanded()}>
        <div class="msg-work-details__body">
          <Index each={props.parts}>
            {(part) => {
              const tool = createMemo(() => describeToolPart(part(), directory()))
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
                          attachmentLabel={props.attachmentLabel}
                          depth={props.depth}
                          streaming={props.streaming}
                          filePresentation={props.filePresentation}
                          fileMessageRole={props.fileMessageRole}
                          renderNestedCard={props.renderNestedCard}
                        />
                      }>
                        <SourceParts sources={[part()]} contextSources={props.contextSources} />
                      </Show>
                    }
                  >
                    {(display) => (
                      <>
                        <Show when={props.parts.length > 1}>
                          <div
                            class="msg-work-details__event-header"
                            title={toolIdentitySummary(display())}
                          >
                            <ExecutionToolIdentity tool={display()} commandCodeInStatus />
                            <span
                              class="msg-work-details__status"
                              data-status={display().status}
                              data-command-exit={display().commandExitCode !== undefined && display().commandExitCode !== 0 ? "nonzero" : undefined}
                            >
                              <Show
                                when={display().status === "completed" && display().commandExitCode === undefined}
                                fallback={toolInputProgress(display().statusLabel, display().pendingInputChars)}
                              >
                                <Icon
                                  name="status-completed"
                                  class="msg-tool-complete"
                                  size="compact"
                                  title={t("task.status.completed")}
                                  decorative={false}
                                />
                              </Show>
                            </span>
                          </div>
                        </Show>
                        <div class="msg-work-details__event-content">
                          <InlineToolPart
                            part={part()}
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
      // Excerpts and individual events keep their own historical identities.
      if (source.type !== "source-file" || !source.sessionID || !source.sourceId || !source.path || source.snippet !== undefined) return true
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
        <SourceParts sources={summary()!.sources} contextSources={props.contextSources} />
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
  // A bubble can contain several user messages. Group images only within
  // their own message, keeping mixed attachments in the submitted order.
  const images = createMemo(() => {
    if (props.fileMessageRole !== "user") return []
    const files = props.parts.filter((part) => part.type === "file")
    return files.every(isImageFilePart) ? files : []
  })
  const body = createMemo(() => images().length ? props.parts.filter((part) => part.type !== "file") : props.parts)
  const runs = createMemo(() => partitionMessagePartRenderRuns(body(), Boolean(props.collapseWorkDetails)))

  return (
    <>
      <Show when={images().length}>
        <div class="chat-bubble__image-strip" data-ui="message-image-attachment-strip">
          <For each={images()}>
            {(part) => <FilePart part={part} presentation="thumbnail" messageRole="user" displayLabel={props.attachmentLabel(part)} />}
          </For>
        </div>
      </Show>
      <Show when={Boolean(props.collapseWorkDetails)} fallback={<BodyParts {...props} parts={body()} />}>
        <ChronologicalCollapsedParts {...props} parts={body()} runs={runs()} />
      </Show>
    </>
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
export function CardParts(props: Omit<PartCollectionProps, "contextSources" | "attachmentLabel"> & {
  collapsedContexts?: CardNode["collapsedContexts"]
  messageFailures?: CardNode["messageFailures"]
  structuredResponses?: CardNode["structuredResponses"]
  turnProcess?: CardTurnProcessMeta
}) {
  const displayParts = createMemo(() => props.parts)
  const contextSources = createMemo(() => sourceParts(displayParts()))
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
    <MarkdownAttachmentFilename.Provider value={(url) => cardAttachmentFilename(displayParts(), url)}>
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
        attachmentLabel={attachmentLabel}
        streamingTextPart={streamingTextPart()}
      />
    </MarkdownAttachmentFilename.Provider>
  )
}

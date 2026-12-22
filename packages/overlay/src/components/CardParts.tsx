import { Index, Show, createMemo } from "solid-js"
import { Key } from "@solid-primitives/keyed"
import type { ToolPart } from "@opencorvus-ai/sdk"
import type { CardNode, CardStatus } from "../store/card-tree"
import { MarkdownAttachmentFilename } from "./MarkdownDocumentImages"
import { isImageFilePart, messageAttachmentDisplayLabel, type MessageFilePart } from "./FilePart"
import { describeToolPart, toolInputProgress, type ToolDisplayModel } from "../utils/tool"
import { selectedConversationDirectory } from "../store/board"
import { localeTag, t, tc } from "../utils/i18n"
import {
  cardAttachmentFilename, executionDisclosureKey, executionToolDisclosureKey, partitionMessagePartRenderRuns, structuredResponseDisplayKey,
  type MessagePartRenderRun,
} from "../utils/message-part"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import {
  cardExpanded,
  conversationDisclosureExpanded,
  setCardExpanded,
  setConversationDisclosureExpanded,
} from "../store/conversation-ui"
import { messageIDsForCardRuns } from "../utils/card-message-run"
import { resolveTurnProcessFold, type CardDisplayGroup } from "../utils/turn-process-fold"
import { DelegatedContextDisclosure } from "./DelegatedContextDisclosure"
import { pauseAutoScrollForReading } from "../utils/dom-utils"
import type { ContextKind } from "../utils/message-origin"
import { ConversationTurnArtifactSummary } from "./ConversationTurnArtifactSummary"
import { SourceParts } from "./SourceParts"
import { isProjectImageRead } from "../utils/read-source-images"
import {
  conversationSourceIdentity,
  isConversationSourcePart,
  type ConversationSourcePart,
} from "../utils/conversation-source"
import { InlineToolPart } from "./InlineToolPart"
import { AssistantMessageFailure } from "./AssistantMessageFailure"
import { ToolPayload } from "./ToolPayload"
import {
  workPartKind, trailingLiveTextPart, RenderableCardPart, type PartCollectionProps, sourceParts, BodyParts,
} from "./card-bodies"

function toolIdentityDetail(tool: ToolDisplayModel): string {
  // Incomplete streamed arguments belong to the expanded payload, not the
  // invocation identity. The existing pending status describes this phase.
  if (tool.status === "pending") return ""
  return tool.detail.toLowerCase() === tool.name.toLowerCase() ? "" : tool.detail
}

function toolIdentitySummary(tool: ToolDisplayModel): string {
  return [tool.label, toolIdentityDetail(tool)].filter(Boolean).join(t("card.meta_separator"))
}

function executionToolSummary(tool: ToolDisplayModel): string {
  const detail = tool.command !== undefined ? tool.command.input : toolIdentityDetail(tool)
  const status = toolInputProgress(tool.statusLabel, tool.pendingInputChars)
  return [tool.label, detail, status].filter(Boolean).join(t("card.meta_separator"))
}

function ExecutionToolEvent(props: {
  display: ToolDisplayModel & { part: ToolPart }
  collapsible: boolean
  contextSources: ConversationSourcePart[]
}) {
  let container!: HTMLDivElement
  const toolKey = createMemo(() => executionToolDisclosureKey(props.display.part))
  const expanded = () => !props.collapsible || conversationDisclosureExpanded(toolKey(), false)
  const statusText = () => toolInputProgress(props.display.statusLabel, props.display.pendingInputChars)
  const showCompletedCheck = () => props.display.status === "completed" && !props.display.command
  const showStatusDot = () => {
    if (showCompletedCheck() || !statusText()) return false
    const status = props.display.status
    return status !== "running" && status !== "pending" && status !== "error"
  }
  return (
    <div
      ref={container}
      class="msg-work-details__event"
      data-event-kind="tool"
      data-collapsible={props.collapsible ? "true" : undefined}
      data-expanded={expanded() ? "true" : "false"}
      data-status={props.display.status}
      data-message-id={props.display.part.messageID || undefined}
    >
      <Show when={props.collapsible}>
        <Button
          type="button"
          variant="ghost"
          size="mini"
          tone="neutral"
          class="msg-work-details__event-header"
          data-chrome="text-disclosure"
          data-ui="work-details-tool-toggle"
          aria-expanded={expanded()}
          aria-label={executionToolSummary(props.display)}
          onClick={(event) => {
            const next = !expanded()
            if (next) pauseAutoScrollForReading(event.currentTarget, container)
            setConversationDisclosureExpanded(toolKey(), next)
          }}
        >
          <ExecutionToolIdentity tool={props.display} commandCodeInStatus />
          <Show when={showStatusDot()}>
            <span class="msg-disclosure-dot" aria-hidden="true" />
          </Show>
          <span
            class="msg-work-details__status"
            data-status={props.display.status}
            data-command-exit={props.display.command?.nonzeroProgramExit ? "nonzero" : undefined}
          >
            <Show when={showCompletedCheck()} fallback={statusText()}>
              <Icon name="status-completed" class="msg-tool-complete" size="compact" />
            </Show>
          </span>
          <span class="msg-disclosure-chevron" aria-hidden="true">
            <Icon name="chevron" size="compact" />
          </span>
        </Button>
      </Show>
      <Show when={expanded()}>
        <div class="msg-work-details__event-content">
          <InlineToolPart
            part={props.display.part}
            sources={props.contextSources}
            mode="body"
            headerDetail={props.collapsible ? toolIdentityDetail(props.display) : undefined}
          />
        </div>
      </Show>
    </div>
  )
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
          const next = !expanded()
          if (next) pauseAutoScrollForReading(event.currentTarget, section)
          if (!multiple()) {
            const singleToolPart = props.parts.find((part) => part.type === "tool")
            if (singleToolPart) setConversationDisclosureExpanded(executionToolDisclosureKey(singleToolPart), next)
          }
          setCardExpanded(key(), next)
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
                <Show
                  when={tool()}
                  fallback={
                    <div
                      class="msg-work-details__event"
                      data-event-kind={isConversationSourcePart(part()) ? "source" : workPartKind(part())}
                      data-message-id={part().messageID || undefined}
                    >
                      <Show
                        when={isConversationSourcePart(part())}
                        fallback={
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
                        }
                      >
                        <SourceParts sources={sourceParts([part()])} contextSources={props.contextSources} sourceTools={props.sourceTools} />
                      </Show>
                    </div>
                  }
                >
                  {(display) => (
                    <ExecutionToolEvent
                      display={display()}
                      collapsible={multiple()}
                      contextSources={props.contextSources}
                    />
                  )}
                </Show>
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

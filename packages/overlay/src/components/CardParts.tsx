import { Index, Switch, Match, Show, createMemo, type JSX } from "solid-js"
import { Key } from "@solid-primitives/keyed"
import {
  LOCAL_FILE_CONTEXT_METADATA_KEY,
  LocalFileContextMetadataSchema,
  type LocalFileContextMetadata,
} from "@opencorvus-ai/transport-protocol"
import type { CardNode } from "../store/card-tree"
import { TextPart } from "./TextPart"
import { InteractionCard } from "./InteractionCard"
import { PermissionRequestContent } from "./PermissionRequestContent"
import { QuestionRequestContent } from "./QuestionRequestContent"
import {
  FilePart,
  messageAttachmentDisplayLabel,
  type FilePartMessageRole,
  type FilePartPresentation,
  type MessageFilePart,
} from "./FilePart"
import { describeToolPart, shortRelativePath, type ToolDisplayModel } from "../utils/tool"
import { selectedConversationDirectory } from "../store/board"
import { toolToCardNode } from "../utils/tool-card-node"
import { localeTag, t } from "../utils/i18n"
import { interactionResponseText } from "../utils/transcript"
import {
  isCardRenderableMessagePartType,
  isNoActionDecisionToolPart,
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
import { messageIDsForCardRuns, partitionCardMessageRuns } from "../utils/card-message-run"
import { DelegatedContextDisclosure } from "./DelegatedContextDisclosure"
import { ConversationTurnArtifactSummary } from "./ConversationTurnArtifactSummary"
import { SourceParts, sourceLabel } from "./SourceParts"
import { isConversationSourcePart, type ConversationSourcePart } from "../utils/conversation-source"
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
type BodyRenderRun =
  | { kind: "source"; parts: ConversationSourcePart[] }
  | { kind: "part"; parts: any[] }
  | FileContextRenderRun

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

function ExecutionToolIdentity(props: { tool: ToolDisplayModel; commandCodeInStatus?: boolean }) {
  const detail = () => props.commandCodeInStatus && props.tool.command !== undefined
    ? props.tool.command
    : toolIdentityDetail(props.tool)
  return (
    <>
      <span class="msg-work-details__tool-icon" aria-hidden="true">
        <Icon name={props.tool.icon} size="compact" />
      </span>
      <span class="msg-transcript-disclosure__label msg-work-details__tool-name" title={props.tool.name}>{props.tool.label}</span>
      <Show when={detail()}>
        <span class="msg-work-details__tool-detail" data-tool={props.tool.name}>{detail()}</span>
      </Show>
    </>
  )
}

function ExecutionEventRun(props: PartCollectionProps) {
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
  const errorCount = () => tools().filter((tool) => tool.status === "error" && !tool.cancelled).length
  const cancelledCount = () => tools().filter((tool) => tool.cancelled).length
  const nonzeroExitCount = () => tools().filter((tool) => tool.commandExitCode !== undefined && tool.commandExitCode !== 0).length
  const number = (count: number) => count.toLocaleString(localeTag())
  const active = () => Boolean(props.streaming && activeCount() > 0)
  const summary = () => [
    tools().length > 1 ? t("card.activity.tools", { count: number(tools().length) }) : "",
    latest()
      ? tools().length > 1 ? latest()!.label : toolIdentitySummary(latest()!)
      : t("transcript.execution_patch", { count: props.parts.length }),
    pendingCount() ? t("tool.group_receiving_input", { count: number(pendingCount()) }) : "",
    runningCount() ? t("tool.group_running", { count: number(runningCount()) }) : "",
    errorCount() ? t("tool.group_errors", { count: number(errorCount()) }) : "",
    cancelledCount() ? t("tool.group_cancelled", { count: number(cancelledCount()) }) : "",
    nonzeroExitCount() ? t("tool.group_nonzero_exit", { count: number(nonzeroExitCount()) }) : "",
  ].filter(Boolean).join(t("card.meta_separator"))
  return (
    <section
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
        onClick={() => setCardExpanded(key(), !expanded())}
      >
        <Show when={tools().length > 1}>
          <span class="msg-work-details__count">{t("card.activity.tools", { count: number(tools().length) })}</span>
        </Show>
        <Show when={latest()} fallback={<span class="msg-transcript-disclosure__label">{summary()}</span>}>
          {(tool) => <ExecutionToolIdentity tool={tool()} />}
        </Show>
        <span class="msg-work-details__status">
          <Show when={pendingCount()}>
            <span>{t("tool.group_receiving_input", { count: number(pendingCount()) })}</span>
          </Show>
          <Show when={runningCount()}>
            <span>{t("tool.group_running", { count: number(runningCount()) })}</span>
          </Show>
          <Show when={errorCount()}>
            <span data-status="error">{t("tool.group_errors", { count: number(errorCount()) })}</span>
          </Show>
          <Show when={cancelledCount()}>
            <span>{t("tool.group_cancelled", { count: number(cancelledCount()) })}</span>
          </Show>
          <Show when={nonzeroExitCount()}>
            <span data-command-exit="nonzero">{t("tool.group_nonzero_exit", { count: number(nonzeroExitCount()) })}</span>
          </Show>
          <Show when={!activeCount() && !errorCount() && !cancelledCount() && !nonzeroExitCount()}>
            <Icon
              name="status-completed"
              class="msg-tool-complete"
              size="compact"
              title={t("task.status.completed")}
              decorative={false}
            />
          </Show>
        </span>
        <span class="msg-transcript-disclosure__marker">
          <Icon name={expanded() ? "chevron-down" : "chevron"} size="compact" />
        </span>
      </Button>
      <Show when={expanded()}>
        <div class="msg-work-details__body">
          <Index each={props.parts}>
            {(part) => {
              const tool = createMemo(() => describeToolPart(part(), directory()))
              return (
                <div class="msg-work-details__event" data-event-kind={workPartKind(part())} data-message-id={part().messageID || undefined}>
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
                              data-command-exit={display().commandExitCode !== undefined && display().commandExitCode !== 0 ? "nonzero" : undefined}
                            >
                              <Show when={display().status === "completed" && display().commandExitCode === undefined} fallback={display().statusLabel}>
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
                          <InlineToolPart part={part()} mode="body" />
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
  const sources = createMemo(() => sourceParts(props.parts))
  const tools = createMemo(() =>
    props.parts.map((part) => describeToolPart(part, selectedConversationDirectory())).filter((tool) => tool !== null),
  )
  const compactSingleFile = createMemo(() => {
    const srcList = sources()
    const toolList = tools()
    if (toolList.length !== 1 || srcList.length !== 1) return false
    const src = srcList[0]
    if (!src || src.type !== "source-file") return false
    const title = sourceLabel(src)
    const detail = toolList[0]?.detail || ""
    return Boolean(title && detail && detail.includes(title))
  })
  return (
    <div class="msg-execution-overview">
      <ExecutionEventRun {...props} />
      <Show when={sources().length > 0 && !cardExpanded(executionDisclosureKey(props.parts), false)}>
        <SourceParts sources={sources()} contextSources={props.contextSources} compactSingleFile={compactSingleFile()} />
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
  const runs = createMemo(() => partitionMessagePartRenderRuns(props.parts, Boolean(props.collapseWorkDetails)))

  return (
    <Show when={Boolean(props.collapseWorkDetails)} fallback={<BodyParts {...props} />}>
      <ChronologicalCollapsedParts {...props} runs={runs()} />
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

function DelegatedContextParts(props: PartCollectionProps & { messageID: string; structuredResponses?: CardNode["structuredResponses"] }) {
  return (
    <DelegatedContextDisclosure
      id={`delegated-context:message:${props.messageID}`}
      kind={props.parts.some((part) => part.type === "text" && part.kind === "control") ? "control" : "message"}
    >
      <PartCollection {...props} />
      <StructuredResponses {...props} />
    </DelegatedContextDisclosure>
  )
}

/** Render a card without splitting transcript ownership. Context delegation
 * changes only the default disclosure state of the matching message runs. */
export function CardParts(props: Omit<PartCollectionProps, "contextSources" | "attachmentLabel"> & {
  attachmentParts?: CardNode["parts"]
  collapsedContextMessageIDs?: string[]
  messageFailures?: CardNode["messageFailures"]
  structuredResponses?: CardNode["structuredResponses"]
}) {
  const displayParts = createMemo(() => props.parts.filter((part) => !isNoActionDecisionToolPart(part)))
  const contextSources = createMemo(() => sourceParts(displayParts()))
  const attachmentLabel = (part: MessageFilePart) => messageAttachmentDisplayLabel(part, props.attachmentParts ?? props.parts)
  const runs = createMemo(() =>
    partitionCardMessageRuns(
      displayParts(),
      props.collapsedContextMessageIDs || [],
      [...(props.turnArtifacts || []), ...(props.messageFailures || []), ...(props.structuredResponses || [])].map((item) => item.messageID),
    ),
  )
  const streamingTextPart = createMemo(() => trailingLiveTextPart(displayParts(), props.streaming))
  // Aggregate presentation only. Narrative, delegated context, artifacts and
  // failures keep their persisted message boundaries and original renderer.
  const displayRuns = createMemo(() => {
    const groups: { runs: ReturnType<typeof partitionCardMessageRuns>; execution: boolean }[] = []
    for (const run of runs()) {
      const execution = Boolean(props.collapseWorkDetails) && !run.collapsedContext &&
        run.parts.some(isCollapsedExecutionMessagePart) &&
        run.parts.every((part) => isCollapsedExecutionMessagePart(part) || isConversationSourcePart(part)) &&
        !(props.turnArtifacts || []).some((item) => item.messageID === run.messageID) &&
        !(props.messageFailures || []).some((item) => item.messageID === run.messageID) &&
        !(props.structuredResponses || []).some((item) => item.messageID === run.messageID)
      const previous = groups.at(-1)
      if (execution && previous?.execution) previous.runs.push(run)
      else groups.push({ runs: [run], execution })
    }
    return groups
  })
  return (
    <Index each={displayRuns()}>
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
                      <PartCollection {...props} contextSources={contextSources()} attachmentLabel={attachmentLabel} parts={run().parts} streamingTextPart={streamingTextPart()} />
                      <StructuredResponses messageID={run().messageID} structuredResponses={props.structuredResponses} />
                    </>}
                  >
                    <DelegatedContextParts
                      {...props}
                      contextSources={contextSources()}
                      attachmentLabel={attachmentLabel}
                      parts={run().parts}
                      streamingTextPart={streamingTextPart()}
                      messageID={run().messageID}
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
          <div class="card-message-run" data-message-ids={JSON.stringify(messageIDsForCardRuns(group().runs))}>
            <ExecutionOverview
              {...props}
              contextSources={contextSources()}
              attachmentLabel={attachmentLabel}
              parts={group().runs.flatMap((run) => run.parts)}
            />
          </div>
        </Show>
      )}
    </Index>
  )
}

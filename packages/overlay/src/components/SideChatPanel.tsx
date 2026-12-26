import { For, Show, batch, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack } from "solid-js"
import { Key } from "@solid-primitives/keyed"
import { apiJson, captureApiAuthority, getServerUrl, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { boardStore } from "../store/board"
import {
  conversationDisclosureExpanded,
  setConversationDisclosureExpanded,
  sideChatReadingPosition,
  setSideChatReadingPosition,
  type ConversationReadingPosition,
} from "../store/conversation-ui"
import { fileEditorReserved } from "../services/file-workbench"
import {
  createSideChat,
  listSideChats,
  connectSideChat,
  sideChatPath,
  type SideChatSession,
  type SideChatSource,
} from "../services/side-chat"
import {
  composerDraftStore,
  composerDraftKey,
  composerDraftText,
  composerQuotation,
  setComposerDraft,
  setComposerQuotation,
  captureComposerDraftRevision,
  clearComposerDraftRevision,
  composerSubmission,
  sameComposerDraftRevision,
  type ComposerDraftRevision,
} from "../services/composer-draft"
import { quotedPrompt, type Quotation } from "../services/quotation"
import { isFormSubmitShortcut } from "../utils/keyboard"
import type { SubagentConversationTranscript, SubagentTranscriptMessage } from "../services/subagent-conversation"
import { formatErrorDetails } from "../services/diagnostics"
import { subscribeWorkLedgerChanges } from "../services/sse"
import { captureTranscriptActionFollow, pauseAutoScrollForReading, setupAutoScroll, type AutoScrollController } from "../utils/dom-utils"
import { suppressMessageNativeTooltips } from "../utils/message-native-tooltip"
import { captureConversationReadingAnchor, resolveConversationReadingTop } from "../utils/conversation-reading-anchor"
import { assistantMessageFailure, conversationMessageHasDisplayContent, countPendingUserInputs, isCardBodyMessagePart, isMessageAbortedError } from "../utils/message-part"
import { isGoalControllerMessage } from "../utils/message"
import { feedbackText, localeTag, t, type LocalizedFeedback } from "../utils/i18n"
import { ConversationCard } from "./ConversationCard"
import { QuotationSelection } from "./QuotationSelection"
import { QuotationChip } from "./QuotationChip"
import { AutoGrowTextarea } from "./ui/AutoGrowTextarea"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { Feedback } from "./ui/Feedback"
import { Disclosure } from "./ui/Disclosure"
import { SelectControl } from "./ui/SelectControl"
import { InteractionCard, type InteractionData } from "./InteractionCard"
import { ContinuousGoalControl } from "./ContinuousGoalControl"
import { DropdownMenu } from "./ui/DropdownMenu"
import { parseComposerCommand } from "../utils/composer-command"
import { projectDirectoryKey } from "../utils/project-directory"

export interface SideChatRequest {
  source: SideChatSource
  intent: "open" | "fork"
  targetSessionID?: string
  selectionEpoch?: number
  quotation?: Quotation
  prompt?: string
  sourceDraft?: ComposerDraftRevision
}

function SideMessage(props: { message: SubagentTranscriptMessage }) {
  const node = createMemo(() => {
    const message = props.message
    const user = message.info.role === "user"
    const time = message.info.time as { completed?: number } | undefined
    const failure = assistantMessageFailure(message.info)
    const errorReason = failure?.reason
    return {
      id: `side-message:${message.messageID}`,
      kind: "agent" as const,
      sessionID: message.sessionID,
      messageID: message.messageID,
      agentID: user && message.info.author === "user" ? "user" : message.agentID,
      author: String(message.info.author),
      role: message.stage,
      stage: message.stage,
      title: message.agentID,
      parts: message.parts.filter(isCardBodyMessagePart),
      pendingInputCount: countPendingUserInputs([message.info]),
      childIDs: [],
      status: failure
        ? failure.cancelled ? ("completed" as const) : ("error" as const)
        : user || time?.completed
          ? ("completed" as const)
          : ("running" as const),
      terminalReason: failure?.cancelled ? ("aborted" as const) : undefined,
      errorReason,
      errorDetails: failure?.details,
      orderKey: message.orderKey,
      time: message.time,
      timeCompleted: time?.completed,
    }
  })
  return <ConversationCard node={node()} depth={0} collapsible={false} />
}

export function SideChatPanel(props: {
  source: SideChatSource | undefined
  request: SideChatRequest | undefined
  consumeRequest: (request: SideChatRequest) => void
  onQuoteInMain: (quotation: Quotation) => void
}) {
  const [sessions, setSessions] = createSignal<SideChatSession[]>([])
  const [selection, updateSelection] = createSignal({ id: "" })
  const selected = () => selection().id
  function setSelected(id: string) {
    if (untrack(selected) === id) return
    batch(() => {
      setError("")
      updateSelection({ id })
    })
  }
  const [goalOpenRequest, setGoalOpenRequest] = createSignal(0)
  const [transcript, setTranscript] = createSignal<SubagentConversationTranscript>()
  const [connected, setConnected] = createSignal(false)
  const [creating, setCreating] = createSignal(false)
  const [sessionListState, setSessionListState] = createSignal<"idle" | "loading" | "ready" | "error">("idle")
  const [listRefreshError, setListRefreshError] = createSignal<unknown>()
  const [sending, setSending] = createSignal(false)
  const [active, setActive] = createSignal(false)
  const [interactions, setInteractions] = createSignal<InteractionData[]>([])
  const [stopping, setStopping] = createSignal(false)
  const [error, setError] = createSignal<unknown>("")
  const errorCancelled = createMemo(() => {
    const value = error()
    if (isMessageAbortedError(value)) return true
    if (!value || typeof value !== "object" || !("error" in value)) return false
    const event = value as { error: unknown; convergenceFailure?: unknown; observationFailures?: unknown }
    return isMessageAbortedError(event.error) && !event.convergenceFailure &&
      (event.observationFailures === undefined || (Array.isArray(event.observationFailures) && event.observationFailures.length === 0))
  })
  const [tracking, setTracking] = createSignal(true)
  let generation = 0
  let disposed = false
  let listRead: AbortController | undefined
  let createRead: AbortController | undefined
  let listRefreshPending = false
  let attemptedRequest: SideChatRequest | undefined
  let scroll!: HTMLDivElement
  let textarea: HTMLTextAreaElement | undefined
  let listTrigger: HTMLButtonElement | undefined
  let listRetry: HTMLButtonElement | undefined
  let follow: AutoScrollController | undefined
  let reader: {
    token: ReturnType<typeof occurrence>
    key: string
    authority: ApiAuthority
    epoch: number
    controller: AutoScrollController
    restoring: boolean
  } | undefined
  const sourceKey = () => `${captureApiAuthority().revision}\0${JSON.stringify(props.source)}`
  const occurrence = createMemo(() => ({ source: sourceKey(), selection: selection() }))
  const historyKey = () => `side-history:${JSON.stringify([sourceKey(), selected()])}`
  const historyExpanded = () => conversationDisclosureExpanded(historyKey(), false)
  const session = createMemo(() => sessions().find((item) => item.id === selected()))
  const key = () => composerDraftKey("side-chat", getServerUrl(), props.source?.directory ?? "", selected())
  const goalCommand = createMemo(() => parseComposerCommand(composerDraftText(key())).kind === "goal")
  const inherited = createMemo(() => new Set(session()?.metadata.sideChat.inheritedMessageIDs ?? []))
  const displayedMessages = createMemo(
    () =>
      transcript()?.messages.filter(
        (message) => conversationMessageHasDisplayContent(message) && !isGoalControllerMessage(message.info),
      ) ?? [],
  )
  const history = createMemo(() => displayedMessages().filter((item) => inherited().has(item.messageID)))
  const messages = createMemo(() => displayedMessages().filter((item) => !inherited().has(item.messageID)))
  const messageIDs = createMemo(() => messages().map((message) => message.messageID))
  const messageByID = createMemo(() => new Map(messages().map((message) => [message.messageID, message])))
  const sessionLabel = (item: SideChatSession) =>
    t("side_chat.numbered", { number: sessions().length - sessions().findIndex((entry) => entry.id === item.id) })
  const running = createMemo(() => sending() || active())
  const submittedDraftAccepted = createMemo(() => {
    if (!running() || !connected() || error()) return false
    const draftKey = key()
    const submission = composerDraftStore.drafts[draftKey]?.submission
    if (!submission || submission.text !== quotedPrompt(composerDraftText(draftKey).trim(), composerQuotation(draftKey)))
      return false
    return messages().some((message) => message.messageID === submission.messageID && message.info.role === "user")
  })
  const preparing = () => creating() || sessionListState() === "loading"
  const sourceRequired: LocalizedFeedback = { key: "side_chat.source_required" }
  const report = (error: unknown) => setError(() => error)
  const rememberReadingPosition = () => {
    const owner = reader
    if (!owner || owner.token !== occurrence() || owner.restoring || !owner.controller.canCaptureReading() || !isApiAuthorityCurrent(owner.authority) || boardStore.selectEpoch !== owner.epoch) return
    if (!scroll?.isConnected || scroll.clientHeight <= 0 || scroll.closest("[inert], [hidden]")) return
    if (owner.controller.hasViewportResize() && !owner.controller.hasScrollInput()) return
    setSideChatReadingPosition(owner.key, { ...owner.controller.readingPosition(), anchor: captureConversationReadingAnchor(scroll, sideChatReadingPosition(owner.key)?.anchor) })
  }
  onMount(() => {
    const stopNativeTooltips = suppressMessageNativeTooltips(scroll)
    onCleanup(stopNativeTooltips)
  })
  onCleanup(() => {
    disposed = true
    generation++
    listRead?.abort()
    listRead = undefined
    createRead?.abort()
    createRead = undefined
  })

  function flushListRefresh() {
    if (!listRefreshPending || listRead || creating() || sessionListState() !== "ready") return
    listRefreshPending = false
    void loadSessions("refresh")
  }

  function requestListRefresh() {
    if (!props.source) return
    listRefreshPending = true
    flushListRefresh()
  }

  async function loadSessions(mode: "initial" | "refresh" = "initial") {
    const source = props.source
    if (mode === "initial") {
      generation++
      listRead?.abort()
      listRead = undefined
      createRead?.abort()
      createRead = undefined
      listRefreshPending = false
      batch(() => {
        setSessionListState(source ? "loading" : "idle")
        setSessions([])
        setSelected("")
        setTranscript(undefined)
        setError("")
        setListRefreshError(undefined)
        setCreating(false)
      })
    }
    if (!source) return
    const authority = captureApiAuthority()
    const request = new AbortController()
    listRead = request
    const owns = () => listRead === request && !request.signal.aborted && isApiAuthorityCurrent(authority)
    try {
      const items = await listSideChats({ ...source, authority }, request.signal)
      if (!owns()) return
      const retryFocused = document.activeElement === listRetry
      batch(() => {
        setSessions(items)
        if (!items.some(item => item.id === selected())) setSelected(items[0]?.id ?? "")
        setListRefreshError(undefined)
        setSessionListState("ready")
      })
      if (retryFocused && document.activeElement === document.body && listTrigger?.isConnected) listTrigger.focus()
    } catch (error) {
      if (!owns()) return
      if (mode === "refresh") setListRefreshError(() => error)
      else {
        setSessionListState("error")
        report(error)
      }
    } finally {
      if (listRead === request) {
        listRead = undefined
        flushListRefresh()
      }
    }
  }
  createEffect(on(sourceKey, () => void loadSessions()))
  onCleanup(subscribeWorkLedgerChanges((event) => {
    const source = props.source
    if (!source) return
    if (event.type === "work-ledger.connected" ||
      (event.type === "work-ledger.side-chat-changed" && event.sourceSessionID === source.sessionID &&
        projectDirectoryKey(event.directory) === projectDirectoryKey(source.directory))) requestListRefresh()
  }))
  function currentDraftRequest(request: SideChatRequest): SideChatRequest {
    const current = props.request
    return current?.sourceDraft && request.sourceDraft &&
      current.source.sessionID === request.source.sessionID &&
      current.source.directory === request.source.directory &&
      current.source.authority?.revision === request.source.authority?.revision &&
      current.intent === request.intent && current.prompt === request.prompt &&
      current.quotation === request.quotation &&
      sameComposerDraftRevision(current.sourceDraft, request.sourceDraft)
      ? current : request
  }
  async function create(request?: SideChatRequest) {
    if (fileEditorReserved()) return
    const source = request?.source ?? props.source
    if (!source || creating() || sessionListState() !== "ready") return
    const current = generation
    const authority = captureApiAuthority()
    if (source.authority && !isApiAuthorityCurrent(source.authority)) return
    createRead?.abort()
    const controller = new AbortController()
    createRead = controller
    const owns = () => current === generation && createRead === controller && !controller.signal.aborted && isApiAuthorityCurrent(authority)
    setCreating(true)
    if (listRead) {
      listRead.abort()
      listRead = undefined
      listRefreshPending = true
    }
    setError("")
    try {
      const created = await createSideChat({ ...source, authority }, controller.signal)
      if (!owns()) return
      setSessions((items) => [created, ...items.filter((item) => item.id !== created.id)])
      setSelected(created.id)
      if (request?.quotation) setComposerQuotation(key(), request.quotation)
      if (request?.prompt) setComposerDraft(key(), request.prompt)
      if (request) props.consumeRequest(currentDraftRequest(request))
      const token = occurrence()
      queueMicrotask(() => {
        if (token === occurrence() && current === generation && selected() === created.id && isApiAuthorityCurrent(authority) &&
          !fileEditorReserved() && textarea?.isConnected && !textarea.disabled && !textarea.readOnly) textarea.focus()
      })
    } catch (error) {
      if (owns()) {
        if (request) attemptedRequest = currentDraftRequest(request)
        report(error)
      }
    } finally {
      if (createRead === controller) createRead = undefined
      if (current === generation && isApiAuthorityCurrent(authority)) {
        setCreating(false)
        flushListRefresh()
      }
    }
  }
  createEffect(() => {
    const request = props.request
    if (
      !request ||
      fileEditorReserved() ||
      creating() ||
      sessionListState() !== "ready" ||
      request === attemptedRequest ||
      !props.source ||
      props.source.sessionID !== request.source.sessionID ||
      props.source.directory !== request.source.directory
    )
      return
    attemptedRequest = request
    if (request.targetSessionID) {
      props.consumeRequest(request)
      if (request.selectionEpoch !== boardStore.selectEpoch ||
          (request.source.authority && !isApiAuthorityCurrent(request.source.authority))) return
      const target = sessions().find(item => item.id === request.targetSessionID)
      if (target) setSelected(target.id)
      else report(sourceRequired)
      return
    }
    if (request.intent === "open" && session()) {
      const current = occurrence()
      props.consumeRequest(request)
      queueMicrotask(() => {
        if (!disposed && current === occurrence() && !fileEditorReserved() && textarea?.isConnected) textarea.focus()
      })
      return
    }
    void create(request)
  })
  createEffect(
    on(
      occurrence,
      () => {
        setTranscript(undefined)
        setConnected(false)
        setSending(false)
        setActive(false)
        setInteractions([])
        setStopping(false)
        const source = props.source
        if (!source || !selected()) return
        const authority = captureApiAuthority()
        const current = occurrence()
        const sessionID = selected()
        const readingSource = sourceKey()
        const readingKey = JSON.stringify([readingSource, sessionID])
        const position = untrack(() => sideChatReadingPosition(readingKey))
        setTracking(position?.following ?? true)
        const layoutRoot = scroll.closest<HTMLElement>(".right-dock")
        if (!layoutRoot) throw new Error("Side Chat requires its right dock layout owner")
        const restorePosition = (position: ConversationReadingPosition, resize = false) => ({
          kind: "position" as const, top: position.top, layoutRoot,
          resolveTop: resize && position.atBottom
            ? () => scroll.scrollHeight
            : position.anchor ? () => resolveConversationReadingTop(scroll, position.anchor!) : undefined,
          onRestoreSettled: () => {
            if (current !== occurrence() || reader?.controller !== controller) return
            reader.restoring = false
            rememberReadingPosition()
          },
        })
        const controller = setupAutoScroll(scroll, {
          initialPosition: position && !position.following ? restorePosition(position) : { kind: "bottom" },
          onViewportResize: () => {
            if (current !== occurrence() || reader?.controller !== controller) return
            const position = sideChatReadingPosition(readingKey)
            if (!position || position.following) return
            reader.restoring = true
            return restorePosition(position, true)
          },
          isTracking: tracking,
          onUserScrollUp: () => { setTracking(false); rememberReadingPosition() },
          onFollowRequested: () => { setTracking(true); rememberReadingPosition() },
          onPositionRestored: rememberReadingPosition,
        })
        follow = controller
        reader = { token: current, key: readingKey, authority, epoch: boardStore.selectEpoch, controller, restoring: Boolean(position && !position.following) }
        onCleanup(() => {
          if (reader?.controller === controller) reader = undefined
          controller.cleanup()
          if (follow === controller) follow = undefined
        })
        const owns = () => !disposed && current === occurrence() && selected() === sessionID && isApiAuthorityCurrent(authority)
        const dispose = connectSideChat(
          { ...source, sessionID, authority },
          {
            transcript: (value) => {
              if (owns()) setTranscript(value)
            },
            connection: (value) => {
              if (owns()) setConnected(value)
            },
            activity: (value) => {
              if (owns()) setActive(value)
            },
            interactions: (value) => {
              if (owns()) setInteractions(value)
            },
            error: (error) => {
              if (owns()) report(error)
            },
          },
        )
        onCleanup(dispose)
      },
    ),
  )
  createEffect(() => {
    transcript()
    interactions()
    follow?.contentChanged()
  })
  function quote(quotation: Quotation) {
    if (fileEditorReserved() || creating()) return
    const current = occurrence()
    const authority = captureApiAuthority()
    setComposerQuotation(key(), quotation)
    queueMicrotask(() => {
      if (!disposed && current === occurrence() && isApiAuthorityCurrent(authority) && textarea?.isConnected) textarea.focus()
    })
  }
  function scrollToLatest() {
    const owner = reader
    if (!owner || owner.token !== occurrence() || owner.controller !== follow || !isApiAuthorityCurrent(owner.authority) || boardStore.selectEpoch !== owner.epoch) return
    setTracking(true)
    owner.controller.scrollToBottom()
    rememberReadingPosition()
  }
  async function send() {
    if (fileEditorReserved() || creating()) return
    const source = props.source
    const text = composerDraftText(key()).trim()
    if (!source || !selected() || !text || running() || !connected()) return
    const command = parseComposerCommand(text)
    if (command.kind === "goal") {
      setComposerDraft(key(), command.text)
      if (textarea?.isConnected) textarea.focus()
      setGoalOpenRequest((value) => value + 1)
      return
    }
    const target = { ...source, sessionID: selected() }
    const authority = captureApiAuthority()
    const current = occurrence()
    const owns = () => !disposed && current === occurrence() && selected() === target.sessionID && isApiAuthorityCurrent(authority)
    const draftKey = key()
    const quoted = composerQuotation(draftKey)
    setSending(true)
    setError("")
    try {
      const submission = await composerSubmission(draftKey, quotedPrompt(text, quoted))
      if (!owns()) return
      const revision = captureComposerDraftRevision(draftKey)
      scrollToLatest()
      await apiJson(sideChatPath(target, "/message"), {
        authority,
        method: "POST",
        timeoutMilliseconds: null,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messageID: submission.messageID,
          agent: "chat",
          parts: [{ type: "text", text: submission.text }],
        }),
      })
      if (
        isApiAuthorityCurrent(authority) &&
        revision?.entry.submission?.messageID === submission.messageID &&
        quotedPrompt(revision.entry.text.trim(), revision.entry.quotation) === submission.text
      )
        await clearComposerDraftRevision(revision)
    } catch (error) {
      if (owns()) report(error)
    } finally {
      if (owns()) setSending(false)
    }
  }
  async function stop() {
    if (!props.source || !selected() || stopping()) return
    const authority = captureApiAuthority()
    const current = occurrence()
    const sessionID = selected()
    const owns = () => !disposed && current === occurrence() && selected() === sessionID && isApiAuthorityCurrent(authority)
    const followStop = captureTranscriptActionFollow(scroll)
    setStopping(true)
    try {
      await apiJson(sideChatPath({ ...props.source, sessionID }, "/abort"), {
        authority,
        method: "POST",
        timeoutMilliseconds: null,
      })
      if (owns()) followStop?.()
    } catch (error) {
      if (owns()) report(error)
    } finally {
      if (owns()) setStopping(false)
    }
  }
  return (
    <section class="side-chat-panel" aria-label={t("side_chat.title")}>
      <div class="side-chat-panel__header">
        <SelectControl<SideChatSession>
          options={sessions()}
          value={session()}
          onChange={(item) => {
            if (!fileEditorReserved() && !creating() && item) setSelected(item.id)
          }}
          disabled={fileEditorReserved()}
          readOnly={creating()}
          ariaBusy={creating()}
          optionValue="id"
          optionTextValue={sessionLabel}
          ariaLabel={t("side_chat.choose")}
          triggerRef={(element) => { listTrigger = element }}
          renderValue={(item) => (
            <span class="side-chat-panel__selection">
              <Icon name="side-chat" />
              {item ? sessionLabel(item) : t("side_chat.title")}
            </span>
          )}
          renderOptionLabel={sessionLabel}
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          tone="neutral"
          data-ui="side-chat-new"
          disabled={fileEditorReserved() || !props.source || sessionListState() === "error"}
          aria-disabled={(creating() || sessionListState() === "loading") || undefined}
          aria-busy={(creating() || sessionListState() === "loading") || undefined}
          onClick={() => void create()}
          title={t("side_chat.new")}
          aria-label={t("side_chat.new")}
        >
          <Icon name={creating() ? "loading" : "plus"} />
        </Button>
      </div>
      <p class="side-chat-panel__hint">{t("side_chat.description")}</p>
      <Show when={listRefreshError()}>{(issue) => (
        <Feedback tone="error" details={formatErrorDetails(issue())} actions={
          <Button ref={(element) => { listRetry = element }} type="button" variant="outline" size="sm" tone="neutral" onClick={requestListRefresh}>
            {t("side_chat.retry")}
          </Button>
        }>
          {t("side_chat.list_refresh_failed")}
        </Feedback>
      )}</Show>
      <Show when={selected() && props.source}>
        <ContinuousGoalControl
          compact
          openRequest={goalOpenRequest()}
          ownerLabel={session() && sessionLabel(session()!)}
          composerDraftKey={key()}
          selectionEpoch={boardStore.selectEpoch}
          owner={{ kind: "chat", id: selected(), directory: props.source!.directory }}
        />
      </Show>
      <Show when={error()}>
        <Feedback
          tone={errorCancelled() ? "neutral" : "error"}
          details={error() === sourceRequired ? feedbackText(sourceRequired) : formatErrorDetails(error())}
          actions={
            <>
              <Show when={(sessionListState() === "error" || props.request) && !preparing()}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  disabled={fileEditorReserved()}
                  aria-disabled={sessionListState() === "loading" || undefined}
                  aria-busy={sessionListState() === "loading" || undefined}
                  onClick={() => {
                    if (fileEditorReserved() || sessionListState() === "loading") return
                    if (sessionListState() === "error") void loadSessions()
                    else void create(props.request)
                  }}
                >
                  {t("side_chat.retry")}
                </Button>
              </Show>
              <Show when={sessionListState() !== "error"}>
                <Button type="button" variant="outline" size="sm" tone="neutral" onClick={() => setError("")}>
                  {t("common.dismiss")}
                </Button>
              </Show>
            </>
          }
        >
          {t(errorCancelled() ? "side_chat.stopped" : "side_chat.failed")}
        </Feedback>
      </Show>
      <div class="side-chat-panel__scroll" ref={scroll} onScroll={rememberReadingPosition}>
        <QuotationSelection onQuote={quote}>
          <Show when={history().length}>
            <Disclosure.Root
              class="side-chat-history"
              open={historyExpanded()}
              onOpenChange={(open) => setConversationDisclosureExpanded(historyKey(), open)}
            >
              <Disclosure.Trigger
                onClick={(event) => {
                  if (!historyExpanded()) pauseAutoScrollForReading(event.currentTarget)
                }}
              >
                {t("side_chat.history", { count: history().length.toLocaleString(localeTag()) })}
              </Disclosure.Trigger>
              <Disclosure.Content>
                <Key each={history()} by="messageID">{(message) => <SideMessage message={message()} />}</Key>
              </Disclosure.Content>
            </Disclosure.Root>
          </Show>
          <For each={messageIDs()}>
            {(id) => {
              const message = () => messageByID().get(id)!
              return (
                <div class="side-chat-turn">
                  <SideMessage message={message()} />
                  <Show
                    when={
                      message().info.role === "assistant" &&
                      message().parts.some((part) => part.type === "text" && part.text)
                    }
                  >
                    <Button
                      type="button"
                      class="side-chat-turn__quote"
                      variant="outline"
                      size="mini"
                      tone="neutral"
                      disabled={fileEditorReserved()}
                      onClick={() =>
                        !fileEditorReserved() &&
                        props.onQuoteInMain({
                          sessionID: message().sessionID,
                          messageID: id,
                          text: message()
                            .parts.filter((part) => part.type === "text")
                            .map((part) => part.text)
                            .join("\n\n"),
                        })
                      }
                    >
                      <Icon name="quotation" size="compact" />
                      {t("side_chat.quote_main")}
                    </Button>
                  </Show>
                </div>
              )
            }}
          </For>
          <For each={interactions()}>
            {(interaction) => <InteractionCard interaction={interaction} afterReply={() => follow?.contentChanged()} />}
          </For>
        </QuotationSelection>
        <Show when={!messages().length}>
          <div class="side-chat-panel__empty">
            <span class="side-chat-panel__empty-icon">
              <Icon name={preparing() ? "loading" : "side-chat"} size="medium" />
            </span>
            <strong>{preparing() ? t("side_chat.creating") : t(session() && inherited().size === 0 ? "side_chat.no_reference_history" : "side_chat.empty")}</strong>
            <span>{t(!preparing() && session() && inherited().size === 0 ? "side_chat.no_reference_history_hint" : "side_chat.empty_hint")}</span>
            <Show when={selected() && !creating()}>
              <div class="side-chat-suggestions">
                <For each={["side_chat.suggest_explain", "side_chat.suggest_tradeoffs", "side_chat.suggest_verify"]}>
                  {(label) => (
                    <Button
                      type="button"
                      class="side-chat-suggestion"
                      variant="outline"
                      size="md"
                      tone="neutral"
                      disabled={fileEditorReserved()}
                      onClick={() => {
                        if (fileEditorReserved()) return
                        setComposerDraft(key(), t(label))
                        if (textarea?.isConnected) textarea.focus()
                      }}
                    >
                      {t(label)}
                      <Icon name="arrow-up-right" size="compact" />
                    </Button>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>
      </div>
      <Show when={selected()}>
        <form
          class="side-chat-composer"
          onSubmit={(event) => {
            event.preventDefault()
            void send()
          }}
        >
          <Show when={!tracking() && displayedMessages().length}>
            <Button
              type="button"
              variant="outline"
              size="icon"
              tone="neutral"
              class="side-chat-scroll-bottom"
              title={t("chat.scroll_bottom")}
              aria-label={t("chat.scroll_bottom")}
              disabled={fileEditorReserved()}
              onClick={scrollToLatest}
            >
              <Icon name="chevron-down" size="medium" />
            </Button>
          </Show>
          <Show when={!submittedDraftAccepted()}>
            <Show when={composerQuotation(key())}>
              {(value) => (
                <QuotationChip
                  quotation={value()}
                  onRemove={() => {
                    if (fileEditorReserved() || creating()) return
                    setComposerQuotation(key(), undefined)
                    if (textarea?.isConnected && !textarea.disabled && textarea.getClientRects().length &&
                      !textarea.closest('[inert], [hidden], [aria-hidden="true"]')) textarea.focus({ preventScroll: true })
                  }}
                />
              )}
            </Show>
            <AutoGrowTextarea
              ref={(element) => (textarea = element)}
              value={composerDraftText(key())}
              surface="composer"
              disabled={fileEditorReserved()}
              readOnly={creating() || sending()}
              aria-busy={sending() || undefined}
              aria-label={t("side_chat.placeholder")}
              placeholder={t("side_chat.placeholder")}
              onInput={(event) => {
                if (!fileEditorReserved() && !creating() && !sending()) setComposerDraft(key(), event.currentTarget.value)
              }}
              onKeyDown={(event) => {
                if (isFormSubmitShortcut(event, false)) {
                  event.preventDefault()
                  void send()
                }
              }}
            />
          </Show>
          <div class="side-chat-composer__actions">
            <DropdownMenu.Root placement="top-start" gutter={6} fitViewport>
              <DropdownMenu.Trigger
                as={Button}
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                disabled={fileEditorReserved() || !connected()}
                aria-disabled={creating() || undefined}
                aria-label={t("chat.composer_more")}
                title={t("chat.composer_more")}
              >
                <Icon name="plus" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content class="composer-attachment-menu">
                  <DropdownMenu.Item
                    as="button"
                    type="button"
                    class="composer-attachment-menu-item composer-attachment-menu-item--command"
                    onSelect={() => setGoalOpenRequest((value) => value + 1)}
                  >
                    <Icon name="goals" size="medium" />
                    <span>{t("continuous_goal.title")}</span>
                    <span class="composer-attachment-menu-command">/goal</span>
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <span role="status" class="side-chat-status" data-connected={!creating() && connected()} data-running={running()}>
              <span class="side-chat-status__dot" />
              {creating() ? t("side_chat.creating") : !connected() ? t("side_chat.connecting") : running() ? t("side_chat.running") : t("side_chat.private")}
            </span>
            <Show
              when={running()}
              fallback={
                <Button
                  type="submit"
                  variant="solid"
                  tone="accent"
                  size="icon"
                  class="side-chat-composer__send"
                  data-ui="side-chat-send"
                  disabled={fileEditorReserved() || !connected() || !composerDraftText(key()).trim()}
                  aria-disabled={(creating() || sending()) || undefined}
                  aria-busy={creating() || sending() || undefined}
                  aria-label={t(goalCommand() ? "continuous_goal.open" : "side_chat.send")}
                  title={goalCommand() ? t("continuous_goal.open") : undefined}
                >
                  <Icon name="arrow-up" />
                </Button>
              }
            >
              <Button
                type="button"
                variant="outline"
                tone="neutral"
                size="icon"
                aria-disabled={stopping() || undefined}
                aria-busy={stopping() || undefined}
                aria-label={t("side_chat.stop")}
                onClick={() => void stop()}
              >
                <Icon name="stop" />
              </Button>
            </Show>
          </div>
        </form>
      </Show>
    </section>
  )
}

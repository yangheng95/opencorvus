import { batch, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack } from "solid-js"
import { apiJson, ApiError, isRequestInterruption, captureApiAuthority, getServerUrl, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { boardStore } from "../store/board"
import {
  conversationDisclosureExpanded, sideChatReadingPosition, setSideChatReadingPosition,
  type ConversationReadingPosition,
} from "../store/conversation-ui"
import { fileEditorReserved } from "../services/file-workbench"
import {
  sideChatConfigFor, sideChatConfigReceipt, type SideChatConfig,
  createSideChat, deleteSideChat, listSideChats, connectSideChat, sideChatPath, sideChatDispatch, type SideChatSession, type SideChatSource,
} from "../services/side-chat"
import { getSessionConfig, patchSessionConfig, sessionConfigRefreshToken } from "../services/config"
import { resolveProjectModel } from "../services/composer-model"
import { showAppDialog } from "../services/app-dialog"
import {
  composerDraftStore, composerDraftKey, composerDraftText, composerQuotation, setComposerDraft, setComposerQuotation,
  captureComposerDraftRevision, clearComposerDraftRevision, composerSubmission, sameComposerDraftRevision,
  type ComposerDraftRevision,
} from "../services/composer-draft"
import { quotedPrompt, type Quotation } from "../services/quotation"
import type { SubagentConversationTranscript, SubagentTranscriptMessage } from "../services/subagent-conversation"
import { subscribeWorkLedgerChanges } from "../services/sse"
import { listenConversationCardScroll } from "../services/conversation-scroll"
import { conversationNavigationTarget } from "../utils/conversation-source-navigation"
import { createTargetPulse } from "./ui/target-pulse"
import { captureTranscriptActionFollow, pauseAutoScrollForReading, setupAutoScroll, type AutoScrollController } from "../utils/dom-utils"
import { suppressMessageNativeTooltips } from "../utils/message-native-tooltip"
import { captureConversationReadingAnchor, resolveConversationReadingTop } from "../utils/conversation-reading-anchor"
import {
  assistantMessageFailure, conversationMessageHasDisplayContent, countPendingUserInputs, isCardBodyMessagePart,
  isMessageAbortedError,
} from "../utils/message-part"
import { isGoalControllerMessage } from "../utils/message"
import { t, type LocalizedFeedback } from "../utils/i18n"
import { ConversationCard } from "./ConversationCard"
import { type InteractionData } from "./InteractionCard"
import { parseComposerCommand } from "../utils/composer-command"
import { classifyComposerCommandError, loadServerSlashCommands } from "../services/composer-command"
import { projectDirectoryKey } from "../utils/project-directory"

const LIST_RETRY_DELAYS = [1500, 3000, 6000] as const

export interface SideChatRequest {
  source: SideChatSource
  intent: "open" | "fork"
  targetSessionID?: string
  selectionEpoch?: number
  quotation?: Quotation
  prompt?: string
  sourceDraft?: ComposerDraftRevision
}

export function SideMessage(props: { message: SubagentTranscriptMessage }) {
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
export function createSideChatSession(props: {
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
  const [deleting, setDeleting] = createSignal(false)
  const [config, setConfig] = createSignal<SideChatConfig>()
  const [reload, setReload] = createSignal(0)
  const retryConfig = () => setReload(value => value + 1)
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
  let listRetryTimer: ReturnType<typeof setTimeout> | undefined
  function cancelListRetry() {
    clearTimeout(listRetryTimer)
    listRetryTimer = undefined
  }
  let attemptedRequest: SideChatRequest | undefined
  let scroll!: HTMLDivElement
  let textarea: HTMLTextAreaElement | undefined
  let listTrigger: HTMLButtonElement | undefined
  let newButton: HTMLButtonElement | undefined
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
  const configOwner = createMemo(() => {
    occurrence()
    const source = props.source
    const sessionID = selected()
    if (!source || !sessionID || (source.authority && !isApiAuthorityCurrent(source.authority))) return
    return { authority: captureApiAuthority(), directory: source.directory, sessionID }
  })
  const projection = createMemo(() => {
    const owner = configOwner()
    return owner && sideChatConfigFor(owner, config())
  })
  const readyConfig = createMemo(() => {
    const value = projection()
    return value?.status === "ready" ? value : undefined
  })
  const configFailure = () => {
    const value = projection()
    return value?.status === "error" ? value : undefined
  }
  const variantBusy = () => readyConfig()?.writing === true
  const canSubmit = () => !!readyConfig() && !variantBusy()
  const variantState = createMemo(() => {
    const current = readyConfig()
    return resolveProjectModel({
      directory: current?.owner.directory ?? "",
      selectedSource: true,
      model: current?.model,
      variant: current?.variant,
      inheritedVariant: current?.inheritedVariant,
    })
  })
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
    cancelListRetry()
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
    cancelListRetry()
    if (!props.source) return
    listRefreshPending = true
    flushListRefresh()
  }

  async function loadSessions(mode: "initial" | "refresh" = "initial", attempt = 0) {
    cancelListRetry()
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
    const epoch = generation
    const key = sourceKey()
    const current = () => !disposed && epoch === generation && isApiAuthorityCurrent(authority) && sourceKey() === key
    const owns = () => listRead === request && !request.signal.aborted && current()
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
      if (mode === "refresh") {
        setListRefreshError(() => error)
        const delay = LIST_RETRY_DELAYS[attempt]
        if (delay !== undefined && (isRequestInterruption(error) ||
          (error instanceof ApiError && error.status >= 500 && error.status < 600))) {
          listRetryTimer = setTimeout(() => {
            listRetryTimer = undefined
            if (current() && !listRead && !creating()) void loadSessions("refresh", attempt + 1)
          }, delay)
        }
      } else {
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
    if (listRetryTimer !== undefined) {
      cancelListRetry()
      listRefreshPending = true
    }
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
        let anchoredEmpty = !position && untrack(() => messages().length === 0)
        setTracking(anchoredEmpty ? false : (position?.following ?? true))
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
          initialPosition: position && !position.following
            ? restorePosition(position)
            : anchoredEmpty
              ? { kind: "position", top: 0, layoutRoot }
              : { kind: "bottom" },
          onViewportResize: () => {
            if (current !== occurrence() || reader?.controller !== controller) return
            const position = sideChatReadingPosition(readingKey)
            if (!position || position.following) return
            reader.restoring = true
            return restorePosition(position, true)
          },
          isTracking: tracking,
          onUserScrollUp: () => { anchoredEmpty = false; setTracking(false); rememberReadingPosition() },
          onFollowRequested: () => { anchoredEmpty = false; setTracking(true); rememberReadingPosition() },
          onPositionRestored: rememberReadingPosition,
        })
        follow = controller
        reader = { token: current, key: readingKey, authority, epoch: boardStore.selectEpoch, controller, restoring: Boolean(position && !position.following) }
        createEffect(() => {
          if (!anchoredEmpty || messages().length === 0) return
          anchoredEmpty = false
          setTracking(true)
          controller.scrollToBottom()
        })
        onCleanup(() => {
          if (reader?.controller === controller) reader = undefined
          controller.cleanup()
          if (follow === controller) follow = undefined
        })
        const owns = () => !disposed && current === occurrence() && selected() === sessionID && isApiAuthorityCurrent(authority)
        const pulse = createTargetPulse()
        onCleanup(listenConversationCardScroll((request) => {
          if (!owns() || request.sessionID !== sessionID || !request.messageID || !scroll.clientHeight ||
              scroll.closest("[hidden], [inert]") || !messageByID().has(request.messageID)) return false
          const target = conversationNavigationTarget(scroll, request)?.()
          if (!target?.isConnected || !target.getClientRects().length) return false
          pauseAutoScrollForReading(target)
          target.scrollIntoView({ block: request.block ?? "start", inline: "nearest" })
          if (request.highlight) pulse(target)
          rememberReadingPosition()
          return true
        }, "side-chat"))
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
  createEffect(
    on([configOwner, sessionConfigRefreshToken, reload], () => {
      const owner = configOwner()
      if (!owner) {
        setConfig(undefined)
        return
      }
      // patchSessionConfig publishes an invalidation before it returns its own receipt.
      if (variantBusy()) return
      setConfig(sideChatConfigFor(owner))
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      const owns = () => !disposed && !controller.signal.aborted && configOwner() === owner &&
        isApiAuthorityCurrent(owner.authority)
      void getSessionConfig(owner, controller.signal).then(
        saved => { if (owns()) setConfig(sideChatConfigReceipt(owner, saved)) },
        error => { if (owns()) setConfig({ owner, status: "error", error }) },
      )
    }),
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
  async function selectVariant(value: string) {
    const current = readyConfig()
    if (!current || current.writing || fileEditorReserved() || creating() || deleting() || sending()) return
    const normalized = value.trim()
    if (normalized === current.variant || (normalized && !variantState().availableVariants.includes(normalized))) return
    const { owner } = current
    const owns = () => !disposed && configOwner() === owner && isApiAuthorityCurrent(owner.authority)
    setConfig({ ...current, writing: true })
    setError("")
    try {
      const saved = await patchSessionConfig({ ...owner, diff: { variant: normalized || null } })
      if (owns()) setConfig(sideChatConfigReceipt(owner, saved))
    } catch (error) {
      if (owns()) setConfig({ owner, status: "error", error })
    }
  }
  async function remove() {
    if (fileEditorReserved() || creating() || deleting()) return
    const source = props.source
    const currentSession = session()
    if (!source || !currentSession) return
    const authority = captureApiAuthority()
    const current = occurrence()
    const sessionID = currentSession.id
    const draftKey = key()
    const label = sessionLabel(currentSession)
    const owns = () => !disposed && current === occurrence() && selected() === sessionID && isApiAuthorityCurrent(authority)
    let deletedRemaining: number | undefined
    await showAppDialog({
      title: t("side_chat.delete_title"),
      message: t("side_chat.delete_confirm", { label }),
      kind: "warning",
      cancel: true,
      okLabel: t("common.delete"),
      okTone: "danger",
      openingGuard: owns,
      onConfirm: async () => {
        if (!owns()) return
        setDeleting(true)
        setError("")
        try {
          await deleteSideChat({ ...source, sessionID, authority })
          if (!isApiAuthorityCurrent(authority) || disposed) return
          setComposerDraft(draftKey, "")
          setComposerQuotation(draftKey, undefined)
          const remaining = sessions().filter((item) => item.id !== sessionID)
          deletedRemaining = remaining.length
          batch(() => {
            setSessions(remaining)
            if (selected() === sessionID) setSelected(remaining[0]?.id ?? "")
          })
          requestListRefresh()
        } catch (error) {
          if (owns()) report(error)
          throw error
        } finally {
          if (!disposed && isApiAuthorityCurrent(authority)) setDeleting(false)
        }
      },
      returnFocusTarget: () => {
        if (deletedRemaining === undefined || disposed || !isApiAuthorityCurrent(authority)) return null
        const target = deletedRemaining > 0 ? listTrigger : newButton
        return target?.isConnected && !target.disabled ? target : null
      },
    })
  }
  async function send() {
    if (fileEditorReserved() || creating() || deleting()) return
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
    const submissionConfig = readyConfig()
    if (!submissionConfig || submissionConfig.writing) return
    const target = submissionConfig.owner
    const authority = captureApiAuthority()
    const current = occurrence()
    const owns = () => !disposed && current === occurrence() && selected() === target.sessionID && isApiAuthorityCurrent(authority)
    const draftKey = key()
    const quoted = composerQuotation(draftKey)
    const effort = variantState()
    const variant = command.kind === "slash" || effort.explicit ? effort.effectiveVariant || undefined : undefined
    setSending(true)
    setError("")
    try {
      const catalog = command.kind === "slash" ? await loadServerSlashCommands(target.directory, authority) : []
      if (!owns() || readyConfig() !== submissionConfig) return
      const dispatch = sideChatDispatch(target, command, catalog, submissionConfig.model, variant, quoted)
      const submission = await composerSubmission(draftKey, quotedPrompt(text, quoted))
      if (!owns() || readyConfig() !== submissionConfig) return
      const revision = captureComposerDraftRevision(draftKey)
      scrollToLatest()
      await apiJson(dispatch.path, {
        authority,
        method: "POST",
        timeoutMilliseconds: null,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageID: submission.messageID, ...dispatch.body }),
      })
      if (
        isApiAuthorityCurrent(authority) &&
        revision?.entry.submission?.messageID === submission.messageID &&
        quotedPrompt(revision.entry.text.trim(), revision.entry.quotation) === submission.text
      )
        await clearComposerDraftRevision(revision)
    } catch (error) {
      if (owns()) report(command.kind === "slash" ? classifyComposerCommandError(command.name, error) : error)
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

  return {
    sessions, selected, setSelected, goalOpenRequest, setGoalOpenRequest, connected, creating, deleting, variantState,
    configFailure, retryConfig, canSubmit, variantBusy, selectVariant, remove, sessionListState,
    listRefreshError, sending, interactions, stopping, error, setError, errorCancelled, tracking, historyKey,
    historyExpanded, session, key, goalCommand, inherited, displayedMessages, history, messages, messageIDs,
    messageByID, sessionLabel, running, submittedDraftAccepted, preparing, sourceRequired, rememberReadingPosition,
    requestListRefresh, loadSessions, create, quote, scrollToLatest, send, stop,
    get scroll() { return scroll },
    set scroll(value: typeof scroll) { scroll = value },
    get textarea() { return textarea },
    set textarea(value: typeof textarea) { textarea = value },
    get listTrigger() { return listTrigger },
    set listTrigger(value: typeof listTrigger) { listTrigger = value },
    get newButton() { return newButton },
    set newButton(value: typeof newButton) { newButton = value },
    get listRetry() { return listRetry },
    set listRetry(value: typeof listRetry) { listRetry = value },
    get follow() { return follow },
  }
}

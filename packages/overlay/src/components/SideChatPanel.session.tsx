import { batch, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js"
import { apiJson, ApiError, isRequestInterruption, captureApiAuthority, getServerUrl, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { boardStore } from "../store/board"
import { fileEditorReserved } from "../services/file-workbench"
import {
  sideChatConfigFor, sideChatConfigReceipt, type SideChatConfig,
  createSideChat, deleteSideChat, listSideChats, sideChatPath, sideChatDispatch, type SideChatSession, type SideChatSource,
} from "../services/side-chat"
import { getSessionConfig, patchSessionConfig, sessionConfigRefreshToken } from "../services/config"
import { resolveProjectModel } from "../services/composer-model"
import { showAppDialog } from "../services/app-dialog"
import {
  composerDraftStore, composerDraftKey, composerDraftText, composerQuotation, draftStorageUpgrade, setComposerDraft, setComposerQuotation,
  captureComposerDraftRevision, clearComposerDraftRevision, composerSubmission, forgetComposerSubmission,
  sameComposerDraftRevision, shouldForgetComposerSubmission, type ComposerDraftRevision,
} from "../services/composer-draft"
import { quotedPrompt, type Quotation } from "../services/quotation"
import { subscribeWorkLedgerChanges } from "../services/sse"
import { t, type LocalizedFeedback } from "../utils/i18n"
import { parseComposerCommand } from "../utils/composer-command"
import { classifyComposerCommandError, loadServerSlashCommands } from "../services/composer-command"
import { projectDirectoryKey } from "../utils/project-directory"
import { conversationDisclosureExpanded } from "../store/conversation-ui"
import { captureTranscriptActionFollow } from "../utils/dom-utils"
import { isMessageAbortedError } from "../utils/message-part"
import { createSideChatTranscript } from "./SideChatPanel.transcript"
export { SideMessage } from "./SideChatPanel.transcript"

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
  const [creating, setCreating] = createSignal(false)
  const [config, setConfig] = createSignal<SideChatConfig>()
  const [configRetrying, setConfigRetrying] = createSignal(false)
  const [reload, setReload] = createSignal(0)
  let configRetry: HTMLButtonElement | undefined
  let configRetryOwnedFocus = false
  const retryConfig = () => {
    if (configRetrying()) return
    const active = document.activeElement
    configRetryOwnedFocus = Boolean(
      configRetry && (active === configRetry || configRetry.contains(active) || active === document.body),
    )
    setConfigRetrying(true)
    setReload((value) => value + 1)
  }
  const [sessionListState, setSessionListState] = createSignal<"idle" | "loading" | "ready" | "error">("idle")
  const [listRefreshError, setListRefreshError] = createSignal<unknown>()
  const [sending, setSending] = createSignal(false)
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
  let sourceLifetime = new AbortController()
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
  let textarea: HTMLTextAreaElement | undefined
  let listTrigger: HTMLButtonElement | undefined
  let newButton: HTMLButtonElement | undefined
  let deleteButton: HTMLButtonElement | undefined
  let listRetry: HTMLButtonElement | undefined
  const sourceKey = () => `${captureApiAuthority().revision}\0${JSON.stringify(props.source)}`
  const occurrence = createMemo(() => ({ source: sourceKey(), selection: selection() }))
  const historyKey = () => `side-history:${JSON.stringify([sourceKey(), selected()])}`
  const historyExpanded = () => conversationDisclosureExpanded(historyKey(), false)
  const session = createMemo(() => sessions().find((item) => item.id === selected()))
  const key = () => composerDraftKey("side-chat", getServerUrl(), props.source?.directory ?? "", selected())
  const goalCommand = createMemo(() => parseComposerCommand(composerDraftText(key())).kind === "goal")
  const report = (error: unknown) => setError(() => error)
  const [deletion, setDeletion] = createSignal<{ authority: ApiAuthority; token: ReturnType<typeof occurrence> }>()
  const deleting = () => {
    const owner = deletion()
    return !!owner && owner.token === occurrence() && isApiAuthorityCurrent(owner.authority)
  }
  createEffect(on(sourceKey, () => void loadSessions()))
  const transcript = createSideChatTranscript(props, occurrence, session, () => {
    setSending(false)
    setStopping(false)
  }, report)
  const { connected, active, messages, scrollToLatest } = transcript
  function captureSideChatReply() {
    const current = occurrence()
    return {
      owns: () => !disposed && current === occurrence(),
      follow: () => transcript.follow?.contentChanged(),
      composer: () => textarea,
    }
  }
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
  onCleanup(() => {
    disposed = true
    cancelListRetry()
    sourceLifetime.abort()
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
      sourceLifetime.abort()
      sourceLifetime = new AbortController()
      listRead?.abort()
      listRead = undefined
      createRead?.abort()
      createRead = undefined
      listRefreshPending = false
      batch(() => {
        setSessionListState(source ? "loading" : "idle")
        setSessions([])
        setSelected("")
        setDeletion(undefined)
        setError("")
        setListRefreshError(undefined)
        setCreating(false)
      })
    }
    if (!source) return
    const authority = captureApiAuthority()
    const request = new AbortController()
    listRead = request
    const lifetime = sourceLifetime.signal
    const key = sourceKey()
    const current = () => !lifetime.aborted && isApiAuthorityCurrent(authority) && sourceKey() === key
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
    if (!source || creating() || deleting() || sessionListState() !== "ready") return
    const lifetime = sourceLifetime.signal
    const authority = captureApiAuthority()
    if (source.authority && !isApiAuthorityCurrent(source.authority)) return
    createRead?.abort()
    const controller = new AbortController()
    createRead = controller
    const owns = () => !lifetime.aborted && createRead === controller && !controller.signal.aborted && isApiAuthorityCurrent(authority)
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
        if (token === occurrence() && !lifetime.aborted && selected() === created.id && isApiAuthorityCurrent(authority) &&
          !fileEditorReserved() && textarea?.isConnected && !textarea.disabled && !textarea.readOnly) textarea.focus()
      })
    } catch (error) {
      if (owns()) {
        if (request) attemptedRequest = currentDraftRequest(request)
        report(error)
      }
    } finally {
      if (createRead === controller) createRead = undefined
      if (!lifetime.aborted && isApiAuthorityCurrent(authority)) {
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
      deleting() ||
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
    on([configOwner, sessionConfigRefreshToken, reload], () => {
      const owner = configOwner()
      if (!owner) {
        setConfigRetrying(false)
        configRetryOwnedFocus = false
        setConfig(undefined)
        return
      }
      // patchSessionConfig publishes an invalidation before it returns its own receipt.
      if (variantBusy()) return
      const current = untrack(config)
      const keepFailureVisible = Boolean(
        untrack(configRetrying) &&
          current?.status === "error" &&
          current.owner.sessionID === owner.sessionID &&
          current.owner.directory === owner.directory &&
          current.owner.authority.revision === owner.authority.revision,
      )
      if (!keepFailureVisible) {
        setConfigRetrying(false)
        configRetryOwnedFocus = false
        setConfig(sideChatConfigFor(owner))
      }
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      const owns = () => !disposed && !controller.signal.aborted && configOwner() === owner &&
        isApiAuthorityCurrent(owner.authority)
      void getSessionConfig(owner, controller.signal).then(
        saved => {
          if (!owns()) return
          const restoreFocus = configRetryOwnedFocus
          configRetryOwnedFocus = false
          setConfigRetrying(false)
          setConfig(sideChatConfigReceipt(owner, saved))
          if (restoreFocus) {
            window.requestAnimationFrame(() => {
              if (!owns() || fileEditorReserved()) return
              const active = document.activeElement
              if (active && active !== document.body && active !== document.documentElement && active !== configRetry) return
              if (textarea?.isConnected && !textarea.disabled) textarea.focus({ preventScroll: true })
            })
          }
        },
        error => {
          if (!owns()) return
          const restoreFocus = configRetryOwnedFocus
          configRetryOwnedFocus = false
          setConfigRetrying(false)
          setConfig({ owner, status: "error", error })
          if (restoreFocus) {
            window.requestAnimationFrame(() => {
              if (!owns()) return
              const active = document.activeElement
              if (active && active !== document.body && active !== document.documentElement && active !== configRetry) return
              if (configRetry?.isConnected && !configRetry.disabled) configRetry.focus({ preventScroll: true })
            })
          }
        },
      )
    }),
  )
  function quote(quotation: Quotation) {
    if (fileEditorReserved() || creating()) return
    const current = occurrence()
    const authority = captureApiAuthority()
    setComposerQuotation(key(), quotation)
    queueMicrotask(() => {
      if (!disposed && current === occurrence() && isApiAuthorityCurrent(authority) && textarea?.isConnected) textarea.focus()
    })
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
    if (!source || !currentSession || (source.authority && !isApiAuthorityCurrent(source.authority))) return
    const authority = captureApiAuthority()
    const current = occurrence()
    const sessionID = currentSession.id
    const draftKey = key()
    const label = sessionLabel(currentSession)
    const lifetime = sourceLifetime.signal
    const sameSource = () => !lifetime.aborted && current.source === sourceKey() && isApiAuthorityCurrent(authority)
    const owns = () => sameSource() && current === occurrence()
    const opener = (document.activeElement instanceof HTMLElement ? document.activeElement : null) ?? deleteButton ?? null
    let deleted = false
    let focusOwner: ReturnType<typeof occurrence> | undefined
    await showAppDialog({
      title: t("side_chat.delete_title"),
      message: t("side_chat.delete_confirm", { label }),
      kind: "warning",
      cancel: true,
      okLabel: t("common.delete"),
      okTone: "danger",
      openingGuard: owns,
      signal: lifetime,
      onConfirm: async () => {
        if (!owns() || deleting()) return
        const owner = { authority, token: current }
        setDeletion(owner)
        setError("")
        try {
          await deleteSideChat({ ...source, sessionID, authority }, lifetime)
          if (!sameSource()) return
          deleted = true
          setComposerDraft(draftKey, "")
          setComposerQuotation(draftKey, undefined)
          const remaining = sessions().filter((item) => item.id !== sessionID)
          const restoreFocus = owns()
          listRead?.abort()
          listRead = undefined
          batch(() => {
            setSessions(remaining)
            if (selected() === sessionID) setSelected(remaining[0]?.id ?? "")
          })
          if (restoreFocus) focusOwner = occurrence()
          requestListRefresh()
        } catch (error) {
          if (!owns()) return
          report(error)
          throw error
        } finally {
          if (deletion() === owner) setDeletion(undefined)
        }
      },
      returnFocusTarget: () => {
        if (deleted) {
          if (!sameSource() || focusOwner !== occurrence()) return null
          const target = sessions().length ? listTrigger : newButton
          return target?.isConnected && !target.disabled ? target : null
        }
        if (!owns()) return null
        const target = opener?.isConnected && !opener.matches(":disabled") ? opener : deleteButton
        return target?.isConnected && !target.matches(":disabled") ? target : null
      },
    })
  }
  async function send() {
    if (draftStorageUpgrade() || fileEditorReserved() || creating() || deleting()) return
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
    const activeBeforeSend = document.activeElement
    const composerOwnedFocus = Boolean(
      textarea &&
        activeBeforeSend &&
        (activeBeforeSend === textarea ||
          activeBeforeSend.closest(".side-chat-composer") === textarea.closest(".side-chat-composer")),
    )
    const restoreTextareaFocus = () => {
      if (!composerOwnedFocus || !owns()) return
      window.requestAnimationFrame(() => {
        if (!owns() || !textarea?.isConnected || textarea.disabled || textarea.readOnly) return
        if (textarea.getClientRects().length === 0 || textarea.closest('[inert], [hidden], [aria-hidden="true"]')) return
        const active = document.activeElement
        if (
          active &&
          active !== document.body &&
          active !== document.documentElement &&
          active.isConnected &&
          active.closest(".side-chat-composer") !== textarea.closest(".side-chat-composer")
        ) {
          return
        }
        textarea.focus({ preventScroll: true })
      })
    }
    setSending(true)
    setError("")
    let submittedMessageID: string | undefined
    try {
      const catalog = command.kind === "slash" ? await loadServerSlashCommands(target.directory, "chat", authority) : []
      if (!owns() || readyConfig() !== submissionConfig) return
      const dispatch = sideChatDispatch(target, command, catalog, submissionConfig.model, variant, quoted)
      const submission = await composerSubmission(draftKey, quotedPrompt(text, quoted))
      submittedMessageID = submission.messageID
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
      if (submittedMessageID && shouldForgetComposerSubmission(error) && isApiAuthorityCurrent(authority)) {
        forgetComposerSubmission(draftKey, submittedMessageID)
      }
      if (owns()) report(command.kind === "slash" ? classifyComposerCommandError(command.name, error) : error)
    } finally {
      if (owns()) {
        setSending(false)
        restoreTextareaFocus()
      }
    }
  }
  async function stop() {
    if (!props.source || !selected() || stopping()) return
    const authority = captureApiAuthority()
    const current = occurrence()
    const sessionID = selected()
    const owns = () => !disposed && current === occurrence() && selected() === sessionID && isApiAuthorityCurrent(authority)
    const followStop = captureTranscriptActionFollow(transcript.scroll)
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
    configFailure, configRetrying, retryConfig, canSubmit, variantBusy, selectVariant, remove, sessionListState,
    listRefreshError, sending, stopping, error, setError, errorCancelled, transcript, historyKey,
    historyExpanded, session, key, goalCommand,
    sessionLabel, running, submittedDraftAccepted, preparing, sourceRequired,
    requestListRefresh, loadSessions, create, quote, scrollToLatest, send, stop, captureSideChatReply,
    get textarea() { return textarea },
    set textarea(value: typeof textarea) { textarea = value },
    get listTrigger() { return listTrigger },
    set listTrigger(value: typeof listTrigger) { listTrigger = value },
    get newButton() { return newButton },
    set newButton(value: typeof newButton) { newButton = value },
    get deleteButton() { return deleteButton },
    set deleteButton(value: typeof deleteButton) { deleteButton = value },
    get listRetry() { return listRetry },
    set listRetry(value: typeof listRetry) { listRetry = value },
    get configRetry() { return configRetry },
    set configRetry(value: typeof configRetry) { configRetry = value },
  }
}

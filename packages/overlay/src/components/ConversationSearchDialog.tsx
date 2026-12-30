import { ConversationPages } from "./ConversationPages"
import type { ConversationCursor } from "../services/conversation-history-path"
import { createEffect, createMemo, createSignal, on, onCleanup, Show } from "solid-js"
import { Dialog } from "./ui/Dialog"
import { ComboboxControl } from "./ui/ComboboxControl"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { SourceSearchContext, sourceLabel } from "./SourceParts"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { loadConversationSearchSnapshot, type ConversationSearchSnapshot, type ConversationSearchTarget } from "../services/conversation-snapshot"
import { createConversationSearch, normalizeConversationSearchQuery, type ConversationSearchHit } from "../services/conversation-search"
import { loadOlderConversationHistory, ownsConversationHistory } from "../services/conversation"
import { renderedConversationCardTargetForMessage } from "../services/tree-writer"
import { requestConversationCardScroll } from "../services/conversation-scroll"
import { boardStore } from "../store/board"
import { conversationAgentRecordsForSource } from "../store/conversation-agents"
import { isSubagentActivityRecord, subagentProgressCardID } from "../utils/subagent-presentation"
import { setCardExpanded, setConversationDisclosureExpanded, setToolPayloadDisplayState } from "../store/conversation-ui"
import { assistantStructuredResponseText, structuredResponseDisplayKey } from "../utils/message-part"
import { parentIDChainForCard } from "../utils/card-tree"
import { getLocale, t } from "../utils/i18n"
import { isPlainEscapeKey } from "../utils/keyboard"
import { assistantMessageAuthorLabel, isGoalControllerMessage, userMessageAuthorLabel } from "../utils/message"
import { isHiddenTranscriptMessage } from "../utils/message-origin"
import { formatErrorDetails, reportError } from "../services/diagnostics"
import { conversationSourceExcerptKey, conversationSourceIdentity, isConversationSourcePart } from "../utils/conversation-source"

type ConversationSearchRead =
  | { kind: "idle" }
  | { kind: "loading"; previousFailure?: string; retainedSnapshot?: ConversationSearchSnapshot }
  | { kind: "ready"; snapshot: ConversationSearchSnapshot }
  | { kind: "failed"; details: string }

export function ConversationSearchDialog(props: {
  open: boolean
  target: () => ConversationSearchTarget | null
  onClose: () => void
  returnFocusTarget: () => HTMLElement | null
}) {
  const [read, setRead] = createSignal<ConversationSearchRead>({ kind: "idle" })
  const [pages, setPages] = createSignal<ConversationCursor[]>([])
  const [query, setQuery] = createSignal("")
  const [locating, setLocating] = createSignal("")
  const [locateError, setLocateError] = createSignal<{ details: string }>()
  let input: HTMLInputElement | undefined
  let landedFocusTarget: HTMLElement | null = null

  function resolveSearchDestinationFocusTarget(element: HTMLElement): HTMLElement {
    const interactive = element.matches("button:not(:disabled), a[href], [tabindex]:not([tabindex='-1'])")
      ? element
      : element.querySelector<HTMLElement>(
          "button:not(:disabled), a[href], [tabindex]:not([tabindex='-1'])",
        )
    if (interactive && interactive.isConnected && interactive.getClientRects().length > 0) {
      return interactive
    }
    if (!element.hasAttribute("tabindex") && element.tabIndex < 0) {
      element.setAttribute("tabindex", "-1")
    }
    return element
  }
  let controller: AbortController | undefined
  let ownsSnapshot: (() => boolean) | undefined
  let snapshotToken = 0
  let acceptedToken = 0
  let disposed = false
  const snapshot = createMemo(() => {
    const current = read()
    if (current.kind === "loading") return current.retainedSnapshot
    return current.kind === "ready" ? current.snapshot : undefined
  })
  const messages = createMemo(() => new Map(snapshot()?.messages.map(message => [message.id, message])))
  const search = createMemo(() => {
    const accepted = snapshot()
    return accepted ? createConversationSearch(accepted) : undefined
  })
  const hits = createMemo(() => search()?.(query()) ?? [])
  const readFailureDetails = (current: ConversationSearchRead) =>
    current.kind === "failed" ? current.details : current.kind === "loading" ? current.previousFailure : undefined
  const feedback = createMemo(() => {
    const details = readFailureDetails(read()), failedLocate = locateError()
    if (details !== undefined) return { key: "chat.search_failed" as const, details }
    if (failedLocate) return { key: "chat.search_unavailable" as const, details: failedLocate.details }
  })
  const status = () => {
    const current = read()
    if (current.kind === "loading") return t("common.loading")
    if (locating()) return t("chat.search_locating")
    if (current.kind !== "ready") return
    if (query()) {
      const count = hits().length
      return t(count === 1 ? "chat.search_result" : "chat.search_results", { count: count.toLocaleString(getLocale()) })
    }
    const visibleCount = current.snapshot.messages.filter(
      (message) => !isGoalControllerMessage(message) && !isHiddenTranscriptMessage({ info: message.info, parts: message.parts }),
    ).length
    return t("chat.search_ready", { count: visibleCount.toLocaleString(getLocale()) })
  }
  const date = createMemo(() => new Intl.DateTimeFormat(getLocale(), { dateStyle: "medium", timeStyle: "short" }))
  const hitSource = (hit: ConversationSearchHit) => {
    if (!hit.sourceId) return undefined
    const part = messages().get(hit.id)?.parts.find(part =>
      isConversationSourcePart(part) && part.sourceId === hit.sourceId)
    return isConversationSourcePart(part) ? part : undefined
  }
  const hitAuthorLabel = (hit: ConversationSearchHit) =>
    hit.role === "user" ? userMessageAuthorLabel(hit.author) : assistantMessageAuthorLabel(hit.author)
  const hitLabel = (hit: ConversationSearchHit) => {
    const source = hitSource(hit)
    const author = hitAuthorLabel(hit)
    const { before, match, after } = hit.preview
    const preview = before + match + after
    return source ? `${author} · ${sourceLabel(source)} · ${preview}` : `${author} · ${preview}`
  }

  async function load(path: ConversationCursor[] = []): Promise<void> {
    const target = props.target()
    if (!props.open || !target) return
    const current = read()
    const retainedSnapshot = current.kind === "ready" && ownsSnapshot?.() ? current.snapshot : undefined
    controller?.abort()
    const request = new AbortController()
    controller = request
    const token = ++snapshotToken
    const authority = captureApiAuthority(), epoch = boardStore.selectEpoch
    const ownsTarget = () => !disposed && props.open &&
      isApiAuthorityCurrent(authority) && boardStore.selectEpoch === epoch &&
      props.target()?.kind === target.kind && props.target()?.id === target.id && props.target()?.directory === target.directory
    const ownsFetch = () => ownsTarget() && controller === request && !request.signal.aborted
    const ownsAccepted = () => ownsTarget() && acceptedToken === token
    setRead({ kind: "loading", previousFailure: readFailureDetails(current), retainedSnapshot })
    setLocateError(undefined)
    try {
      setPages(path)
      const snapshot = await loadConversationSearchSnapshot(target, { authority, signal: request.signal }, path.at(-1))
      if (ownsFetch()) {
        acceptedToken = token
        ownsSnapshot = ownsAccepted
        setRead({ kind: "ready", snapshot })
      }
    } catch (cause) {
      if (ownsFetch()) {
        acceptedToken = 0
        ownsSnapshot = undefined
        const details = formatErrorDetails(cause)
        setRead({ kind: "failed", details })
        reportError({ title: t("chat.search_failed"), details })
      }
    } finally {
      const stillCurrent = controller === request
      if (stillCurrent) controller = undefined
      if (!disposed && stillCurrent && read().kind === "loading") setRead({ kind: "idle" })
    }
  }

  createEffect(on(() => props.open, (open) => {
    if (open) void load()
    else {
      snapshotToken++
      acceptedToken = 0
      controller?.abort()
      controller = undefined
      ownsSnapshot = undefined
      setRead({ kind: "idle" })
      setPages([])
      setQuery("")
      setLocateError(undefined)
      setLocating("")
    }
  }))
  onCleanup(() => {
    disposed = true
    snapshotToken++
    acceptedToken = 0
    controller?.abort()
    controller = undefined
    ownsSnapshot = undefined
  })

  async function locate(hit: ConversationSearchHit | null): Promise<void> {
    if (!hit || locating() || !ownsSnapshot?.()) return
    const owns = ownsSnapshot, authority = captureApiAuthority(), source = boardStore.selectedSource
    const snapshotTarget = props.target()
    if (!source || source.kind !== snapshotTarget?.kind || source.id !== snapshotTarget.id) return
    setLocating(hit.id)
    setLocateError(undefined)
    try {
      if (!ownsConversationHistory(source, authority)) throw new Error("Conversation history owner changed")
      const message = messages().get(hit.id)
      if (!message) throw new Error("Original message snapshot owner changed")
      const resolveTarget = () => {
        const participant = conversationAgentRecordsForSource(source).find(record =>
          record.sessionID === message.info.sessionID && isSubagentActivityRecord(record))
        return participant
          ? { renderedCardID: subagentProgressCardID(participant.sessionID), sessionID: participant.sessionID }
          : renderedConversationCardTargetForMessage(hit.id)
      }
      let target = resolveTarget()
      while (!target) {
        const loaded = await loadOlderConversationHistory(source, authority)
        if (!owns()) return
        if (!loaded) break
        target = resolveTarget()
      }
      if (!owns()) return
      if (!target) throw new Error("Original message has no rendered target")
      for (const id of [...parentIDChainForCard(target.renderedCardID), target.renderedCardID]) setCardExpanded(id, true)
      setConversationDisclosureExpanded(`delegated-context:message:${hit.id}`, true)
      const sourcePart = message.parts.find(part => isConversationSourcePart(part) && part.sourceId === hit.sourceId)
      if (sourcePart && isConversationSourcePart(sourcePart) && sourcePart.type !== "source-file" && sourcePart.snippet) {
        setCardExpanded(conversationSourceExcerptKey(sourcePart), true)
      }
      const payloadIdentity = hit.structuredResponse ? structuredResponseDisplayKey(hit.id) : undefined
      if (payloadIdentity) {
        if (assistantStructuredResponseText(message.info) === undefined) throw new Error("Original structured response is missing")
        setToolPayloadDisplayState(payloadIdentity, { raw: true, expanded: true })
      }
      let landedElement: HTMLElement | undefined
      const found = await requestConversationCardScroll({
        cardID: target.renderedCardID,
        messageID: hit.id,
        sourceIdentity: isConversationSourcePart(sourcePart) ? conversationSourceIdentity(sourcePart) : undefined,
        payloadIdentity,
        sessionID: target.sessionID,
        block: "start",
        highlight: true,
        onLanded: (element) => {
          landedElement = element
        },
      })
      if (!owns()) return
      if (!found) throw new Error("Original message could not be located")
      landedFocusTarget = landedElement?.isConnected ? resolveSearchDestinationFocusTarget(landedElement) : null
      props.onClose()
    } catch (cause) {
      if (owns()) {
        const details = formatErrorDetails(cause)
        setLocateError({ details })
        reportError({ title: t("chat.search_unavailable"), details })
      }
    } finally {
      if (owns()) setLocating("")
    }
  }

  return <Dialog open={props.open} title={t("chat.search_action")} class="cmdk-dialog conversation-search-dialog"
    overlayClass="cmdk-backdrop" formClass="cmdk-panel" onClose={props.onClose}
    returnFocusTarget={() => {
      const landed = landedFocusTarget
      landedFocusTarget = null
      if (landed?.isConnected) return landed
      return props.returnFocusTarget?.() ?? null
    }}
    onOpenAutoFocus={(event) => {
      event.preventDefault()
      if (input?.isConnected) input.focus()
    }}>
    <ComboboxControl<ConversationSearchHit> class="cmdk-combobox" controlClass="cmdk-control" inputClass="cmdk-input"
      leadingIcon="search"
      clearable
      clearDataUI="conversation-search-clear"
      listboxClass="cmdk-list" optionClass="cmdk-item" optionLabelClass="cmdk-item-label"
      inputID="conversationSearchInput" listboxID="conversationSearchListbox" inputRef={(element) => { input = element }}
      options={hits()} optionValue="id" optionTextValue={hitLabel} optionLabel={hitLabel} value={null}
      open={props.open} defaultFilter={() => true} allowsEmptyCollection closeOnSelection={false}
      onInputChange={(value) => setQuery(normalizeConversationSearchQuery(value))}
      preserveFocusedOptionOnInputChange={(value) => normalizeConversationSearchQuery(value) === query()}
      noResetInputOnBlur
      preserveListFocusOnTab
      onInputKeyDown={(event) => {
        if (!isPlainEscapeKey(event)) return
        event.preventDefault()
        event.stopPropagation()
        props.onClose()
      }}
      onChange={(hit) => void locate(hit)} ariaLabel={t("chat.search_placeholder")} placeholder={t("chat.search_placeholder")}
      renderOptionLabel={(hit) => <span class="conversation-search-hit">
        <span class="conversation-search-hit__meta"><strong>{hitAuthorLabel(hit)}</strong><time>{date().format(hit.created)}</time></span>
        <Show when={hitSource(hit)}>{(source) => <SourceSearchContext source={source()} />}</Show>
        <span>{hit.preview.before}<mark class="conversation-search-hit__match">{hit.preview.match}</mark>{hit.preview.after}</span>
      </span>}
      optionData={(hit) => ({ "data-message-id": hit.id })}
      emptyContent={<Show when={snapshot()}>{(accepted) => <div class="cmdk-empty">{
        t(query() ? "chat.search_empty" : accepted().messages.length ? "chat.search_hint" : "chat.search_no_messages")
      }</div>}</Show>}
    />
    <Show when={feedback()}>{(error) => <Feedback class="conversation-search-feedback" tone="error" details={error().details}>
      {t(error().key)}
    </Feedback>}</Show>
    <div class="cmdk-footer conversation-search-footer">
      <div role="status" aria-live="polite">{status()}</div>
      <ConversationPages path={pages()} older={snapshot()?.older} busy={read().kind === "loading" || !!locating()}
        change={path => void load(path)} />
      <Button class="conversation-search-reload" type="button" variant="outline" size="sm" tone="neutral" aria-disabled={read().kind === "loading" || !!locating() || undefined} aria-busy={read().kind === "loading" || undefined} onClick={() => {
        if (read().kind !== "loading" && !locating()) void load(read().kind === "failed" ? pages() : [])
      }}>{t(readFailureDetails(read()) === undefined ? "common.refresh" : read().kind === "loading" ? "common.retrying" : "common.retry")}</Button>
      <Button type="button" variant="outline" size="sm" tone="neutral" onClick={props.onClose}>{t("common.close")}</Button>
    </div>
  </Dialog>
}

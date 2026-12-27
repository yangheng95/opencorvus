import { Key } from "@solid-primitives/keyed"
import { createEffect, createMemo, createSignal, untrack, Match, onCleanup, Show, Switch } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent, onAuthChange } from "../services/api"
import { showAppDialog } from "../services/app-dialog"
import { rsiRevision, wakeInbox } from "../services/rsi-event-inbox"
import {
  applyRsiConversationStreamEvent, closeRsiGatewayConversation, connectRsiConversationStream, rsiConversationSettled,
  rsiGatewayConversationOpen, rsiGatewayConversationTarget, selectRsiGatewayConversation,
} from "../services/rsi-gateway-conversation"
import {
  cancelRsiOperation, fetchRsiConversation, fetchRsiConversations, fetchRsiGenerationDiff, fetchRsiOverview,
  promoteRsiCommit, RSI_CONVERSATION_HISTORY_LIMIT, rollbackRsiGenome, triggerRsiEvolution,
  type RsiConversationSnapshot, type RsiConversationSummary, type RsiEvolveResponse,
} from "../services/rsi-genome"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { localeTag, t } from "../utils/i18n"
import { guardNativeFormEnter } from "../utils/keyboard"
import { reasonLabel } from "./settings/rsi-control"
import { RsiInfoIcon } from "./settings/RsiInfoIcon"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Dialog } from "./ui/Dialog"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { SelectControl } from "./ui/SelectControl"
import { TextField } from "./ui/TextField"
import { statusTone, scopeLabel, historyTitle, historyDetail, ConversationMessage } from "./gateway-messages"

function createConversationReader() {
  const [snapshot, setSnapshot] = createSignal<RsiConversationSnapshot | null>(null)
  const [history, setHistory] = createSignal<RsiConversationSummary[]>([])
  const [historyError, setHistoryError] = createSignal(false)
  const [loadError, setLoadError] = createSignal(false)
  const [empty, setEmpty] = createSignal(false)
  const [reconnecting, setReconnecting] = createSignal(false)
  const [refresh, setRefresh] = createSignal(0)
  const retry = () => setRefresh((value) => value + 1)
  onCleanup(onAuthChange(closeRsiGatewayConversation))

  createEffect(() => {
    const target = rsiGatewayConversationTarget()
    if (!target) {
      setHistory([])
      setHistoryError(false)
      return
    }
    rsiRevision()
    refresh()
    const authority = captureApiAuthority()
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const current = () => !controller.signal.aborted && isApiAuthorityCurrent(authority)
    void fetchRsiConversations({
      scope: target.scope,
      projectID: target.projectID,
      directory: target.projectDirectory,
      limit: RSI_CONVERSATION_HISTORY_LIMIT,
      authority,
      signal: controller.signal,
    }).then(
      ({ conversations }) => {
        if (!current()) return
        setHistoryError(false)
        setHistory(conversations)
        if (target.correlationID) return
        const latest =
          conversations.find((item) => item.status === "running" || item.status === "staged") ?? conversations[0]
        if (latest) selectRsiGatewayConversation(latest.correlationID)
        else setEmpty(true)
      },
      () => {
        if (current()) setHistoryError(true)
      },
    )
  })

  createEffect(() => {
    const target = rsiGatewayConversationTarget()
    refresh()
    setSnapshot(null)
    setReconnecting(false)
    setLoadError(false)
    setEmpty(false)
    if (!target?.correlationID) return
    const id = target.correlationID
    const authority = captureApiAuthority()
    const controller = new AbortController()
    let dispose: (() => void) | undefined
    onCleanup(() => {
      controller.abort()
      dispose?.()
    })
    const current = () => !controller.signal.aborted && isApiAuthorityCurrent(authority)
    const matches = (data: RsiConversationSnapshot) =>
      data.correlationID === id && data.scope === target.scope && data.projectID === target.projectID

    const revisionAtRead = untrack(rsiRevision)
    // The first stream frame is a fresh snapshot, including anything emitted during the initial read.
    void fetchRsiConversation(id, { authority, signal: controller.signal }).then(
      (data) => {
        if (!current()) return
        if (!matches(data)) return setLoadError(true)
        setSnapshot(applyRsiConversationStreamEvent(null, { type: "conversation.connected", snapshot: data }))
        if (rsiConversationSettled(data.status)) {
          if (revisionAtRead !== rsiRevision()) retry()
          return
        }
        dispose = connectRsiConversationStream(id, authority, {
          onConnection: (connected) => setReconnecting(!connected),
          onError: () => setReconnecting(true),
          onEvent(event) {
            if (!current() || ("snapshot" in event && !matches(event.snapshot))) return
            setReconnecting(false)
            return setSnapshot((prior) => applyRsiConversationStreamEvent(prior, event))
          },
        })
      },
      () => {
        if (current()) setLoadError(true)
      },
    )
  })
  // The stream retires on settlement. Only the selected settled correlation
  // needs a fresh rollback projection when another window changes deployment.
  createEffect((previous: number | undefined) => {
    const revision = rsiRevision()
    const selected = untrack(snapshot)
    if (previous !== undefined && revision !== previous && selected && rsiConversationSettled(selected.status)) retry()
    return revision
  })
  const conversations = createMemo(() => {
    const selected = snapshot()
    const items = history()
    if (!selected || items.some((item) => item.correlationID === selected.correlationID)) return items
    return [selected, ...items]
  })
  return { snapshot, conversations, historyError, empty, loadError, reconnecting, retry }
}

type Action = "start" | "approve" | "reject" | "cancel" | "rollback"

export function RsiGatewayConversationModal() {
  const { snapshot, conversations, historyError, empty, loadError, reconnecting, retry } = createConversationReader()
  const [busy, setBusy] = createSignal(false)
  const [notice, setNotice] = createSignal<{ tone: "info" | "error"; key: string; reason?: string; diagnostic?: string }>()
  const [note, setNote] = createSignal("")
  const [diff, setDiff] = createSignal<{ loading: boolean; content?: string; error?: boolean }>()
  let diffRequest: AbortController | undefined
  let body: HTMLDivElement | undefined
  let composerInput: HTMLInputElement | undefined
  let restoreComposerAfterSubmit: {
    correlationID: string
    authority: ReturnType<typeof captureApiAuthority>
  } | undefined
  let historyConfirmation: AbortController | undefined
  let follow = true
  const scroll = createAnimationFrameScheduler(() => {
    if (body && follow) body.scrollTop = body.scrollHeight
  })
  function closeDiff() {
    diffRequest?.abort()
    setDiff()
  }

  createEffect(() => {
    rsiGatewayConversationTarget()
    follow = true
    setBusy(false)
    setNotice()
    setNote("")
    closeDiff()
    onCleanup(() => {
      historyConfirmation?.abort()
      historyConfirmation = undefined
      diffRequest?.abort()
      scroll.cancel()
    })
  })
  createEffect(() => {
    snapshot()?.messages
    diff()
    if (rsiGatewayConversationOpen()) scroll.schedule()
  })
  createEffect(() => {
    const target = rsiGatewayConversationTarget()
    const pending = restoreComposerAfterSubmit
    if (!pending) return
    if (!target || target.correlationID !== pending.correlationID || !isApiAuthorityCurrent(pending.authority)) {
      restoreComposerAfterSubmit = undefined
      return
    }
    if (snapshot()?.correlationID !== pending.correlationID || !settled()) return
    restoreComposerAfterSubmit = undefined
    queueMicrotask(() => {
      if (target !== rsiGatewayConversationTarget() || !isApiAuthorityCurrent(pending.authority) ||
          snapshot()?.correlationID !== pending.correlationID || !settled()) return
      const active = document.activeElement
      if (active && active !== document.body && active !== body) return
      if (composerInput?.isConnected) composerInput.focus({ preventScroll: true })
    })
  })

  async function selectHistory(correlationID: string) {
    const target = rsiGatewayConversationTarget()
    if (!target || busy() || historyConfirmation || target.correlationID === correlationID) return
    const draft = note()
    if (draft.trim()) {
      const authority = captureApiAuthority()
      const controller = historyConfirmation = new AbortController()
      const current = () => !controller.signal.aborted && target === rsiGatewayConversationTarget() &&
        isApiAuthorityCurrent(authority) && note() === draft && !busy()
      try {
        const result = await showAppDialog({
          title: t("mission_board.unsaved.title"),
          message: t("mission_board.unsaved.message"),
          kind: "warning", cancel: true,
          cancelLabel: t("mission_board.unsaved.keep"),
          okLabel: t("mission_board.unsaved.discard"), okTone: "danger",
          openingGuard: current, signal: controller.signal,
        })
        if (!result.confirmed || !current()) return
      } catch (error) {
        if (current()) setNotice({ tone: "error", key: "rsi.action_failed", diagnostic: String(error) })
        return
      } finally {
        if (historyConfirmation === controller) historyConfirmation = undefined
      }
    }
    selectRsiGatewayConversation(correlationID)
  }

  async function viewDiff() {
    const data = snapshot()
    const commitSha = data?.stagedOperation?.candidateCommit ?? data?.commitSha
    if (!data || !commitSha) return
    closeDiff()
    const controller = new AbortController()
    diffRequest = controller
    const authority = captureApiAuthority()
    const current = () => !controller.signal.aborted && isApiAuthorityCurrent(authority)
    follow = true
    setDiff({ loading: true })
    try {
      const result = await fetchRsiGenerationDiff({
        scope: data.scope,
        projectID: data.projectID,
        commitSha,
        baseCommitSha: data.stagedOperation?.baseCommitSha ?? data.baseCommitSha ?? undefined,
        authority,
        signal: controller.signal,
      })
      if (current()) setDiff({ loading: false, content: result.diffText })
    } catch {
      if (current()) setDiff({ loading: false, error: true })
    }
  }

  async function act(action: Action) {
    const target = rsiGatewayConversationTarget()
    if (!target || busy()) return
    const data = snapshot()
    const cancelID = action === "cancel" ? data?.activeOperationID : undefined
    if (action === "cancel" && !cancelID) return
    const authority = captureApiAuthority()
    const current = () => target === rsiGatewayConversationTarget() && isApiAuthorityCurrent(authority)
    const base = { scope: target.scope, projectID: target.projectID, authority }
    const guidance = note().trim()
    setBusy(true)
    setNotice()
    try {
      let operation: RsiEvolveResponse
      if (action === "approve" || action === "reject") {
        const staged = data?.stagedOperation
        if (!staged) return
        const input = { ...base, expected: staged.deployment }
        operation =
          action === "approve"
            ? await promoteRsiCommit({
                ...input,
                stagedOperationID: staged.operationID,
                candidateCommit: staged.candidateCommit,
              })
            : await cancelRsiOperation(staged.operationID, input)
      } else if (action === "rollback") {
        const rollback = data?.rollbackTarget
        if (!rollback) return
        operation = await rollbackRsiGenome({
          ...base,
          expected: rollback.deployment,
          targetActivationID: rollback.targetActivationID,
          reason: t("rsi.lineage.reason", { id: rollback.activationID }),
        })
      } else {
        const overview = await fetchRsiOverview({ ...base, directory: target.projectDirectory })
        if (!current()) return
        const pointer = target.scope === "global" ? overview.global : overview.project
        if (!pointer || pointer.projectID !== target.projectID) {
          setNotice({ tone: "error", key: "rsi.operation.refresh" })
          return
        }
        const input = { ...base, expected: pointer.deployment }
        if (action === "cancel") {
          const selected = snapshot()
          if (!cancelID || selected?.correlationID !== target.correlationID || selected?.activeOperationID !== cancelID) return
          operation = await cancelRsiOperation(cancelID, input)
          if (snapshot()?.activeOperationID !== cancelID) return
        } else {
          operation = await triggerRsiEvolution({ ...input, mode: "curate", ...(guidance ? { note: guidance } : {}) })
        }
      }
      if (!current()) return
      wakeInbox()
      if (action === "start") {
        const hadComposerFocus = composerInput?.closest("form")?.contains(document.activeElement)
        if (hadComposerFocus) {
          restoreComposerAfterSubmit = { correlationID: operation.correlationID, authority }
          body?.focus({ preventScroll: true })
        }
        selectRsiGatewayConversation(operation.correlationID)
        if (data) setNotice({ tone: "info", key: "rsi.chat.submitted" })
        return
      }
      setNotice({
        tone: ["failed", "conflict", "rejected"].includes(operation.state) ? "error" : "info",
        key: `rsi.operation.${operation.state}`, reason: operation.reasonCode,
      })
      if (action === "rollback") retry()
    } catch (error) {
      if (!current() || (action === "cancel" && snapshot()?.activeOperationID !== cancelID)) return
      const conflict = error instanceof ApiError && error.status === 409
      setNotice({ tone: "error", key: conflict ? "rsi.operation.refresh" : "rsi.action_failed", diagnostic: String(error) })
      if (conflict) retry()
    } finally {
      if (current()) setBusy(false)
    }
  }

  const selected = () =>
    conversations().find((item) => item.correlationID === rsiGatewayConversationTarget()?.correlationID)
  const failed = () => loadError() || (!rsiGatewayConversationTarget()?.correlationID && historyError())
  const settled = () => {
    const status = snapshot()?.status
    return status && rsiConversationSettled(status)
  }
  const canCompare = () => !!(snapshot()?.stagedOperation || (settled() && snapshot()?.commitSha))
  const money = createMemo(
    () =>
      new Intl.NumberFormat(localeTag(), {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 6,
      }),
  )

  return (
    <Dialog
      wide={true}
      draggable={true}
      backdropClose={true}
      open={rsiGatewayConversationOpen()}
      onClose={closeRsiGatewayConversation}
      class="rsi-gw-dialog"
      title={
        <span class="rsi-gw-row">
          <Icon name="git-fork" size="medium" />
          {t("rsi.chat.title")}
          <Show when={rsiGatewayConversationTarget()}>
            {(target) => <Badge size="sm">{scopeLabel(target().scope)}</Badge>}
          </Show>
          <Show when={snapshot()}>
            {(data) => (
              <Badge tone={statusTone[data().status]} size="sm">
                {t(`rsi.chat.status.${data().status}`)}
              </Badge>
            )}
          </Show>
        </span>
      }
      headerActions={
        <>
          <Show when={conversations().length > 1}>
            <SelectControl
              class="rsi-gw-history"
              options={conversations()}
              value={selected() ?? null}
              optionValue="correlationID"
              optionTextValue={historyTitle}
              renderValue={(item) => (item ? historyTitle(item) : t("rsi.chat.history"))}
              renderOptionLabel={historyTitle}
              renderOptionDescription={historyDetail}
              ariaLabel={t("rsi.chat.history")}
              disallowEmptySelection
              readOnly={busy()}
              ariaBusy={busy()}
              onChange={(item) => {
                if (item) void selectHistory(item.correlationID)
              }}
            />
          </Show>
          <Show when={snapshot()}>
            {(data) => (
              <RsiInfoIcon
                dataUi="rsi-gw-meta"
                label={t("rsi.chat.details")}
                placement="bottom-end"
                entries={[
                  { label: t("rsi.info.correlation_id"), value: data().correlationID, mono: true },
                  {
                    label: t("rsi.info.operation_id"),
                    value:
                      data().activeOperationID ?? data().stagedOperationID ?? data().latestOperation?.operationID ?? "",
                    mono: true,
                  },
                  { label: t("rsi.info.scope"), value: data().scopeKey, mono: true },
                  { label: t("rsi.info.commit"), value: data().commitSha ?? "", mono: true },
                  { label: t("rsi.info.cost"), value: money().format(data().costMicro / 1e6) },
                  { label: t("rsi.info.reason_code"), value: data().reasonCode, mono: true },
                ]}
              />
            )}
          </Show>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            tone="neutral"
            aria-label={t("common.close")}
            onClick={closeRsiGatewayConversation}
          >
            <Icon name="close" size="medium" />
          </Button>
        </>
      }
      footer={
        <Show when={snapshot() || notice()}>
          <div class="rsi-gw-footer" data-ui="rsi-gw-footer">
            <Show when={notice()}>
              {(feedback) => <Feedback tone={feedback().tone} details={feedback().diagnostic}>{reasonLabel(feedback().reason ?? "") ?? t(feedback().key)}</Feedback>}
            </Show>
            <Show when={reconnecting() && (!snapshot() || snapshot()?.status === "running")}>
              <Feedback tone="warning">{t("rsi.chat.reconnecting")}</Feedback>
            </Show>
            <Show when={snapshot()}>
              {(data) => (
                <>
                  <Show when={data().status === "running"}>
                    <div class="rsi-gw-row">
                      <span class="rsi-status-dot" data-state="running" aria-hidden="true" />
                      <span class="rsi-gw-phase">
                        {reasonLabel(data().reasonCode) ?? t("rsi.status.running_title")}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        tone="neutral"
                        data-ui="rsi-gw-cancel"
                        disabled={!data().activeOperationID || data().latestOperation?.state === "cancelling"}
                        aria-disabled={busy() || undefined}
                        aria-busy={busy() || undefined}
                        onClick={() => {
                          if (!busy()) void act("cancel")
                        }}
                      >
                        {t("rsi.chat.stop")}
                      </Button>
                    </div>
                  </Show>
                  <Show when={canCompare()}>
                    <div class="rsi-gw-row rsi-gw-actions">
                      <Show when={data().status === "staged" && data().stagedOperation}>
                        <Button
                          type="button"
                          size="sm"
                          variant="solid"
                          tone="accent"
                          data-ui="rsi-gw-approve"
                          aria-disabled={busy() || undefined}
                          aria-busy={busy() || undefined}
                          onClick={() => {
                            if (!busy()) void act("approve")
                          }}
                        >
                          {t("rsi.staged.approve_promote")}
                        </Button>
                      </Show>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        tone="neutral"
                        data-ui="rsi-gw-diff"
                        aria-expanded={!!diff()}
                        aria-busy={diff()?.loading || undefined}
                        onClick={() => (diff() ? closeDiff() : void viewDiff())}
                      >
                        {t(diff() ? "rsi.bubble.hide_changes" : "rsi.generation.view_diff")}
                      </Button>
                      <Show when={data().status === "staged" && data().stagedOperation}>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          tone="neutral"
                          data-ui="rsi-gw-reject"
                          aria-disabled={busy() || undefined}
                          aria-busy={busy() || undefined}
                          onClick={() => {
                            if (!busy()) void act("reject")
                          }}
                        >
                          {t("rsi.event.reject")}
                        </Button>
                      </Show>
                      <Show when={data().status === "activated" && data().rollbackTarget}>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          tone="neutral"
                          data-ui="rsi-gw-rollback"
                          aria-disabled={busy() || undefined}
                          aria-busy={busy() || undefined}
                          onClick={() => {
                            if (!busy()) void act("rollback")
                          }}
                        >
                          {t("rsi.bubble.rollback_prev")}
                        </Button>
                      </Show>
                    </div>
                  </Show>
                  <Show when={settled()}>
                    <form
                      class="rsi-gw-row rsi-gw-composer"
                      onSubmit={(event) => {
                        event.preventDefault()
                        if (!busy()) void act("start")
                      }}
                    >
                      <TextField.Root size="sm">
                        <TextField.Input
                          ref={(el) => {
                            composerInput = el
                          }}
                          aria-label={t("rsi.chat.guidance")}
                          placeholder={t("rsi.chat.guidance")}
                          autocomplete="off"
                          maxLength={1000}
                          value={note()}
                          readOnly={busy()}
                          aria-busy={busy() || undefined}
                          onInput={(event) => {
                            if (!busy()) setNote(event.currentTarget.value)
                          }}
                          onKeyDown={(event) => {
                            guardNativeFormEnter(event)
                          }}
                        />
                      </TextField.Root>
                      <Button
                        type="submit"
                        size="sm"
                        variant="solid"
                        tone="accent"
                        data-ui="rsi-gw-followup"
                        aria-disabled={busy() || undefined}
                        aria-busy={busy() || undefined}
                      >
                        <Icon name="send" size="compact" />
                        {t("rsi.chat.followup")}
                      </Button>
                    </form>
                  </Show>
                </>
              )}
            </Show>
          </div>
        </Show>
      }
    >
      <div
        class="rsi-gw-body"
        data-ui="rsi-gw-messages"
        role="region"
        aria-label={t("rsi.chat.label")}
        tabIndex={0}
        ref={body}
        onScroll={(event) => {
          const node = event.currentTarget
          follow = node.scrollHeight - node.clientHeight - node.scrollTop < 48
        }}
      >
        <Show when={failed() || historyError()}>
          <Feedback
            tone="error"
            actions={
              <Button type="button" size="sm" variant="outline" tone="neutral" onClick={retry}>
                {t("common.retry")}
              </Button>
            }
          >
            {t(loadError() ? "rsi.chat.load_error" : "rsi.chat.history_error")}
          </Feedback>
        </Show>
        <Switch>
          <Match when={snapshot()}>
            {(data) => (
              <Key each={data().messages} by="id" fallback={<Feedback>{t("rsi.chat.no_messages")}</Feedback>}>
                {(message) => <ConversationMessage message={message()} scope={data().scope} />}
              </Key>
            )}
          </Match>
          <Match when={empty() && !failed()}>
            <div class="rsi-gw-empty">
              <Feedback>{t("rsi.chat.empty")}</Feedback>
              <Button
                type="button"
                size="sm"
                variant="solid"
                tone="accent"
                aria-disabled={busy() || undefined}
                aria-busy={busy() || undefined}
                onClick={() => {
                  if (!busy()) void act("start")
                }}
              >
                {t("rsi.chat.request.start")}
              </Button>
            </div>
          </Match>
          <Match when={!failed()}>
            <Feedback>{t("rsi.loading")}</Feedback>
          </Match>
        </Switch>
        <Show when={diff()}>
          {(result) => (
            <section class="rsi-gw-card rsi-gw-diff">
              <div class="rsi-gw-row">
                <strong>{t("rsi.generation.view_diff")}</strong>
                <Button type="button" size="sm" variant="ghost" tone="neutral" onClick={closeDiff}>
                  {t("common.close")}
                </Button>
              </div>
              <Switch>
                <Match when={result().loading}>
                  <Feedback>{t("rsi.generation.diff_loading")}</Feedback>
                </Match>
                <Match when={result().error}>
                  <Feedback tone="error">{t("rsi.chat.diff_error")}</Feedback>
                </Match>
                <Match when={result().content}>
                  <pre>{result().content}</pre>
                </Match>
                <Match when={!result().content}>
                  <Feedback>{t("rsi.generation.diff_empty")}</Feedback>
                </Match>
              </Switch>
            </section>
          )}
        </Show>
      </div>
    </Dialog>
  )
}

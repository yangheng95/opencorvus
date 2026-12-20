import { Key } from "@solid-primitives/keyed"
import { createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent, onAuthChange } from "../services/api"
import { openConfigDialog } from "../services/config-dialog-control"
import { rsiRevision, wakeInbox } from "../services/rsi-event-inbox"
import {
  applyRsiConversationStreamEvent,
  closeRsiGatewayConversation,
  connectRsiConversationStream, rsiConversationSettled,
  parseRsiAssistantDisplay,
  rsiGatewayConversationOpen,
  rsiGatewayConversationTarget,
  rsiReplayScores,
  selectRsiGatewayConversation,
  type RsiAssistantDisplay,
} from "../services/rsi-gateway-conversation"
import {
  cancelRsiOperation,
  fetchRsiConversation,
  fetchRsiConversations,
  fetchRsiGenerationDiff,
  fetchRsiOverview,
  promoteRsiCommit,
  RSI_CONVERSATION_HISTORY_LIMIT,
  rollbackRsiGenome,
  triggerRsiEvolution,
  type RsiConversationMessage,
  type RsiConversationSnapshot,
  type RsiConversationSummary,
  type RsiEvolveResponse,
  type RsiScope,
} from "../services/rsi-genome"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { localeTag, t, tc } from "../utils/i18n"
import { formatTimestamp, reasonLabel } from "./settings/rsi-control"
import { RsiInfoIcon } from "./settings/RsiInfoIcon"
import { Badge, type BadgeTone } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Dialog } from "./ui/Dialog"
import { Disclosure } from "./ui/Disclosure"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { SelectControl } from "./ui/SelectControl"
import { TextField } from "./ui/TextField"

type Status = RsiConversationSummary["status"]
const statusTone: Record<Status, BadgeTone> = {
  running: "accent",
  staged: "warn",
  activated: "ok",
  noop: "neutral",
  rejected: "warn",
  cancelled: "neutral",
  failed: "bad",
}

function text(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function scopeLabel(scope: RsiScope) {
  return t(scope === "global" ? "rsi.scope.global_short" : "rsi.scope.project_short")
}

function historyTitle(item: RsiConversationSummary) {
  if (item.title && item.commitSha) return item.title
  if (["curate", "evolve", "crystallize", "prune", "qualify", "ablate"].includes(item.title))
    return t(`rsi.chat.mode.${item.title}`)
  return reasonLabel(item.reasonCode) ?? t(`rsi.chat.status.${item.status}`)
}

function historyDetail(item: RsiConversationSummary) {
  return [t(item.automatic ? "rsi.chat.auto" : "rsi.chat.manual"), formatTimestamp(item.createdAt)].join(" · ")
}

function userAction(action: unknown) {
  switch (action) {
    case "approve":
      return t("rsi.chat.request.approve")
    case "reject":
      return t("rsi.chat.request.reject")
    case "cancel":
      return t("rsi.chat.request.cancel")
    default:
      return t("rsi.chat.request.start")
  }
}

function decisionAction(action: string) {
  switch (action) {
    case "noop":
    case "request_evolution":
    case "propose":
    case "create":
    case "refine":
    case "crystallize_micro_tool":
      return t(`rsi.chat.decision.${action}`)
    default:
      return action
  }
}

function isMachineReasonCode(value?: string): boolean {
  return Boolean(value && /^[a-z]+(?:_[a-z0-9]+)+$/.test(value))
}

function DecisionBody(props: { decision: RsiAssistantDisplay; original: string }) {
  const result = () => props.decision
  const visibleReason = () => {
    const value = result().reason
    return value && !isMachineReasonCode(value) ? value : undefined
  }
  return (
    <>
      <Show when={result().verdict}>
        {(verdict) => (
          <Badge size="sm" tone={verdict() === "approved" ? "ok" : "warn"}>
            {t(`rsi.generation.critic_${verdict()}`)}
          </Badge>
        )}
      </Show>
      <Show when={result().action}>{(action) => <strong>{decisionAction(action())}</strong>}</Show>
      <Show when={result().title}>
        <strong>{result().title}</strong>
      </Show>
      <For each={[result().summary, result().hypothesis, result().versionNotes, visibleReason(), result().notes]}>
        {(field) => (
          <Show when={field}>
            <p>{field}</p>
          </Show>
        )}
      </For>
      <Show when={result().editPaths?.length}>
        <ul class="rsi-gw-paths">
          <For each={result().editPaths}>
            {(path) => (
              <li>
                <code>{path}</code>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Disclosure.Root>
        <Disclosure.Trigger>{t("rsi.chat.original")}</Disclosure.Trigger>
        <Disclosure.Content>
          <pre>{props.original}</pre>
        </Disclosure.Content>
      </Disclosure.Root>
    </>
  )
}

function AssistantTurn(props: { message: RsiConversationMessage }) {
  const msg = () => props.message
  const streaming = () => msg().status === "streaming"
  const display = createMemo(() => (streaming() ? null : parseRsiAssistantDisplay(msg())))
  const avatar = () =>
    msg().participant === "curator"
      ? "avatar-orchestrator"
      : msg().participant === "critic"
        ? "avatar-integrity"
        : "avatar-assistant"
  const error = () => msg().metadata.error
  return (
    <article class="rsi-gw-card rsi-gw-turn">
      <div class="rsi-gw-row">
        <Icon name={avatar()} size="medium" />
        <strong>{t(`rsi.chat.participant.${msg().participant}`)}</strong>
        <Show when={streaming()}>
          <Badge tone="accent" size="sm">
            {t("rsi.chat.streaming")}
          </Badge>
        </Show>
        <RsiInfoIcon
          label={t("rsi.chat.turn_details")}
          entries={[
            { label: t("rsi.chat.provider"), value: text(msg().metadata.modelProviderID), mono: true },
            { label: t("rsi.chat.model"), value: text(msg().metadata.modelID), mono: true },
            { label: t("rsi.chat.time"), value: formatTimestamp(msg().timeCreated) },
            { label: t("rsi.chat.mode_label"), value: display()?.mode ?? "" },
            { label: t("rsi.info.modules"), value: display()?.targetModules?.join(" · ") ?? "" },
            {
              label: t("rsi.info.reason_code"),
              value: isMachineReasonCode(display()?.reason) ? (display()?.reason ?? "") : "",
              mono: true,
            },
          ]}
        />
      </div>
      <Show when={msg().reasoning}>
        <Disclosure.Root defaultOpen={streaming()}>
          <Disclosure.Trigger>{t("rsi.chat.reasoning")}</Disclosure.Trigger>
          <Disclosure.Content>
            <p class="rsi-gw-reasoning">{msg().reasoning}</p>
          </Disclosure.Content>
        </Disclosure.Root>
      </Show>
      <Show
        when={display()}
        fallback={
          <Show when={msg().content}>
            <p>{msg().content}</p>
          </Show>
        }
      >
        {(decision) => <DecisionBody decision={decision()} original={msg().content} />}
      </Show>
      <Show when={msg().status === "error" && !msg().content}>
        <Feedback tone="error">{text(error()) || JSON.stringify(error()) || t("rsi.chat.status.failed")}</Feedback>
      </Show>
    </article>
  )
}

function toolLabel(name: string) {
  switch (name) {
    case "list_genome_assets":
    case "read_genome_asset":
    case "inspect_evidence":
      return t(`rsi.chat.tool.${name}`)
    default:
      return name
  }
}

function ToolCall(props: { message: RsiConversationMessage }) {
  const metadata = () => props.message.metadata
  const status = () => props.message.status
  return (
    <Disclosure.Root variant="surface" class="rsi-gw-tool">
      <Disclosure.Trigger indicatorPosition="end">
        <Icon name="config-tool" size="compact" />
        <span>{toolLabel(text(metadata().toolName))}</span>
        <Badge size="sm" tone={status() === "error" ? "bad" : status() === "completed" ? "ok" : "accent"}>
          {t(`rsi.chat.tool.${status()}`)}
        </Badge>
      </Disclosure.Trigger>
      <Disclosure.Content>
        <For each={["input", "output", "error"]}>
          {(field) => (
            <Show when={metadata()[field] !== undefined}>
              <strong>{t(`rsi.chat.tool.${field}`)}</strong>
              <pre>{JSON.stringify(metadata()[field], null, 2)}</pre>
            </Show>
          )}
        </For>
      </Disclosure.Content>
    </Disclosure.Root>
  )
}

function Evaluation(props: { message: RsiConversationMessage }) {
  const meta = () => props.message.metadata
  const state = () => text(meta().planState)
  const scores = createMemo(() => rsiReplayScores(meta().reports))
  return (
    <article class="rsi-gw-card">
      <div class="rsi-gw-row">
        <strong>{t("rsi.chat.evaluation")}</strong>
        <Show when={state()}>
          <Badge tone={state() === "passed" ? "ok" : "warn"} size="sm">
            {t(`rsi.plan.${state()}`)}
          </Badge>
        </Show>
        <RsiInfoIcon
          label={t("rsi.info.plan_details")}
          entries={[
            { label: t("rsi.info.plan_id"), value: text(meta().replayPlanID), mono: true },
            { label: t("rsi.info.reason_code"), value: text(meta().planReason), mono: true },
            { label: t("rsi.chat.metrics"), value: JSON.stringify(meta().reports) ?? "", mono: true },
          ]}
        />
      </div>
      <div class="rsi-gw-row">
        <For each={scores()}>
          {(score) => (
            <span>
              {t(`rsi.chat.score.${score.side}`, {
                passed: score.passed.toLocaleString(localeTag()),
                total: score.total.toLocaleString(localeTag()),
              })}
            </span>
          )}
        </For>
      </div>
    </article>
  )
}

function Outcome(props: { message: RsiConversationMessage }) {
  const meta = () => props.message.metadata
  const reason = () => text(meta().reasonCode)
  const curation = () => ["curated_noop", "curated_no_qualified_evidence", "evolution_requested"].includes(reason())
  const explanation = () => reasonLabel(reason())
  const changes = () => {
    const assets = meta().changedAssets
    return Array.isArray(assets) ? assets.length : undefined
  }
  return (
    <article class="rsi-gw-card rsi-gw-outcome" data-state={text(meta().state)}>
      <div class="rsi-gw-row">
        <strong>{t("rsi.chat.outcome")}</strong>
        <Badge size="sm" tone={props.message.status === "error" ? "warn" : "neutral"}>
          {t(`rsi.operation.${text(meta().state)}`)}
        </Badge>
        <RsiInfoIcon
          label={t("rsi.info.operation_ids")}
          entries={[
            { label: t("rsi.info.operation_id"), value: props.message.operationID, mono: true },
            { label: t("rsi.info.reason_code"), value: reason(), mono: true },
            { label: t("rsi.info.commit"), value: text(meta().commitSha), mono: true },
          ]}
        />
      </div>
      <Show when={!curation() && text(meta().title)}>{(title) => <strong>{title()}</strong>}</Show>
      <Show when={explanation() && explanation() !== t(`rsi.operation.${text(meta().state)}`)}>
        <p>{explanation()}</p>
      </Show>
      <Show when={!curation() && text(meta().versionNotes)}>{(notes) => <p>{notes()}</p>}</Show>
      <Show when={curation() && (text(meta().title) || text(meta().versionNotes))}>
        <Disclosure.Root>
          <Disclosure.Trigger>{t("rsi.chat.original")}</Disclosure.Trigger>
          <Disclosure.Content>
            <strong>{text(meta().title)}</strong>
            <p>{text(meta().versionNotes)}</p>
          </Disclosure.Content>
        </Disclosure.Root>
      </Show>
      <Show when={changes() !== undefined}>
        <span>{tc("rsi.chat.files", changes()!, { count: changes()!.toLocaleString(localeTag()) })}</span>
      </Show>
      <Show when={reason() === "model_not_configured"}>
        <Button
          type="button"
          size="sm"
          variant="outline"
          tone="neutral"
          onClick={() => {
            closeRsiGatewayConversation()
            void openConfigDialog("providers")
          }}
        >
          {t("rsi.chat.model_settings")}
        </Button>
      </Show>
    </article>
  )
}

function ConversationMessage(props: { message: RsiConversationMessage; scope: RsiScope }) {
  const msg = () => props.message
  const mode = () => text(msg().metadata.mode)
  return (
    <Switch>
      <Match when={msg().role === "user"}>
        <article class="rsi-gw-card rsi-gw-user">
          <div class="rsi-gw-row">
            <Icon name="avatar-user" size="compact" />
            <strong>{t("rsi.chat.participant.user")}</strong>
            <span>{userAction(msg().metadata.action)}</span>
          </div>
          <Show when={msg().content}>
            <p>{msg().content}</p>
          </Show>
        </article>
      </Match>
      <Match when={msg().kind === "request"}>
        <div class="rsi-gw-row rsi-gw-patrol">
          <Icon name="git-fork" size="compact" />
          <strong>{t("rsi.chat.patrol")}</strong>
          <span>{scopeLabel(props.scope)}</span>
          <Show when={mode()}>
            <span>{t(`rsi.chat.mode.${mode()}`)}</span>
          </Show>
          <Show when={msg().content}>
            <p>{msg().content}</p>
          </Show>
        </div>
      </Match>
      <Match when={msg().role === "assistant"}>
        <AssistantTurn message={msg()} />
      </Match>
      <Match when={msg().kind === "tool_call"}>
        <ToolCall message={msg()} />
      </Match>
      <Match when={msg().kind === "evaluation"}>
        <Evaluation message={msg()} />
      </Match>
      <Match when={msg().kind === "outcome"}>
        <Outcome message={msg()} />
      </Match>
    </Switch>
  )
}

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

    // The first stream frame is a fresh snapshot, including anything emitted during the initial read.
    void fetchRsiConversation(id, { authority, signal: controller.signal }).then(
      (data) => {
        if (!current()) return
        if (!matches(data)) return setLoadError(true)
        setSnapshot(applyRsiConversationStreamEvent(null, { type: "conversation.connected", snapshot: data }))
        if (rsiConversationSettled(data.status)) return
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
      diffRequest?.abort()
      scroll.cancel()
    })
  })
  createEffect(() => {
    snapshot()?.messages
    diff()
    if (rsiGatewayConversationOpen()) scroll.schedule()
  })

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
          const activeID = snapshot()?.activeOperationID
          if (!activeID) return
          operation = await cancelRsiOperation(activeID, input)
        } else {
          operation = await triggerRsiEvolution({ ...input, mode: "curate", ...(guidance ? { note: guidance } : {}) })
        }
      }
      if (!current()) return
      wakeInbox()
      if (action === "start") {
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
      if (!current()) return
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
              disabled={busy()}
              onChange={(item) => {
                if (item && item.correlationID !== selected()?.correlationID)
                  selectRsiGatewayConversation(item.correlationID)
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
                        disabled={busy() || !data().activeOperationID || data().latestOperation?.state === "cancelling"}
                        onClick={() => void act("cancel")}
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
                          disabled={busy()}
                          onClick={() => void act("approve")}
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
                          disabled={busy()}
                          onClick={() => void act("reject")}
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
                          disabled={busy()}
                          onClick={() => void act("rollback")}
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
                        void act("start")
                      }}
                    >
                      <TextField.Root size="sm">
                        <TextField.Input
                          aria-label={t("rsi.chat.guidance")}
                          placeholder={t("rsi.chat.guidance")}
                          maxLength={1000}
                          value={note()}
                          disabled={busy()}
                          onInput={(event) => setNote(event.currentTarget.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" && event.isComposing) event.preventDefault()
                          }}
                        />
                      </TextField.Root>
                      <Button
                        type="submit"
                        size="sm"
                        variant="solid"
                        tone="accent"
                        data-ui="rsi-gw-followup"
                        disabled={busy()}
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
                disabled={busy()}
                onClick={() => void act("start")}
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

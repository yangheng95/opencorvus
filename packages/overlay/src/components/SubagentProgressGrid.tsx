import { Show, Switch, Match, createMemo, createSignal, type Accessor } from "solid-js"
import { Key } from "@solid-primitives/keyed"
import { selectedTaskDirectory } from "../store/board"
import { useNowTick } from "../services/clock"
import {
  subagentDisplayRole,
  subagentElapsedDurationMs,
  subagentProgressCardID,
  subagentProgressEvents,
  subagentRowPresentation,
  summarizeSubagentStatuses,
  type SubagentSessionRow,
} from "../utils/subagent-presentation"
import { t } from "../utils/i18n"
import { formatDuration } from "../utils/time"
import { summarizeTodos } from "../utils/todos"
import { TodoProgress } from "./TodoProgress"
import { Icon } from "./ui/Icon"
import { StatusIndicator } from "./ui/StatusIndicator"
import { isAgentActivityTerminalStatus } from "../utils/agent-activity"
import { SubagentSessionIdentity } from "./SubagentSessionIdentity"

function SubagentStatusGlyph(props: { status: SubagentSessionRow["activity"]["status"]; label: string }) {
  return (
    <span class="subagent-progress-card__glyph" data-status={props.status} aria-hidden="true">
      <Switch
        fallback={
          <StatusIndicator status={props.status} label={props.label} appearance="dot" aria-hidden="true" />
        }
      >
        <Match when={props.status === "completed"}>
          <Icon name="check" size="compact" />
        </Match>
        <Match when={props.status === "error"}>
          <Icon name="status-failed" size="compact" />
        </Match>
        <Match when={props.status === "skipped"}>
          <Icon name="status-cancelled" size="compact" />
        </Match>
      </Switch>
    </span>
  )
}

function SubagentProgressCard(props: {
  row: Accessor<SubagentSessionRow>
  now: Accessor<number>
  activeSessionID?: Accessor<string>
  onOpen: (sessionID: string) => void
}) {
  const identity = props.row
  const record = () => identity().activity
  const sessionID = () => identity().sessionID
  const role = createMemo(() => subagentDisplayRole(record()))
  const statusLabel = createMemo(() => t(`agent_rail.status.${record().status}`))
  const active = createMemo(() => Boolean(props.activeSessionID?.() && props.activeSessionID?.() === sessionID()))
  const events = createMemo(() =>
    subagentProgressEvents({
      record: record(),
      directory: selectedTaskDirectory(),
    }),
  )
  const emptyActivityLabel = createMemo(() =>
    record().status === "pending" || record().status === "running"
      ? t("subagent.progress.waiting")
      : t("subagent.progress.no_activity"),
  )
  const presentation = createMemo(() =>
    subagentRowPresentation({
      record: record(),
      events: events(),
      formatEditedFiles: (files) => t("subagent.progress.edited_files", { files }),
      emptyLabel: emptyActivityLabel(),
    }),
  )
  const durationLabel = createMemo(() => {
    const ms = subagentElapsedDurationMs(record(), props.now())
    return ms === null ? "" : formatDuration(ms)
  })
  const todoSummary = createMemo(() => summarizeTodos(record().todos))
  const terminal = createMemo(() => isAgentActivityTerminalStatus(record().status))

  const open = () => props.onOpen(sessionID())

  return (
    <article
      class="subagent-progress-card"
      data-card-id={subagentProgressCardID(sessionID())}
      data-session-id={sessionID()}
      data-status={record().status}
      data-active={String(active())}
      data-agent={role()}
    >
      <button
        type="button"
        class="subagent-progress-card__trigger"
        aria-label={t("subagent.progress.open", { agent: identity().label })}
        onClick={open}
      >
        <span class="subagent-progress-card__header">
          <span class="subagent-progress-card__identity">
            <SubagentStatusGlyph status={record().status} label={statusLabel()} />
            <span class="subagent-progress-card__role">
              <SubagentSessionIdentity identity={identity()} />
            </span>
          </span>
          <span class="subagent-progress-card__actions">
            <Show when={durationLabel()}>
              {(duration) => (
                <>
                  <span class="subagent-progress-card__duration">{duration()}</span>
                  <span class="subagent-progress-card__dot" aria-hidden="true" />
                </>
              )}
            </Show>
            <span class="subagent-progress-card__status" data-status={record().status}>
              {statusLabel()}
            </span>
            <span class="subagent-progress-card__chevron" aria-hidden="true">
              <Icon name="chevron" size="compact" />
            </span>
          </span>
        </span>
        <span
          class="subagent-progress-card__headline"
          data-tone={presentation().primary.tone}
          data-mono={presentation().primary.mono ? "true" : undefined}
          title={presentation().objective || presentation().primary.text}
        >
          {presentation().primary.text}
        </span>
        <Show when={presentation().secondary}>
          {(line) => (
            <span
              class="subagent-progress-card__events"
              aria-label={t("subagent.progress.activity", { agent: identity().label })}
            >
              <Show when={line().icon}>
                {(icon) => (
                  <span class="subagent-progress-event__icon" aria-hidden="true">
                    <Icon name={icon()} size="compact" />
                  </span>
                )}
              </Show>
              <span
                class="subagent-progress-event"
                data-tone={line().tone}
                data-mono={line().mono ? "true" : undefined}
                title={line().text}
              >
                {line().text}
              </span>
            </span>
          )}
        </Show>
      </button>
      <Show when={todoSummary().total > 0}>
        <footer class="subagent-progress-card__footer">
          <TodoProgress summary={todoSummary()} variant="subagent" terminal={terminal()} />
        </footer>
      </Show>
    </article>
  )
}

function SubagentStatusSummaryCounts(props: { counts: ReturnType<typeof summarizeSubagentStatuses> }) {
  return (
    <span class="subagent-progress-grid__summary">
      <Show when={props.counts.running > 0}>
        <span data-status="running">
          {props.counts.running} {t("agent_rail.status.running")}
        </span>
      </Show>
      <Show when={props.counts.pending > 0}>
        <span data-status="pending">
          {props.counts.pending} {t("agent_rail.status.pending")}
        </span>
      </Show>
      <Show when={props.counts.completed > 0}>
        <span>
          {props.counts.completed} {t("agent_rail.status.completed")}
        </span>
      </Show>
      <Show when={props.counts.error > 0}>
        <span data-status="error">
          {props.counts.error} {t("agent_rail.status.error")}
        </span>
      </Show>
      <Show when={props.counts.skipped > 0}>
        <span data-status="skipped">
          {props.counts.skipped} {t("agent_rail.status.skipped")}
        </span>
      </Show>
    </span>
  )
}

export function SubagentProgressGrid(props: {
  sessionIDs: string[]
  rows: Accessor<ReadonlyMap<string, SubagentSessionRow>>
  activeSessionID?: Accessor<string>
  onOpen: (sessionID: string) => void
}) {
  const now = useNowTick()
  const [collapsed, setCollapsed] = createSignal(false)
  const rows = createMemo(() => {
    const bySession = props.rows()
    return props.sessionIDs.flatMap((sessionID) => {
      const row = bySession.get(sessionID)
      return row ? [row] : []
    })
  })
  const counts = createMemo(() => summarizeSubagentStatuses(rows()))
  const multiple = () => rows().length > 1
  const compactDensity = createMemo(
    () => rows().length >= 4 && counts().running === 0 && counts().pending === 0 && counts().error === 0,
  )
  const headingText = () =>
    multiple() ? t("subagent.progress.ledger_heading", { count: rows().length }) : t("subagent.progress.ledger_single")

  return (
    <section
      class="subagent-progress-grid"
      data-count={rows().length}
      data-density={compactDensity() ? "compact" : "comfortable"}
      data-collapsed={multiple() && collapsed() ? "true" : "false"}
      aria-label={t("subagent.progress.grid_label")}
    >
      <Show
        when={multiple()}
        fallback={
          <div class="subagent-progress-grid__head">
            <span class="subagent-progress-grid__title">{headingText()}</span>
            <SubagentStatusSummaryCounts counts={counts()} />
          </div>
        }
      >
        <button
          type="button"
          class="subagent-progress-grid__head subagent-progress-grid__head--toggle"
          aria-expanded={!collapsed()}
          aria-label={collapsed() ? t("subagent.progress.toggle_expand") : t("subagent.progress.toggle_collapse")}
          onClick={() => setCollapsed((value) => !value)}
        >
          <span class="subagent-progress-grid__title-group">
            <span class="subagent-progress-grid__toggle-icon" aria-hidden="true">
              <Icon name={collapsed() ? "chevron" : "chevron-down"} size="compact" />
            </span>
            <span class="subagent-progress-grid__title">{headingText()}</span>
          </span>
          <SubagentStatusSummaryCounts counts={counts()} />
        </button>
      </Show>
      <Show when={!multiple() || !collapsed()}>
        <div class="subagent-progress-grid__rows">
          <Key each={rows()} by="sessionID">
            {(row) => (
              <SubagentProgressCard
                row={row}
                now={now}
                activeSessionID={props.activeSessionID}
                onOpen={props.onOpen}
              />
            )}
          </Key>
        </div>
      </Show>
    </section>
  )
}

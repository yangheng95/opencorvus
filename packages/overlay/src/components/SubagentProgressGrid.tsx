import { Show, Switch, Match, createMemo, type Accessor } from "solid-js"
import { Key } from "@solid-primitives/keyed"
import { selectedTaskDirectory } from "../store/board"
import {
  subagentDisplayRole,
  subagentLatestStatusLine,
  subagentProgressCardID,
  subagentProgressEvents,
  subagentTaskHeadline,
  type SubagentSessionRow,
} from "../utils/subagent-presentation"
import { t } from "../utils/i18n"
import { summarizeTodos } from "../utils/todos"
import { TodoProgress } from "./TodoProgress"
import { Button } from "./ui/Button"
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
  const taskHeadline = createMemo(() => subagentTaskHeadline(record()))
  const latestLine = createMemo(() =>
    subagentLatestStatusLine(events(), record().status, (files) =>
      t("subagent.progress.edited_files", { files }),
    ),
  )
  const todoSummary = createMemo(() => summarizeTodos(record().todos))
  const terminal = createMemo(() => isAgentActivityTerminalStatus(record().status))
  const emptyActivityLabel = createMemo(() =>
    record().status === "pending" || record().status === "running"
      ? t("subagent.progress.waiting")
      : t("subagent.progress.no_activity"),
  )
  const primaryLine = () => taskHeadline() || latestLine()?.text || emptyActivityLabel()
  const primaryLineTone = () => (!taskHeadline() && latestLine()?.tone === "error" ? "error" : "neutral")
  const secondaryLine = () => {
    const line = latestLine()
    if (!line || !taskHeadline() || line.text === taskHeadline()) return null
    return line
  }

  const open = () => props.onOpen(sessionID())

  return (
    <article
      class="subagent-progress-card"
      data-card-id={subagentProgressCardID(sessionID())}
      data-session-id={sessionID()}
      data-status={record().status}
      data-active={String(active())}
      data-agent={role()}
      onClick={open}
    >
      <header class="subagent-progress-card__header">
        <span class="subagent-progress-card__identity">
          <SubagentStatusGlyph status={record().status} label={statusLabel()} />
          <span class="subagent-progress-card__role">
            <SubagentSessionIdentity identity={identity()} />
          </span>
          <span
            class="subagent-progress-card__headline"
            data-tone={primaryLineTone()}
            title={primaryLine()}
          >
            {primaryLine()}
          </span>
        </span>
        <div class="subagent-progress-card__actions">
          <span class="subagent-progress-card__status" data-status={record().status}>
            <span>{statusLabel()}</span>
          </span>
          <Button
            type="button"
            class="subagent-progress-card__activation"
            variant="ghost"
            size="icon"
            tone="neutral"
            aria-label={t("subagent.progress.open", { agent: identity().label })}
            title={t("subagent.progress.open", { agent: identity().label })}
            onClick={(event) => {
              event.stopPropagation()
              open()
            }}
          >
            <Icon name="arrow-up-right" size="compact" />
          </Button>
        </div>
      </header>
      <Show when={secondaryLine()}>
        {(line) => (
          <div
            class="subagent-progress-card__events"
            role="log"
            aria-label={t("subagent.progress.activity", { agent: identity().label })}
          >
            <span
              class="subagent-progress-event"
              data-tone={line().tone}
              data-mono={line().mono ? "true" : undefined}
              title={line().text}
            >
              {line().text}
            </span>
          </div>
        )}
      </Show>
      <Show when={todoSummary().total > 0}>
        <footer class="subagent-progress-card__footer">
          <TodoProgress summary={todoSummary()} variant="subagent" terminal={terminal()} />
        </footer>
      </Show>
    </article>
  )
}

export function SubagentProgressGrid(props: {
  sessionIDs: string[]
  rows: Accessor<ReadonlyMap<string, SubagentSessionRow>>
  activeSessionID?: Accessor<string>
  onOpen: (sessionID: string) => void
}) {
  const rows = createMemo(() => {
    const bySession = props.rows()
    return props.sessionIDs.flatMap((sessionID) => {
      const row = bySession.get(sessionID)
      return row ? [row] : []
    })
  })
  const counts = createMemo(() => {
    let completed = 0
    let running = 0
    let error = 0
    for (const row of rows()) {
      if (row.activity.status === "completed") completed += 1
      else if (row.activity.status === "running" || row.activity.status === "pending") running += 1
      else if (row.activity.status === "error") error += 1
    }
    return { completed, running, error }
  })
  return (
    <section
      class="subagent-progress-grid"
      data-count={rows().length}
      aria-label={t("subagent.progress.grid_label")}
    >
      <Show when={rows().length > 1}>
        <div class="subagent-progress-grid__head">
          <span class="subagent-progress-grid__title">
            {t("subagent.progress.ledger_heading", { count: rows().length })}
          </span>
          <span class="subagent-progress-grid__summary">
            <Show when={counts().completed > 0}>
              <span>
                {counts().completed} {t("agent_rail.status.completed")}
              </span>
            </Show>
            <Show when={counts().running > 0}>
              <span data-status="running">
                {counts().running} {t("agent_rail.status.running")}
              </span>
            </Show>
            <Show when={counts().error > 0}>
              <span data-status="error">
                {counts().error} {t("agent_rail.status.error")}
              </span>
            </Show>
          </span>
        </div>
      </Show>
      <Key each={rows()} by="sessionID">
        {(row) => (
          <SubagentProgressCard
            row={row}
            activeSessionID={props.activeSessionID}
            onOpen={props.onOpen}
          />
        )}
      </Key>
    </section>
  )
}

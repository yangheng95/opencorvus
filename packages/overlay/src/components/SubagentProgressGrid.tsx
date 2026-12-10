import { For, Show, Switch, Match, createMemo, type Accessor } from "solid-js"
import { Key } from "@solid-primitives/keyed"
import { selectedTaskDirectory } from "../store/board"
import {
  subagentDisplayRole,
  subagentProgressCardID,
  subagentProgressEvents,
  type SubagentProgressEvent,
  type SubagentSessionRow,
} from "../utils/subagent-presentation"
import { stageAccent } from "../utils/card-color"
import { t } from "../utils/i18n"
import { summarizeTodos } from "../utils/todos"
import { Avatar } from "./Avatar"
import { TodoProgress } from "./TodoProgress"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { StatusIndicator } from "./ui/StatusIndicator"
import { isAgentActivityTerminalStatus } from "../utils/agent-activity"
import { DelegatedContextDisclosure } from "./DelegatedContextDisclosure"
import { StaticTextPart } from "./TextPart"
import { SubagentSessionIdentity } from "./SubagentSessionIdentity"

const SUBAGENT_PROGRESS_PREVIEW_LIMIT = 4

function SubagentProgressEventRow(props: { event: SubagentProgressEvent }) {
  return (
    <span
      class="subagent-progress-event"
      data-kind={props.event.kind}
      data-status={props.event.kind === "tool" ? props.event.status : undefined}
    >
      <Switch>
        <Match when={props.event.kind === "tool"}>
          {(_) => {
            const event = props.event as Extract<SubagentProgressEvent, { kind: "tool" }>
            return (
              <>
                <Icon name={event.icon} size="compact" />
                <span class="subagent-progress-event__main">
                  <span class="subagent-progress-event__label">{event.label}</span>
                  <Show when={event.detail}>
                    <span class="subagent-progress-event__detail">{event.detail}</span>
                  </Show>
                </span>
              </>
            )
          }}
        </Match>
        <Match when={props.event.kind === "patch"}>
          {(_) => {
            const event = props.event as Extract<SubagentProgressEvent, { kind: "patch" }>
            return (
              <>
                <Icon name="edit" size="compact" />
                <span class="subagent-progress-event__main">
                  {t("subagent.progress.edited_files", { files: event.files.join(", ") })}
                </span>
              </>
            )
          }}
        </Match>
        <Match when={props.event.kind === "file"}>
          {(_) => {
            const event = props.event as Extract<SubagentProgressEvent, { kind: "file" }>
            return (
              <>
                <Icon name="file-document" size="compact" />
                <span class="subagent-progress-event__main">{event.filename}</span>
              </>
            )
          }}
        </Match>
        <Match when={props.event.kind === "error"}>
          {(_) => {
            const event = props.event as Extract<SubagentProgressEvent, { kind: "error" }>
            return (
              <>
                <Icon name="status-failed" size="compact" />
                <span class="subagent-progress-event__main">{event.text}</span>
              </>
            )
          }}
        </Match>
        <Match when={props.event.kind === "text"}>
          {(_) => {
            const event = props.event as Extract<SubagentProgressEvent, { kind: "text" }>
            return (
              <>
                <Icon name="message" size="compact" />
                <span class="subagent-progress-event__main">{event.text}</span>
              </>
            )
          }}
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
    }).slice(-SUBAGENT_PROGRESS_PREVIEW_LIMIT),
  )
  const todoSummary = createMemo(() => summarizeTodos(record().todos))
  const terminal = createMemo(() => isAgentActivityTerminalStatus(record().status))
  const emptyActivityLabel = createMemo(() =>
    record().status === "pending" || record().status === "running"
      ? t("subagent.progress.waiting")
      : t("subagent.progress.no_activity"),
  )
  const inputPreview = () => String(record().inputPreview?.text || "").trim()

  const open = () => props.onOpen(sessionID())

  return (
    <article
      class="subagent-progress-card"
      data-card-id={subagentProgressCardID(sessionID())}
      data-session-id={sessionID()}
      data-status={record().status}
      data-active={String(active())}
      data-agent={role()}
      style={{ "--card-stage": stageAccent(role()) }}
      onClick={open}
    >
      <header class="subagent-progress-card__header">
        <span class="subagent-progress-card__identity">
          <Avatar role={role()} status={record().status} />
          <strong>
            <SubagentSessionIdentity identity={identity()} />
          </strong>
        </span>
        <div class="subagent-progress-card__actions">
          <span class="subagent-progress-card__status" data-status={record().status}>
            <StatusIndicator
              status={record().status}
              label={statusLabel()}
              appearance="dot"
              aria-hidden="true"
            />
            <span>{statusLabel()}</span>
          </span>
          <Button
            type="button"
            class="subagent-progress-card__activation"
            variant="ghost"
            size="mini"
            tone="neutral"
            aria-label={t("subagent.progress.open", { agent: identity().label })}
            title={t("subagent.progress.open", { agent: identity().label })}
            onClick={(event) => {
              event.stopPropagation()
              open()
            }}
          >
            {t("common.open")}
            <Icon name="arrow-up-right" size="compact" />
          </Button>
        </div>
      </header>
      <div
        class="subagent-progress-card__events"
        role="log"
        aria-label={t("subagent.progress.activity", { agent: identity().label })}
      >
        <Show when={inputPreview()}>
          {(preview) => (
            <DelegatedContextDisclosure id={`delegated-context:subagent:${sessionID()}`} kind="input">
              <StaticTextPart text={preview()} />
            </DelegatedContextDisclosure>
          )}
        </Show>
        <Show
          when={events().length > 0}
          fallback={<span class="subagent-progress-card__waiting">{emptyActivityLabel()}</span>}
        >
          <For each={events()}>{(event) => <SubagentProgressEventRow event={event} />}</For>
        </Show>
      </div>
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
  return (
    <section class="subagent-progress-grid" aria-label={t("subagent.progress.grid_label")}>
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

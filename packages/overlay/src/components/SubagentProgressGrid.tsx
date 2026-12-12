import { createMemo, type Accessor } from "solid-js"
import { Key } from "@solid-primitives/keyed"
import {
  subagentProgressCardID,
  type SubagentSessionRow,
} from "../utils/subagent-presentation"
import { t } from "../utils/i18n"
import { Icon } from "./ui/Icon"
import { SubagentSessionIdentity } from "./SubagentSessionIdentity"

function SubagentProgressCard(props: {
  row: Accessor<SubagentSessionRow>
  activeSessionID?: Accessor<string>
  onOpen: (sessionID: string) => void
}) {
  const identity = props.row
  const record = () => identity().activity
  const sessionID = () => identity().sessionID
  const active = createMemo(() => Boolean(props.activeSessionID?.() && props.activeSessionID?.() === sessionID()))
  const open = () => props.onOpen(sessionID())

  return (
    <article
      class="subagent-progress-card"
      data-card-id={subagentProgressCardID(sessionID())}
      data-session-id={sessionID()}
      data-status={record().status}
      data-active={String(active())}
    >
      <button
        type="button"
        class="subagent-progress-card__trigger"
        aria-label={t("subagent.progress.open", { agent: identity().label })}
        title={identity().label}
        onClick={open}
      >
        <span class="subagent-progress-card__glyph" data-status={record().status} aria-hidden="true">
          <Icon name={record().status === "running" ? "loading" : "config-agent-models"} size="compact" />
        </span>
        <span class="subagent-progress-card__role">
          <SubagentSessionIdentity identity={identity()} />
        </span>
      </button>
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
    <section
      class="subagent-progress-grid"
      data-count={rows().length}
      aria-label={t("subagent.progress.grid_label")}
    >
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

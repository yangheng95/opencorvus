import { createMemo, Show, type Accessor } from "solid-js"
import { createRowPages } from "./DeliveryRows"
import { Key } from "@solid-primitives/keyed"
import { boardStore, selectedTaskDirectory } from "../store/board"
import { formatNumber, t } from "../utils/i18n"
import { formatDuration } from "../utils/time"
import {
  subagentDisplayRole, subagentElapsedDurationMs, subagentProgressEvents, subagentRowPresentation,
  summarizeSubagentStatuses, type SubagentSessionRow,
} from "../utils/subagent-presentation"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { StatusIndicator } from "./ui/StatusIndicator"
import { SubagentSessionIdentity } from "./SubagentSessionIdentity"
import { TeamCollaborationSection } from "./TeamCollaborationSection"

export function SubagentConversationList(props: {
  showingList: Accessor<boolean>
  sessionRows: Accessor<SubagentSessionRow[]>
  sessionID: Accessor<string>
  now: Accessor<number>
  selectAgent: (sessionID: string) => void
  focusAfterNavigation: (origin: HTMLButtonElement) => void
}) {
  const { showingList, sessionRows, now, selectAgent, focusAfterNavigation } = props
  const statusCounts = createMemo(() => summarizeSubagentStatuses(sessionRows()))
  const members = createRowPages(sessionRows, () =>
    showingList() ? sessionRows().findIndex(row => row.sessionID === props.sessionID()) : -1,
  )

  return (
    <Show when={showingList()}>
      <div class="subagent-conversation-panel__list" aria-label={t("right_dock.tool.subagent")}>
        <div class="subagent-conversation-panel__list-heading">
          <span>{t("subagent.conversation.all_agents", { count: formatNumber(sessionRows().length) })}</span>
          <span class="subagent-conversation-panel__list-summary">
            <Show when={statusCounts().running > 0}>
              <span data-status="running">
                {formatNumber(statusCounts().running)} {t("agent_rail.status.running")}
              </span>
            </Show>
            <Show when={statusCounts().pending > 0}>
              <span data-status="pending">
                {formatNumber(statusCounts().pending)} {t("agent_rail.status.pending")}
              </span>
            </Show>
            <Show when={statusCounts().idle > 0}>
              <span data-status="idle">
                {formatNumber(statusCounts().idle)} {t("agent_rail.status.idle")}
              </span>
            </Show>
            <Show when={statusCounts().completed > 0}>
              <span>
                {formatNumber(statusCounts().completed)} {t("agent_rail.status.completed")}
              </span>
            </Show>
            <Show when={statusCounts().error > 0}>
              <span data-status="error">
                {formatNumber(statusCounts().error)} {t("agent_rail.status.error")}
              </span>
            </Show>
            <Show when={statusCounts().skipped > 0}>
              <span data-status="skipped">
                {formatNumber(statusCounts().skipped)} {t("agent_rail.status.skipped")}
              </span>
            </Show>
          </span>
        </div>
        <members.Controls />
        <Key each={members.visible()} by="sessionID">
          {(row) => {
            const status = () => row().activity.status
            const role = () => subagentDisplayRole(row().activity)
            const statusLabel = () => t(`agent_rail.status.${status()}`)
            const events = createMemo(() =>
              subagentProgressEvents({
                record: row().activity,
                directory: selectedTaskDirectory(),
              }),
            )
            const presentation = createMemo(() =>
              subagentRowPresentation({
                record: row().activity,
                events: events(),
                formatEditedFiles: (files) => t("subagent.progress.edited_files", { files }),
                emptyLabel:
                  status() === "pending" || status() === "running"
                    ? t("subagent.progress.waiting")
                    : t("subagent.progress.no_activity"),
                limit: 120,
              }),
            )
            const duration = createMemo(() => {
              const ms = subagentElapsedDurationMs(row().activity, now())
              return ms === null ? "" : formatDuration(ms)
            })
            return (
              <Button
                type="button"
                variant="ghost"
                size="control"
                tone="neutral"
                class="oc-navigation-row subagent-conversation-panel__agent-row"
                data-active={String(row().sessionID === props.sessionID())}
                data-agent={role()}
                data-status={status()}
                onClick={(event) => {
                  const origin = event.currentTarget
                  selectAgent(row().sessionID)
                  focusAfterNavigation(origin)
                }}
              >
                <span class="subagent-conversation-panel__agent-top">
                  <span class="subagent-conversation-panel__agent-identity">
                    <StatusIndicator
                      status={status()}
                      label={statusLabel()}
                      appearance="dot"
                      aria-hidden="true"
                    />
                    <span class="subagent-conversation-panel__agent-role">
                      <SubagentSessionIdentity identity={row()} />
                    </span>
                  </span>
                  <span class="subagent-conversation-panel__agent-meta">
                    <Show when={duration()}>
                      {(text) => <span class="subagent-conversation-panel__duration">{text()}</span>}
                    </Show>
                    <span class="subagent-conversation-panel__agent-status" data-status={status()}>
                      {statusLabel()}
                    </span>
                    <span class="subagent-conversation-panel__agent-chevron" aria-hidden="true">
                      <Icon name="chevron" size="compact" />
                    </span>
                  </span>
                </span>
                <span
                  class="subagent-conversation-panel__agent-task"
                  data-tone={presentation().primary.tone}
                  title={presentation().objective || presentation().primary.text}
                >
                  {presentation().primary.text}
                </span>
              </Button>
            )
          }}
        </Key>
        <Show when={sessionRows().length === 0 && !(boardStore.board?.team?.board?.items?.length || boardStore.board?.team?.messages?.length)}>
          <div class="right-dock-panel-empty">
            <span class="right-dock-panel-empty__icon" aria-hidden="true">
              <Icon name="config-agent-models" size="medium" />
            </span>
            <strong>{t("right_dock.tool.subagent")}</strong>
            <p>{t("subagent.conversation.no_selection")}</p>
          </div>
        </Show>
        <TeamCollaborationSection />
      </div>
    </Show>
  )
}

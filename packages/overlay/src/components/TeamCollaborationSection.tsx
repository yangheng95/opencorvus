import { For, Show, createMemo } from "solid-js"
import { boardStore } from "../store/board"
import { localeTag, t } from "../utils/i18n"

interface TeamBoardItemNote {
  eventID: string
  at: number
  actorMemberName: string
  actorAgentID: string
  status: string
  note?: string
}

interface TeamBoardItem {
  itemID: string
  title: string
  description?: string
  priority: "critical" | "high" | "normal" | "low"
  status: "open" | "in_progress" | "blocked" | "completed" | "cancelled"
  dependsOn: string[]
  unmetDependsOn: string[]
  ready: boolean
  ownedPaths: string[]
  assigneeMemberName?: string
  ownerMemberName?: string
  ownerSessionID?: string
  notes: TeamBoardItemNote[]
}

interface TeamMessageItem {
  id: string
  senderMemberName: string
  senderAgentID: string
  recipientType: "all" | "orchestrator" | "member"
  recipientMemberName?: string
  kind: "finding" | "contract" | "question" | "handoff" | "warning" | "reply"
  subject: string
  body: string
  createdAt: number
}

interface TaskTeamSnapshot {
  members?: unknown[]
  board?: {
    items: TeamBoardItem[]
    counts: {
      total: number
      open: number
      ready: number
      in_progress: number
      blocked: number
      completed: number
      cancelled: number
    }
  }
  messages?: TeamMessageItem[]
}

function formatMessageTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return ""
  try {
    return new Intl.DateTimeFormat(localeTag(), {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(new Date(timestamp))
  } catch {
    return ""
  }
}

function recipientLabel(msg: TeamMessageItem): string {
  if (msg.recipientType === "all") return t("team.messages.recipient_all")
  if (msg.recipientType === "orchestrator") return t("team.messages.recipient_orchestrator")
  return msg.recipientMemberName || t("team.messages.recipient_member")
}

export function TeamCollaborationSection() {
  const team = createMemo<TaskTeamSnapshot | undefined>(() => {
    const board = boardStore.board
    if (!board?.task) return undefined
    return board.team as TaskTeamSnapshot | undefined
  })
  const boardItems = createMemo(() => team()?.board?.items ?? [])
  const boardCounts = createMemo(() => team()?.board?.counts)
  const messages = createMemo(() => team()?.messages ?? [])
  const hasContent = createMemo(() => boardItems().length > 0 || messages().length > 0)

  return (
    <Show when={hasContent()}>
      <div class="team-collab-section" data-ui="team-collab-section">
        <Show when={boardItems().length > 0}>
          <section class="team-collab-block" aria-label={t("team.board.aria_label")}>
            <div class="subagent-conversation-panel__list-heading">
              <span>
                {t("team.board.heading", {
                  completed: (boardCounts()?.completed ?? 0).toLocaleString(localeTag()),
                  total: (boardCounts()?.total ?? boardItems().length).toLocaleString(localeTag()),
                })}
              </span>
              <span class="subagent-conversation-panel__list-summary">
                <Show when={(boardCounts()?.in_progress ?? 0) > 0}>
                  <span data-status="running">
                    {(boardCounts()?.in_progress ?? 0).toLocaleString(localeTag())} {t("team.board.status.in_progress")}
                  </span>
                </Show>
                <Show when={(boardCounts()?.ready ?? 0) > 0}>
                  <span data-status="ready">
                    {(boardCounts()?.ready ?? 0).toLocaleString(localeTag())} {t("team.board.status.ready")}
                  </span>
                </Show>
                <Show when={(boardCounts()?.blocked ?? 0) > 0}>
                  <span data-status="error">
                    {(boardCounts()?.blocked ?? 0).toLocaleString(localeTag())} {t("team.board.status.blocked")}
                  </span>
                </Show>
              </span>
            </div>
            <div class="team-collab-board-list">
              <For each={boardItems()}>
                {(item) => {
                  const latestNote = () => item.notes[item.notes.length - 1]
                  const ownerText = () =>
                    item.ownerMemberName
                      ? t("team.board.owner", { member: item.ownerMemberName })
                      : item.assigneeMemberName
                        ? t("team.board.assignee", { member: item.assigneeMemberName })
                        : t("team.board.unclaimed")
                  const effectiveStatus = () => (item.ready ? "ready" : item.status)
                  return (
                    <article
                      class="team-collab-board-item"
                      data-item-id={item.itemID}
                      data-status={effectiveStatus()}
                    >
                      <div class="team-collab-board-item__head">
                        <span class="team-collab-board-item__id">{item.itemID}</span>
                        <span class="team-collab-board-item__title">{item.title}</span>
                        <Show when={item.priority === "critical" || item.priority === "high"}>
                          <span class="team-collab-pill team-collab-pill--priority" data-priority={item.priority}>
                            {t(`team.board.priority.${item.priority}`)}
                          </span>
                        </Show>
                        <span class="team-collab-pill" data-status={effectiveStatus()}>
                          {t(`team.board.status.${effectiveStatus()}`)}
                        </span>
                      </div>
                      <div class="team-collab-board-item__meta">
                        <span class="team-collab-board-item__owner">{ownerText()}</span>
                        <Show when={item.dependsOn.length > 0}>
                          <span class="team-collab-board-item__deps">
                            {t("team.board.depends_on", { deps: item.dependsOn.join(", ") })}
                          </span>
                        </Show>
                      </div>
                      <Show when={item.ownedPaths.length > 0}>
                        <div class="team-collab-board-item__paths">
                          <For each={item.ownedPaths}>
                            {(ownedPath) => <span class="team-collab-path-chip">{ownedPath}</span>}
                          </For>
                        </div>
                      </Show>
                      <Show when={latestNote()?.note}>
                        {(note) => (
                          <p class="team-collab-board-item__note">
                            <span class="team-collab-board-item__note-actor">{latestNote()!.actorMemberName}:</span>{" "}
                            {note()}
                          </p>
                        )}
                      </Show>
                    </article>
                  )
                }}
              </For>
            </div>
          </section>
        </Show>

        <Show when={messages().length > 0}>
          <section class="team-collab-block" aria-label={t("team.messages.aria_label")}>
            <div class="subagent-conversation-panel__list-heading">
              <span>
                {t("team.messages.heading", { count: messages().length.toLocaleString(localeTag()) })}
              </span>
            </div>
            <div class="team-collab-message-list">
              <For each={[...messages()].reverse()}>
                {(msg) => (
                  <article class="team-collab-message" data-kind={msg.kind}>
                    <div class="team-collab-message__head">
                      <span class="team-collab-message__route">
                        <strong class="team-collab-message__sender">{msg.senderMemberName}</strong>
                        <span class="team-collab-message__arrow" aria-hidden="true">→</span>
                        <span class="team-collab-message__recipient">{recipientLabel(msg)}</span>
                      </span>
                      <span class="team-collab-message__meta">
                        <span class="team-collab-pill" data-kind={msg.kind}>
                          {t(`team.messages.kind.${msg.kind}`)}
                        </span>
                        <Show when={formatMessageTime(msg.createdAt)}>
                          {(time) => (
                            <time class="team-collab-message__time" dateTime={new Date(msg.createdAt).toISOString()}>
                              {time()}
                            </time>
                          )}
                        </Show>
                      </span>
                    </div>
                    <div class="team-collab-message__subject">{msg.subject}</div>
                    <p class="team-collab-message__body">{msg.body}</p>
                  </article>
                )}
              </For>
            </div>
          </section>
        </Show>
      </div>
    </Show>
  )
}

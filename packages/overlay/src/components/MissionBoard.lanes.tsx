import { For, Show, type Accessor } from "solid-js"
import { MISSION_BOARD_LANES, type MissionBoardLane, type MissionRecord } from "../services/mission"
import { projectDirectoryKey } from "../utils/project-directory"
import type { DisambiguatedTitleParts } from "../utils/task-display-title"
import { localeTag, t } from "../utils/i18n"
import { MissionBoardCard, type MissionTask, type ProjectOption } from "./mission-card"
import type { MissionDraftEditTarget } from "./MissionDraftEditDialog"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"

export function MissionBoardLanes(props: {
  accepted: boolean
  readIssue: boolean
  visible: boolean
  filtered: boolean
  layout: "board" | "list"
  search: string
  projectLabel?: string
  canBrowse: boolean
  projects: ReadonlyMap<string, ProjectOption>
  missionDisplayTitle: (mission: MissionRecord) => string
  missionDisplayTitleParts: (mission: MissionRecord) => DisambiguatedTitleParts
  pendingAction: Accessor<{ kind: "dispatch" | "delete"; missionID: string } | null>
  laneMissions: (lane: MissionBoardLane) => MissionRecord[]
  laneHeadings: Partial<Record<MissionBoardLane, HTMLHeadingElement>>
  viewportRef: (element: HTMLDivElement) => void
  jumpToLane: (lane: MissionBoardLane) => void
  onKeyDown: (event: KeyboardEvent) => void
  resetFilters: () => void
  openCreateDialog: (opener: HTMLButtonElement) => void
  onOpenMission: (mission: MissionRecord) => void
  onOpenTask: (task: MissionTask) => void
  onDispatch: (mission: MissionRecord) => void
  onEdit: (draft: MissionDraftEditTarget) => void
  onDelete: (mission: MissionRecord, opener?: HTMLButtonElement) => void
}) {
  const { laneMissions, pendingAction, laneHeadings, jumpToLane, openCreateDialog, resetFilters } = props
  return (
    <Show
      when={props.accepted}
      fallback={
        <Show when={!props.readIssue}>
          <div class="mission-board__state" role="status" aria-live="polite">
            <Icon name="loading" size="large" />
            <span>{t("mission_board.loading")}</span>
          </div>
        </Show>
      }
    >
      <Show
        when={props.visible}
        fallback={
          <div class="mission-board__state">
            <div class="mission-board__empty-card">
              <div class="mission-board__empty-mark" aria-hidden="true">
                <Icon name="tasks" size="large" />
              </div>
              <Show
                when={props.filtered}
                fallback={
                  <>
                    <strong>{t("mission_board.empty_true")}</strong>
                    <span>{t("mission_board.empty_true_description")}</span>
                    <Button
                      type="button"
                      variant="solid"
                      size="md"
                      tone="accent"
                      disabled={Boolean(pendingAction())}
                      onClick={(event) => openCreateDialog(event.currentTarget)}
                    >
                      <Icon name="plus" size="compact" />
                      {t("mission_board.create.action")}
                    </Button>
                  </>
                }
              >
                <strong>{t("mission_board.empty_filtered")}</strong>
                <span>
                  {t("mission_board.empty_filtered_description", {
                    search: props.search.trim() || t("mission_board.filter_none"),
                    project: props.projectLabel ?? t("mission_board.all_projects"),
                  })}
                </span>
                <Button type="button" variant="outline" size="sm" tone="neutral" onClick={resetFilters}>
                  {t("mission_board.reset_filters")}
                </Button>
              </Show>
            </div>
          </div>
        }
      >
        <nav class="mission-board__status-navigation" aria-label={t("mission_board.status_navigation")}>
          <For each={MISSION_BOARD_LANES}>
            {(lane) => (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                aria-label={t("mission_board.jump_to_status", {
                  status: t(`mission_board.lane.${lane}`),
                  count: laneMissions(lane).length.toLocaleString(localeTag()),
                })}
                disabled={laneMissions(lane).length === 0}
                onClick={() => jumpToLane(lane)}
              >
                {t(`mission_board.lane.${lane}`)}
                <Badge size="sm" tone="muted">{laneMissions(lane).length.toLocaleString(localeTag())}</Badge>
              </Button>
            )}
          </For>
        </nav>
        <div
          ref={props.viewportRef}
          class="mission-board__lanes"
          data-ui="mission-board-lanes"
          onKeyDown={props.onKeyDown}
        >
          <For each={MISSION_BOARD_LANES}>
            {(lane) => (
              <section
                class="mission-board-lane"
                data-lane={lane}
                data-empty={laneMissions(lane).length === 0 ? "true" : undefined}
                aria-labelledby={`missionBoardLane-${lane}`}
              >
                <header class="mission-board-lane__header">
                  <span class="mission-board-lane__indicator" aria-hidden="true" />
                  <h2 ref={(element) => { laneHeadings[lane] = element }} id={`missionBoardLane-${lane}`} tabIndex={-1}>
                    {t(`mission_board.lane.${lane}`)}
                  </h2>
                  <Badge size="sm" tone="muted">
                    {laneMissions(lane).length.toLocaleString(localeTag())}
                  </Badge>
                </header>
                <div class="mission-board-lane__cards">
                  <For
                    each={laneMissions(lane)}
                    fallback={<div class="mission-board-lane__empty" aria-label={t("mission_board.lane_empty")} />}
                  >
                    {(mission) => (
                      <MissionBoardCard
                        mission={mission}
                        displayTitle={props.missionDisplayTitle(mission)}
                        displayTitleParts={props.missionDisplayTitleParts(mission)}
                        project={props.projects.get(projectDirectoryKey(mission.directory))}
                        siblingTitles={props.layout === "board" ? laneMissions(lane).map((item) => item.title) : undefined}
                        searchQuery={props.search}
                        searchResult={props.canBrowse}
                        dispatching={
                          pendingAction()?.kind === "dispatch" && pendingAction()?.missionID === mission.missionID
                        }
                        deleting={
                          pendingAction()?.kind === "delete" && pendingAction()?.missionID === mission.missionID
                        }
                        actionBusy={Boolean(pendingAction())}
                        onOpen={() => void props.onOpenMission(mission)}
                        onOpenTask={(task) => void props.onOpenTask(task)}
                        onDispatch={() => props.onDispatch(mission)}
                        onEdit={() =>
                          props.onEdit({
                            missionID: mission.missionID,
                            sessionID: mission.sessionID,
                            directory: mission.directory,
                            productPillar: mission.productPillar,
                            title: props.missionDisplayTitle(mission),
                            expectedRequest: mission.pendingPrompt!.text,
                          })
                        }
                        onDelete={(opener) => props.onDelete(mission, opener)}
                      />
                    )}
                  </For>
                </div>
              </section>
            )}
          </For>
        </div>
      </Show>
    </Show>
  )
}

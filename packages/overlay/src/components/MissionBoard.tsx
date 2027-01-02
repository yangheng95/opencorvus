import { createUniqueId, Show } from "solid-js"
import { missionBoardStore, type MissionRecord } from "../services/mission-board"
import { formatErrorDetails } from "../services/diagnostics"
import { projectDirectoryKey, projectNameWithDirectoryHint } from "../utils/project-directory"
import { t } from "../utils/i18n"
import { MissionCreateDialog } from "./MissionCreateDialog"
import { MissionBoardLanes } from "./MissionBoard.lanes"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { ComboboxControl } from "./ui/ComboboxControl"
import { matchesSearchTerms } from "../services/text-search"
import { SearchField } from "./ui/SearchField"
import { Feedback } from "./ui/Feedback"
import { MissionDraftEditDialog } from "./MissionDraftEditDialog"
import { SegmentedControl } from "./ui/SegmentedControl"
import { captureApiAuthority, assertApiAuthorityCurrent } from "../services/api"
import { MissionDraftButtons, type ProjectOption } from "./mission-card"
import { createMissionBoardModel, type MissionBoardProps } from "./MissionBoard.model"

export type { MissionBoardProps } from "./MissionBoard.model"

export function MissionBoard(props: MissionBoardProps) {
  const {
    savedOutside, selectedOutside, draftProjectLabel,
    refs, search, setSearch, layout, setSelectedProjectKey, createOpen, setCreateOpen, setSavedDraftReceipt,
    pendingAction, actionError, setActionError, dispatchOpenIssue, setDispatchOpenIssue, editingDraft, setEditingDraft, laneHeadings, projectContextID,
    searchHintID, currentSavedDraftReceipt, missionDisplayTitle, missionDisplayTitleParts, projectContexts, editingDraftProjectLabel, projectOptions,
    selectedProject, projectDirectory, visibleMissions, hasAcceptedBoard, canBrowseSearchResults,
    searchNavigation, laneMissions, filtersActive, resetFilters, backendOffline, readBusy, showReadIssue, openCreateDialog,
    recordDraftSave, openDraftEditor, editReturnFocus, saveDraftEdit, refreshRead, retryRead, changeLayout, jumpToLane, dispatchMission,
    deleteMission,
  } = createMissionBoardModel(props)
  const savedLabelID = createUniqueId()
  const selectedLabelID = createUniqueId()
  const outsideActions = (mission: () => MissionRecord, contextID: string) => (
    <MissionDraftButtons
      contextID={contextID}
      actionBusy={Boolean(pendingAction()) || readBusy() || showReadIssue()}
      dispatching={pendingAction()?.kind === "dispatch" && pendingAction()?.missionID === mission().missionID}
      onEdit={() => openDraftEditor(mission())}
      onDispatch={() => void dispatchMission(mission())}
    />
  )

  return (
    <section class="mission-board" data-ui="mission-board" data-layout={layout()} aria-labelledby="missionBoardTitle">
      <header class="mission-board__header">
        <div class="mission-board__heading">
          <div>
            <h1 ref={refs.titleHeading} id="missionBoardTitle" tabIndex={-1}>
              {t("mission_board.title")}
            </h1>
            <p>{t("mission_board.subtitle")}</p>
          </div>
        </div>
        <Button
          type="button"
          variant="solid"
          size="md"
          tone="accent"
          data-ui="mission-board-create"
          ref={refs.createButton}
          disabled={Boolean(pendingAction()) || backendOffline()}
          onClick={(event) => openCreateDialog(event.currentTarget)}
        >
          <Icon name="plus" size="compact" />
          {t("mission_board.create.action")}
        </Button>
      </header>
      <div class="mission-board__controls">
        <SearchField
          clearable
          class="mission-board__search"
          inputRef={(element) => {
            refs.searchInput = element
          }}
          value={search()}
          placeholder={t("mission_board.search_placeholder")}
          ariaDescribedBy={searchHintID}
          ariaKeyShortcuts={canBrowseSearchResults() ? "ArrowUp ArrowDown" : undefined}
          onValueChange={setSearch}
          resultFocusTarget={searchNavigation.resultFocusTarget}
        />
        <ComboboxControl<ProjectOption>
          presentation="popup"
          class="mission-board__project-filter"
          options={projectOptions()}
          value={selectedProject()}
          onChange={(option) => {
            if (option) setSelectedProjectKey(option.value ? projectDirectoryKey(option.value) : "")
          }}
          optionValue="value"
          optionTextValue={(option) => `${option.label} ${option.parent ?? ""}`}
          optionLabel={(option) => projectNameWithDirectoryHint(option.label, option.distinctPath ? option.parent : undefined)}
          placeholder={t("project_picker.search_placeholder")}
          defaultFilter={(option, query) =>
            matchesSearchTerms(query, [option.label, option.parent, option.value, option.value.replaceAll("\\", "/")])
          }
          allowsEmptyCollection
          closeOnSelection
          emptyContent={t("project_picker.no_matches")}
          renderOptionLabel={(option) => (
            <>
              {option.label}
              <Show when={option.parent}>{(parent) => <span class="mission-project-parent">{parent()}</span>}</Show>
            </>
          )}
          renderOptionTooltip={(option) => option.value || undefined}
          inputTitle={projectDirectory() || t("project_picker.search_placeholder")}
          ariaLabel={t("mission_board.project_filter")}
          ariaDescribedBy={projectDirectory() ? projectContextID : undefined}
          disallowEmptySelection
        />
        <div class="mission-board__view-actions">
          <SegmentedControl<"list" | "board">
            class="mission-board__layout"
            size="sm"
            ariaLabel={t("mission_board.layout_label")}
            value={layout()}
            options={[
              { value: "list", label: t("mission_board.layout.list") },
              { value: "board", label: t("mission_board.layout.board") },
            ]}
            onChange={changeLayout}
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            tone="neutral"
            title={t("mission_board.refresh")}
            aria-label={t("mission_board.refresh")}
            aria-disabled={readBusy() || undefined}
            aria-busy={readBusy() || undefined}
            onClick={refreshRead}
          >
            <Icon name={missionBoardStore.loading ? "loading" : "refresh"} size="medium" />
          </Button>
        </div>
        <p class="mission-board__search-hint" id={searchHintID}>
          {t("mission_board.search_hint")}
          <Show when={canBrowseSearchResults()}>
            {" "}{t(layout() === "list" ? "mission_board.search_list_keys" : "mission_board.search_board_keys")}
          </Show>
        </p>
        <Show when={projectDirectory()}>
          {(directory) => (
            <div class="mission-board__project-context" id={projectContextID}>
              {directory()}
            </div>
          )}
        </Show>
      </div>

      <Show when={currentSavedDraftReceipt()}>
        {(receipt) => {
          const receiptTitle = () => missionDisplayTitle(receipt())
          return (
            <Feedback
              class="mission-board__saved"
              tone="success"
              actions={
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    ref={refs.openSavedDraftButton}
                    disabled={Boolean(pendingAction())}
                    aria-label={t("mission_board.open_mission", { title: receiptTitle() })}
                    onClick={() => {
                      const mission = currentSavedDraftReceipt()
                      if (mission) void props.onOpenMission(mission)
                    }}
                  >
                    {t("mission_board.draft_saved.open")}
                  </Button>
                  <Show when={savedOutside()}>{(mission) => outsideActions(mission, savedLabelID)}</Show>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    tone="neutral"
                    onClick={() => {
                      setSavedDraftReceipt(null)
                      refs.createButton?.focus({ preventScroll: true })
                    }}
                  >
                    {t("common.dismiss")}
                  </Button>
                </>
              }
            >
              <span id={savedLabelID} class="mission-board__saved-title" title={receiptTitle()}>
                {t("mission_board.draft_saved.title", { title: receiptTitle() })}
                <Show when={savedOutside()}>
                  {(mission) => <> · {t("mission_board.draft_outside", { project: draftProjectLabel(mission()) })}</>}
                </Show>
              </span>
            </Feedback>
          )
        }}
      </Show>
      <Show when={selectedOutside()}>
        {(mission) => (
          <Feedback class="mission-board__saved" tone="info" actions={outsideActions(mission, selectedLabelID)}>
            <span id={selectedLabelID} class="mission-board__saved-title" title={missionDisplayTitle(mission())}>
              {t("mission_board.draft_selected", { title: missionDisplayTitle(mission()) })}
              {" · "}{t("mission_board.draft_outside", { project: draftProjectLabel(mission()) })}
            </span>
          </Feedback>
        )}
      </Show>
      <Show when={dispatchOpenIssue()}>
        {(issue) => {
          const current = issue()
          return (
            <Feedback
              class="mission-board__error"
              tone="warning"
              details={current.details}
              actions={
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    onClick={() => {
                      setDispatchOpenIssue(null)
                      props.onOpenMission(current.mission)
                    }}
                  >
                    {t("mission_board.draft_saved.open")}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    tone="neutral"
                    onClick={() => setDispatchOpenIssue(null)}
                  >
                    {t("common.dismiss")}
                  </Button>
                </>
              }
            >
              {t("automations.error.session_open_failed")}
            </Feedback>
          )
        }}
      </Show>
      <Show when={actionError()}>
        <Feedback
          class="mission-board__error"
          tone="error"
          details={actionError()?.details}
          actions={
            <Button type="button" variant="ghost" size="sm" tone="neutral" onClick={() => setActionError(undefined)}>
              {t("common.dismiss")}
            </Button>
          }
        >
          {actionError()?.draftConflict ? t("mission_board.dispatch_changed") : t("mission_board.action_failed")}
        </Feedback>
      </Show>

      <Show when={showReadIssue()}>
        <Feedback
          class="mission-board__error"
          tone="error"
          details={formatErrorDetails(missionBoardStore.error?.cause)}
          actions={
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              aria-disabled={readBusy() || undefined}
              aria-busy={readBusy() || undefined}
              onClick={(event) => void retryRead(event.currentTarget)}
            >
              {t(readBusy() ? "common.retrying" : "common.retry")}
            </Button>
          }
        >
          {backendOffline()
            ? t("connection.banner_backend_offline")
            : t(missionBoardStore.accepted ? "mission_board.refresh_failed" : "mission_board.load_failed")}
        </Feedback>
      </Show>

      <MissionBoardLanes
        accepted={hasAcceptedBoard()} loading={readBusy()} readIssue={showReadIssue()} visible={visibleMissions().length > 0}
        filtered={missionBoardStore.records.length > 0 && filtersActive()}
        layout={layout()} search={search()} projectLabel={selectedProject()?.label}
        canBrowse={canBrowseSearchResults()} projects={projectContexts()} pendingAction={pendingAction}
        laneMissions={laneMissions} laneHeadings={laneHeadings} jumpToLane={jumpToLane}
        missionDisplayTitle={missionDisplayTitle}
        missionDisplayTitleParts={missionDisplayTitleParts}
        viewportRef={(element) => { refs.lanesElement = element }}
        onKeyDown={searchNavigation.handleResultKeyDown}
        resetFilters={resetFilters} openCreateDialog={openCreateDialog}
        onOpenMission={props.onOpenMission} onOpenTask={props.onOpenTask}
        onDispatch={dispatchMission}
        onEdit={openDraftEditor}
        onDelete={deleteMission}
      />
      <MissionDraftEditDialog
        target={editingDraft()}
        displayTitle={editingDraft() ? missionDisplayTitle(editingDraft()!) : undefined}
        projectLabel={editingDraftProjectLabel()}
        returnFocusTarget={editReturnFocus}
        onClose={() => setEditingDraft(null)}
        onSave={saveDraftEdit}
      />
      <MissionCreateDialog
        open={createOpen()}
        returnFocusTarget={() => refs.createReturnFocus?.() ?? null}
        projectDirectories={props.projectDirectories}
        defaultProjectDirectory={projectDirectory() || props.defaultProjectDirectory}
        onInstallMoreExpertSquads={props.onInstallMoreExpertSquads}
        onMarketExpertSquadQuery={props.onMarketExpertSquadQuery}
        onInstallMarketExpertSquad={props.onInstallMarketExpertSquad}
        onOpenMarketExpertSquad={props.onOpenMarketExpertSquad}
        canOpenMarketWebPage={props.canOpenMarketWebPage}
        onClose={() => setCreateOpen(false)}
        onCreateManual={async (input) => {
          const returnFocus = refs.createReturnFocus
          const authority = captureApiAuthority()
          const created = await props.onCreateManual(input)
          assertApiAuthorityCurrent(authority)
          const receipt = recordDraftSave(created, authority)
          if (returnFocus && refs.createReturnFocus === returnFocus && returnFocus() !== refs.createButton) {
            refs.createReturnFocus = () => {
              const current = currentSavedDraftReceipt()
              return current?.sessionID === receipt.sessionID && current.occurrenceID === receipt.occurrenceID
                ? refs.openSavedDraftButton ?? null : null
            }
          }
        }}
        onCreateWithAI={props.onCreateWithAI}
      />
    </section>
  )
}

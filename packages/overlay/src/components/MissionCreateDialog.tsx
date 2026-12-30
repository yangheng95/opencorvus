import { createEffect, createSignal, For, onCleanup, Show } from "solid-js"
import { projectNameWithDirectoryHint } from "../utils/project-directory"
import { formatErrorDetails } from "../services/diagnostics"
import { t } from "../utils/i18n"
import { guardNativeFormEnter, isFormSubmitShortcut } from "../utils/keyboard"
import { expertSquadDescription } from "../utils/expert-squad-description"
import { AutoGrowTextarea } from "./ui/AutoGrowTextarea"
import { Badge } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Checkbox } from "./ui/Checkbox"
import { Dialog } from "./ui/Dialog"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"
import { SegmentedControl } from "./ui/SegmentedControl"
import { ComboboxControl } from "./ui/ComboboxControl"
import { matchesSearchTerms } from "../services/text-search"
import { SearchField } from "./ui/SearchField"
import { TextField } from "./ui/TextField"
import { ExpertSquadMarketSearchFeedback } from "./ExpertSquadMarketSearchFeedback"
import { ExpertSquadMarketInstallFeedback } from "./ExpertSquadMarketInstallFeedback"
import {
  createMissionDialogModel, type MissionTypeSelection, type SelectOption, type MissionCreateDialogProps,
} from "./mission-create-model"

export type { MissionCreateRequest, MissionManualCreateRequest } from "./mission-create-model"

export function MissionCreateDialog(props: MissionCreateDialogProps) {
  const {
    refs, modeHelpID, squadSearchHelpID, leaveFeedbackID, mode, setMode, title, setTitle, request, setRequest, projectDirectory,
    targetAvailable, productPillar, expertSquadQuery, setExpertSquadQuery, expertSquadLoading, expertSquadError,
    hasMoreExpertSquads, loadingMoreExpertSquads, loadMoreExpertSquads, modelPreviewLabel, modelNoteKey,
    squadResultsReady, marketActionError, marketInstallingID, marketInstallOutcome, installedReceiptID, submitting,
    error, setError, setSubmitAttempted, leaving, cancelLeave, requestLeave, close, discardInput, modeOptions,
    missionTypeOptions, projectOptions, projectHints, selectedProject, selectedExpertSquadIDs,
    matchingExpertSquadIDs, isCurrentSquadCandidate, canFocusSquadMatch, hasSquadSearch, squadSearchNavigation,
    visibleExpertSquads, selectedExpertSquadCount, selectedExpertSquadSummary, noMatchingSquads,
    projectUnavailableMessage, prerequisiteMessage, canAttemptSubmit,
    titleInvalid, requestInvalid, updateExpertSquadSelection, clearPendingSquadArrow, handleSquadSearchKeyDown,
    searchSquads, changeProject, changeMissionType,
    retryExpertSquads, market, installMarketExpertSquad, openMarketExpertSquad, submit,
  } = createMissionDialogModel(props)

  const retryBusy = () => expertSquadLoading() || loadingMoreExpertSquads()
  const [formElement, setFormElement] = createSignal<HTMLFormElement>()
  createEffect(() => {
    const form = formElement()
    if (!props.open || !form) return
    let frame = 0
    const revealFocusedControl = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!props.open || !form.isConnected) return
        const active = form.ownerDocument.activeElement
        if (!(active instanceof HTMLElement) || !form.contains(active)) return
        const target = active.closest<HTMLElement>("label, .oc-checkbox, [data-search-match]") ?? active
        target.scrollIntoView({ block: "nearest", inline: "nearest" })
      })
    }
    const observer = new ResizeObserver(revealFocusedControl)
    observer.observe(form)
    window.addEventListener("resize", revealFocusedControl)
    onCleanup(() => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener("resize", revealFocusedControl)
    })
  })

  return (
    <Dialog
      id="missionCreateDialog"
      open={props.open}
      returnFocusTarget={props.returnFocusTarget}
      class="mission-create-dialog"
      wide
      backdropClose={!submitting()}
      title={
        <span class="mission-create-dialog__breadcrumb">
          <span>{t("mission_board.title")}</span>
          <Icon name="chevron" size="compact" />
          <strong>{mode() === "manual" ? t("mission_board.create.manual") : t("mission_board.create.ai")}</strong>
        </span>
      }
      onOpenAutoFocus={(event) => event.preventDefault()}
      onClose={close}
      footer={
        <>
          <Show when={prerequisiteMessage()}>
            {(message) => (
              <span class="mission-create-form__footer-status" data-ui="mission-create-footer-status" role="status">
                {message()}
              </span>
            )}
          </Show>
          <Button
            ref={(element) => { refs.keepEditingRef = element }}
            type="button"
            variant="outline"
            size="md"
            tone="neutral"
            data-ui={leaving() ? "mission-create-keep-editing" : "mission-create-cancel"}
            aria-describedby={leaving() ? leaveFeedbackID : undefined}
            aria-disabled={submitting() || undefined}
            aria-busy={submitting() || undefined}
            onClick={close}
          >
            {leaving() ? t("mission_board.unsaved.keep") : t("common.cancel")}
          </Button>
          <Show when={leaving()}>
            <Button
              type="button"
              variant="outline"
              size="md"
              tone="danger"
              data-ui="mission-create-discard"
              aria-disabled={submitting() || undefined}
              aria-busy={submitting() || undefined}
              onClick={discardInput}
            >
              {t("mission_board.unsaved.discard")}
            </Button>
          </Show>
          <Show when={!leaving()}>
            <Button
              type="submit"
              form="missionCreateForm"
              variant="solid"
              size="md"
              tone="accent"
              data-ui="mission-create-submit"
              aria-describedby={modeHelpID}
              disabled={!canAttemptSubmit()}
              aria-disabled={submitting() || undefined}
              aria-busy={submitting() || undefined}
              title={prerequisiteMessage() || undefined}
            >
              <Show when={submitting()}>
                <Icon name="loading" size="compact" />
              </Show>
              {submitting()
                ? mode() === "manual" ? t("common.saving") : t("mission_board.create.dispatching")
                : mode() === "manual"
                  ? t("mission_board.create.manual_action")
                  : t("mission_board.create.ai_action")}
            </Button>
          </Show>
        </>
      }
    >
      <form
        id="missionCreateForm"
        ref={setFormElement}
        class="mission-create-form"
        data-mode={mode()}
        noValidate
        onInput={cancelLeave}
        onKeyDown={(event) => {
          guardNativeFormEnter(event)
        }}
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <Show when={leaving()}>
          <Feedback
            id={leaveFeedbackID}
            ref={(element) => { refs.leaveFeedback = element }}
            tone="warning"
            title={t("mission_board.unsaved.title")}
            tabIndex={-1}
          >
            {t("mission_board.unsaved.message")}
          </Feedback>
        </Show>
        <div class="mission-create-form__fields" inert={leaving() || undefined}>
        <div class="mission-create-form__mode">
          <SegmentedControl
            value={mode()}
            options={modeOptions()}
            readOnly={submitting()}
            ariaBusy={submitting()}
            ariaLabel={t("mission_board.create.mode")}
            onChange={(nextMode) => {
              if (submitting()) return
              setMode(nextMode)
              setError(undefined)
              setSubmitAttempted(false)
            }}
          />
          <p class="mission-create-form__context-status" id={modeHelpID}>
            {t(mode() === "manual" ? "mission_board.create.manual_help" : "mission_board.create.ai_help")}
          </p>
        </div>

        <Show when={mode() === "manual"}>
          <TextField.Root as="label" class="mission-create-form__title" invalid={titleInvalid()}>
            <TextField.Label>{t("mission_board.create.title")}</TextField.Label>
            <TextField.Input
              ref={(element) => {
                refs.titleRef = element
              }}
              value={title()}
              maxlength={200}
              readOnly={submitting()}
              aria-busy={submitting() || undefined}
              required
              aria-required="true"
              placeholder={t("mission_board.create.title_placeholder")}
              data-ui="mission-create-title"
              onInput={(event) => {
                if (!submitting()) setTitle(event.currentTarget.value)
              }}
            />
            <Show when={titleInvalid()}>
              <TextField.ErrorMessage role="alert">{t("mission_board.create.enter_title")}</TextField.ErrorMessage>
            </Show>
          </TextField.Root>
        </Show>

        <TextField.Root as="label" class="mission-create-form__request" invalid={requestInvalid()}>
          <TextField.Label>
            {t("mission_board.create.description")}
          </TextField.Label>
          <AutoGrowTextarea
            ref={(element) => {
              refs.requestRef = element
            }}
            rows={7}
            maxLines={16}
            maxlength={32_000}
            readOnly={submitting()}
            aria-busy={submitting() || undefined}
            required
            aria-required="true"
            value={request()}
            placeholder={t("mission_board.create.description_placeholder")}
            data-ui="mission-create-request"
            onInput={(event) => {
              if (!submitting()) setRequest(event.currentTarget.value)
            }}
            onKeyDown={(event) => {
              if (!isFormSubmitShortcut(event, true)) return
              event.preventDefault()
              if (canAttemptSubmit()) void submit()
            }}
          />
          <Show when={requestInvalid()}>
            <TextField.ErrorMessage role="alert">{t("mission_board.create.enter_request")}</TextField.ErrorMessage>
          </Show>
        </TextField.Root>

        <fieldset class="mission-create-form__context" aria-busy={submitting() || undefined}>
          <legend>{t("mission_board.create.execution_context")}</legend>
          <div class="mission-create-form__context-grid">
            <TextField.Root>
              <TextField.Label>{t("mission_board.create.project")}</TextField.Label>
              <ComboboxControl<SelectOption>
                presentation="popup"
                options={projectOptions()}
                value={selectedProject()}
                onChange={(option) => {
                  if (option) changeProject(option.value)
                }}
                optionValue="value"
                optionTextValue={(option) => `${option.label} ${option.description ?? ""}`}
                optionLabel={(option) => projectNameWithDirectoryHint(option.label, projectHints().get(option.value))}
                placeholder={t("project_picker.search_placeholder")}
                defaultFilter={(option, query) =>
                  matchesSearchTerms(query, [
                    option.label,
                    option.description,
                    option.value,
                    option.value.replaceAll("\\", "/"),
                  ])
                }
                allowsEmptyCollection
                closeOnSelection
                emptyContent={t("project_picker.no_matches")}
                disallowEmptySelection
                readOnly={submitting()}
                ariaBusy={submitting()}
                ariaLabel={t("mission_board.create.project")}
                inputDataUI="mission-create-project"
                renderOptionLabel={(option) => (
                  <>
                    {option.label}
                    <Show when={option.description}>
                      {(parent) => <span class="mission-project-parent">{parent()}</span>}
                    </Show>
                  </>
                )}
                renderOptionTooltip={(option) => option.value}
                inputTitle={projectDirectory() || t("project_picker.search_placeholder")}
              />
              <Show when={!targetAvailable()}>
                <p role="alert">{projectUnavailableMessage()}</p>
              </Show>
              <Show when={targetAvailable() && projectDirectory()}>
                {(directory) => (
                  <TextField.Description class="mission-create-form__project-directory" title={directory()}>
                    {directory()}
                  </TextField.Description>
                )}
              </Show>
            </TextField.Root>
            <TextField.Root class="mission-create-form__mission-type">
              <TextField.Label>{t("mission_board.create.mission_type")}</TextField.Label>
              <SegmentedControl<MissionTypeSelection>
                value={productPillar()}
                options={missionTypeOptions()}
                readOnly={submitting()}
                ariaBusy={submitting()}
                ariaLabel={t("mission_board.create.mission_type")}
                onChange={(value) => {
                  if (value && !submitting()) changeMissionType(value)
                }}
              />
            </TextField.Root>
          </div>
          <TextField.Root class="mission-create-form__expert-squad">
            <TextField.Label>
              <span class="mission-create-form__squad-title">{t("mission_board.create.expert_squad")}</span>
              <Show when={expertSquadLoading()}>
                <Icon name="loading" size="compact" />
              </Show>
              <Show when={productPillar() && (squadResultsReady() || selectedExpertSquadCount() > 0)}>
                <span class="mission-create-form__selection-summary" role="status">
                  {selectedExpertSquadSummary()}
                </span>
              </Show>
            </TextField.Label>
            <SearchField
              clearable
              inputDataUI="mission-create-squad-search"
              clearDataUI="mission-create-squad-search-clear"
              inputRef={(element) => { refs.expertSquadSearchRef = element }}
              value={expertSquadQuery()}
              disabled={!targetAvailable() || !productPillar()}
              readOnly={submitting()}
              ariaDescribedBy={canFocusSquadMatch() ? squadSearchHelpID : undefined}
              ariaKeyShortcuts={canFocusSquadMatch() ? "ArrowUp ArrowDown" : undefined}
              onValueChange={(value) => {
                if (submitting()) return
                clearPendingSquadArrow()
                setExpertSquadQuery(value)
                void searchSquads(value)
              }}
              onKeyDown={handleSquadSearchKeyDown}
              resultFocusTarget={squadSearchNavigation.resultFocusTarget}
              placeholder={t("mission_board.create.squad_search_placeholder")}
              size="sm"
            />
            <Show when={installedReceiptID()}>
              {(id) => (
                <Feedback tone="success" data-ui="mission-create-market-installed">
                  {t("mission_board.create.market_installed", { id: id() })}
                </Feedback>
              )}
            </Show>
            <Show when={marketInstallOutcome()?.kind === "confirmed"}>
              <ExpertSquadMarketInstallFeedback outcome={marketInstallOutcome()} />
            </Show>
            <Show when={expertSquadError()}>
              {(failure) => (
                <Feedback
                  tone="error"
                  details={formatErrorDetails(failure().cause)}
                  actions={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      aria-disabled={retryBusy() || undefined}
                      aria-busy={retryBusy() || undefined}
                      onClick={(event) => retryExpertSquads(event.currentTarget)}
                    >
                      {t(retryBusy() ? "common.loading" : "common.retry")}
                    </Button>
                  }
                >
                  {t("mission_board.create.context_load_failed")}
                </Feedback>
              )}
            </Show>
            <Show when={squadResultsReady()} fallback={
              <Show when={selectedExpertSquadCount() > 0}>
                <p class="mission-create-form__context-status" role="status">
                  {t("mission_board.create.squad_selection_retained_during_read")}
                </p>
              </Show>
            }>
              <Show when={canFocusSquadMatch()} fallback={
                <p class="mission-create-form__context-status">{t("mission_board.create.squad_selection_help")}</p>
              }>
                <p class="mission-create-form__context-status" id={squadSearchHelpID}>
                  {t(hasSquadSearch()
                    ? "mission_board.create.squad_search_return_keyboard_hint"
                    : "mission_board.create.squad_search_keyboard_hint")}
                </p>
              </Show>
            </Show>
            <Show when={noMatchingSquads()}>
              <p class="mission-create-form__context-status" role="status">
                {t("mission_board.create.no_matching_squads")}
                <Show when={selectedExpertSquadCount() > 0}> {t("mission_board.create.selection_retained")}</Show>
              </p>
            </Show>
            <div
              ref={(element) => { refs.expertSquadList = element }}
              class="mission-create-form__expert-squad-list"
              role="group"
              aria-label={t("mission_board.create.expert_squad")}
              data-ui="mission-create-expert-squads"
              on:keydown={squadSearchNavigation.handleResultKeyDown}
            >
              <For each={visibleExpertSquads()}>
                {(squad) => (
                  <Checkbox
                    checked={selectedExpertSquadIDs().has(squad.id)}
                    readOnly={submitting() || expertSquadLoading()}
                    aria-busy={expertSquadLoading() || undefined}
                    aria-keyshortcuts={canFocusSquadMatch() && isCurrentSquadCandidate(squad.id)
                      ? (hasSquadSearch() ? "ArrowUp ArrowDown PageUp PageDown Escape" : "ArrowUp ArrowDown PageUp PageDown")
                      : undefined}
                    data-search-match={isCurrentSquadCandidate(squad.id) ? "true" : undefined}
                    onChange={(checked) => updateExpertSquadSelection(squad.id, checked)}
                  >
                    <span class="mission-create-form__option">
                      <strong title={squad.display_label}>{squad.display_label}</strong>
                      <Show when={
                        hasSquadSearch() && squadResultsReady() && !matchingExpertSquadIDs().has(squad.id)
                      }>
                        <Badge class="mission-create-form__search-origin" tone="neutral" size="sm">
                          {t("mission_board.create.outside_search")}
                        </Badge>
                      </Show>
                      <Show when={expertSquadDescription(squad)}>
                        {(description) => <small>{description()}</small>}
                      </Show>
                    </span>
                  </Checkbox>
                )}
              </For>
              <Show when={hasMoreExpertSquads()}>
                <Button type="button" variant="outline" size="sm" tone="neutral"
                  disabled={loadingMoreExpertSquads() || submitting()} aria-busy={loadingMoreExpertSquads()}
                  onClick={() => loadMoreExpertSquads()}>
                  {t("expert_squad.load_more")}
                </Button>
              </Show>
              <Show when={targetAvailable() && projectDirectory()}>
                {(directory) => (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="accent"
                    data-ui="mission-create-install-more-squads"
                    aria-disabled={(submitting() || expertSquadLoading()) || undefined}
                    aria-busy={expertSquadLoading() || undefined}
                    onClick={() => {
                      if (submitting() || expertSquadLoading()) return
                      const target = directory()
                      requestLeave(() => {
                        props.onClose()
                        props.onInstallMoreExpertSquads?.(target)
                      })
                    }}
                  >
                    <Icon name="config-expert-squad-install" size="compact" />
                    {t("chat.references.install_more")}
                  </Button>
                )}
              </Show>
            </div>
          </TextField.Root>
          <Show when={targetAvailable() && modelPreviewLabel()}>
            <p class="mission-create-form__model-note">
              {t(modelNoteKey())} <strong>{modelPreviewLabel()}</strong>
            </p>
          </Show>
        </fieldset>

        <Show when={marketInstallOutcome()?.kind === "unconfirmed"}>
          <ExpertSquadMarketInstallFeedback outcome={marketInstallOutcome()} />
        </Show>
        <ExpertSquadMarketSearchFeedback failure={market.failure()} loading={market.loading()} onRetry={market.retry} />
        <Show when={market.loading() && !market.failure()}>
          <div class="mission-create-form__market-state" role="status" aria-live="polite">
            <Icon name="loading" size="compact" />
            <span>{t("mission_board.create.market_searching")}</span>
          </div>
        </Show>
        <Show when={market.items().length > 0}>
          <section class="mission-create-form__market" aria-labelledby="missionCreateMarketTitle">
            <header>
              <div>
                <strong id="missionCreateMarketTitle">{t("mission_board.create.market_title")}</strong>
                <small>{t("mission_board.create.market_intro")}</small>
              </div>
              <Icon name="config-skill-market" size="medium" />
            </header>
            <div class="mission-create-form__market-list">
              <For each={market.items()}>
                {(item) => (
                  <article class="mission-create-form__market-item" data-market-id={item.id}>
                    <div class="mission-create-form__market-copy">
                      <strong>{item.name || item.label}</strong>
                      <small>
                        {item.namespace}/{item.id} · {item.version}
                      </small>
                      <p>{expertSquadDescription(item) || item.label}</p>
                    </div>
                    <div class="mission-create-form__market-actions">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        tone="neutral"
                        disabled={!props.canOpenMarketWebPage}
                        aria-disabled={(submitting() || Boolean(marketInstallingID())) || undefined}
                        onClick={() => void openMarketExpertSquad(item)}
                      >
                        <Icon name="web-search" size="compact" />
                        {t("mission_board.create.market_open")}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        tone="accent"
                        aria-disabled={(submitting() || Boolean(marketInstallingID())) || undefined}
                        aria-busy={marketInstallingID() === item.id || undefined}
                        onClick={(event) => void installMarketExpertSquad(item, event.currentTarget)}
                      >
                        <Icon
                          name={marketInstallingID() === item.id ? "loading" : "config-expert-squad-install"}
                          size="compact"
                        />
                        {marketInstallingID() === item.id
                          ? t("expert_squad.installing")
                          : t("mission_board.create.market_install")}
                      </Button>
                    </div>
                  </article>
                )}
              </For>
            </div>
          </section>
        </Show>
        <Show when={error()}>
          {(failure) => (
            <Feedback
              ref={(element) => { refs.submitFeedback = element }}
              tone="error"
              tabIndex={-1}
              data-ui="mission-create-submit-error"
              details={formatErrorDetails(failure().cause)}
            >
              {t(failure().mode === "manual" ? "mission_board.create.manual_failed" : "mission_board.create.ai_failed")}
            </Feedback>
          )}
        </Show>
        <Show when={!error() && marketActionError()}>
          <div class="mission-create-form__error" role="alert" tabIndex={-1}>
            <Icon name="error-reason" size="compact" />
            <span>{marketActionError()}</span>
          </div>
        </Show>
        </div>
      </form>
    </Dialog>
  )
}

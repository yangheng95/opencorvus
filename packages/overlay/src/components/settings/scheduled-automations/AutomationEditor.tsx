import { createEffect, createMemo, createSignal, on, Show } from "solid-js"
import { matchesAutomationTimeZone, type AutomationWeekday } from "../../../services/automation-recurrence"
import { localeTag, t } from "../../../utils/i18n"
import { projectDirectoryHints, projectNameWithDirectoryHint } from "../../../utils/project-directory"
import { guardNativeFormEnter, isFormSubmitShortcut, isPlainEscapeKey } from "../../../utils/keyboard"
import { matchesSearchTerms } from "../../../services/text-search"
import { AutoGrowTextarea } from "../../ui/AutoGrowTextarea"
import { Button } from "../../ui/Button"
import { Icon } from "../../ui/Icon"
import { ListboxItem, ListboxRoot } from "../../ui/Listbox"
import { ComboboxControl } from "../../ui/ComboboxControl"
import { SearchField } from "../../ui/SearchField"
import { SelectControl } from "../../ui/SelectControl"
import { TextField } from "../../ui/TextField"
import { handleInlineFormEscape } from "../inline-form-escape"
import { ScheduledCalendarField } from "../ScheduledCalendarField"
import {
  type AutomationModelOption, type AutomationProjectOption, projectChoiceLabel, projectChoiceDirectory,
  type ScheduledAutomationsController, scopeOptions, executionOptions, recurrenceOptions, selectOption,
  modelOptionLabel,
} from "./model"
import { type createAutomationViewModel } from "./automation-view-model"
import {
  automationDraftValidationBlockers,
  canSubmitAutomationDraft,
  selectAutomationFormSummaryBlocker,
  shouldShowAutomationBlocker,
  type AutomationDraftValidationBlocker,
} from "./draft"

const BLOCKER_MESSAGE_KEYS: Record<AutomationDraftValidationBlocker, string> = {
  name: "automations.validation.name_required",
  prompt: "automations.validation.prompt_required",
  session: "automations.validation.session_required",
  projects: "automations.validation.projects_required",
  calendarFields: "automations.error.calendar_fields_required",
  advancedRule: "automations.validation.advanced_rule_required",
}

export function AutomationEditor(props: { controller: ScheduledAutomationsController; view: ReturnType<typeof createAutomationViewModel> }) {
  const controller = props.controller
  const {
    selectedProjectKeys, visibleSelectedProjects, reasoningOptions, selectedReasoningOption,
    selectedTimeZoneOption, validSessionTarget, projectReadFeedback,
  } = props.view
  const {
    refs, saving, busyAction, creating, selectedID, editDirty, formDirty, returnToList, cancelForm, submitForm,
    scope, selectScope, sessionTargetID, sessionTargetTitle, missingOpenedSession, projectRead,
    projectSearch, setProjectSearch, projectChoices, selectedProjectTargets, visibleProjects,
    applyProjectSelection, name, prompt, executionMode, preset, selectRecurrencePreset, time, startDate,
    weekday, advancedRule, timeZone, timeZoneOpen, setTimeZoneOpen, timeZoneOptions, modelOptions,
    selectedModelOption, selectModel, reasoningEffort, edit,
  } = controller
  let projectListElement: HTMLUListElement | undefined
  const [touchedName, setTouchedName] = createSignal(false)
  const [touchedPrompt, setTouchedPrompt] = createSignal(false)
  const [touchedAdvancedRule, setTouchedAdvancedRule] = createSignal(false)
  const [startDateComplete, setStartDateComplete] = createSignal(true)
  const [timeComplete, setTimeComplete] = createSignal(true)
  createEffect(
    on(
      () => [creating(), selectedID()] as const,
      () => {
        setTouchedName(false)
        setTouchedPrompt(false)
        setTouchedAdvancedRule(false)
        setStartDateComplete(true)
        setTimeComplete(true)
      },
    ),
  )
  const busy = () => Boolean(busyAction())
  const calendarComplete = () => preset() === "custom" || (startDateComplete() && timeComplete())
  const validationBlockers = createMemo(() =>
    automationDraftValidationBlockers({
      name: name(),
      prompt: prompt(),
      scope: scope(),
      sessionTargetID: sessionTargetID(),
      selectedProjectCount: selectedProjectTargets().length,
      preset: preset(),
      advancedRule: advancedRule().text,
      calendarFieldsComplete: calendarComplete(),
    }),
  )
  const nameInvalid = () => !name().trim() && (touchedName() || name().length > 0)
  const promptInvalid = () => !prompt().trim() && (touchedPrompt() || prompt().length > 0)
  const advancedRuleInvalid = () =>
    preset() === "custom" && !advancedRule().text.trim() && (touchedAdvancedRule() || advancedRule().authored)
  const activeBlockerMessage = createMemo(() => {
    const inlineShown = new Set<AutomationDraftValidationBlocker>()
    if (nameInvalid()) inlineShown.add("name")
    if (promptInvalid()) inlineShown.add("prompt")
    if (advancedRuleInvalid()) inlineShown.add("advancedRule")
    if (preset() !== "custom" && !calendarComplete()) inlineShown.add("calendarFields")
    const summaryBlocker = selectAutomationFormSummaryBlocker({
      blockers: validationBlockers(),
      inlineShown,
      showBlocker: shouldShowAutomationBlocker({
        creating: creating(),
        touchedName: touchedName(),
        touchedPrompt: touchedPrompt(),
        touchedAdvancedRule: touchedAdvancedRule(),
        name: name(),
        prompt: prompt(),
        calendarComplete: calendarComplete(),
        formDirty: formDirty(),
      }),
    })
    return summaryBlocker ? t(BLOCKER_MESSAGE_KEYS[summaryBlocker]) : undefined
  })
  const staticCanSubmit = () =>
    canSubmitAutomationDraft({
      busy: false,
      name: name(),
      prompt: prompt(),
      scope: scope(),
      sessionTargetID: sessionTargetID(),
      selectedProjectCount: selectedProjectTargets().length,
      preset: preset(),
      advancedRule: advancedRule().text,
      calendarFieldsComplete: calendarComplete(),
      dirty: creating() || editDirty(),
    })

  const handleMultilineSubmitKeyDown = (event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) => {
    if (!isFormSubmitShortcut(event, true)) return
    if (busy() || !staticCanSubmit()) return
    event.preventDefault()
    event.currentTarget.form?.requestSubmit()
  }

  return (
    <form
      class="automation-form"
      data-ui="automation-form"
      noValidate
      onKeyDown={(event) => {
        if (guardNativeFormEnter(event)) return
        handleInlineFormEscape(event, cancelForm, busy())
      }}
      onSubmit={(event) => void submitForm(event)}
    >
    <Button
      type="button"
      class="automation-back"
      variant="outline"
      size="sm"
      tone="neutral"
      aria-disabled={busy() || undefined}
      aria-busy={saving() || undefined}
      onClick={() => {
        if (!busy()) cancelForm("list")
      }}
    >
      <Icon name="nav-back" />
      {t("automations.back")}
    </Button>
    <div class="automation-form-heading">
      <div>
        <h3>{creating() ? t("automations.create_title") : t("automations.edit_title")}</h3>
        <p>{t("automations.form_help")}</p>
      </div>
      <div>
        <Button
          type="button"
          variant="outline"
          size="md"
          tone="neutral"
          aria-disabled={busy() || undefined}
          aria-busy={saving() || undefined}
          onClick={() => {
            if (!busy()) cancelForm()
          }}
        >
          {t("common.cancel")}
        </Button>
        <Button
          type="submit"
          variant="solid"
          size="md"
          tone="accent"
          data-ui="automation-form-save"
          aria-disabled={busy() || undefined}
          aria-busy={saving() || undefined}
          disabled={!staticCanSubmit()}
        >
          {saving() ? t("common.saving") : t("common.save")}
        </Button>
      </div>
    </div>
    <div class="automation-form-blocker-slot">
      <Show when={!staticCanSubmit() && activeBlockerMessage()}>
        {(message) => (
          <p class="automation-form-blocker" role="status" aria-live="polite" data-ui="automation-form-blocker">
            <Icon name="info-circle" size="compact" />
            <span>{message()}</span>
          </p>
        )}
      </Show>
    </div>

    <fieldset class="automation-form-grid" aria-busy={busy() || undefined}>
      <TextField.Root as="label" class="automation-field-wide" invalid={nameInvalid()}>
        <TextField.Label>{t("automations.name")}</TextField.Label>
        <TextField.Input
          ref={(element) => { refs.formNameInput = element }}
          data-ui="automation-name"
          autocomplete="off"
          readOnly={busy()}
          aria-busy={saving() || undefined}
          value={name()}
          required
          onInput={(event) => {
            if (!busy()) {
              setTouchedName(true)
              edit.name(event.currentTarget.value)
            }
          }}
          onBlur={() => setTouchedName(true)}
        />
        <div class="automation-field-error-slot">
          <Show when={nameInvalid()}>
            <TextField.ErrorMessage role="alert" data-ui="automation-name-error">
              {t("automations.validation.name_required")}
            </TextField.ErrorMessage>
          </Show>
        </div>
      </TextField.Root>

      <TextField.Root>
        <TextField.Label>{t("automations.scope")}</TextField.Label>
        <SelectControl
          options={scopeOptions()}
          value={selectOption(scopeOptions(), scope())}
          onChange={(option) => {
            if (option && !busy()) selectScope(option.value)
          }}
          optionValue="value"
          optionTextValue="label"
          disallowEmptySelection
          readOnly={busy()}
          ariaBusy={saving()}
          triggerDataUI="automation-scope"
          ariaLabel={t("automations.scope")}
          renderValue={(option) => <span>{option?.label}</span>}
          renderOptionLabel={(option) => option.label}
        />
        <TextField.Description>{t(`automations.scope.${scope()}_help`)}</TextField.Description>
      </TextField.Root>

      <Show when={scope() === "session"}>
        <div
          class="automation-session-target automation-field-wide"
          data-valid={String(validSessionTarget())}
        >
          <Icon name={validSessionTarget() ? "check" : "info-circle"} />
          <div>
            <strong>{sessionTargetTitle() || t(missingOpenedSession()
              ? "automations.session_target_unavailable" : "automations.session_target")}</strong>
            <span>
              {sessionTargetID()
                ? t("automations.session_target_exact", { session: sessionTargetID() })
                : t("automations.session_target_missing")}
            </span>
          </div>
        </div>
      </Show>

      <Show when={scope() === "project"}>
        <div class="automation-project-targets automation-field-wide">
          <strong>{t("automations.project_targets")}</strong>
          <SearchField
            clearable
            value={projectSearch()}
            inputRef={(element) => (refs.projectSearchInput = element)}
            inputDataUI="automation-project-search-input"
            clearDataUI="automation-project-search-clear"
            ariaKeyShortcuts={visibleProjects().length > 0 ? "ArrowUp ArrowDown" : undefined}
            placeholder={t("automations.project_search")}
            onValueChange={(value) => {
              if (!busy()) setProjectSearch(value)
            }}
            readOnly={busy()}
            onKeyDown={(event) => {
              if (
                (event.key !== "ArrowDown" && event.key !== "ArrowUp") ||
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey
              ) {
                return
              }
              const options = projectListElement?.isConnected
                ? projectListElement.querySelectorAll<HTMLElement>('[role="option"]:not([aria-disabled="true"])')
                : undefined
              const target = event.key === "ArrowDown" ? options?.[0] : options?.[options.length - 1]
              if (!target) return
              event.preventDefault()
              target.focus()
            }}
          />
          {projectReadFeedback(true)}
          <Show when={projectRead().projects !== undefined}>
            <span class="automations-muted" role="status" aria-live="polite">
              {t("automations.project_results", {
                visible: visibleProjects().length.toLocaleString(localeTag()),
                total: projectChoices().length.toLocaleString(localeTag()),
                selected: selectedProjectTargets().length.toLocaleString(localeTag()),
              })}
            </span>
          </Show>
          <Show when={visibleProjects().length > 0} fallback={
            <Show when={projectRead().status === "ready"}>
              <span class="automations-muted">{t(projectChoices().length > 0 ? "automations.project_search_empty" : "automations.project_targets_empty")}</span>
            </Show>
          }>
          <ListboxRoot<AutomationProjectOption>
            ref={projectListElement}
            class="automation-project-target-list"
            density="rich"
            aria-label={t("automations.project_targets")}
            aria-disabled={busy() || undefined}
            options={visibleProjects()}
            optionValue={(option) => option.key}
            optionTextValue={projectChoiceLabel}
            value={visibleSelectedProjects()}
            selectionMode="multiple"
            selectionBehavior="toggle"
            onKeyDown={(event) => {
              if (event.defaultPrevented || !isPlainEscapeKey(event)) return
              const searchInput = refs.projectSearchInput
              if (!searchInput?.isConnected || searchInput.disabled || searchInput.readOnly) return
              event.preventDefault()
              event.stopPropagation()
              searchInput.focus()
            }}
            onChange={(keys) => {
              if (!busy()) applyProjectSelection(keys)
            }}
            renderItem={(node) => {
              const option = node.rawValue
              const hints = projectDirectoryHints(
                visibleProjects().map((item) => ({
                  directory: projectChoiceDirectory(item) ?? item.key,
                  name: projectChoiceLabel(item),
                })),
              )
              const optionDir = projectChoiceDirectory(option) ?? option.key
              const displayLabel = projectNameWithDirectoryHint(
                projectChoiceLabel(option),
                hints.get(optionDir),
              )
              return (
                <ListboxItem
                  item={node}
                  class="automation-project-target"
                  data-selected={String(selectedProjectKeys().has(option.key))}
                >
                  <span class="automation-project-target__selection" aria-hidden="true">
                    <Show when={selectedProjectKeys().has(option.key)}>
                      <Icon name="check" size="compact" />
                    </Show>
                  </span>
                  <span>
                    <strong>{displayLabel}</strong>
                    <Show when={projectChoiceDirectory(option)}>{(directory) => <small title={directory()}>{directory()}</small>}</Show>
                  </span>
                </ListboxItem>
              )
            }}
          />
          </Show>
        </div>
        <TextField.Root>
          <TextField.Label>{t("automations.execution")}</TextField.Label>
          <SelectControl
            options={executionOptions()}
            value={selectOption(executionOptions(), executionMode())}
            onChange={(option) => {
              if (!option || busy()) return
              edit.executionMode(option.value)
            }}
            optionValue="value"
            optionTextValue="label"
            disallowEmptySelection
            readOnly={busy()}
            ariaBusy={saving()}
            triggerDataUI="automation-execution"
            ariaLabel={t("automations.execution")}
            renderValue={(option) => <span>{option?.label}</span>}
            renderOptionLabel={(option) => option.label}
          />
        </TextField.Root>
      </Show>

      <TextField.Root>
        <TextField.Label>{t("automations.recurrence")}</TextField.Label>
        <SelectControl
          options={recurrenceOptions()}
          value={selectOption(recurrenceOptions(), preset())}
          onChange={(option) => {
            if (option && !busy()) selectRecurrencePreset(option.value)
          }}
          optionValue="value"
          optionTextValue="label"
          disallowEmptySelection
          readOnly={busy()}
          ariaBusy={saving()}
          triggerDataUI="automation-recurrence"
          ariaLabel={t("automations.recurrence")}
          renderValue={(option) => <span>{option?.label}</span>}
          renderOptionLabel={(option) => option.label}
        />
      </TextField.Root>

      <Show when={preset() !== "custom"}>
        <div class="automation-calendar-fields automation-field-wide">
          <ScheduledCalendarField
            kind="date"
            value={startDate()}
            timeZone={timeZone()}
            readOnly={busy()}
            ariaBusy={saving()}
            invalid={!startDateComplete()}
            errorMessage={t("automations.error.calendar_fields_required")}
            onChange={(next) => {
              if (!busy()) edit.startDate(next)
            }}
            onCompletenessChange={setStartDateComplete}
            registerValidation={(check) => { refs.isStartDateComplete = check }}
          />
          <Show when={preset() === "weekly"}>
            <TextField.Root>
              <TextField.Label>{t("automations.weekday")}</TextField.Label>
              <SelectControl
                options={(["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as AutomationWeekday[]).map(
                  (value) => ({ value, label: t(`automations.weekday.${value}`) }),
                )}
                value={{ value: weekday(), label: t(`automations.weekday.${weekday()}`) }}
                onChange={(option) => {
                  if (option && !busy()) {
                    edit.weekday(option.value)
                  }
                }}
                optionValue="value"
                optionTextValue="label"
                disallowEmptySelection
                readOnly={busy()}
                ariaBusy={saving()}
                ariaLabel={t("automations.weekday")}
                renderValue={(option) => option?.label}
                renderOptionLabel={(option) => option.label}
              />
            </TextField.Root>
          </Show>
          <ScheduledCalendarField
            kind="time"
            value={time()}
            timeZone={timeZone()}
            readOnly={busy()}
            ariaBusy={saving()}
            invalid={!timeComplete()}
            errorMessage={t("automations.error.calendar_fields_required")}
            onChange={(next) => {
              if (!busy()) edit.time(next)
            }}
            onCompletenessChange={setTimeComplete}
            registerValidation={(check) => { refs.isTimeComplete = check }}
          />
          <TextField.Root class={preset() === "weekly" ? undefined : "automation-field-wide"}>
            <TextField.Label>{t("automations.time_zone")}</TextField.Label>
            <ComboboxControl
              presentation="popup"
              options={timeZoneOptions()}
              value={selectedTimeZoneOption()}
              onChange={(option) => {
                if (!option || busy()) return
                edit.timeZone(option.value)
              }}
              open={!busy() && timeZoneOpen()}
              onOpenChange={(nextOpen) => {
                if (!busy()) setTimeZoneOpen(nextOpen)
                else setTimeZoneOpen(false)
              }}
              readOnly={busy()}
              ariaBusy={saving()}
              optionValue="value"
              optionTextValue="label"
              optionLabel="label"
              placeholder={t("automations.time_zone_help")}
              defaultFilter={matchesAutomationTimeZone}
              allowsEmptyCollection
              emptyContent={t("automations.time_zone_empty")}
              disallowEmptySelection
              closeOnSelection
              inputID="automation-time-zone"
              listboxID="automation-time-zone-options"
              inputDataUI="automation-time-zone"
              ariaLabel={t("automations.time_zone")}
              renderOptionLabel={(option) => option.label}
            />
            <TextField.Description>{t("automations.time_zone_help")}</TextField.Description>
          </TextField.Root>
        </div>
      </Show>

      <Show when={preset() === "custom"}>
        <TextField.Root as="label" class="automation-field-wide" invalid={advancedRuleInvalid()}>
          <TextField.Label>{t("automations.advanced_rule")}</TextField.Label>
          <AutoGrowTextarea
            class="automation-advanced-rule-input"
            rows={4}
            maxLines={8}
            spellcheck={false}
            autocomplete="off"
            autocapitalize="off"
            readOnly={busy()}
            aria-busy={saving() || undefined}
            value={advancedRule().text}
            data-ui="automation-advanced-rule"
            required
            placeholder={"DTSTART;TZID=Asia/Singapore:20260727T090000\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR"}
            onInput={(event) => {
              if (!busy()) {
                setTouchedAdvancedRule(true)
                edit.advancedRule({ text: event.currentTarget.value, authored: true })
              }
            }}
            onBlur={() => setTouchedAdvancedRule(true)}
            onKeyDown={handleMultilineSubmitKeyDown}
          />
          <TextField.Description>{t("automations.advanced_help")}</TextField.Description>
          <Show when={advancedRuleInvalid()}>
            <TextField.ErrorMessage role="alert" data-ui="automation-advanced-rule-error">
              {t("automations.validation.advanced_rule_required")}
            </TextField.ErrorMessage>
          </Show>
        </TextField.Root>
      </Show>

      <TextField.Root>
        <TextField.Label>{t("automations.model")}</TextField.Label>
        <ComboboxControl<AutomationModelOption>
          presentation="popup"
          options={modelOptions()}
          value={selectedModelOption()}
          onChange={(option) => {
            if (option && !busy()) selectModel(option)
          }}
          readOnly={busy()}
          ariaBusy={saving()}
          optionValue={(option) => `model:${option.value}`}
          optionTextValue={modelOptionLabel}
          optionLabel={modelOptionLabel}
          placeholder={t("model_selector.search_placeholder")}
          defaultFilter={(option, query) =>
            matchesSearchTerms(query, [
              modelOptionLabel(option),
              option.value,
              option.providerID,
              option.providerLabel,
              option.modelID,
              option.modelLabel,
            ])
          }
          allowsEmptyCollection
          disallowEmptySelection
          closeOnSelection
          emptyContent={t("model_selector.no_matches")}
          inputDataUI="automation-model"
          ariaLabel={t("automations.model")}
          renderOptionLabel={modelOptionLabel}
        />
        <TextField.Description>
          {selectedModelOption().retained
            ? t("automations.model_retained_help")
            : t(scope() === "global" ? "automations.model_global_help" : "automations.model_help")}
        </TextField.Description>
      </TextField.Root>
      <TextField.Root>
        <TextField.Label>{t("automations.reasoning")}</TextField.Label>
        <SelectControl
          options={reasoningOptions()}
          value={selectedReasoningOption()}
          onChange={(option) => {
            if (!busy()) edit.reasoningEffort(option?.value ?? "")
          }}
          optionValue={(option) => `reasoning:${option.value}`}
          optionTextValue="label"
          disallowEmptySelection
          disabled={selectedModelOption().defaultModel || reasoningOptions().length === 1}
          readOnly={busy()}
          ariaBusy={saving()}
          triggerDataUI="automation-reasoning"
          ariaLabel={t("automations.reasoning")}
          renderValue={(option) => <span>{option?.label}</span>}
          renderOptionLabel={(option) => option.label}
        />
        <TextField.Description>
          {reasoningEffort() && !selectedModelOption().variants.includes(reasoningEffort())
            ? t("automations.reasoning_retained_help")
            : selectedModelOption().retained
              ? t("automations.reasoning_catalog_help")
              : selectedModelOption().defaultModel
                ? t(
                    scope() === "global"
                      ? "automations.reasoning_global_default_help"
                      : "automations.reasoning_default_help",
                  )
                : selectedModelOption().variants.length === 0
                  ? t("automations.reasoning_unavailable")
                  : t("automations.reasoning_help")}
        </TextField.Description>
      </TextField.Root>

      <TextField.Root as="label" class="automation-field-wide" invalid={promptInvalid()}>
        <TextField.Label>{t("automations.prompt")}</TextField.Label>
        <AutoGrowTextarea
          rows={6}
          maxLines={12}
          readOnly={busy()}
          aria-busy={saving() || undefined}
          value={prompt()}
          data-ui="automation-prompt"
          required
          placeholder={t("automations.prompt_placeholder")}
          onInput={(event) => {
            if (!busy()) {
              setTouchedPrompt(true)
              edit.prompt(event.currentTarget.value)
            }
          }}
          onBlur={() => setTouchedPrompt(true)}
          onKeyDown={handleMultilineSubmitKeyDown}
        />
        <Show when={promptInvalid()}>
          <TextField.ErrorMessage role="alert" data-ui="automation-prompt-error">
            {t("automations.validation.prompt_required")}
          </TextField.ErrorMessage>
        </Show>
      </TextField.Root>
    </fieldset>
    </form>
  )
}

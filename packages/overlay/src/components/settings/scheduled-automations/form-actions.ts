import { batch } from "solid-js"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../../../services/api"
import { automationRecurrenceUpdate, buildAutomationRecurrence } from "../../../services/automation-recurrence"
import {
  AutomationWriteUnconfirmedError, automationDefinitionSubmission, type AutomationTarget,
} from "../../../services/automations"
import { resolveAutomationProjectTargets } from "../../../services/automation-project-targets"
import { showAppDialog } from "../../../services/app-dialog"
import { t } from "../../../utils/i18n"
import { randomUUID } from "../../../utils/random-id"
import { type AutomationMutationOwner, type AutomationSuggestion, automationFailure } from "./model"
import type { createAutomationReads } from "./reads"

export function createAutomationFormActions(
  reads: ReturnType<typeof createAutomationReads>,
  loadProjectChoices: (options: { afterSave: boolean; current: () => boolean }) => Promise<void>,
) {
  const {
    automations, selectedID, setSelectedID, loading, mutationOwner, setMutationOwner, activeSurface,
    busyAction, error, setError, editOwner, setEditOwner, editing, creating, setCreating, refs,
    calendarFieldsComplete, snapshot, resetForm, applySuggestion, fields, selected, rememberListFocus,
    focusAfterRender, showFormError, focusListReturn, showForm, editDirty, formDirty, sessionTargetID, load,
    invalidateListNavigation, loadRuns,
  } = reads

  function selectAutomation(id: string): void {
    if (loading() || busyAction()) return
    invalidateListNavigation()
    rememberListFocus()
    setSelectedID(id)
    setCreating(false)
    setEditOwner(null)
    setError(null)
    void loadRuns(id)
    focusAfterRender(() => {
      const back = refs.detailBackButton
      if (selectedID() !== id || showForm() || !back?.isConnected) return
      back.closest(".config-content")?.scrollTo({ top: 0 })
      return back
    })
  }

  function beginCreate(): void {
    if (loading() || busyAction()) return
    invalidateListNavigation()
    rememberListFocus("create")
    resetForm()
    setSelectedID("")
    setCreating(true)
    setEditOwner(null)
    focusAfterRender(() => refs.formNameInput)
  }

  function beginSuggestion(suggestion: AutomationSuggestion): void {
    if (loading() || busyAction()) return
    invalidateListNavigation()
    rememberListFocus()
    applySuggestion(suggestion)
    setSelectedID("")
    setCreating(true)
    setEditOwner(null)
    focusAfterRender(() => refs.formNameInput)
  }

  function returnToList(returnFocusID?: string): void {
    if (busyAction()) return
    invalidateListNavigation()
    setSelectedID("")
    setCreating(false)
    setEditOwner(null)
    setError(null)
    if (returnFocusID) {
      void load(undefined, { authority: captureApiAuthority(), returnFocusID })
      focusAfterRender(() => refs.listSearchInput)
    } else {
      void load(undefined, { background: true })
      focusListReturn()
    }
  }

  function beginEdit(): void {
    if (busyAction()) return
    const automation = selected()
    if (!automation) return
    invalidateListNavigation()
    const active = document.activeElement
    if (active instanceof HTMLElement) {
      reads.detailReturnFocusElement = active
      reads.detailReturnFocusAction = active.closest('[data-ui="automation-edit"]') ? "edit" : undefined
    } else {
      reads.detailReturnFocusAction = undefined
    }
    resetForm(automation)
    setEditOwner({ definition: automation })
    setCreating(false)
    focusAfterRender(() => refs.formNameInput)
  }

  function applyFormDismiss(destination: "cancel" | "list"): void {
    invalidateListNavigation()
    if (destination === "cancel" && editing() && selectedID()) {
      const returnAction = reads.detailReturnFocusAction
      reads.detailReturnFocusAction = undefined
      setEditOwner(null)
      setError(null)
      focusAfterRender(() =>
        reads.detailReturnFocusElement?.isConnected
          ? reads.detailReturnFocusElement
          : returnAction === "edit" && refs.detailEditButton?.isConnected
            ? refs.detailEditButton
            : refs.detailBackButton,
      )
      return
    }
    reads.detailReturnFocusAction = undefined
    returnToList()
  }

  function cancelForm(destination: "cancel" | "list" = "cancel"): void {
    if (busyAction() || reads.discardConfirmOpen) return
    if (!formDirty()) {
      applyFormDismiss(destination)
      return
    }
    const surface = activeSurface()
    if (!surface) return
    const { authority } = surface
    const edit = editOwner()
    const creatingAtPrompt = creating()
    const selectedAtPrompt = selectedID()
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const ownsForm = () =>
      !reads.disposed &&
      activeSurface() === surface &&
      isApiAuthorityCurrent(authority) &&
      !busyAction() &&
      editOwner() === edit &&
      creating() === creatingAtPrompt &&
      selectedID() === selectedAtPrompt
    reads.discardConfirmOpen = true
    void (async () => {
      let confirmed = false
      try {
        const decision = await showAppDialog({
          title: t("mission_board.unsaved.title"),
          message: t("mission_board.unsaved.message"),
          kind: "warning",
          cancel: true,
          cancelLabel: t("mission_board.unsaved.keep"),
          okLabel: t("mission_board.unsaved.discard"),
          okTone: "danger",
          openingGuard: ownsForm,
          returnFocusTarget: () => (!confirmed && trigger?.isConnected ? trigger : null),
        })
        confirmed = decision.confirmed && ownsForm()
      } finally {
        reads.discardConfirmOpen = false
      }
      if (confirmed && ownsForm()) applyFormDismiss(destination)
    })()
  }

  async function submitForm(event: SubmitEvent): Promise<void> {
    event.preventDefault()
    if (busyAction()) return
    setError(null)
    const edit = editOwner()
    const current = edit?.definition
    const creatingAtSubmit = creating()
    const form = snapshot(sessionTargetID())
    const draft = JSON.stringify([current?.id, current?.revisionId, form])
    const pending = automationDefinitionSubmission.pending()
    const replay = pending?.draft === draft ? pending.write : undefined
    if (!replay && current && !automations().some((item) => item.id === current.id)) {
      showFormError({ messageKey: "automations.error.edit_target_missing" })
      return
    }
    if (current && !editDirty()) return
    if (!current && !creatingAtSubmit) {
      showFormError({ messageKey: "automations.error.edit_target_missing" })
      return
    }
    if (fields.preset() !== "custom" && !calendarFieldsComplete()) {
      showFormError({ messageKey: "automations.error.calendar_fields_required" })
      return
    }
    if (form.scope === "session" && !form.sessionID) {
      showFormError({ messageKey: "automations.error.session_required" })
      return
    }
    if (form.scope === "project" && form.projectTargets.length === 0) {
      showFormError({ messageKey: "automations.error.project_required" })
      return
    }

    let recurrence: string | undefined
    try {
      recurrence = current
        ? automationRecurrenceUpdate(current.recurrence, form.recurrence)
        : buildAutomationRecurrence(form.recurrence)
    } catch (cause) {
      showFormError(automationFailure(cause, "automations.error.recurrence_invalid"))
      return
    }

    const owner: AutomationMutationOwner = { kind: "save", id: current?.id ?? "new" }
    const surface = activeSurface()
    if (!surface) return
    const { authority } = surface
    const selectedBeforeSave = selectedID()
    const ownsSubmission = () => !reads.disposed && isApiAuthorityCurrent(authority) && mutationOwner() === owner &&
      selectedID() === selectedBeforeSave && editOwner() === edit && creating() === creatingAtSubmit &&
      JSON.stringify([current?.id, current?.revisionId, snapshot(sessionTargetID())]) === draft
    const currentSurface = () => !reads.disposed && activeSurface() === surface && isApiAuthorityCurrent(authority)
    const owns = () => currentSurface() && mutationOwner() === owner
    const ownsForm = () => currentSurface() && ownsSubmission()
    setMutationOwner(owner)
    try {
      let write = replay
      if (!write) {
        if (pending) {
          const result = await showAppDialog({
            title: t("automations.replace_title"), message: t("automations.replace_detail"),
            kind: "warning", cancel: true, okLabel: t("automations.replace_action"), openingGuard: ownsForm,
          })
          if (!result.confirmed || !ownsForm()) return
        }
        const projectIds =
          form.scope === "project" ? await resolveAutomationProjectTargets(form.projectTargets) : null
        if (!ownsSubmission()) return
        const requestID = randomUUID()
        if (edit) {
          const target: AutomationTarget =
            form.scope === "session"
              ? { scope: "session", sessionId: form.sessionID! }
              : projectIds !== null
                ? { scope: "project", projectIds }
                : { scope: "global" }
          write = {
            kind: "edit",
            id: edit.definition.id,
            input: {
              name: form.name,
              target,
              ...(recurrence !== undefined ? { recurrence } : {}),
              executionMode: form.scope === "project" ? form.executionMode : "local",
              prompt: form.prompt,
              expectedRevisionId: edit.definition.revisionId,
              requestID,
              model: form.model ?? null,
              reasoningEffort: form.reasoningEffort || null,
            },
          }
        } else {
          const shared = { name: form.name, prompt: form.prompt, recurrence: recurrence!, requestID }
          const scopedTarget =
            projectIds !== null
              ? { target: { scope: "project" as const, projectIds }, executionMode: form.executionMode }
              : {
                  target:
                    form.scope === "session"
                      ? { scope: "session" as const, sessionId: form.sessionID! }
                      : { scope: "global" as const },
                  executionMode: "local" as const,
                }
          write = {
            kind: "create",
            input: form.model
              ? {
                  ...shared,
                  ...scopedTarget,
                  model: form.model,
                  ...(form.reasoningEffort ? { reasoningEffort: form.reasoningEffort } : {}),
                }
              : { ...shared, ...scopedTarget },
          }
        }
      }
      const preferredID = await automationDefinitionSubmission.submit({ authority, draft, write }, pending)
      if (!ownsSubmission()) return
      // A hidden author can settle its own receipt, but cannot navigate a later surface.
      batch(() => {
        setCreating(false)
        setEditOwner(null)
      })
      if (!owns()) return
      const loaded = await load(preferredID, {
        authority,
        current: () => owns() && selectedID() === selectedBeforeSave,
      })
      if (!loaded || !owns() || selected()?.id !== preferredID) return
      const saved = selected()
      const selectedSave = () => currentSurface() && selected() === saved && selectedID() === preferredID && !showForm()
      const stillSaving = () => owns() && selectedSave()
      await loadRuns(preferredID, { current: stillSaving })
      if (!stillSaving()) return
      if (form.scope === "project") {
        await loadProjectChoices({ afterSave: true, current: stillSaving })
        if (!stillSaving()) return
      }
      focusAfterRender(() => selectedSave() && !mutationOwner() ? refs.detailBackButton : undefined)
    } catch (cause) {
      if (!ownsForm()) return
      const missingEditTarget = current && cause instanceof ApiError && cause.status === 404 &&
        cause.path === `/global/automations/${encodeURIComponent(current.id)}`
      const messageKey = cause instanceof AutomationWriteUnconfirmedError
        ? current ? "automations.error.edit_unconfirmed" : "automations.error.creation_unconfirmed"
        : missingEditTarget ? "automations.error.edit_target_missing" : "automations.error.save_failed"
      const failure = automationFailure(cause, messageKey)
      setError(failure)
      focusAfterRender(() => currentSurface() && error() === failure && selectedID() === selectedBeforeSave &&
        !mutationOwner() ? refs.errorFeedbackElement : undefined)
    } finally {
      if (mutationOwner() === owner) setMutationOwner(null)
    }
  }

  return { selectAutomation, beginCreate, beginSuggestion, returnToList, beginEdit, cancelForm, submitForm }
}

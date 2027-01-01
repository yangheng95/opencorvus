import { createSignal, createUniqueId } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import type { LocalEnvironmentConfig } from "@opencorvus-ai/sdk"
import { boardStore } from "../../store/board"
import { captureApiAuthority, type ApiAuthority } from "../../services/api"
import { appStore } from "../../store/app"
import { t } from "../../utils/i18n"
import {
  compareConfigMergePatch,
  configDraftMergePatch,
  currentProjectConfigRequestOptions,
  mergeLocalEnvironmentDraft,
  patchConfig,
  projectConfigWriteEvidence,
} from "../../services/config"
import { loadConfigInfo } from "../../services/config-load"
import {
  errorMessage,
  type LocalEnvironmentVariableDraft,
  type LocalEnvironmentFeedback,
} from "./model"

export type LocalEnvironmentVariableFocusTarget =
  | { kind: "row"; id: number }
  | { kind: "add" }

export function selectNextLocalEnvironmentVariableFocus(
  items: readonly Pick<LocalEnvironmentVariableDraft, "id">[],
  removedID: number,
): LocalEnvironmentVariableFocusTarget {
  const index = items.findIndex((item) => item.id === removedID)
  if (index < 0) return { kind: "add" }
  const next = items[index + 1]
  if (next) return { kind: "row", id: next.id }
  const previous = items[index - 1]
  if (previous) return { kind: "row", id: previous.id }
  return { kind: "add" }
}

export function createLocalEnvironment(options: {
  dir: () => string
  ownsProject: (authority: ApiAuthority, directory: string, selectionEpoch: number) => boolean
  closeRuntimePanel: () => void
  checkControl: () => HTMLButtonElement | undefined
  primaryControl: () => HTMLButtonElement | undefined
}) {
  const { dir, ownsProject, closeRuntimePanel } = options
  const [localEnvironmentOpen, setLocalEnvironmentOpen] = createSignal(false)
  const localEnvironmentFormID = `project-runtime-local-environment-${createUniqueId()}`
  const [localEnvironmentName, setLocalEnvironmentName] = createSignal("")
  const [localEnvironmentVariables, setLocalEnvironmentVariables] = createStore<LocalEnvironmentVariableDraft[]>([])
  const [localEnvironmentSetupScript, setLocalEnvironmentSetupScript] = createSignal("")
  const [localEnvironmentPending, setLocalEnvironmentPending] = createSignal<"saving" | "checking">()
  const localEnvironmentBusy = () => localEnvironmentPending() !== undefined
  const [localEnvironmentFeedback, setLocalEnvironmentFeedback] = createSignal<LocalEnvironmentFeedback>()
  const localEnvironmentFinished = () => {
    const kind = localEnvironmentFeedback()?.kind
    return kind === "verified" || kind === "committed"
  }
  let localEnvironmentBaseline: LocalEnvironmentConfig | undefined
  let localEnvironmentVariableID = 0

  function configuredLocalEnvironment(config = appStore.config): LocalEnvironmentConfig | undefined {
    const value = config?.local_environment
    return value && typeof value === "object" && !Array.isArray(value) ? (value as LocalEnvironmentConfig) : undefined
  }

  const editingLocalEnvironment = () =>
    Boolean(localEnvironmentOpen() ? localEnvironmentBaseline : configuredLocalEnvironment())
  const localEnvironmentActionLabel = () =>
    t(editingLocalEnvironment() ? "project_runtime.local_environment_edit" : "project_runtime.local_environment_create")

  function setLocalEnvironmentDraft(environment: LocalEnvironmentConfig | undefined, baseline = environment): void {
    localEnvironmentBaseline = baseline && {
      ...baseline,
      ...(baseline.variables ? { variables: { ...baseline.variables } } : {}),
    }
    setLocalEnvironmentName(environment?.name?.trim() || t("project_runtime.local_environment_default_name"))
    setLocalEnvironmentSetupScript(environment?.setup_script ?? "")
    setLocalEnvironmentVariables(
      reconcile(
        Object.entries(environment?.variables ?? {}).map(([key, value]) => ({
          id: ++localEnvironmentVariableID,
          key,
          value,
        })),
      ),
    )
  }

  function openLocalEnvironmentEditor(): void {
    setLocalEnvironmentDraft(configuredLocalEnvironment())
    setLocalEnvironmentFeedback(undefined)
    closeRuntimePanel()
    setLocalEnvironmentOpen(true)
  }

  function closeLocalEnvironmentEditor(): void {
    if (localEnvironmentBusy()) return
    localEnvironmentBaseline = undefined
    setLocalEnvironmentOpen(false)
    setLocalEnvironmentFeedback(undefined)
    closeRuntimePanel()
  }

  function addLocalEnvironmentVariable(): void {
    if (localEnvironmentBusy()) return
    setLocalEnvironmentVariables(localEnvironmentVariables.length, {
      id: ++localEnvironmentVariableID,
      key: "",
      value: "",
    })
    setLocalEnvironmentFeedback(undefined)
  }

  function updateLocalEnvironmentVariable(id: number, field: "key" | "value", value: string): void {
    if (localEnvironmentBusy()) return
    setLocalEnvironmentVariables((item) => item.id === id, field, value)
    setLocalEnvironmentFeedback(undefined)
  }

  function removeLocalEnvironmentVariable(id: number): void {
    if (localEnvironmentBusy()) return
    const form = document.getElementById(localEnvironmentFormID)
    const active = document.activeElement
    const removedButton = form?.querySelector<HTMLButtonElement>(
      `[data-ui="project-runtime-local-environment-remove-variable"][data-variable-id="${id}"]`,
    )
    const removedRow = removedButton?.closest(".project-runtime-local-environment-variable-row")
    const focusWasInRemovedRow = Boolean(
      active instanceof HTMLElement &&
        ((removedButton && (active === removedButton || removedButton.contains(active))) ||
          (removedRow && removedRow.contains(active))),
    )
    const focusTarget = focusWasInRemovedRow
      ? selectNextLocalEnvironmentVariableFocus(localEnvironmentVariables, id)
      : undefined
    setLocalEnvironmentVariables(reconcile(localEnvironmentVariables.filter((item) => item.id !== id)))
    setLocalEnvironmentFeedback(undefined)
    if (!focusTarget) return
    queueMicrotask(() => {
      if (!localEnvironmentOpen() || localEnvironmentBusy()) return
      const currentActive = document.activeElement
      if (
        currentActive &&
        currentActive !== document.body &&
        currentActive !== document.documentElement &&
        currentActive.isConnected
      ) {
        return
      }
      const currentForm = document.getElementById(localEnvironmentFormID)
      if (!currentForm) return
      const nextControl =
        focusTarget.kind === "row"
          ? currentForm.querySelector<HTMLButtonElement>(
              `[data-ui="project-runtime-local-environment-remove-variable"][data-variable-id="${focusTarget.id}"]`,
            )
          : currentForm.querySelector<HTMLButtonElement>('[data-ui="project-runtime-local-environment-add-variable"]')
      const fallbackAdd = currentForm.querySelector<HTMLButtonElement>(
        '[data-ui="project-runtime-local-environment-add-variable"]',
      )
      const resolved = nextControl?.isConnected ? nextControl : fallbackAdd
      if (resolved?.isConnected) {
        resolved.scrollIntoView({ block: "nearest", behavior: "auto" })
        resolved.focus({ preventScroll: true })
      }
    })
  }

  function restoreLocalEnvironmentActionFocus(owns: () => boolean): void {
    queueMicrotask(() => {
      if (!localEnvironmentOpen() || !owns() || localEnvironmentBusy()) return
      const active = document.activeElement
      if (active !== document.body && active !== document.documentElement) return
      const feedback = localEnvironmentFeedback()
      const target = feedback && ("patch" in feedback || feedback.kind === "conflict")
        ? options.checkControl()
        : options.primaryControl()
      if (target?.isConnected) target.focus({ preventScroll: true })
    })
  }

  async function saveLocalEnvironment(): Promise<void> {
    if (!localEnvironmentOpen() || localEnvironmentBusy()) return
    const name = localEnvironmentName().trim()
    if (!name) {
      setLocalEnvironmentFeedback({ kind: "nameRequired" })
      return
    }
    const variables: Record<string, string> = {}
    for (const item of localEnvironmentVariables) {
      const key = item.key.trim()
      if (!key) {
        setLocalEnvironmentFeedback({ kind: "keyRequired" })
        return
      }
      if (Object.hasOwn(variables, key)) {
        setLocalEnvironmentFeedback({ kind: "duplicate", key })
        return
      }
      variables[key] = item.value
    }

    const baseline = localEnvironmentBaseline
    const setupScript = localEnvironmentSetupScript().trim()
    const draft = {
      name,
      ...(Object.keys(variables).length || baseline?.variables ? { variables } : {}),
      ...(setupScript ? { setup_script: setupScript } : {}),
    }
    const diff = configDraftMergePatch(baseline ? { local_environment: baseline } : {}, { local_environment: draft })
    if (!diff) {
      closeLocalEnvironmentEditor()
      return
    }

    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const directory = dir().trim()
    const ownsSave = () => ownsProject(authority, directory, selectionEpoch)
    setLocalEnvironmentPending("saving")
    setLocalEnvironmentFeedback(undefined)
    try {
      await patchConfig({ ...diff, expectedLocalEnvironment: baseline ?? null }, { ...currentProjectConfigRequestOptions(), authority })
      if (ownsSave()) {
        localEnvironmentBaseline = undefined
        setLocalEnvironmentOpen(false)
      }
    } catch (error) {
      if (!ownsSave()) return
      const result = projectConfigWriteEvidence(error)
      const diagnostic = errorMessage(error)
      if (result.kind === "committed") {
        setLocalEnvironmentDraft(configuredLocalEnvironment(result.config))
        setLocalEnvironmentFeedback({ kind: "committed", diagnostic })
      } else if (result.kind === "conflict") {
        setLocalEnvironmentFeedback({ kind: "conflict", fields: result.fields, draft })
      } else if (result.kind === "rejected") {
        setLocalEnvironmentFeedback({ kind: "rejected", diagnostic })
      } else {
        setLocalEnvironmentFeedback({ kind: "unconfirmed", patch: diff, diagnostic })
      }
    } finally {
      if (ownsSave()) {
        setLocalEnvironmentPending(undefined)
        restoreLocalEnvironmentActionFocus(ownsSave)
      }
    }
  }

  async function checkSavedLocalEnvironment(): Promise<void> {
    const feedback = localEnvironmentFeedback()
    if (!feedback || !("patch" in feedback || feedback.kind === "conflict") || localEnvironmentBusy()) return
    const failed = (diagnostic?: string) => {
      setLocalEnvironmentFeedback(feedback.kind === "conflict"
        ? { ...feedback, diagnostic: diagnostic || t("project_runtime.local_environment_saved_values_check_failed") }
        : { kind: "checkFailed", patch: feedback.patch, diagnostic })
    }
    const authority = captureApiAuthority()
    const selectionEpoch = boardStore.selectEpoch
    const directory = dir().trim()
    const ownsCheck = () => localEnvironmentOpen() && ownsProject(authority, directory, selectionEpoch)
    setLocalEnvironmentPending("checking")
    try {
      let saved: Record<string, unknown> | undefined
      const issues = await loadConfigInfo(undefined, {
        ...currentProjectConfigRequestOptions(),
        authority,
        onAcceptedConfig: (config) => {
          saved = config
        },
      })
      if (!ownsCheck()) return
      if (!saved) {
        failed(issues.find((issue) => issue.resource === "config")?.message)
      } else if (feedback.kind === "conflict") {
        const latest = configuredLocalEnvironment(saved)
        const merged = mergeLocalEnvironmentDraft(localEnvironmentBaseline, feedback.draft, latest, feedback.fields)
        setLocalEnvironmentDraft(merged, latest)
        setLocalEnvironmentFeedback({ kind: "merged" })
      } else if (compareConfigMergePatch(saved, feedback.patch) === "matches") {
        setLocalEnvironmentDraft(configuredLocalEnvironment(saved))
        setLocalEnvironmentFeedback({ kind: "verified" })
      } else {
        setLocalEnvironmentFeedback({ kind: "different", patch: feedback.patch })
      }
    } catch (error) {
      if (ownsCheck()) failed(errorMessage(error))
    } finally {
      if (ownsCheck()) {
        setLocalEnvironmentPending(undefined)
        restoreLocalEnvironmentActionFocus(ownsCheck)
      }
    }
  }

  function resetLocalEnvironment() {
    localEnvironmentBaseline = undefined
    setLocalEnvironmentOpen(false)
    setLocalEnvironmentPending(undefined)
    setLocalEnvironmentFeedback(undefined)
  }

  return {
    resetLocalEnvironment,
    localEnvironmentOpen,
    localEnvironmentFormID,
    localEnvironmentName,
    setLocalEnvironmentName,
    localEnvironmentVariables,
    localEnvironmentSetupScript,
    setLocalEnvironmentSetupScript,
    localEnvironmentPending,
    localEnvironmentBusy,
    localEnvironmentFeedback,
    setLocalEnvironmentFeedback,
    localEnvironmentFinished,
    editingLocalEnvironment,
    localEnvironmentActionLabel,
    openLocalEnvironmentEditor,
    closeLocalEnvironmentEditor,
    addLocalEnvironmentVariable,
    updateLocalEnvironmentVariable,
    removeLocalEnvironmentVariable,
    saveLocalEnvironment,
    checkSavedLocalEnvironment,
  }
}

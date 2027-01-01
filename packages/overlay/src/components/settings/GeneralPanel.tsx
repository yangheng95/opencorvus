import { Feedback } from "../ui/Feedback"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import { t } from "../../utils/i18n"
import { settingsStore, setSettingsStore, saveSettings } from "../../store/settings"
import {
  ensureDesktopNotificationPermission,
  readDesktopNotificationPermission,
  type DesktopNotificationIssue,
} from "../../services/desktop-notifications"
import { logExportOutcome, startLogSupportBundleExport } from "../../services/log-export"
import { appStore } from "../../store/app"
import { currentProjectConfigRequestOptions, patchConfig, patchGlobalConfig } from "../../services/config"
import { activeProjectDirectory } from "../../services/project-directory"
import { captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { Button } from "../ui/Button"
import { SegmentedControl } from "../ui/SegmentedControl"
import { Switch } from "../ui/Switch"
import { SelectControl } from "../ui/SelectControl"
import { resolveProjectModel } from "../../services/composer-model"
import { reasoningEffortLabel } from "../../services/reasoning-effort"
import { busyEnterBehavior, setBusyEnterBehavior, type BusyEnterBehavior } from "../../store/session-inbox"
import { openConfigDialog } from "../../services/config-dialog-control"
import { PermissionsSettingsGroup } from "./PermissionsPanel"
import { SettingsGroup, SettingsPanel, SettingsRow } from "./layout"
import { inSecureContext } from "../../utils/secure-context"
import { formatErrorDetails, formatErrorSummary } from "../../utils/error-details"

const projectReadSummaries = [
  { resource: "tasks", message: () => t("settings.project_read_issue.tasks") },
  { resource: "meta", message: () => t("settings.project_read_issue.meta") },
  { resource: "extensions", message: () => t("settings.project_read_issue.extensions") },
] as const

let desktopNotificationAction = 0
let gitInitAction = 0
const [desktopNotificationIssue, setDesktopNotificationIssue] = createSignal<DesktopNotificationIssue>()

function notificationMessage(issue: DesktopNotificationIssue) {
  if (issue.kind === "save") return t("settings.save_failed", { error: formatErrorSummary(issue.error) })
  if (issue.kind === "permission-error") {
    return t("settings.notification_permission_failed", { error: formatErrorSummary(issue.error) })
  }
  return t("settings.desktop_notifications_permission_unavailable", {
    permission: t(`settings.notification_permission.${issue.permission}`),
  })
}

export default function GeneralPanel() {
  const [gitPreferenceError, setGitPreferenceError] = createSignal("")
  const [savingReasoning, setSavingReasoning] = createSignal(false)
  const [reasoningError, setReasoningError] = createSignal("")
  const configuredVariant = () => appStore.config?.variant ?? ""
  const variants = createMemo(() => resolveProjectModel({ directory: activeProjectDirectory() }).availableVariants)
  const retainedVariant = () => !!configuredVariant() && !variants().includes(configuredVariant())
  const levels = createMemo(() => [
    "", ...variants(), ...(retainedVariant() ? [configuredVariant()] : []),
  ].map(value => ({ value, label: reasoningEffortLabel(value, { defaultLabel: t("automations.reasoning_default") }) })))
  const reasoningHelp = () => {
    if (retainedVariant()) return t("settings.default_reasoning_retained_help")
    if (!appStore.config?.model) return t("settings.default_reasoning_no_model")
    if (!variants().length) return t("settings.default_reasoning_unavailable")
    return activeProjectDirectory() ? t("settings.default_reasoning_project_hint") : t("settings.default_reasoning_global_hint")
  }
  const [savingPrediction, setSavingPrediction] = createSignal(false)
  const [predictionError, setPredictionError] = createSignal("")
  let panelMounted = true
  let predictionGeneration = 0
  let reasoningGeneration = 0
  let localGitInitGeneration = 0

  createEffect(
    on(
      () => [activeProjectDirectory(), captureApiAuthority().revision] as const,
      () => {
        reasoningGeneration += 1
        setSavingReasoning(false)
        setReasoningError("")
        predictionGeneration += 1
        setSavingPrediction(false)
        setPredictionError("")
      },
      { defer: true },
    ),
  )

  onCleanup(() => {
    panelMounted = false
    predictionGeneration += 1
    localGitInitGeneration += 1
  })

  createEffect(() => {
    if (!settingsStore.desktopNotifications) {
      if (desktopNotificationIssue()?.kind === "permission") setDesktopNotificationIssue(undefined)
      return
    }
    let active = true
    let permissionStatus: PermissionStatus | undefined
    const syncPermission = async () => {
      try {
        const permission = await readDesktopNotificationPermission()
        if (!active || !panelMounted || !settingsStore.desktopNotifications) return
        if (permission === "denied" || permission === "unsupported") {
          setDesktopNotificationIssue({ kind: "permission", permission })
        } else if (permission === "granted" && desktopNotificationIssue()?.kind === "permission") {
          setDesktopNotificationIssue(undefined)
        }
      } catch {
        // Non-fatal read failure; toggling re-checks and surfaces explicit errors.
      }
    }
    void syncPermission()
    const handlePermissionChange = () => {
      void syncPermission()
    }
    if (typeof navigator !== "undefined" && navigator.permissions?.query) {
      void navigator.permissions
        .query({ name: "notifications" })
        .then((status) => {
          if (!active) return
          permissionStatus = status
          status.addEventListener("change", handlePermissionChange)
        })
        .catch(() => undefined)
    }
    onCleanup(() => {
      active = false
      permissionStatus?.removeEventListener("change", handlePermissionChange)
    })
  })

  async function changeReasoning(next: string) {
    if (savingReasoning() || next === configuredVariant() || (next && !variants().includes(next))) return
    const directory = activeProjectDirectory()
    const authority = captureApiAuthority()
    const generation = ++reasoningGeneration
    const owns = () => panelMounted && generation === reasoningGeneration &&
      directory === activeProjectDirectory() && isApiAuthorityCurrent(authority)
    const patch = { variant: next || null }
    setSavingReasoning(true)
    setReasoningError("")
    try {
      if (directory) await patchConfig(patch, { ...currentProjectConfigRequestOptions(), authority })
      else await patchGlobalConfig(patch, { authority })
    } catch (error) {
      if (owns()) setReasoningError(formatErrorSummary(error))
    } finally {
      if (owns()) setSavingReasoning(false)
    }
  }

  async function changePredictions(enabled: boolean) {
    if (savingPrediction()) return
    const directory = activeProjectDirectory()
    const authority = captureApiAuthority()
    const generation = ++predictionGeneration
    const ownsPrediction = () =>
      panelMounted &&
      predictionGeneration === generation &&
      directory === activeProjectDirectory() &&
      isApiAuthorityCurrent(authority)
    const patch = { composer_predictions: { enabled } }
    setPredictionError("")
    setSavingPrediction(true)
    try {
      if (directory) await patchConfig(patch, { ...currentProjectConfigRequestOptions(), authority })
      else await patchGlobalConfig(patch, { authority })
    } catch (error) {
      if (ownsPrediction()) setPredictionError(formatErrorSummary(error))
    } finally {
      if (ownsPrediction()) setSavingPrediction(false)
    }
  }
  const logExporting = () => logExportOutcome()?.status === "pending"
  const logExportFeedback = createMemo(() => {
    const notice = logExportOutcome()
    if (!notice || notice.status === "pending") return undefined
    if (notice.status === "failed") {
      return {
        tone: "error" as const,
        message: t("settings.log_export_failed", { error: formatErrorSummary(notice.error) }),
        details: formatErrorDetails(notice.error),
      }
    }
    return {
      tone: notice.status === "cancelled" ? "neutral" as const : "success" as const,
      message: t(`settings.log_export_${notice.status}`),
      details: undefined,
    }
  })
  async function handleDesktopNotificationsChange(enabled: boolean) {
    const action = ++desktopNotificationAction
    const ownsAction = () => desktopNotificationAction === action && settingsStore.desktopNotifications === enabled
    setSettingsStore("desktopNotifications", enabled)
    try {
      await saveSettings({
        overrides: { desktopNotifications: enabled },
        onFailure({ error, confirmed }) {
          if (!ownsAction()) return
          setSettingsStore("desktopNotifications", confirmed.desktopNotifications)
          setDesktopNotificationIssue({ kind: "save", error })
        },
      })
    } catch {
      return
    }
    if (!ownsAction()) return
    setDesktopNotificationIssue(undefined)
    if (!enabled) return
    try {
      const permission = await ensureDesktopNotificationPermission()
      if (!ownsAction() || permission === "granted") return
      setDesktopNotificationIssue({ kind: "permission", permission })
    } catch (permissionError) {
      if (!ownsAction()) return
      setDesktopNotificationIssue({ kind: "permission-error", error: permissionError })
    }
  }

  function handleLogExport() {
    if (appStore.connected && !logExporting()) void startLogSupportBundleExport()
  }

  return (
    <SettingsPanel class="general-panel">
      <For each={projectReadSummaries}>
        {({ resource, message }) => {
          const issues = createMemo(() => appStore.projectLoadIssues.filter((issue) => issue.resource === resource))
          return (
            <Show when={issues().length}>
              <Feedback tone="error" details={issues().map((issue) => issue.message).join("\n\n")}>
                {message()}
              </Feedback>
            </Show>
          )
        }}
      </For>
      <Show when={!inSecureContext()}>
        <Feedback>{t("settings.insecure_context")}</Feedback>
      </Show>
      <PermissionsSettingsGroup />

      <SettingsGroup title={t("settings.section.preferences_diagnostics")}>
        <SettingsRow
          title={<label for="settings-desktop-notifications">{t("settings.desktop_notifications_label")}</label>}
          desc={t("settings.desktop_notifications_hint")}
          align="center"
          interactive
          actions={
            <Switch
              inputID="settings-desktop-notifications"
              data-ui="settings-desktop-notifications"
              checked={settingsStore.desktopNotifications}
              onChange={handleDesktopNotificationsChange}
            />
          }
        />
        <Show when={desktopNotificationIssue()}>
          {(issue) => (
            <Feedback tone={issue().kind === "permission" ? "warning" : "error"} data-ui="settings-desktop-notification-status">
              {notificationMessage(issue())}
            </Feedback>
          )}
        </Show>
        <SettingsRow
          title={<label for="settings-offer-git-init">{t("settings.offer_git_init")}</label>}
          desc={t("settings.offer_git_init_hint")}
          align="center"
          interactive
          actions={
            <Switch
              inputID="settings-offer-git-init"
              checked={settingsStore.initGit}
              onChange={async (enabled) => {
                const action = ++gitInitAction
                const localGeneration = ++localGitInitGeneration
                const ownsAction = () => gitInitAction === action && settingsStore.initGit === enabled
                setSettingsStore("initGit", enabled)
                setGitPreferenceError("")
                try {
                  await saveSettings({
                    overrides: { initGit: enabled },
                    onFailure({ error, confirmed }) {
                      if (!ownsAction()) return
                      setSettingsStore("initGit", confirmed.initGit)
                      if (panelMounted && localGitInitGeneration === localGeneration) {
                        setGitPreferenceError(formatErrorSummary(error))
                      }
                    },
                  })
                } catch {
                  /* The settings owner has reported the exact failure. */
                }
              }}
            />
          }
        />
        <Show when={gitPreferenceError()}>
          {(error) => <Feedback tone="error">{t("settings.save_failed", { error: error() })}</Feedback>}
        </Show>
        <SettingsRow
          data-ui="settings-default-reasoning"
          title={<label for="settings-default-reasoning">{t("settings.default_reasoning_label")}</label>}
          desc={reasoningHelp()}
          align="center"
          interactive
          actions={
            <>
              <Show when={!appStore.config?.model}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  data-ui="settings-default-reasoning-open-providers"
                  onClick={() => void openConfigDialog("providers")}
                >
                  {t("settings.default_reasoning_open_providers")}
                </Button>
              </Show>
              <SelectControl
                triggerID="settings-default-reasoning"
                ariaLabel={t("settings.default_reasoning_label")}
                options={levels()}
                value={levels().find(level => level.value === configuredVariant()) ?? null}
                optionValue={level => `reasoning:${level.value}`}
                optionTextValue="label"
                renderValue={level => level?.label}
                renderOptionLabel={level => level.label}
                disabled={!appStore.connected || !appStore.config || savingReasoning() || levels().length === 1}
                onChange={level => { if (level) void changeReasoning(level.value) }}
              />
            </>
          }
        />
        <Show when={reasoningError()}>
          {error => <Feedback tone="error">{t("settings.save_failed", { error: error() })}</Feedback>}
        </Show>
        <SettingsRow
          title={<label for="settings-predictions">{t("settings.predictions")}</label>}
          desc={activeProjectDirectory() ? t("settings.predictions_project") : t("settings.predictions_global")}
          align="center"
          interactive
          actions={
            <Switch
              inputID="settings-predictions"
              disabled={!appStore.connected || !appStore.config}
              readOnly={savingPrediction()}
              aria-busy={savingPrediction() || undefined}
              checked={appStore.config?.composer_predictions?.enabled === true}
              onChange={changePredictions}
            />
          }
        />
        <Show when={predictionError()}>
          {(error) => <Feedback tone="error">{t("settings.save_failed", { error: error() })}</Feedback>}
        </Show>
        <SettingsRow
          title={t("settings.busy_enter_behavior")}
          desc={t("settings.busy_enter_behavior_hint")}
          align="center"
          actions={
            <SegmentedControl<BusyEnterBehavior>
              size="sm"
              options={[
                { value: "queue", label: t("settings.busy_enter_queue") },
                { value: "steer", label: t("settings.busy_enter_steer") },
              ]}
              value={busyEnterBehavior()}
              ariaLabel={t("settings.busy_enter_behavior")}
              onChange={(value) => setBusyEnterBehavior(value)}
            />
          }
        />
        <SettingsRow
          title={t("settings.log_export_label")}
          desc={t("settings.log_export_hint")}
          align="center"
          interactive
          actions={
            <Button
              type="button"
              variant="outline"
              size="md"
              tone="neutral"
              data-ui="settings-log-export"
              disabled={!appStore.connected}
              aria-disabled={logExporting() || undefined}
              aria-busy={logExporting() || undefined}
              onClick={handleLogExport}
            >
              {logExporting() ? t("settings.log_export_running") : t("settings.log_export_button")}
            </Button>
          }
        />
        <Show when={logExportFeedback()}>{(feedback) => (
          <Feedback
            tone={feedback().tone}
            details={feedback().details}
            data-ui="settings-log-export-status"
          >
            {feedback().message}
          </Feedback>
        )}</Show>
      </SettingsGroup>
    </SettingsPanel>
  )
}

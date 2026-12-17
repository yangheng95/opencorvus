import { Feedback } from "../ui/Feedback"
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { t } from "../../utils/i18n"
import { settingsStore, setSettingsStore, saveSettings } from "../../store/settings"
import { ensureDesktopNotificationPermission } from "../../services/desktop-notifications"
import { logExportOutcome, startLogSupportBundleExport } from "../../services/log-export"
import { appStore } from "../../store/app"
import { currentProjectConfigRequestOptions, patchConfig, patchGlobalConfig } from "../../services/config"
import { activeProjectDirectory } from "../../services/project-directory"
import { captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { Button } from "../ui/Button"
import { SegmentedControl } from "../ui/SegmentedControl"
import { Switch } from "../ui/Switch"
import { busyEnterBehavior, setBusyEnterBehavior, type BusyEnterBehavior } from "../../store/session-inbox"
import { PermissionsSettingsGroup } from "./PermissionsPanel"
import { SettingsGroup, SettingsPanel, SettingsRow } from "./layout"
import { inSecureContext } from "../../utils/secure-context"
import { formatErrorDetails } from "../../utils/error-details"

const projectReadSummaries = [
  { resource: "tasks", message: () => t("settings.project_read_issue.tasks") },
  { resource: "meta", message: () => t("settings.project_read_issue.meta") },
  { resource: "extensions", message: () => t("settings.project_read_issue.extensions") },
] as const

let desktopNotificationAction = 0
let persistedDesktopNotificationError = ""
const desktopNotificationErrorSubscribers = new Set<(value: string) => void>()

export default function GeneralPanel() {
  const [desktopNotificationError, setDesktopNotificationError] = createSignal(persistedDesktopNotificationError)
  const [gitPreferenceError, setGitPreferenceError] = createSignal("")
  const [savingPrediction, setSavingPrediction] = createSignal(false)
  const [predictionError, setPredictionError] = createSignal("")
  async function changePredictions(enabled: boolean) {
    const directory = activeProjectDirectory()
    const authority = captureApiAuthority()
    const patch = { composer_predictions: { enabled } }
    setPredictionError("")
    setSavingPrediction(true)
    try {
      if (directory) await patchConfig(patch, currentProjectConfigRequestOptions())
      else await patchGlobalConfig(patch, { authority })
    } catch (error) {
      if (directory === activeProjectDirectory() && isApiAuthorityCurrent(authority))
        setPredictionError(t("settings.save_failed", { error: describeError(error) }))
    } finally {
      setSavingPrediction(false)
    }
  }
  const logExporting = () => logExportOutcome()?.status === "pending"
  const logExportFeedback = createMemo(() => {
    const notice = logExportOutcome()
    if (!notice || notice.status === "pending") return undefined
    return notice.status === "complete"
      ? { tone: "success" as const, message: t("settings.log_export_complete"), details: undefined }
      : {
          tone: "error" as const,
          message: t("settings.log_export_failed", { error: describeError(notice.error) }),
          details: formatErrorDetails(notice.error),
        }
  })
  const receiveDesktopNotificationError = (value: string) => setDesktopNotificationError(value)
  desktopNotificationErrorSubscribers.add(receiveDesktopNotificationError)
  onCleanup(() => desktopNotificationErrorSubscribers.delete(receiveDesktopNotificationError))

  // ── Handlers ──

  function describeError(e: unknown): string {
    return e instanceof Error ? e.message : String(e)
  }

  function writeDesktopNotificationError(value: string): void {
    persistedDesktopNotificationError = value
    for (const subscriber of desktopNotificationErrorSubscribers) subscriber(value)
  }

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
          writeDesktopNotificationError(t("settings.save_failed", { error: describeError(error) }))
        },
      })
    } catch {
      return
    }
    if (!ownsAction()) return
    writeDesktopNotificationError("")
    if (!enabled) return
    try {
      const permission = await ensureDesktopNotificationPermission()
      if (!ownsAction() || permission === "granted") return
      writeDesktopNotificationError(t("settings.desktop_notifications_permission_unavailable", { permission }))
    } catch (permissionError) {
      if (!ownsAction()) return
      writeDesktopNotificationError(describeError(permissionError))
    }
  }

  function handleLogExport() {
    if (appStore.connected) void startLogSupportBundleExport()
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
        {desktopNotificationError() ? (
          <Feedback tone="error" data-ui="settings-desktop-notification-status">
            {desktopNotificationError()}
          </Feedback>
        ) : null}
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
                setSettingsStore("initGit", enabled)
                setGitPreferenceError("")
                try {
                  await saveSettings({
                    overrides: { initGit: enabled },
                    onFailure({ error, confirmed }) {
                      setSettingsStore("initGit", confirmed.initGit)
                      setGitPreferenceError(t("settings.save_failed", { error: describeError(error) }))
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
          <Feedback tone="error">{gitPreferenceError()}</Feedback>
        </Show>
        <SettingsRow
          title={<label for="settings-predictions">{t("settings.predictions")}</label>}
          desc={activeProjectDirectory() ? t("settings.predictions_project") : t("settings.predictions_global")}
          align="center"
          interactive
          actions={
            <Switch
              inputID="settings-predictions"
              disabled={!appStore.connected || !appStore.config || savingPrediction()}
              checked={appStore.config?.composer_predictions?.enabled === true}
              onChange={changePredictions}
            />
          }
        />
        <Show when={predictionError()}>
          <Feedback tone="error">{predictionError()}</Feedback>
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

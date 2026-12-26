import { Feedback } from "../../ui/Feedback"
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js"
import { captureApiAuthority, isApiAuthorityCurrent } from "../../../services/api"
import { readGlobalConfig, saveGlobalGuard, type GuardEdit } from "../../../services/config"
import { fileWorkbenchRevision } from "../../../services/file-workbench"
import { loadConfigInfo } from "../../../services/config-load"
import { appStore } from "../../../store/app"
import { activeProjectDirectory } from "../../../services/project-directory"
import {
  activeProjectMemoryDocument, refreshProjectMemory, type GlobalUserMemoryDocument,
} from "../../../services/project-memory"
import { formatErrorSummary } from "../../../utils/error-details"
import { habitGuardReadiness, normalizeHabitGuardConfig, type HabitGuardMode } from "../../../utils/habit-guard"
import { formatNumber, t } from "../../../utils/i18n"
import { Button } from "../../ui/Button"
import { Icon } from "../../ui/Icon"
import { SegmentedControl } from "../../ui/SegmentedControl"
import { SettingsGroup, SettingsRow } from "../layout"

export function HabitGuardSection(props: { globalValue: () => GlobalUserMemoryDocument | undefined }) {
  const [globalGuard, setGlobalGuard] = createSignal<ReturnType<typeof normalizeHabitGuardConfig>>()
  const guard = () => globalGuard()!
  const effective = createMemo(() => normalizeHabitGuardConfig(appStore.config?.habit_guard))
  const overridden = () => activeProjectDirectory() && appStore.config && globalGuard() &&
    (effective().mode !== guard().mode || effective().max_interceptions !== guard().max_interceptions || effective().model !== guard().model)
  const [sourceFailure, setSourceFailure] = createSignal<unknown>()
  const [guardRefresh, retryGuard] = createSignal(0)
  const [loadingGuard, setLoadingGuard] = createSignal(false)
  const [loadingSource, setLoadingSource] = createSignal(false)
  const [savingGuard, setSavingGuard] = createSignal(false)
  const [guardError, setGuardError] = createSignal<{ kind: "committed" | "unconfirmed" | "rejected" | "read"; cause: unknown }>()
  let disposed = false
  onCleanup(() => {
    disposed = true
  })
  const guardUnavailable = () => !appStore.connected || !globalGuard()
  const guardDisabled = () => guardUnavailable() || savingGuard()
  const guardRetrying = () => loadingGuard() || loadingSource()
  const readiness = createMemo(() => {
    if (!appStore.config) return
    const mode = effective().mode
    const memory = appStore.config.experimental?.memory
    const doc = props.globalValue()
    const project = activeProjectMemoryDocument()
    if (mode !== "off" && memory?.enabled !== false && memory?.auto_inject !== false &&
        (!doc || (activeProjectDirectory() && !project))) return
    return habitGuardReadiness({
      mode, memory, workspace: Boolean(project?.hasWorkspaceMemory), project: Boolean(project?.content.trim()),
      global: Boolean(doc?.content.trim() || doc?.notes.some(note => note.content.trim())),
    })
  })
  createEffect(() => {
    guardRefresh()
    const authority = captureApiAuthority()
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    setGlobalGuard(undefined)
    if (!appStore.connected) {
      setLoadingGuard(false)
      setGuardError(undefined)
      return
    }
    const owns = () => !disposed && !controller.signal.aborted && isApiAuthorityCurrent(authority)
    setLoadingGuard(true)
    void readGlobalConfig(authority, controller.signal).then(config => {
      if (!owns()) return
      setGlobalGuard(normalizeHabitGuardConfig(config.habit_guard))
      setGuardError(undefined)
    }, cause => {
      if (owns()) setGuardError({ kind: "read", cause })
    }).finally(() => {
      if (owns()) setLoadingGuard(false)
    })
  })
  createEffect(() => {
    guardRefresh()
    fileWorkbenchRevision()
    const authority = captureApiAuthority()
    const directory = activeProjectDirectory()
    const controller = new AbortController()
    const signal = controller.signal
    onCleanup(() => controller.abort())
    if (!appStore.connected || !directory) {
      setLoadingSource(false)
      setSourceFailure(undefined)
      return
    }
    const owns = () => !disposed && !signal.aborted && isApiAuthorityCurrent(authority) && directory === activeProjectDirectory()
    setLoadingSource(true)
    void refreshProjectMemory({ authority, directory, signal }).then(() => {
      if (owns()) setSourceFailure(undefined)
    }, (cause) => {
      if (owns()) setSourceFailure(cause)
    }).finally(() => {
      if (owns()) setLoadingSource(false)
    })
  })
  const guardModes = (["intercept", "advisory", "off"] as const).map((value) => ({
    value,
    get label() { return t(`habit_guard.settings.mode.${value}`) },
    get disabled() { return guardUnavailable() },
  }))
  const guardLimits = ["1", "2", "3"].map((value) => ({
    value,
    get label() { return t(`habit_guard.settings.limit.${value}`) },
    get disabled() { return guardUnavailable() },
  }))

  async function changeGuard(change: GuardEdit) {
    if (disposed || guardDisabled()) return
    const authority = captureApiAuthority()
    const owns = () => !disposed && isApiAuthorityCurrent(authority)
    setGuardError(undefined)
    setSavingGuard(true)
    try {
      const result = await saveGlobalGuard(change, authority)
      if (!owns()) return
      if (result.kind !== "committed") {
        setGuardError({ kind: result.kind, cause: result.error })
        return
      }
      setGlobalGuard(normalizeHabitGuardConfig(result.config.habit_guard))
      if (result.error) setGuardError({ kind: "committed", cause: result.error })
      if (activeProjectDirectory()) {
        const issues = await loadConfigInfo(undefined, { authority })
        if (!owns()) return
        const failure = issues.find(issue => issue.resource === "config")
        if (failure) throw failure.cause
      }
    } catch (cause) {
      if (owns()) setGuardError({ kind: "committed", cause })
    } finally {
      if (owns()) setSavingGuard(false)
    }
  }

  createEffect(() => {
    captureApiAuthority()
    setSavingGuard(false)
    setGuardError(undefined)
  })

  return (
    <SettingsGroup
      id="habitDeliveryGuardSection"
      class="habit-guard-settings"
      title={t("habit_guard.settings.title")}
      description={t("habit_guard.settings.description")}
      aria-label={t("habit_guard.settings.title")}
      aria-busy={savingGuard() || undefined}
    >
      <Show when={globalGuard()}>
        <SettingsRow
          title={t("habit_guard.settings.mode")}
          desc={t(`habit_guard.settings.hint.${guard().mode}`)}
          align="center"
          actions={
            <div data-ui="habit-guard-mode">
              <SegmentedControl<HabitGuardMode>
                size="sm"
                ariaLabel={t("habit_guard.settings.mode")}
                value={guard().mode}
                options={guardModes}
                readOnly={savingGuard()}
                ariaBusy={savingGuard()}
                onChange={(mode) => void changeGuard({ mode })}
              />
            </div>
          }
        />
        <Show when={guard().mode === "intercept"}>
          <SettingsRow
            title={t("habit_guard.settings.limit")}
            desc={t("habit_guard.settings.limit_hint")}
            align="center"
            actions={
              <div data-ui="habit-guard-max">
                <SegmentedControl
                  size="sm"
                  ariaLabel={t("habit_guard.settings.limit")}
                  value={String(guard().max_interceptions)}
                  options={guardLimits}
                  readOnly={savingGuard()}
                  ariaBusy={savingGuard()}
                  onChange={(value) => void changeGuard({ max_interceptions: Number(value) })}
                />
              </div>
            }
          />
        </Show>
        <Show when={overridden()}>
          <SettingsRow title={t("habit_guard.settings.effective")} desc={t("habit_guard.settings.policy", {
            mode: t(`habit_guard.settings.mode.${effective().mode}`),
            limit: formatNumber(effective().max_interceptions),
            model: effective().model ?? t("habit_guard.settings.default_model"),
          })} />
        </Show>
      </Show>
      <Show when={savingGuard() || readiness()}>
        <div class="habit-guard-settings__status" role="status">
          <Icon name={savingGuard() ? "loading" : readiness() === "active" ? "status-completed" : "info-circle"} size="compact" />
          {savingGuard() ? t("common.saving") : t(`habit_guard.settings.${readiness()}`)}
        </div>
      </Show>
      <Show when={guardError()}>
        {(failure) => (
          <Feedback tone={failure().kind === "committed" ? "warning" : "error"}>
            {t(({ committed: "habit_guard.settings.refresh_failed", rejected: "settings.save_failed",
              unconfirmed: "habit_guard.settings.unconfirmed", read: "habit_guard.settings.read_failed" })[failure().kind],
              { error: formatErrorSummary(failure().cause) })}
          </Feedback>
        )}
      </Show>
      <Show when={sourceFailure()}>
        <Feedback tone="error">{t("habit_guard.settings.read_failed", { error: formatErrorSummary(sourceFailure()) })}</Feedback>
      </Show>
      <Show when={sourceFailure() || guardError()}>
        <Button
          type="button"
          variant="outline"
          tone="neutral"
          size="sm"
          aria-disabled={savingGuard() || guardRetrying() || undefined}
          aria-busy={guardRetrying() || undefined}
          onClick={() => {
            if (!savingGuard() && !guardRetrying()) retryGuard(n => n + 1)
          }}
        >
          {t(guardRetrying() ? "common.retrying" : "common.retry")}
        </Button>
      </Show>
    </SettingsGroup>
  )
}

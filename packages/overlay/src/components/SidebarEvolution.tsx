import { createMemo, createSignal, Show } from "solid-js"
import { openConfigDialog } from "../services/config-dialog-control"
import { activeProjectDirectory } from "../services/project-directory"
import { appStore } from "../store/app"
import { messageStore } from "../store/messages"
import { connectionPresentation } from "../utils/connection-presentation"
import { localeTag, t } from "../utils/i18n"
import { projectDirectoryLabel } from "../utils/project-directory"
import { createRsiControl, triggerReadinessLabel, windowTiming } from "./settings/rsi-control"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { Popover } from "./ui/Popover"
import { Switch } from "./ui/Switch"

export function SidebarEvolution() {
  const [open, setOpen] = createSignal(false)
  const connection = createMemo(() => connectionPresentation(appStore.connectionStatus, messageStore.sseStatus).status)
  const online = () => connection() === "online"
  const directory = createMemo(() => open() && online() ? activeProjectDirectory() : "")
  const control = createRsiControl(directory, online)
  const pointer = control.activePointer
  const pending = () => !!control.busyAction() || pointer()?.triggerReadiness.reason === "operation_in_flight"
  const status = () => {
    if (!online()) return t(`titlebar.connection.${connection()}`)
    const current = pointer()
    if (current) return triggerReadinessLabel(current.triggerReadiness.reason)
    return control.overviewState().status === "error" ? t("rsi.load_failed") : t("common.loading")
  }
  const description = () => [t("rsi.nav_region_label"), t(`rsi.scope.${control.effectiveScope()}`), status()].join(" · ")
  const shortStatus = () => {
    if (!online()) return status()
    if (!pointer()) return control.overviewState().status === "error" ? t("rsi.gateway.unavailable") : t("common.loading")
    switch (pointer()!.triggerReadiness.reason) {
      case "factory_mode": return t("rsi.gateway.locked")
      case "auto_evolve_disabled": return t("rsi.gateway.paused")
      case "operation_in_flight": return t("rsi.operation.running")
      case "staged_approval_pending": return t("rsi.gateway.review")
      case "ready": return t("rsi.gateway.ready")
      case "cooldown_active": return t("rsi.gateway.cooling")
      default: return t("rsi.gateway.collecting")
    }
  }
  const number = (n: number) => n.toLocaleString(localeTag())

  return (
    <Popover.Root
      placement="right-start"
      gutter={8}
      fitViewport
      open={open()}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) control.refresh()
        else control.setScope("global")
      }}
    >
      <Popover.Trigger
        as={Button}
        type="button"
        variant="ghost"
        size="sm"
        tone="neutral"
        class="sidebar-codex-action oc-navigation-row"
        data-ui="work-ledger-rsi"
        data-active={open() ? "true" : undefined}
        aria-label={description()}
        title={description()}
      >
        <Icon name="git-fork" size="medium" />
        <span class="sidebar-codex-action-label">{t("rsi.nav_label")}</span>
        <span class="sidebar-evolution-state" data-status={pointer()?.triggerReadiness.reason}>
          {shortStatus()}
        </span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content class="sidebar-evolution-panel" aria-label={t("rsi.nav_region_label")}>
          <div class="sidebar-evolution-row">
            <strong>{t("rsi.nav_region_label")}</strong>
            <Button type="button" size="sm" variant="ghost" tone="neutral" disabled={!online()}
              title={t("common.refresh")} aria-label={t("common.refresh")} onClick={control.refresh}>
              <Icon name="refresh" size="compact" />
            </Button>
          </div>
          <Show when={directory()}>
            <div class="sidebar-evolution-scopes" role="group" aria-label={t("rsi.scope.aria")}>
              <Button type="button" variant="ghost" tone="neutral" size="sm"
                aria-pressed={control.effectiveScope() === "global"} onClick={() => control.setScope("global")}>
                {t("rsi.scope.global")}
              </Button>
              <Button type="button" variant="ghost" tone="neutral" size="sm" title={directory()}
                aria-pressed={control.effectiveScope() === "project"} onClick={() => control.setScope("project")}>
                <span>{t("rsi.gateway.project", { name: projectDirectoryLabel(directory(), t("rsi.scope.project")).name })}</span>
              </Button>
            </div>
          </Show>
          <Show when={pointer()} fallback={<div role="status">{status()}</div>}>
            {(ptr) => {
              const window = () => ptr().triggerReadiness
              return (
                <>
                  <div class="sidebar-evolution-row">
                    <div>
                      <strong>{t("rsi.policy.auto_evolve_label")}</strong>
                      <div class="sidebar-evolution-note" role="status">{triggerReadinessLabel(window().reason)}</div>
                    </div>
                    <Switch checked={ptr().autoEvolveEnabled} disabled={pending() || ptr().factoryMode}
                      aria-label={t("rsi.policy.auto_evolve_label")} onChange={(value) => void control.setLearning(value)} />
                  </div>
                  <Show when={ptr().projectAutoActivation}>
                    <div class="sidebar-evolution-note">{t("rsi.gateway.revoke")}</div>
                  </Show>
                  <dl class="sidebar-evolution-facts">
                    <dt>{t("rsi.gateway.window")}</dt>
                    <dd>{t("rsi.gateway.hours", { elapsed: number(window().windowElapsedHours), total: number(window().windowRequiredHours) })}</dd>
                    <dt>{t("rsi.gateway.days")}</dt><dd>{number(window().activeDays)} / {number(window().requiredActiveDays)}</dd>
                    <dt>{t("rsi.gateway.runs")}</dt><dd>{number(window().newOccurrences)} / {number(window().requiredOccurrences)}</dd>
                    <dt>{t("rsi.gateway.signals")}</dt><dd>{number(window().recurringSignals)} / {number(window().requiredSignals)}</dd>
                    <Show when={ptr().scope === "global"}>
                      <dt>{t("rsi.gateway.projects")}</dt><dd>{number(window().qualifyingProjects)} / {number(window().requiredProjects)}</dd>
                    </Show>
                  </dl>
                  <Show when={windowTiming(window())}>{(line) => <div class="sidebar-evolution-note">{line()}</div>}</Show>
                  <Show when={control.actionBanner()}>
                    {(notice) => <div role="status" data-tone={notice().tone}>{notice().title} {notice().detail}</div>}
                  </Show>
                  <div class="sidebar-evolution-note">{t("rsi.gateway.budget")}</div>
                </>
              )
            }}
          </Show>
          <div class="sidebar-evolution-row">
            <Button type="button" variant="ghost" tone="neutral" size="sm" onClick={() => {
              const projectDirectory = control.effectiveScope() === "project" ? directory() : ""
              setOpen(false)
              control.setScope("global")
              void openConfigDialog(projectDirectory ? { tab: "rsi", projectDirectory } : "rsi")
            }}>
              <Icon name="config-general" size="compact" />{t("rsi.gateway.settings")}
            </Button>
            <Button type="button" size="sm" variant="solid" tone="accent"
              disabled={!pointer() || pending() || pointer()?.factoryMode || !!pointer()?.stagedOperationID}
              onClick={() => void control.curate()}>
              {t("rsi.action.curate")}
            </Button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

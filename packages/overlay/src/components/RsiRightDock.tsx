import { createComponent, createMemo, createResource, ErrorBoundary, Show, Suspense } from "solid-js"
import { closeRsiDock, toggleRsiDockExpanded } from "../services/rsi-dock-control"
import { formatErrorDetails } from "../services/diagnostics"
import { activeProjectDirectory } from "../services/project-directory"
import { workLedgerProjects } from "../services/work-ledger"
import { appStore } from "../store/app"
import { messageStore } from "../store/messages"
import { rsiDockExpanded, rsiDockOpen } from "../store/rsi-dock"
import { rsiDockLiveStatus } from "../services/rsi-proactive-bubbles"
import { connectionPresentation } from "../utils/connection-presentation"
import { t } from "../utils/i18n"
import { disambiguatedProjectLabel } from "../utils/project-directory"
import { Badge, type BadgeTone } from "./ui/Badge"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { Icon } from "./ui/Icon"

function loadRsiGenomePanel() {
  return import("./settings/RsiGenomePanel")
}

function shortGatewayStatus(connection: string): { label: string; tone: BadgeTone } {
  if (connection !== "online") return { label: t(`titlebar.connection.${connection}`), tone: "neutral" }
  const { reason, hasStagedApproval, hasRunningOperation, activeOpportunityCount, freshness, stale } = rsiDockLiveStatus()
  if (freshness === "failed") return { label: t(stale ? "rsi.gateway.stale" : "rsi.gateway.failed"), tone: "warn" }
  if (freshness === "refreshing") return { label: t("common.loading"), tone: "neutral" }
  if (hasStagedApproval || reason === "staged_approval_pending") return { label: t("rsi.gateway.review"), tone: "warn" }
  if (hasRunningOperation || reason === "operation_in_flight") return { label: t("rsi.operation.running"), tone: "accent" }
  switch (reason) {
    case "factory_mode":
      return { label: t("rsi.gateway.locked"), tone: "warn" }
    case "auto_evolve_disabled":
      return activeOpportunityCount > 0
        ? { label: t("rsi.gateway.ready"), tone: "ok" }
        : { label: t("rsi.gateway.manual"), tone: "neutral" }
    case "cooldown_active":
      return { label: t("rsi.gateway.cooling"), tone: "neutral" }
    default:
      return reason === "ready" || activeOpportunityCount > 0
        ? { label: t("rsi.gateway.ready"), tone: "ok" }
        : { label: t("rsi.gateway.collecting"), tone: "neutral" }
  }
}

export function RsiRightDock() {
  const shouldLoad = createMemo((loaded) => loaded || rsiDockOpen(), false)
  const [panel, { refetch }] = createResource(shouldLoad, (active) => (active ? loadRsiGenomePanel() : undefined))
  const connection = createMemo(() => connectionPresentation(appStore.connectionStatus, messageStore.sseStatus).status)
  const badge = createMemo(() => shortGatewayStatus(connection()))
  const target = createMemo(() => {
    const scope = rsiDockLiveStatus().scope
    if (scope === "global") return t("rsi.scope.global_short")
    if (scope !== "project") return ""
    return disambiguatedProjectLabel({
      directory: activeProjectDirectory(),
      projects: workLedgerProjects(),
      unknownName: t("task.project.unknown"),
      implicitProjectName: t("work_ledger.implicit_project_row"),
    })
  })

  return (
    <div class="rsi-dock-shell" data-ui="rsi-right-dock" data-expanded={String(rsiDockExpanded())}>
      <header class="rsi-dock-header oc-surface-header">
        <div class="rsi-dock-header__title oc-surface-header__main">
          <span
            class="rsi-dock-header__glyph"
            data-running={String(rsiDockLiveStatus().hasRunningOperation)}
            aria-hidden="true"
          >
            <Icon name="git-fork" size="medium" />
          </span>
          <strong
            class="rsi-dock-header__label oc-surface-header__title"
            title={rsiDockLiveStatus().scope === "project" ? activeProjectDirectory() : target()}
          >
            {t("rsi.nav_label")}
            <Show when={target()}>{(label) => <span class="rsi-dock-target">{label()}</span>}</Show>
          </strong>
          <Badge tone={badge().tone} size="sm" data-ui="rsi-dock-status-badge">
            {badge().label}
          </Badge>
        </div>
        <div class="rsi-dock-header__actions oc-surface-header__actions">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            data-chrome="icon-action"
            data-ui="rsi-dock-expand"
            aria-pressed={rsiDockExpanded()}
            title={t(rsiDockExpanded() ? "right_dock.restore" : "right_dock.expand")}
            aria-label={t(rsiDockExpanded() ? "right_dock.restore" : "right_dock.expand")}
            onClick={toggleRsiDockExpanded}
          >
            <Icon name={rsiDockExpanded() ? "restore" : "maximize"} size="medium" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            data-chrome="icon-action"
            data-ui="rsi-dock-close"
            title={t("rsi.dock.close")}
            aria-label={t("rsi.dock.close")}
            onClick={closeRsiDock}
          >
            <Icon name="close" size="medium" />
          </Button>
        </div>
      </header>
      <div class="rsi-dock-body" data-ui="rsi-dock-body">
        <Show when={shouldLoad()}>
          <ErrorBoundary
            fallback={(error, reset) => (
              <div class="rsi-dock-fallback">
                <Feedback
                  tone="error"
                  title={t("settings.page_load_failed")}
                  details={formatErrorDetails(error)}
                  actions={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      aria-disabled={panel.loading || undefined}
                      aria-busy={panel.loading || undefined}
                      onClick={() => {
                        if (panel.loading) return
                        void refetch()
                        reset()
                      }}
                    >
                      {t(panel.loading ? "common.retrying" : "common.retry")}
                    </Button>
                  }
                >
                  {t("settings.page_load_retry")}
                </Feedback>
              </div>
            )}
          >
            <Suspense
              fallback={
                <div class="rsi-dock-fallback">
                  <Feedback>{t("rsi.loading")}</Feedback>
                </div>
              }
            >
              <Show when={panel()}>{(loaded) => createComponent(loaded().default, {})}</Show>
            </Suspense>
          </ErrorBoundary>
        </Show>
      </div>
    </div>
  )
}

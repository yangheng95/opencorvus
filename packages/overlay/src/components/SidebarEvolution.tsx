import { createMemo } from "solid-js"
import { activeProjectDirectory } from "../services/project-directory"
import { toggleRsiDock } from "../services/rsi-dock-control"
import { appStore } from "../store/app"
import { messageStore } from "../store/messages"
import { rsiDockOpen } from "../store/rsi-dock"
import { rsiDockLiveStatus } from "../services/rsi-proactive-bubbles"
import { connectionPresentation } from "../utils/connection-presentation"
import { t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"

export function SidebarEvolution() {
  const connection = createMemo(() => connectionPresentation(appStore.connectionStatus, messageStore.sseStatus).status)
  const online = () => connection() === "online"
  const status = () => rsiDockLiveStatus()

  const shortStatus = createMemo(() => {
    if (!online()) return t(`titlebar.connection.${connection()}`)
    const current = status()
    if (current.freshness === "failed") return t(current.stale ? "rsi.gateway.stale" : "rsi.gateway.failed")
    if (current.freshness === "refreshing") return t("common.loading")
    if (current.hasStagedApproval || current.reason === "staged_approval_pending") return t("rsi.gateway.review")
    if (current.hasRunningOperation || current.reason === "operation_in_flight") return t("rsi.operation.running")
    switch (current.reason) {
      case "factory_mode":
        return t("rsi.gateway.locked")
      case "auto_evolve_disabled":
        return t(current.activeOpportunityCount > 0 ? "rsi.gateway.ready" : "rsi.gateway.manual")
      case "ready":
        return t("rsi.gateway.ready")
      case "cooldown_active":
        return t("rsi.gateway.cooling")
      case "window_accumulating":
        return t("rsi.gateway.collecting")
      default:
        return current.activeOpportunityCount > 0 ? t("rsi.gateway.ready") : t("rsi.gateway.collecting")
    }
  })

  const fullStatus = createMemo(() => {
    if (!online()) return t(`titlebar.connection.${connection()}`)
    const current = status()
    if (current.freshness === "failed") return t(current.stale ? "rsi.overview_stale" : "rsi.load_failed")
    if (current.freshness === "refreshing") return t("rsi.loading")
    return shortStatus()
  })

  const statusAttr = createMemo(() => {
    const current = status()
    if (current.hasStagedApproval) return "staged_approval_pending"
    if (current.hasRunningOperation) return "operation_in_flight"
    if (current.activeOpportunityCount > 0) return "ready"
    return current.reason
  })

  const description = createMemo(() =>
    [t("rsi.nav_region_label"), fullStatus(), t(rsiDockOpen() ? "rsi.dock.close" : "rsi.dock.open_hint")].filter(Boolean).join(" · "),
  )

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      tone="neutral"
      class="sidebar-codex-action oc-navigation-row"
      data-ui="work-ledger-rsi"
      data-active={rsiDockOpen() ? "true" : undefined}
      aria-pressed={rsiDockOpen()}
      aria-controls="rsiDock"
      aria-label={description()}
      title={description()}
      onClick={() => {
        const dir = activeProjectDirectory().trim()
        void toggleRsiDock(dir ? { scope: "project", projectDirectory: dir, origin: "sidebar" } : { scope: "global", origin: "sidebar" })
      }}
    >
      <Icon name="avatar-assistant" size="medium" />
      <span class="sidebar-codex-action-label">{t("rsi.nav_label")}</span>
      <span class="sidebar-evolution-state" data-status={statusAttr()}>
        {shortStatus()}
      </span>
    </Button>
  )
}

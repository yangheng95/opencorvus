import { createMemo, Show } from "solid-js"
import { activeProjectDirectory } from "../services/project-directory"
import { toggleRsiDock } from "../services/rsi-dock-control"
import { rsiDockOpen } from "../store/rsi-dock"
import { rsiDockLiveStatus } from "../services/rsi-proactive-bubbles"
import { t } from "../utils/i18n"
import { DOCK_SHORTCUTS } from "./titlebar/file-shortcuts"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"

export function ChatHeaderRsiDockToggle() {
  const open = () => rsiDockOpen()
  const indicatorTone = createMemo<"warn" | "good" | "accent" | undefined>(() => {
    if (open()) return undefined
    const status = rsiDockLiveStatus()
    if (status.freshness === "failed") return "warn"
    if (status.hasStagedApproval) return "warn"
    if (status.hasRunningOperation) return "accent"
    if (status.activeOpportunityCount > 0 || status.reason === "ready") return "good"
    return undefined
  })
  const baseLabel = () => t(open() ? "rsi.dock.close" : "rsi.dock.open")
  const titleLabel = () => {
    const status = rsiDockLiveStatus()
    const issue = status.freshness === "failed" ? t(status.stale ? "rsi.overview_stale" : "rsi.load_failed") : ""
    return [`${baseLabel()} (${DOCK_SHORTCUTS.evolution.display})`, issue].filter(Boolean).join(" · ")
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      tone="neutral"
      class="chat-header-right-dock-toggle chat-header-rsi-dock-toggle"
      data-ui="chat-header-rsi-dock-toggle"
      data-chrome="chat-header-toolbar-toggle"
      data-active={open() ? "true" : undefined}
      aria-pressed={open()}
      aria-keyshortcuts="Control+Alt+E Meta+Alt+E"
      title={titleLabel()}
      aria-label={baseLabel()}
      onClick={() => {
        const dir = activeProjectDirectory().trim()
        void toggleRsiDock(dir ? { scope: "project", projectDirectory: dir, origin: "header" } : { scope: "global", origin: "header" })
      }}
    >
      <Icon name="avatar-assistant" size="medium" />
      <Show when={indicatorTone()}>
        {(tone) => (
          <span
            class="chat-header-right-dock-toggle__dot chat-header-rsi-dock-toggle__dot"
            data-tone={tone()}
            aria-hidden="true"
          />
        )}
      </Show>
    </Button>
  )
}

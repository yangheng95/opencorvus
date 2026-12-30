import { createMemo, Show } from "solid-js"
import { hasUnsavedFileChanges } from "../services/file-workbench"
import { runningTerminalTabCount } from "../services/pty"
import { rightDockOpen, rightDockTabs, toggleRightDockVisible } from "../store/right-dock"
import { t } from "../utils/i18n"
import { DOCK_SHORTCUTS } from "./titlebar/file-shortcuts"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"

export function ChatHeaderRightDockToggle() {
  const open = () => rightDockOpen()
  const tabCount = createMemo(() => rightDockTabs().length)
  const indicatorTone = createMemo<"warn" | "good" | "accent" | undefined>(() => {
    if (open()) return undefined
    if (hasUnsavedFileChanges()) return "warn"
    if (runningTerminalTabCount() > 0) return "good"
    if (tabCount() > 0) return "accent"
    return undefined
  })
  const baseLabel = () => t(open() ? "chat.right_dock_close" : "chat.right_dock_open")
  const titleLabel = () => `${baseLabel()} (${DOCK_SHORTCUTS.toggle.display})`

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      tone="neutral"
      class="chat-header-right-dock-toggle"
      data-ui="chat-header-right-dock-toggle"
      data-chrome="chat-header-toolbar-toggle"
      aria-pressed={open()}
      aria-keyshortcuts="Control+Alt+B Meta+Alt+B"
      title={titleLabel()}
      aria-label={baseLabel()}
      onClick={toggleRightDockVisible}
    >
      <Icon name="panel-right" size="medium" />
      <Show when={indicatorTone()}>
        {(tone) => <span class="chat-header-right-dock-toggle__dot" data-tone={tone()} aria-hidden="true" />}
      </Show>
    </Button>
  )
}

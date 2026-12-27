import { isImeKeyboardEvent } from "../utils/keyboard"
import { hasBlockingModalLayer } from "../utils/top-layer"
import { restoreRightDockFocus } from "../utils/right-dock-focus"
import { handleZoomHotkey, toggleDevtools } from "../services/theme"
import { listenerOpts } from "./lifetime"
import { sideChatSource } from "./composer-runtime"
import {
  requestSideChat,
  handleToggleRightDockSplit,
  handleSwapRightDockSplit,
  reopenLastClosedRightDockTab,
  openOrFocusTerminalTab,
  openWorkspaceSearchPanel,
  openProjectFiles,
  closeRightDockTab,
} from "./dock"
import { activeDirectory } from "../services/workspace"
import { toggleRsiDock, toggleRsiDockExpanded } from "../services/rsi-dock-control"
import {
  toggleRightDockVisible,
  toggleRightDockExpanded,
  rightDockSplitTabID,
  rightDockClosedHistory,
  rightDockOpen,
  rightDockActiveTabID,
  rightDockTabs,
  selectAdjacentRightDockTab,
  selectRightDockTabByIndex,
  rightDockExpanded,
  setRightDockExpanded,
} from "../store/right-dock"
import { rsiDockOpen, rsiDockExpanded } from "../store/rsi-dock"
import { getHostTransport } from "../services/host-transport-runtime"
import { runMainAsync } from "./diagnostics"

export function installShortcuts() {
  window.addEventListener("keydown", handleZoomHotkey, listenerOpts)
  window.addEventListener(
    "keydown",
    (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeKeyboardEvent(e)) return
      const hasModal = hasBlockingModalLayer()
      const mod = e.ctrlKey || e.metaKey
      const lowerKey = e.key.toLowerCase()

      if (!hasModal && mod && e.altKey && lowerKey === "s" && sideChatSource()) {
        e.preventDefault()
        requestSideChat()
        return
      }
      if (!hasModal && mod && e.altKey && !e.shiftKey && lowerKey === "e") {
        e.preventDefault()
        const dir = activeDirectory().trim()
        void toggleRsiDock(dir ? { scope: "project", projectDirectory: dir } : { scope: "global" })
        return
      }
      if (!hasModal && mod && e.altKey && !e.shiftKey && lowerKey === "b") {
        e.preventDefault()
        toggleRightDockVisible()
        return
      }
      if (!hasModal && mod && e.altKey && !e.shiftKey && lowerKey === "m") {
        e.preventDefault()
        if (rsiDockOpen()) toggleRsiDockExpanded()
        else toggleRightDockExpanded()
        return
      }
      if (!hasModal && mod && e.altKey && !e.shiftKey && (e.code === "Backslash" || e.key === "\\")) {
        e.preventDefault()
        handleToggleRightDockSplit()
        return
      }
      if (
        !hasModal &&
        mod &&
        e.altKey &&
        e.shiftKey &&
        (e.code === "Backslash" || e.key === "\\" || e.key === "|") &&
        rightDockSplitTabID()
      ) {
        e.preventDefault()
        handleSwapRightDockSplit()
        return
      }
      if (!hasModal && mod && e.altKey && !e.shiftKey && lowerKey === "t" && rightDockClosedHistory().length > 0) {
        e.preventDefault()
        reopenLastClosedRightDockTab()
        return
      }
      if (
        !hasModal &&
        e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        !e.altKey &&
        e.key === "`" &&
        activeDirectory().trim()
      ) {
        e.preventDefault()
        openOrFocusTerminalTab()
        return
      }
      if (!hasModal && mod && e.shiftKey && !e.altKey && lowerKey === "f" && activeDirectory().trim()) {
        e.preventDefault()
        openWorkspaceSearchPanel()
        return
      }
      if (!hasModal && mod && e.shiftKey && !e.altKey && lowerKey === "e" && activeDirectory().trim()) {
        e.preventDefault()
        openProjectFiles()
        return
      }
      if (!hasModal && mod && e.altKey && !e.shiftKey && lowerKey === "w" && rightDockOpen()) {
        const activeEl = document.activeElement instanceof Element ? document.activeElement : null
        const focusedView = activeEl?.closest<HTMLElement>('.center-workbench-view[data-active="true"]')
        const focusedTabID =
          focusedView?.dataset.splitRole === "secondary"
            ? rightDockSplitTabID()
            : focusedView?.id.startsWith("centerWorkbenchFile-")
              ? focusedView.id.slice("centerWorkbenchFile-".length)
              : null
        const activeID = focusedTabID ?? rightDockActiveTabID()
        if (activeID) {
          e.preventDefault()
          const origin = activeEl ?? document.body
          void closeRightDockTab(activeID).then((closed) => {
            if (!closed || !rightDockOpen() || rightDockTabs().some((tab) => tab.id === activeID)) return
            requestAnimationFrame(() => {
              if (!rightDockOpen()) return
              const current = document.activeElement
              if (current && current !== document.body && current !== origin && current.isConnected) return
              const dock = document.getElementById("rightDock")
              if (dock) restoreRightDockFocus(dock, origin)
            })
          })
          return
        }
      }
      if (!hasModal && e.altKey && !mod && !e.shiftKey && rightDockOpen()) {
        if ((e.key === "[" || e.key === "]") && rightDockTabs().length > 1) {
          e.preventDefault()
          selectAdjacentRightDockTab(e.key === "]" ? 1 : -1)
          return
        }
        if (/^[1-9]$/.test(e.key)) {
          const idx = Number(e.key) - 1
          if (idx < rightDockTabs().length) {
            e.preventDefault()
            selectRightDockTabByIndex(idx)
            return
          }
        }
      }
      if (
        !hasModal &&
        e.key === "Escape" &&
        !mod &&
        !e.shiftKey &&
        !e.altKey &&
        (rightDockExpanded() || rsiDockExpanded())
      ) {
        const activeEl = document.activeElement
        const inSearchOrInput =
          activeEl instanceof HTMLInputElement ||
          activeEl instanceof HTMLTextAreaElement ||
          (activeEl instanceof HTMLElement && activeEl.isContentEditable)
        if (!inSearchOrInput) {
          e.preventDefault()
          if (rsiDockExpanded()) toggleRsiDockExpanded()
          if (rightDockExpanded()) setRightDockExpanded(false)
          return
        }
      }
      if (e.key === "F12" && getHostTransport().capabilities.nativeCommands["devtools.toggle"]) {
        e.preventDefault()
        runMainAsync("devtools.toggle", () => toggleDevtools())
      }
    },
    listenerOpts,
  )
}

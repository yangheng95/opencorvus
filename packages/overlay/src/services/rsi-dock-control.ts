import { batch } from "solid-js"
import { dialogStore } from "../store/dialog"
import { setRightDockVisible } from "../store/right-dock"
import {
  rsiDockExpanded,
  rsiDockOpen,
  setRsiDockExpanded,
  setRsiDockNavigation,
  setRsiDockOpenState,
  type RsiDockSubTab,
} from "../store/rsi-dock"
import { captureTextReadingAnchor, resolveTextReadingTop } from "../utils/conversation-reading-anchor"
import { closeConfigDialog } from "./config-dialog-control"

export interface OpenRsiDockOptions {
  scope?: "global" | "project"
  projectDirectory?: string
  subTab?: RsiDockSubTab
  assetPath?: string
}

export async function openRsiDock(options?: OpenRsiDockOptions): Promise<void> {
  if (dialogStore.config.open) {
    await closeConfigDialog()
  }
  batch(() => {
    setRightDockVisible(false)
    if (options && (options.scope || options.projectDirectory || options.subTab || options.assetPath)) {
      setRsiDockNavigation(options)
    }
    setRsiDockOpenState(true)
  })
}

export function closeRsiDock(): void {
  setRsiDockOpenState(false)
}

export function toggleRsiDockExpanded(): void {
  const body = document.querySelector<HTMLElement>("#rsiDock .rsi-dock-body")
  const anchor = body && body.scrollTop > 0 ? captureTextReadingAnchor(body, body.getBoundingClientRect()) : undefined
  setRsiDockExpanded(!rsiDockExpanded())
  if (body && anchor) {
    queueMicrotask(() => {
      if (body.isConnected && rsiDockOpen()) body.scrollTop = resolveTextReadingTop(body, anchor) ?? body.scrollTop
    })
  }
}

export async function toggleRsiDock(options?: OpenRsiDockOptions): Promise<void> {
  if (rsiDockOpen() && !dialogStore.config.open) {
    closeRsiDock()
    return
  }
  await openRsiDock(options)
}

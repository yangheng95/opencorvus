import { captureApiAuthority, assertApiAuthorityCurrent } from "./api"
import { workLedgerProjects } from "./work-ledger"
import { setDirectory } from "./workspace"
import { activeProjectDirectory } from "./project-directory"
import { projectDirectoryKey } from "../utils/project-directory"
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

export type RsiDockOpenOrigin = "sidebar" | "header"

export interface OpenRsiDockOptions {
  scope?: "global" | "project"
  projectID?: string | null
  projectDirectory?: string
  subTab?: RsiDockSubTab
  assetPath?: string
  origin?: RsiDockOpenOrigin
}

export class RsiProjectUnavailable extends Error {
  override readonly name = "RsiProjectUnavailable"
}

export function rsiProjectDirectory(projectID: string | null | undefined, projects = workLedgerProjects()) {
  const directory = projects.find(row => row.id === projectID)?.directory.trim()
  if (!projectID || !directory) throw new RsiProjectUnavailable(projectID ?? "")
  return directory
}

const RSI_DOCK_HEADER_SELECTOR = '[data-ui="chat-header-rsi-dock-toggle"]'
const RSI_DOCK_SIDEBAR_SELECTOR = '[data-ui="work-ledger-rsi"]'

let lastOpenOrigin: RsiDockOpenOrigin | null = null
let pendingCloseFocusReturn = false

function inferRsiDockOpenOrigin(explicit?: RsiDockOpenOrigin): RsiDockOpenOrigin | null {
  if (explicit) return explicit
  if (typeof document === "undefined") return null
  const active = document.activeElement
  if (!(active instanceof HTMLElement)) return null
  if (active.closest(RSI_DOCK_SIDEBAR_SELECTOR)) return "sidebar"
  if (active.closest(RSI_DOCK_HEADER_SELECTOR)) return "header"
  return null
}

export function rsiDockReturnFocusSelectors(origin: RsiDockOpenOrigin | null = lastOpenOrigin): readonly string[] {
  return origin === "sidebar"
    ? [RSI_DOCK_SIDEBAR_SELECTOR, RSI_DOCK_HEADER_SELECTOR]
    : [RSI_DOCK_HEADER_SELECTOR, RSI_DOCK_SIDEBAR_SELECTOR]
}

export async function openRsiDock(options?: OpenRsiDockOptions): Promise<void> {
  const openOrigin = inferRsiDockOpenOrigin(options?.origin)
  const authority = captureApiAuthority()
  if (options?.scope === "project" && options.projectID !== undefined) {
    const directory = rsiProjectDirectory(options.projectID)
    if (projectDirectoryKey(directory) !== projectDirectoryKey(activeProjectDirectory())) {
      await setDirectory(directory, { authority })
    }
    options = { ...options, projectDirectory: directory }
  }
  if (dialogStore.config.open) {
    await closeConfigDialog()
  }
  assertApiAuthorityCurrent(authority)
  if (options?.scope === "project" && options.projectID !== undefined &&
      projectDirectoryKey(activeProjectDirectory()) !== projectDirectoryKey(options.projectDirectory!))
    throw new RsiProjectUnavailable(options.projectID ?? "")
  lastOpenOrigin = openOrigin
  batch(() => {
    setRightDockVisible(false)
    if (options && (options.scope || options.projectDirectory || options.subTab || options.assetPath)) {
      setRsiDockNavigation(options)
    }
    setRsiDockOpenState(true)
  })
}

export function consumeRsiDockCloseFocusReturn(): { shouldReturn: boolean; selectors: readonly string[] } {
  const shouldReturn = pendingCloseFocusReturn
  pendingCloseFocusReturn = false
  return { shouldReturn, selectors: rsiDockReturnFocusSelectors(lastOpenOrigin) }
}

export function closeRsiDock(): void {
  const dock = document.getElementById("rsiDock")
  const resizer = document.getElementById("rsiDockResizer")
  const focused = document.activeElement
  pendingCloseFocusReturn = Boolean(focused && (dock?.contains(focused) || focused === resizer))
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

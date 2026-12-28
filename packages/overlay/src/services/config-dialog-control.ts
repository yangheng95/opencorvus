import { CONFIG_SECTIONS, type ConfigDialogTab, dialogStore, setDialogStore } from "../store/dialog"
import { clampConfigSidebarWidth, configSidebarResizeBounds } from "../utils/config-sidebar-resizer"
import { currentUIScale } from "../utils/layout-tokens"
import { t } from "../utils/i18n"
import { captureApiAuthority, isApiAuthorityCurrent } from "./api"
import { showAppDialog } from "./app-dialog"
import {
  clearAllRetainedSquadConfigDrafts,
  hasRetainedSquadConfigDrafts,
} from "../components/settings/expert-squad/configuration-draft"
import { occludeNativeSurfaces, revealNativeSurfaces, retryNativeSurfaceRestoration } from "./native-surface-occlusion"

const CONFIG_DIALOG_TABS = new Set<ConfigDialogTab>(CONFIG_SECTIONS.map((section) => section.id))
const CONFIG_SECTION_TARGETS: Record<string, { tab: ConfigDialogTab; elementID?: string }> = {
  mcp: { tab: "mcp", elementID: "mcpList" },
  "personal-preferences": { tab: "memory", elementID: "globalUserPreferencesSection" },
  "habit-delivery-guard": { tab: "memory", elementID: "habitDeliveryGuardSection" },
}

let configSectionFocusFrame = 0
let pendingConfigReturnFocus: HTMLElement | null | undefined

export function consumePendingConfigReturnFocus(): HTMLElement | null | undefined {
  const target = pendingConfigReturnFocus
  pendingConfigReturnFocus = undefined
  return target
}

function normalizeConfigTab(tabName: string): ConfigDialogTab {
  return CONFIG_DIALOG_TABS.has(tabName as ConfigDialogTab) ? (tabName as ConfigDialogTab) : "general"
}

function focusConfigElementAfterDialogFrame(elementID: string, focus: (element: HTMLElement) => void): void {
  if (configSectionFocusFrame) window.cancelAnimationFrame(configSectionFocusFrame)
  configSectionFocusFrame = window.requestAnimationFrame(() => {
    configSectionFocusFrame = window.requestAnimationFrame(() => {
      configSectionFocusFrame = 0
      const element = document.getElementById(elementID)
      if (element instanceof HTMLElement) focus(element)
    })
  })
}

function cancelConfigSectionFocusFrame(): void {
  if (!configSectionFocusFrame) return
  window.cancelAnimationFrame(configSectionFocusFrame)
  configSectionFocusFrame = 0
}

export function switchConfigTab(tabName: string): void {
  setDialogStore("config", "activeTab", normalizeConfigTab(tabName))
}

function focusConfigSection(name: string): void {
  if (!name) return
  const target = CONFIG_SECTION_TARGETS[name]
  switchConfigTab(target?.tab ?? name)
  if (name === "channel") {
    focusConfigElementAfterDialogFrame("channelList", (element) => element.scrollTo({ top: 0 }))
  }
  if (target?.elementID) {
    focusConfigElementAfterDialogFrame(target.elementID, (element) => element.scrollIntoView({ block: "start" }))
  }
}

export function openConfigDialog(
  section?: string,
  options?: { returnFocus?: HTMLElement | null },
): Promise<void> {
  pendingConfigReturnFocus = options?.returnFocus
  return occludeNativeSurfaces("config-dialog").then(() => {
    setDialogStore("config", {
      search: "",
    })
    if (section) focusConfigSection(section)
    setDialogStore("config", "open", true)
  })
}

let configCloseConfirmOpen = false

export async function closeConfigDialog(): Promise<void> {
  const authority = captureApiAuthority()
  if (dialogStore.config.open && hasRetainedSquadConfigDrafts(authority.revision)) {
    if (configCloseConfirmOpen) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    configCloseConfirmOpen = true
    try {
      const decision = await showAppDialog({
        title: t("mission_board.unsaved.title"),
        message: t("mission_board.unsaved.message"),
        kind: "warning",
        cancel: true,
        cancelLabel: t("mission_board.unsaved.keep"),
        okLabel: t("mission_board.unsaved.discard"),
        okTone: "danger",
        openingGuard: () =>
          dialogStore.config.open &&
          isApiAuthorityCurrent(authority) &&
          hasRetainedSquadConfigDrafts(authority.revision),
        returnFocusTarget: () => (opener?.isConnected ? opener : null),
      })
      if (!decision.confirmed) return
      clearAllRetainedSquadConfigDrafts()
    } finally {
      configCloseConfirmOpen = false
    }
  } else if (!hasRetainedSquadConfigDrafts(authority.revision)) {
    clearAllRetainedSquadConfigDrafts()
  }
  pendingConfigReturnFocus = undefined
  cancelConfigSectionFocusFrame()
  setDialogStore("config", "search", "")
  setDialogStore("config", "open", false)
  try {
    await revealNativeSurfaces("config-dialog")
  } catch (first) {
    try { await retryNativeSurfaceRestoration() }
    catch (second) { throw new AggregateError([first, second], "Config dialog surface restoration failed") }
  }
}

export function setConfigSidebarWidth(width: number, containerWidth?: number): void {
  if (!Number.isFinite(width) || width <= 0) return
  setDialogStore(
    "config",
    "sidebarWidth",
    clampConfigSidebarWidth(width, configSidebarResizeBounds(currentUIScale(), containerWidth)),
  )
}

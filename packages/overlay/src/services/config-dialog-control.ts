import { CONFIG_SECTIONS, type ConfigDialogTab, setDialogStore } from "../store/dialog"
import { clampConfigSidebarWidth, configSidebarResizeBounds } from "../utils/config-sidebar-resizer"
import { currentUIScale } from "../utils/layout-tokens"
import { occludeNativeSurfaces, revealNativeSurfaces, retryNativeSurfaceRestoration } from "./native-surface-occlusion"

const CONFIG_DIALOG_TABS = new Set<ConfigDialogTab>(CONFIG_SECTIONS.map((section) => section.id))
const CONFIG_SECTION_TARGETS: Record<string, { tab: ConfigDialogTab; elementID?: string }> = {
  "permission-history": { tab: "general" },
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
  cancelConfigSectionFocusFrame()
  setDialogStore("config", { activeTab: normalizeConfigTab(tabName), pendingSection: undefined })
}

function focusConfigSection(name: string): void {
  const target = CONFIG_SECTION_TARGETS[name]
  switchConfigTab(target?.tab ?? name)
  if (name === "permission-history") setDialogStore("config", "pendingSection", name)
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

export async function closeConfigDialog(): Promise<void> {
  pendingConfigReturnFocus = undefined
  cancelConfigSectionFocusFrame()
  setDialogStore("config", { search: "", open: false, pendingSection: undefined })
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

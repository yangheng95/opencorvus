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
let suppressNextConfigReturnFocus = false

export function consumePendingConfigReturnFocus(): HTMLElement | null | undefined {
  const target = pendingConfigReturnFocus
  pendingConfigReturnFocus = undefined
  return target
}

export function consumeSuppressConfigReturnFocus(): boolean {
  const suppressed = suppressNextConfigReturnFocus
  suppressNextConfigReturnFocus = false
  return suppressed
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

const OPEN_FLOATING_LAYER_SELECTOR =
  '.oc-menu[data-expanded], [role="menu"][data-expanded], .oc-select-content[data-expanded], .oc-popover[data-expanded]'

export function dismissOpenFloatingLayers(): void {
  const initialCount = document.querySelectorAll(OPEN_FLOATING_LAYER_SELECTOR).length
  if (initialCount === 0 && document.body.style.pointerEvents !== "none") return
  // Kobalte's DismissableLayer registers its Escape listener on ownerDocument.
  // Dispatching plain Escape on document dismisses active floating menus/popovers
  // cleanly and lets Kobalte restore document.body.style.pointerEvents before a
  // foreground dialog opens.
  for (let i = 0; i < Math.max(initialCount, 1); i++) {
    if (document.querySelectorAll(OPEN_FLOATING_LAYER_SELECTOR).length === 0 && document.body.style.pointerEvents !== "none") {
      break
    }
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }))
  }
}

export function openConfigDialog(
  section?: string,
  options?: { returnFocus?: HTMLElement | null },
): Promise<void> {
  pendingConfigReturnFocus = options?.returnFocus
  suppressNextConfigReturnFocus = false
  dismissOpenFloatingLayers()
  return occludeNativeSurfaces("config-dialog").then(() => {
    dismissOpenFloatingLayers()
    setDialogStore("config", {
      search: "",
    })
    if (section) focusConfigSection(section)
    setDialogStore("config", "open", true)
  })
}

async function dismissConfigDialog(suppressReturnFocus: boolean): Promise<void> {
  pendingConfigReturnFocus = undefined
  suppressNextConfigReturnFocus = suppressReturnFocus
  cancelConfigSectionFocusFrame()
  setDialogStore("config", { search: "", open: false, pendingSection: undefined })
  try {
    await revealNativeSurfaces("config-dialog")
  } catch (first) {
    try { await retryNativeSurfaceRestoration() }
    catch (second) { throw new AggregateError([first, second], "Config dialog surface restoration failed") }
  }
}

export function closeConfigDialog(): Promise<void> {
  return dismissConfigDialog(false)
}

export function closeConfigDialogWithoutReturnFocus(): Promise<void> {
  return dismissConfigDialog(true)
}

export function setConfigSidebarWidth(width: number, containerWidth?: number): void {
  if (!Number.isFinite(width) || width <= 0) return
  setDialogStore(
    "config",
    "sidebarWidth",
    clampConfigSidebarWidth(width, configSidebarResizeBounds(currentUIScale(), containerWidth)),
  )
}

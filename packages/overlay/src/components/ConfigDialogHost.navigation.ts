import { onCleanup } from "solid-js"
import { CONFIG_SECTIONS, type ConfigDialogTab, type ConfigSection } from "../store/dialog"
import { type IconName } from "./ui/Icon"

export interface ConfigTabDef extends ConfigSection {
  icon: IconName
  badgeID?: string
}

// Per-section icons (and badge anchors) are settings-page chrome and stay local;
// the section list, labels, and order come from CONFIG_SECTIONS
// (store/dialog.ts — single source). CONFIG_TABS merges the two.
const SECTION_ICONS: Record<ConfigDialogTab, IconName> = {
  general: "config-general",
  appearance: "config-appearance",
  code: "terminal",
  work: "work",
  "expert-squad-install": "config-expert-squad-install",
  "expert-squad": "config-expert-squad-details",
  channel: "config-channel",
  skill: "config-skill",
  "mission-skill": "workflow",
  mcp: "config-mcp",
  "browser-computer": "web-search",
  memory: "config-memory",
  network: "config-network",
  providers: "config-providers",
  usage: "usage-metrics",
  scheduled: "scheduled",
  archive: "archive",
  changelog: "file-document",
  about: "info-circle",
}

const SECTION_BADGES: Partial<Record<ConfigDialogTab, string>> = {
  "expert-squad": "expertSquadBadge",
  memory: "memoryBadge",
}

export const CONFIG_TABS: ConfigTabDef[] = CONFIG_SECTIONS.map((section) => ({
  ...section,
  icon: SECTION_ICONS[section.id],
  badgeID: SECTION_BADGES[section.id],
}))

export const CONFIG_TAB_BY_ID = new Map(CONFIG_TABS.map((tab) => [tab.id, tab] as const))
export const CONFIG_NAV_GROUPS: Array<{ labelKey: string; tabs: ConfigTabDef[] }> = [
  {
    labelKey: "settings.nav.application",
    tabs: ["general", "appearance", "network", "usage"].map((id) => CONFIG_TAB_BY_ID.get(id as ConfigDialogTab)!),
  },
  {
    labelKey: "settings.nav.product",
    tabs: ["code", "work", "mission-skill", "scheduled"].map((id) => CONFIG_TAB_BY_ID.get(id as ConfigDialogTab)!),
  },
  {
    labelKey: "settings.nav.shared_resources",
    tabs: ["expert-squad-install", "expert-squad", "providers", "skill", "mcp", "browser-computer", "channel", "memory"].map((id) => CONFIG_TAB_BY_ID.get(id as ConfigDialogTab)!),
  },
  {
    labelKey: "settings.nav.data",
    tabs: ["archive"].map((id) => CONFIG_TAB_BY_ID.get(id as ConfigDialogTab)!),
  },
]
export const PRODUCT_INFO_TABS = ["changelog", "about"].map((id) => CONFIG_TAB_BY_ID.get(id as ConfigDialogTab)!)

export function activePanelBodyID(tab: ConfigDialogTab): string {
  switch (tab) {
    case "general":
      return "generalBody"
    case "appearance":
      return "appearanceBody"
    case "code":
      return "codeConfigBody"
    case "work":
      return "workConfigBody"
    case "expert-squad-install":
      return "expertSquadInstallBody"
    case "expert-squad":
      return "expertSquadBody"
    case "channel":
      return "channelConfigBody"
    case "skill":
      return "skillConfigBody"
    case "mission-skill":
      return "missionSkillBody"
    case "mcp":
      return "mcpConfigBody"
    case "browser-computer":
      return "browserComputerBody"
    case "memory":
      return "memoryBody"
    case "network":
      return "networkBody"
    case "providers":
      return "providersConfigBody"
    case "usage":
      return "usageBody"
    case "scheduled":
      return "scheduledAutomationsBody"
    case "archive":
      return "archiveBody"
    case "changelog":
      return "changelogBody"
    case "about":
      return "aboutBody"
  }
}

export function configTabID(tab: ConfigDialogTab): string {
  return `config-tab-${tab}`
}

export function configPanelID(tab: ConfigDialogTab): string {
  return tab === "channel" ? "channelSection" : `config-panel-${tab}`
}

interface ResizableOptions {
  onStart?: (event: PointerEvent) => boolean | void
  onMove: (dx: number, dy: number, event: PointerEvent) => void
  onEnd?: () => void
}

export function useResizable(opts: ResizableOptions) {
  let cleanupSession: (() => void) | undefined
  let pendingMove: { dx: number; dy: number; event: PointerEvent } | undefined
  let moveFrame = 0

  const cancelPendingMove = () => {
    if (moveFrame) {
      cancelAnimationFrame(moveFrame)
      moveFrame = 0
    }
  }

  const flushPendingMove = () => {
    cancelPendingMove()
    const pending = pendingMove
    pendingMove = undefined
    if (pending) opts.onMove(pending.dx, pending.dy, pending.event)
  }

  const schedulePendingMove = () => {
    if (moveFrame) return
    moveFrame = requestAnimationFrame(() => {
      moveFrame = 0
      flushPendingMove()
    })
  }

  const clearSession = () => {
    if (!cleanupSession) return
    flushPendingMove()
    cleanupSession()
    cleanupSession = undefined
    opts.onEnd?.()
  }

  const startResize = (event: PointerEvent) => {
    clearSession()
    if (opts.onStart?.(event) === false) return
    const startX = event.clientX
    const startY = event.clientY
    const onMove = (moveEvent: PointerEvent) => {
      pendingMove = {
        dx: moveEvent.clientX - startX,
        dy: moveEvent.clientY - startY,
        event: moveEvent,
      }
      schedulePendingMove()
    }
    const onEnd = () => clearSession()
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onEnd)
    window.addEventListener("pointercancel", onEnd)
    cleanupSession = () => {
      cancelPendingMove()
      pendingMove = undefined
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onEnd)
      window.removeEventListener("pointercancel", onEnd)
    }
  }

  onCleanup(clearSession)
  return startResize
}

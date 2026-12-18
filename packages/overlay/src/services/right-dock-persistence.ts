import { projectDirectoryKey } from "../utils/project-directory"
import type { RightDockPanel } from "../store/right-dock"

const STORAGE_PREFIX = "opencorvus.rightDockLayout.v1:"
const MAX_PERSISTED_TABS = 16

export type PersistedStaticPanel =
  | "explorer"
  | "search"
  | "diff"
  | "deliveries"
  | "screenshots"
  | "requirements"
  | "goals"

const RESTORABLE_STATIC_PANELS = new Set<string>([
  "explorer",
  "search",
  "diff",
  "deliveries",
  "screenshots",
  "requirements",
  "goals",
])

export type PersistedRightDockTab =
  | { kind: "panel"; panel: PersistedStaticPanel; pinned?: boolean }
  | { kind: "file"; path: string; pinned?: boolean }
  | { kind: "browser"; url: string; pinned?: boolean }
  | { kind: "terminal"; profileID?: string; pinned?: boolean }

export interface PersistedRightDockLayout {
  version: 1
  open: boolean
  expanded: boolean
  tabs: PersistedRightDockTab[]
  activeKey?: string
}

export function rightDockPersistenceStorageKey(serverUrl: string, directory: string): string | null {
  const trimmed = String(directory || "").trim()
  if (!trimmed) return null
  const dirKey = projectDirectoryKey(trimmed)
  if (!dirKey) return null
  const server = String(serverUrl || "").trim().replace(/\/+$/, "")
  return `${STORAGE_PREFIX}${server}::${dirKey}`
}

export function persistedTabKey(tab: PersistedRightDockTab): string {
  if (tab.kind === "panel") return `panel:${tab.panel}`
  if (tab.kind === "file") return `file:${tab.path}`
  if (tab.kind === "terminal") return `terminal:${tab.profileID || "default"}`
  return `browser:${tab.url}`
}

function sanitizePersistedTab(value: unknown): PersistedRightDockTab | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const item = value as Record<string, unknown>
  const pinned = item.pinned === true ? true : undefined
  if (item.kind === "panel" && typeof item.panel === "string" && RESTORABLE_STATIC_PANELS.has(item.panel)) {
    return { kind: "panel", panel: item.panel as PersistedStaticPanel, ...(pinned ? { pinned } : {}) }
  }
  if (item.kind === "file" && typeof item.path === "string" && item.path.trim()) {
    return { kind: "file", path: item.path, ...(pinned ? { pinned } : {}) }
  }
  if (item.kind === "browser" && typeof item.url === "string" && /^https?:\/\//i.test(item.url.trim())) {
    return { kind: "browser", url: item.url.trim(), ...(pinned ? { pinned } : {}) }
  }
  if (item.kind === "terminal") {
    const profileID = typeof item.profileID === "string" && item.profileID.trim() ? item.profileID.trim() : undefined
    return { kind: "terminal", ...(profileID ? { profileID } : {}), ...(pinned ? { pinned } : {}) }
  }
  return null
}

export function parsePersistedRightDockLayout(raw: string | null | undefined): PersistedRightDockLayout | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.version !== 1) return null
    const rawTabs = Array.isArray(parsed.tabs) ? parsed.tabs : []
    const seen = new Set<string>()
    const tabs: PersistedRightDockTab[] = []
    for (const candidate of rawTabs) {
      const valid = sanitizePersistedTab(candidate)
      if (!valid) continue
      const key = persistedTabKey(valid)
      if (seen.has(key)) continue
      seen.add(key)
      tabs.push(valid)
      if (tabs.length >= MAX_PERSISTED_TABS) break
    }
    const activeKey = typeof parsed.activeKey === "string" && seen.has(parsed.activeKey) ? parsed.activeKey : undefined
    const open = parsed.open === true
    const expanded = open && parsed.expanded === true
    return {
      version: 1,
      open,
      expanded,
      tabs,
      ...(activeKey ? { activeKey } : {}),
    }
  } catch {
    return null
  }
}

export function isRestorableStaticPanel(panel: RightDockPanel): panel is PersistedStaticPanel {
  return RESTORABLE_STATIC_PANELS.has(panel)
}

export function loadPersistedRightDockLayout(
  serverUrl: string,
  directory: string,
  storage: Pick<Storage, "getItem"> | undefined = typeof localStorage !== "undefined" ? localStorage : undefined,
): PersistedRightDockLayout | null {
  const key = rightDockPersistenceStorageKey(serverUrl, directory)
  if (!key || !storage) return null
  try {
    return parsePersistedRightDockLayout(storage.getItem(key))
  } catch {
    return null
  }
}

export function savePersistedRightDockLayout(
  serverUrl: string,
  directory: string,
  layout: PersistedRightDockLayout,
  storage: Pick<Storage, "setItem"> | undefined = typeof localStorage !== "undefined" ? localStorage : undefined,
): boolean {
  const key = rightDockPersistenceStorageKey(serverUrl, directory)
  if (!key || !storage) return false
  try {
    storage.setItem(key, JSON.stringify(layout))
    return true
  } catch {
    return false
  }
}

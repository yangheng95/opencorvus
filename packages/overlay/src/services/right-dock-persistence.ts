import { openBrowserRecord, type BrowserRecord } from "./browser-record-storage"
import { clampSplitRatio, type RightDockPanel, type RightDockTab } from "../store/right-dock"
import type { IconName } from "../components/ui/Icon"
import { projectDirectoryKey } from "../utils/project-directory"
import { parseBrowserDockMode, type BrowserDockMode } from "../utils/browser-dock"

export type PersistedRightDockTab =
  | { kind: "panel"; panel: Exclude<RightDockPanel, "file" | "browser" | "terminal" | "artifact" | "subagent" | "side-chat">; pinned?: boolean }
  | { kind: "file"; path: string; sourceAbsolutePath?: string; pinned?: boolean }
  | { kind: "browser"; url?: string; mode?: BrowserDockMode; taskPreview?: true; pinned?: boolean }
  | { kind: "terminal"; profileID?: string; ptyID?: string; title?: string; pinned?: boolean }
  | { kind: "side-chat"; sessionID: string; pinned?: boolean }
  | { kind: "artifact"; sessionID: string; artifactID: string; title: string; iconName?: IconName; part: unknown; pinned?: boolean }

export interface PersistedRightDockProjectState {
  open: boolean
  expanded: boolean
  activeTabIndex: number
  splitTabIndex?: number
  splitRatio?: number
  tabs: PersistedRightDockTab[]
  updatedAt: number
}

type PersistedRightDockRecords = Record<string, PersistedRightDockProjectState>

const DB_NAME = "opencorvus-right-dock"
const STORE_NAME = "state"
const RECORD_KEY = "projects"
const MAX_PERSISTED_PROJECTS = 40

const RESTORABLE_SINGLETON_PANELS = new Set<string>([
  "explorer",
  "search",
  "diff",
  "problems",
  "deliveries",
  "screenshots",
  "requirements",
  "goals",
])

let recordHandle: Promise<BrowserRecord<PersistedRightDockRecords>> | undefined

function getStorageRecord(): Promise<BrowserRecord<PersistedRightDockRecords>> | null {
  if (typeof indexedDB === "undefined") return null
  if (!recordHandle) {
    const opening = openBrowserRecord<PersistedRightDockRecords>({
      name: DB_NAME,
      store: STORE_NAME,
      key: RECORD_KEY,
      initialValue: () => ({}),
      upgrade: { version: 1, migrate: (records) => parsePersistedRightDockRecords(records) },
    })
    recordHandle = opening
    void opening.catch(() => {
      if (recordHandle === opening) recordHandle = undefined
    })
  }
  return recordHandle
}

export function rightDockPersistenceProjectKey(serverUrl: string, directory: string): string {
  const dir = directory.trim()
  if (!dir) return ""
  const base = serverUrl.trim().replace(/\/+$/, "") || "default"
  return `${base}\u0000${projectDirectoryKey(dir)}`
}

function cloneSerializablePart(value: unknown): unknown {
  if (value === undefined) return undefined
  try {
    const serialized = JSON.stringify(value)
    return serialized === undefined ? undefined : JSON.parse(serialized)
  } catch {
    return undefined
  }
}

export function serializeRightDockSnapshot(input: {
  open: boolean
  expanded: boolean
  activeTabID: string | null
  splitTabID?: string | null
  splitRatio?: number
  tabs: readonly RightDockTab[]
  activeSessionID?: string
  fileTargetForTab: (tabID: string) => { path: string; sourceAbsolutePath?: string; attachment?: unknown } | undefined
  browserUrlForTab: (tabID: string) => string | undefined
  browserModeForTab?: (tabID: string) => BrowserDockMode | undefined
  terminalInfoForTab: (tabID: string) => { profileID?: string; ptyID?: string; title?: string } | undefined
  artifactEntryForTab?: (
    tabID: string,
  ) =>
    | {
        kind: "interactive"
        sessionID: string
        artifactID: string
        title: string
        iconName?: IconName
        part: unknown
      }
    | { kind: "task-resource" }
    | undefined
}): PersistedRightDockProjectState {
  const tabs: PersistedRightDockTab[] = []
  let activeTabIndex = -1
  let splitTabIndex = -1
  const currentSessionID = input.activeSessionID?.trim() || ""

  for (const tab of input.tabs) {
    let persisted: PersistedRightDockTab | null = null
    if (tab.panel === "file") {
      const target = input.fileTargetForTab(tab.id)
      if (target && !target.attachment && target.path) {
        persisted = {
          kind: "file",
          path: target.path,
          ...(target.sourceAbsolutePath ? { sourceAbsolutePath: target.sourceAbsolutePath } : {}),
          ...(tab.pinned ? { pinned: true } : {}),
        }
      }
    } else if (tab.panel === "browser") {
      const url = input.browserUrlForTab(tab.id) ?? tab.initialUrl
      const mode = input.browserModeForTab?.(tab.id) ?? tab.initialBrowserMode
      persisted = {
        kind: "browser",
        ...(url ? { url } : {}),
        ...(mode ? { mode } : {}),
        ...(tab.taskPreview ? { taskPreview: true as const } : {}),
        ...(tab.pinned ? { pinned: true } : {}),
      }
    } else if (tab.panel === "terminal") {
      const info = input.terminalInfoForTab(tab.id)
      const profileID = info?.profileID || tab.profileID
      const ptyID = info?.ptyID || tab.ptyID
      const title = info?.title || tab.title
      persisted = {
        kind: "terminal",
        ...(profileID ? { profileID } : {}),
        ...(ptyID ? { ptyID } : {}),
        ...(title ? { title } : {}),
        ...(tab.pinned ? { pinned: true } : {}),
      }
    } else if (tab.panel === "side-chat" && currentSessionID) {
      persisted = {
        kind: "side-chat",
        sessionID: currentSessionID,
        ...(tab.pinned ? { pinned: true } : {}),
      }
    } else if (tab.panel === "artifact") {
      const entry = input.artifactEntryForTab?.(tab.id)
      const plainPart = entry?.kind === "interactive" ? cloneSerializablePart(entry.part) : undefined
      if (
        entry?.kind === "interactive" &&
        entry.sessionID.trim() &&
        entry.artifactID.trim() &&
        entry.title.trim() &&
        plainPart !== undefined
      ) {
        persisted = {
          kind: "artifact",
          sessionID: entry.sessionID.trim(),
          artifactID: entry.artifactID.trim(),
          title: entry.title,
          ...(entry.iconName ? { iconName: entry.iconName } : {}),
          part: plainPart,
          ...(tab.pinned ? { pinned: true } : {}),
        }
      }
    } else if (RESTORABLE_SINGLETON_PANELS.has(tab.panel)) {
      persisted = {
        kind: "panel",
        panel: tab.panel as Exclude<RightDockPanel, "file" | "browser" | "terminal" | "artifact" | "subagent" | "side-chat">,
        ...(tab.pinned ? { pinned: true } : {}),
      }
    }

    if (persisted) {
      if (tab.id === input.activeTabID) activeTabIndex = tabs.length
      if (input.splitTabID && tab.id === input.splitTabID) splitTabIndex = tabs.length
      tabs.push(persisted)
    }
  }

  const resolvedActiveIndex = activeTabIndex >= 0 ? activeTabIndex : tabs.length > 0 ? 0 : -1
  const resolvedSplitIndex =
    splitTabIndex >= 0 && splitTabIndex !== resolvedActiveIndex ? splitTabIndex : undefined
  const resolvedSplitRatio =
    typeof input.splitRatio === "number" && Number.isFinite(input.splitRatio)
      ? clampSplitRatio(input.splitRatio)
      : undefined

  return {
    open: input.open,
    expanded: input.open && input.expanded,
    activeTabIndex: resolvedActiveIndex,
    ...(resolvedSplitIndex !== undefined ? { splitTabIndex: resolvedSplitIndex } : {}),
    ...(resolvedSplitIndex !== undefined && resolvedSplitRatio !== undefined ? { splitRatio: resolvedSplitRatio } : {}),
    tabs,
    updatedAt: Date.now(),
  }
}

function parsePersistedTab(value: unknown): PersistedRightDockTab | null {
  if (!value || typeof value !== "object") return null
  const item = value as Record<string, unknown>
  const pinned = item.pinned === true ? { pinned: true as const } : {}
  if (item.kind === "panel" && typeof item.panel === "string" && RESTORABLE_SINGLETON_PANELS.has(item.panel)) {
    return {
      kind: "panel",
      panel: item.panel as Exclude<RightDockPanel, "file" | "browser" | "terminal" | "artifact" | "subagent" | "side-chat">,
      ...pinned,
    }
  }
  if (item.kind === "file" && typeof item.path === "string" && item.path.trim()) {
    return {
      kind: "file",
      path: item.path,
      ...(typeof item.sourceAbsolutePath === "string" && item.sourceAbsolutePath.trim()
        ? { sourceAbsolutePath: item.sourceAbsolutePath }
        : {}),
      ...pinned,
    }
  }
  if (item.kind === "browser") {
    const mode = parseBrowserDockMode(item.mode)
    return {
      kind: "browser",
      ...(typeof item.url === "string" && item.url.trim() ? { url: item.url.trim() } : {}),
      ...(mode ? { mode } : {}),
      ...(item.taskPreview === true ? { taskPreview: true as const } : {}),
      ...pinned,
    }
  }
  if (item.kind === "terminal") {
    return {
      kind: "terminal",
      ...(typeof item.profileID === "string" && item.profileID.trim() ? { profileID: item.profileID.trim() } : {}),
      ...(typeof item.ptyID === "string" && item.ptyID.trim() ? { ptyID: item.ptyID.trim() } : {}),
      ...(typeof item.title === "string" && item.title.trim() ? { title: item.title.trim() } : {}),
      ...pinned,
    }
  }
  if (item.kind === "side-chat" && typeof item.sessionID === "string" && item.sessionID.trim()) {
    return {
      kind: "side-chat",
      sessionID: item.sessionID.trim(),
      ...pinned,
    }
  }
  if (
    item.kind === "artifact" &&
    typeof item.sessionID === "string" &&
    item.sessionID.trim() &&
    typeof item.artifactID === "string" &&
    item.artifactID.trim() &&
    typeof item.title === "string" &&
    item.title.trim() &&
    item.part !== undefined
  ) {
    return {
      kind: "artifact",
      sessionID: item.sessionID.trim(),
      artifactID: item.artifactID.trim(),
      title: item.title,
      ...(typeof item.iconName === "string" && item.iconName.trim() ? { iconName: item.iconName.trim() as IconName } : {}),
      part: item.part,
      ...pinned,
    }
  }
  return null
}

export function parsePersistedRightDockProjectState(value: unknown): PersistedRightDockProjectState | null {
  if (!value || typeof value !== "object") return null
  const item = value as Record<string, unknown>
  if (!Array.isArray(item.tabs)) return null
  const tabs: PersistedRightDockTab[] = []
  const indices = new Map<number, number>()
  item.tabs.forEach((raw, index) => {
    const tab = parsePersistedTab(raw)
    if (tab) {
      indices.set(index, tabs.length)
      tabs.push(tab)
    }
  })
  const open = item.open === true
  const expanded = open && item.expanded === true
  const rawIndex = typeof item.activeTabIndex === "number" && Number.isInteger(item.activeTabIndex) ? item.activeTabIndex : -1
  const activeTabIndex = indices.get(rawIndex) ?? (tabs.length > 0 ? 0 : -1)
  const rawSplitIndex = typeof item.splitTabIndex === "number" && Number.isInteger(item.splitTabIndex) ? item.splitTabIndex : -1
  const split = indices.get(rawSplitIndex)
  const splitTabIndex = split !== activeTabIndex ? split : undefined
  const rawSplitRatio =
    typeof item.splitRatio === "number" && Number.isFinite(item.splitRatio)
      ? clampSplitRatio(item.splitRatio)
      : undefined
  const updatedAt = typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : 0
  return {
    open,
    expanded,
    activeTabIndex,
    ...(splitTabIndex !== undefined ? { splitTabIndex } : {}),
    ...(splitTabIndex !== undefined && rawSplitRatio !== undefined ? { splitRatio: rawSplitRatio } : {}),
    tabs,
    updatedAt,
  }
}

export function parsePersistedRightDockRecords(raw: unknown): PersistedRightDockRecords {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const entries: [string, PersistedRightDockProjectState][] = []
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key) continue
    const parsed = parsePersistedRightDockProjectState(value)
    if (parsed) entries.push([key, parsed])
  }
  entries.sort((left, right) => right[1].updatedAt - left[1].updatedAt)
  return Object.fromEntries(entries.slice(0, MAX_PERSISTED_PROJECTS))
}

export async function loadPersistedRightDockProjectState(
  serverUrl: string,
  directory: string,
): Promise<PersistedRightDockProjectState | null> {
  const key = rightDockPersistenceProjectKey(serverUrl, directory)
  if (!key) return null
  const handle = getStorageRecord()
  if (!handle) return null
  try {
    const record = await handle
    const all = parsePersistedRightDockRecords(await record.read())
    return all[key] ?? null
  } catch {
    return null
  }
}

export async function savePersistedRightDockProjectState(
  serverUrl: string,
  directory: string,
  state: PersistedRightDockProjectState,
): Promise<void> {
  const key = rightDockPersistenceProjectKey(serverUrl, directory)
  if (!key) return
  const handle = getStorageRecord()
  if (!handle) return
  try {
    const record = await handle
    await record.write((existing) => {
      const parsed = parsePersistedRightDockRecords(existing)
      const next = parsePersistedRightDockRecords({ ...parsed, [key]: state })
      return { records: next, value: undefined }
    })
  } catch {
    // Storage failures (e.g. private browsing quota) must never break workbench actions.
  }
}

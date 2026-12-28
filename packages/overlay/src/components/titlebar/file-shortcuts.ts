import { matchesHotkey, primaryShortcut } from "../../solid/hotkey"
import { rightDockPanelMeta, type RightDockPanel } from "../right-dock/model"

export type FileShortcutID = "new-window" | "new-chat" | "open-folder" | "close" | "settings" | "quit"

export type FileShortcutDefinition = ReturnType<typeof primaryShortcut>

function fileShortcuts(command?: boolean): Record<FileShortcutID, FileShortcutDefinition> {
  return {
    "new-window": primaryShortcut("n", { command, shift: true }),
    "new-chat": primaryShortcut("n", { command }),
    "open-folder": primaryShortcut("o", { command }),
    close: primaryShortcut("w", { command }),
    settings: primaryShortcut(",", { command }),
    quit: primaryShortcut("q", { command }),
  }
}

export const FILE_SHORTCUTS = fileShortcuts()
const NEW_CHAT_ALTERNATE = primaryShortcut("n", { alt: true })
// AppKit owns these accelerators. The overlay only displays their labels.
export const MACOS_FILE_SHORTCUTS = fileShortcuts(true)

export interface FileShortcutHostOptions {
  nativeMacosMenu: boolean
  webHost: boolean
}

export const WEB_FILE_SHORTCUTS: Record<FileShortcutID, FileShortcutDefinition | null> = {
  "new-window": null,
  "new-chat": NEW_CHAT_ALTERNATE,
  "open-folder": null,
  close: null,
  settings: FILE_SHORTCUTS.settings,
  quit: null,
}

export function resolveFileShortcut(
  id: FileShortcutID,
  options: FileShortcutHostOptions,
): { display: string; aria: string } | null {
  if (options.nativeMacosMenu) return MACOS_FILE_SHORTCUTS[id]
  if (options.webHost) return WEB_FILE_SHORTCUTS[id]
  return FILE_SHORTCUTS[id]
}

export const SEARCH_SHORTCUT = primaryShortcut("g", { command: false })
export const MACOS_SEARCH_SHORTCUT = primaryShortcut("g", { command: true })
export const ZOOM_STEP_PERCENT = 5

export const DOCK_SHORTCUTS = {
  toggle: primaryShortcut("b", { alt: true }),
  expand: primaryShortcut("m", { alt: true }),
  reopen: primaryShortcut("t", { alt: true }),
  evolution: primaryShortcut("e", { alt: true }),
}

export function dockPanelShortcut(id: RightDockPanel) {
  const binding = rightDockPanelMeta(id).shortcut
  // The terminal is explicitly Control-only, including on macOS.
  if (!binding || id === "terminal") return binding
  const parts = binding.split("+")
  return primaryShortcut(parts.pop()!, { shift: parts.includes("Shift"), alt: parts.includes("Alt") }).display
}

export function fileShortcutIDForEvent(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">,
  options?: Partial<FileShortcutHostOptions>,
): FileShortcutID | null {
  // The browser reserves the primary chord. AppKit handles every menu accelerator
  // on macOS, leaving just the alternate New Chat chord to the renderer.
  if (!options?.webHost && matchesHotkey(NEW_CHAT_ALTERNATE, event)) return "new-chat"
  if (options?.nativeMacosMenu) return null
  const table = options?.webHost ? WEB_FILE_SHORTCUTS : FILE_SHORTCUTS
  const entry = (Object.entries(table) as Array<[FileShortcutID, FileShortcutDefinition | null]>).find(
    ([, shortcut]) => shortcut !== null && matchesHotkey(shortcut, event),
  )
  return entry?.[0] ?? null
}

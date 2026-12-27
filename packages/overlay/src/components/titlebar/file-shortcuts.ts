export type FileShortcutID = "new-window" | "new-chat" | "quick-chat" | "open-folder" | "close" | "settings" | "quit"

export interface FileShortcutDefinition {
  key: string
  ctrl: boolean
  alt: boolean
  shift: boolean
  display: string
  aria: string
}

export const FILE_SHORTCUTS: Record<FileShortcutID, FileShortcutDefinition> = {
  "new-window": { key: "n", ctrl: true, alt: false, shift: true, display: "Ctrl+Shift+N", aria: "Control+Shift+N" },
  "new-chat": { key: "n", ctrl: true, alt: false, shift: false, display: "Ctrl+N", aria: "Control+N" },
  "quick-chat": { key: "n", ctrl: true, alt: true, shift: false, display: "Alt+Ctrl+N", aria: "Alt+Control+N" },
  "open-folder": { key: "o", ctrl: true, alt: false, shift: false, display: "Ctrl+O", aria: "Control+O" },
  close: { key: "w", ctrl: true, alt: false, shift: false, display: "Ctrl+W", aria: "Control+W" },
  settings: { key: ",", ctrl: true, alt: false, shift: false, display: "Ctrl+,", aria: "Control+," },
  quit: { key: "q", ctrl: true, alt: false, shift: false, display: "Ctrl+Q", aria: "Control+Q" },
}

/* The macOS build keeps AppKit's application menu, and that menu owns the real
 * accelerators. The in-window menubar mirrors this build's own Ctrl bindings
 * everywhere else, so on macOS it has to quote the Command bindings AppKit
 * actually installs instead. */
export const MACOS_FILE_SHORTCUTS: Record<FileShortcutID, { display: string; aria: string }> = {
  "new-window": { display: "⇧⌘N", aria: "Meta+Shift+N" },
  "new-chat": { display: "⌘N", aria: "Meta+N" },
  "quick-chat": { display: "⌥⌘N", aria: "Alt+Meta+N" },
  "open-folder": { display: "⌘O", aria: "Meta+O" },
  close: { display: "⌘W", aria: "Meta+W" },
  settings: { display: "⌘,", aria: "Meta+," },
  quit: { display: "⌘Q", aria: "Meta+Q" },
}

export interface FileShortcutHostOptions {
  nativeMacosMenu: boolean
  webHost: boolean
}

export const WEB_FILE_SHORTCUTS: Record<FileShortcutID, FileShortcutDefinition | null> = {
  "new-window": null,
  "new-chat": { key: "n", ctrl: true, alt: true, shift: false, display: "Ctrl+Alt+N", aria: "Control+Alt+N" },
  "quick-chat": { key: "n", ctrl: true, alt: true, shift: false, display: "Ctrl+Alt+N", aria: "Control+Alt+N" },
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

export const SEARCH_SHORTCUT = { key: "g", display: "Ctrl+G", aria: "Control+G" }
export const MACOS_SEARCH_SHORTCUT = { display: "⌘G", aria: "Meta+G" }
export const ZOOM_STEP_PERCENT = 5

export function fileShortcutIDForEvent(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">,
  options?: { webHost?: boolean },
): FileShortcutID | null {
  const key = event.key.toLowerCase()
  const table = options?.webHost ? WEB_FILE_SHORTCUTS : FILE_SHORTCUTS
  const entry = (Object.entries(table) as Array<[FileShortcutID, FileShortcutDefinition | null]>).find(
    ([, shortcut]) =>
      shortcut !== null &&
      shortcut.key === key &&
      shortcut.ctrl === event.ctrlKey &&
      shortcut.alt === event.altKey &&
      shortcut.shift === event.shiftKey &&
      !event.metaKey,
  )
  return entry?.[0] ?? null
}

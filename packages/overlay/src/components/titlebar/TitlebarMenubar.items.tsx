import { type JSX, Show } from "solid-js"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import { formatErrorSummary } from "../../utils/error-details"
import { t } from "../../utils/i18n"
import { Menubar } from "../ui/Menubar"

export type MenuID = "file" | "edit" | "view" | "help"
export type FileShortcutID = "new-window" | "new-chat" | "quick-chat" | "open-folder" | "close" | "settings" | "exit"

export type MenuDef = {
  id: MenuID
  label: string
  compact: string
  accessKey: string
}

export const MENU_IDS: MenuID[] = ["file", "edit", "view", "help"]
export const MENU_ACCESS_KEYS: Record<MenuID, string> = {
  file: "f",
  edit: "e",
  view: "v",
  help: "h",
}

interface FileShortcutDefinition {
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
  exit: { key: "q", ctrl: true, alt: false, shift: false, display: "Ctrl+Q", aria: "Control+Q" },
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
  exit: { display: "⌘Q", aria: "Meta+Q" },
}

export const SEARCH_SHORTCUT = { key: "g", display: "Ctrl+G", aria: "Control+G" }
export const MACOS_SEARCH_SHORTCUT = { display: "⌘G", aria: "Meta+G" }
export const ZOOM_STEP_PERCENT = 5

export function fileShortcutIDForEvent(event: KeyboardEvent): FileShortcutID | null {
  const key = event.key.toLowerCase()
  const entry = (Object.entries(FILE_SHORTCUTS) as Array<[FileShortcutID, FileShortcutDefinition]>).find(
    ([, shortcut]) =>
      shortcut.key === key &&
      shortcut.ctrl === event.ctrlKey &&
      shortcut.alt === event.altKey &&
      shortcut.shift === event.shiftKey &&
      !event.metaKey,
  )
  return entry?.[0] ?? null
}

export function menuIDForAccessKey(key: string): MenuID | null {
  const normalized = key.toLowerCase()
  return MENU_IDS.find((id) => MENU_ACCESS_KEYS[id] === normalized) ?? null
}

export function menuActionErrorMessage(error: unknown): string {
  return formatErrorSummary(error)
}

export function hasForegroundDialog(): boolean {
  // The command palette owns global navigation; other dialogs own their form input.
  return document.querySelector(".dialog:not(#commandPaletteDialog)") !== null
}

export function runTitlebarAction(label: string, action: () => void | Promise<void>): void {
  try {
    void Promise.resolve(action()).catch((error) => {
      if (error instanceof DOMException && error.name === "AbortError") return
      reportError({
        id: `titlebar-menu:${label}`,
        title: t("common.error"),
        message: menuActionErrorMessage(error),
        details: formatErrorDetails(error),
      })
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return
    reportError({
      id: `titlebar-menu:${label}`,
      title: t("common.error"),
      message: menuActionErrorMessage(error),
      details: formatErrorDetails(error),
    })
  }
}

export function runTitlebarMenuAction(label: string, action: () => void | Promise<void>): void {
  if (!hasForegroundDialog()) runTitlebarAction(label, action)
}

export function MenuItem(props: {
  children: JSX.Element
  onClick: () => void | Promise<void>
  meta?: string
  ariaLabel?: string
  disabled?: boolean
  testid?: string
  ariaKeyShortcuts?: string
  opensDialog?: boolean
}) {
  const childrenTitle = () => (typeof props.children === "string" ? props.children : undefined)
  const accessibleLabel = () => props.ariaLabel || childrenTitle() || props.meta
  return (
    <Menubar.Item
      as="button"
      type="button"
      class="titlebar-menubar-item"
      disabled={props.disabled}
      closeOnSelect={!props.opensDialog}
      data-testid={props.testid}
      aria-label={accessibleLabel()}
      aria-keyshortcuts={props.ariaKeyShortcuts}
      aria-haspopup={props.opensDialog ? "dialog" : undefined}
      onSelect={() => runTitlebarMenuAction(accessibleLabel() || "menu-item", props.onClick)}
    >
      <span class="titlebar-menubar-item-title">{props.children}</span>
      <Show when={props.meta}>
        <span class="titlebar-menubar-item-meta">{props.meta}</span>
      </Show>
    </Menubar.Item>
  )
}

export function MenuGroup(props: { title: string; children: JSX.Element }) {
  return (
    <Menubar.Group class="titlebar-menubar-group">
      <Menubar.GroupLabel class="titlebar-menubar-group-title oc-section-heading">{props.title}</Menubar.GroupLabel>
      {props.children}
    </Menubar.Group>
  )
}

export function MenuSeparator() {
  return <Menubar.Separator />
}

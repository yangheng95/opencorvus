import { type JSX, Show } from "solid-js"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import { formatErrorSummary } from "../../utils/error-details"
import { t } from "../../utils/i18n"
import { Menubar } from "../ui/Menubar"
import {
  FILE_SHORTCUTS,
  MACOS_FILE_SHORTCUTS,
  WEB_FILE_SHORTCUTS,
  SEARCH_SHORTCUT,
  MACOS_SEARCH_SHORTCUT,
  ZOOM_STEP_PERCENT,
  resolveFileShortcut,
  fileShortcutIDForEvent,
  type FileShortcutDefinition,
  type FileShortcutHostOptions,
  type FileShortcutID,
} from "./file-shortcuts"

export {
  FILE_SHORTCUTS,
  MACOS_FILE_SHORTCUTS,
  WEB_FILE_SHORTCUTS,
  SEARCH_SHORTCUT,
  MACOS_SEARCH_SHORTCUT,
  ZOOM_STEP_PERCENT,
  resolveFileShortcut,
  fileShortcutIDForEvent,
  type FileShortcutDefinition,
  type FileShortcutHostOptions,
  type FileShortcutID,
}

export type MenuID = "file" | "edit" | "view" | "help"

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

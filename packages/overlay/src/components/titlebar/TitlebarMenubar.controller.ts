import { createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { settingsStore, setSettingsStore, saveSettings } from "../../store/settings"
import { setRightDockExpanded } from "../../store/right-dock"
import { applyLocalePreference } from "../../services/locale-preference"
import { applyThemePreference } from "../../services/theme-preference"
import { applyZoomPreference } from "../../services/zoom-preference"
import { openDocumentationEntry } from "../../services/documentation"
import { dismissOpenFloatingLayers, openConfigDialog } from "../../services/config-dialog-control"
import { toggleDevtools } from "../../services/theme"
import { themeOptionsForCurrentHost } from "../../services/theme-registry"
import { browseDirectory, closeProject } from "../../services/workspace"
import { confirmOverlayWindowClose } from "../../services/native-window-lifecycle"
import { getHostTransport } from "../../services/host-transport-runtime"
import {
  installNativeMenuListener, receivesNativeMenuActions, type NativeMenuActionID, usesNativeMacosMenu,
} from "../../services/native-menu"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import { localeOptions, localeTag, t } from "../../utils/i18n"
import { isImeKeyboardEvent } from "../../utils/keyboard"
import { dismissBackgroundTooltips } from "../ui/Tooltip"
import {
  type MenuID, type FileShortcutID, type MenuDef, MENU_IDS, MENU_ACCESS_KEYS, resolveFileShortcut,
  SEARCH_SHORTCUT, MACOS_SEARCH_SHORTCUT, ZOOM_STEP_PERCENT, fileShortcutIDForEvent,
  menuIDForAccessKey, menuActionErrorMessage, hasForegroundDialog, runTitlebarMenuAction,
} from "./TitlebarMenubar.items"

export function createTitlebarMenubar(props: { onNewChat: () => Promise<void> }) {
  const [openMenu, updateMenu] = createSignal<MenuID | null>(null)
  let menuOccurrence = 0
  function setOpenMenu(id: MenuID | null) {
    menuOccurrence++
    updateMenu(id)
    if (id !== null) {
      dismissBackgroundTooltips(document.getElementById(`titlebar-menu-${id}`))
    }
  }
  const [autoFocusMenu, setAutoFocusMenu] = createSignal(false)
  const [zoomOpen, setZoomOpen] = createSignal(false)
  let disposed = false
  let pointerDriftInProgress = false
  let explicitActivationInProgress = false
  let explicitActivationTimer: ReturnType<typeof setTimeout> | undefined
  let docsFocusFrame: number | undefined
  let menubarRootCleanup: (() => void) | undefined
  onCleanup(() => {
    disposed = true
    menubarRootCleanup?.()
    menubarRootCleanup = undefined
    if (explicitActivationTimer !== undefined) clearTimeout(explicitActivationTimer)
    if (docsFocusFrame !== undefined) cancelAnimationFrame(docsFocusFrame)
  })
  let altPressedOnly = false
  const hostTransport = getHostTransport()
  const hostCapabilities = hostTransport.capabilities
  const nativeCommands = hostCapabilities.nativeCommands
  const nativeMacosMenu = usesNativeMacosMenu(__OPENCORVUS_BUILD_PLATFORM__, hostTransport.kind)
  const webHost = hostTransport.kind === "browser"
  const nextLocale = createMemo(() => localeOptions().find((option) => option.value !== settingsStore.locale))

  async function switchLanguage(): Promise<void> {
    const occurrence = ++menuOccurrence
    const target = nextLocale()
    try {
      if (target) await applyLocalePreference(target.value)
    } finally {
      if (!disposed && menuOccurrence === occurrence) closeMenu()
    }
  }

  function shortcut(id: FileShortcutID): { display: string; aria: string } | null {
    return resolveFileShortcut(id, { nativeMacosMenu, webHost })
  }

  function searchShortcut(): { display: string; aria: string } {
    return nativeMacosMenu ? MACOS_SEARCH_SHORTCUT : SEARCH_SHORTCUT
  }

  const menus = createMemo<MenuDef[]>(() => [
    { id: "file", label: t("titlebar.menu.file"), compact: "F", accessKey: MENU_ACCESS_KEYS.file },
    { id: "edit", label: t("titlebar.menu.edit"), compact: "E", accessKey: MENU_ACCESS_KEYS.edit },
    { id: "view", label: t("titlebar.menu.view"), compact: "V", accessKey: MENU_ACCESS_KEYS.view },
    { id: "help", label: t("titlebar.menu.help"), compact: "H", accessKey: MENU_ACCESS_KEYS.help },
  ])

  function closeMenu() {
    setAutoFocusMenu(false)
    setOpenMenu(null)
  }

  // Kobalte moves the menubar to whichever trigger the pointer or the focus lands on as soon as the
  // menubar carries a value, and this menubar stays controlled with `null` — never `undefined` — while
  // closed, so that guard can never turn the drift off on its own. Mark the drift so a closed menubar
  // ignores passive hover/focus, while explicit pointer/keyboard activation clears any in-flight drift
  // flag so the first click on a trigger is never swallowed by its own preceding hover or focus event.
  function markExplicitActivation(): void {
    pointerDriftInProgress = false
    explicitActivationInProgress = true
    if (explicitActivationTimer !== undefined) clearTimeout(explicitActivationTimer)
    explicitActivationTimer = setTimeout(() => {
      explicitActivationTimer = undefined
      explicitActivationInProgress = false
    }, 0)
  }

  function markPointerDrift(): void {
    if (explicitActivationInProgress) return
    pointerDriftInProgress = true
    queueMicrotask(() => {
      pointerDriftInProgress = false
    })
  }

  function handleMenuValueChange(value: string | null | undefined) {
    if (value && MENU_IDS.includes(value as MenuID)) {
      if (openMenu() === null && pointerDriftInProgress) return
      setAutoFocusMenu(true)
      setOpenMenu(value as MenuID)
      return
    }
    closeMenu()
  }

  function findMenuTrigger(id: MenuID): HTMLButtonElement | null {
    const trigger = document.querySelector<HTMLButtonElement>(`[data-menu-trigger="${id}"]`)
    return trigger?.isConnected ? trigger : null
  }

  function focusTrigger(id: MenuID) {
    findMenuTrigger(id)?.focus()
  }

  function focusInitialMenuItem(id: MenuID, edge: "first" | "last" = "first") {
    queueMicrotask(() => {
      if (disposed || openMenu() !== id) return
      const menu = document.getElementById(`titlebar-menu-${id}`)
      if (!menu?.isConnected) return
      const selector = '[role="menuitemradio"]:not([aria-disabled="true"]), [role="menuitem"]:not([aria-disabled="true"])'
      const items = [...menu.querySelectorAll<HTMLElement>(selector)]
      const checkedRadio =
        edge === "first"
          ? menu.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]:not([aria-disabled="true"])')
          : null
      const targetItem = checkedRadio ?? (edge === "last" ? items.at(-1) : items[0])
      if (targetItem?.isConnected) targetItem.focus()
    })
  }

  function openFromKeyboard(id: MenuID) {
    setAutoFocusMenu(true)
    setOpenMenu(id)
    focusInitialMenuItem(id)
  }

  function openConfig(section: string): Promise<void> {
    closeMenu()
    return openConfigDialog(section)
  }

  async function openDocumentation(id: "quickstart" | "sdk") {
    const occurrence = ++menuOccurrence
    const focus = document.activeElement
    try {
      const opened = await openDocumentationEntry(id, settingsStore.locale)
      if (!opened) throw new Error(t("common.error"))
    } catch (error) {
      reportError({
        id: `titlebar:documentation:${id}`,
        title: t("common.error"),
        message: t(id === "sdk" ? "titlebar.sdk" : "titlebar.docs"),
        details: formatErrorDetails(error),
      })
    } finally {
      if (!disposed && occurrence === menuOccurrence && openMenu() === "help" && document.activeElement === focus) {
        closeMenu()
        const closed = menuOccurrence
        if (docsFocusFrame !== undefined) cancelAnimationFrame(docsFocusFrame)
        docsFocusFrame = requestAnimationFrame(() => {
          docsFocusFrame = undefined
          if (!disposed && closed === menuOccurrence && (document.activeElement === focus || document.activeElement === document.body))
            findMenuTrigger("help")?.focus()
        })
      }
    }
  }

  async function openDevtools() {
    const occurrence = ++menuOccurrence
    try {
      await toggleDevtools()
    } finally {
      if (!disposed && menuOccurrence === occurrence) closeMenu()
    }
  }

  function deferClose(id: MenuID) {
    const occurrence = menuOccurrence
    queueMicrotask(() => {
      if (!disposed && occurrence === menuOccurrence && openMenu() === id) closeMenu()
    })
  }

  function openLogs() {
    window.dispatchEvent(new CustomEvent("oc:open-logs"))
    closeMenu()
  }

  async function setTheme(value: string) {
    await applyThemePreference(value)
  }

  async function setZoomPercent(value: number) {
    await applyZoomPreference(value / 100)
  }

  async function resetLayout() {
    const occurrence = ++menuOccurrence
    setRightDockExpanded(false)
    setSettingsStore({
      sidebarWidth: null,
      sidebarCollapsed: false,
      rightDockWidth: null,
    })
    try {
      await saveSettings({ fields: ["sidebarWidth", "sidebarCollapsed", "rightDockWidth"] })
    } finally {
      if (!disposed && menuOccurrence === occurrence) closeMenu()
    }
  }

  async function startNewChat() {
    closeMenu()
    await props.onNewChat()
  }

  async function openFolder() {
    const occurrence = ++menuOccurrence
    try {
      await browseDirectory()
    } finally {
      if (!disposed && menuOccurrence === occurrence) closeMenu()
    }
  }

  async function closeCurrentProject() {
    const occurrence = ++menuOccurrence
    try {
      await closeProject()
    } finally {
      if (!disposed && menuOccurrence === occurrence) closeMenu()
    }
  }

  async function openNewWindow() {
    closeMenu()
    if (nativeCommands["window.new"]) {
      await hostTransport.native({ kind: "window.new" })
      return
    }
    window.open(window.location.href, "_blank", "noopener")
  }

  function openSearch() {
    closeMenu()
    dismissOpenFloatingLayers()
    window.dispatchEvent(new CustomEvent("oc:open-command-palette"))
  }

  function requestQuit() {
    closeMenu()
    return confirmOverlayWindowClose("application")
  }

  const fileShortcutActions: Record<FileShortcutID, () => void | Promise<void>> = {
    "new-window": openNewWindow,
    "new-chat": startNewChat,
    "open-folder": openFolder,
    close: closeCurrentProject,
    settings: () => openConfig("general"),
    quit: requestQuit,
  }

  const nativeMenuActions: Record<NativeMenuActionID, () => void | Promise<void>> = {
    "native-menu:settings": () => openConfig("general"),
    "native-menu:quit": requestQuit,
    "native-menu:new-window": openNewWindow,
    "native-menu:new-chat": startNewChat,
    "native-menu:open-folder": openFolder,
    "native-menu:close-project": closeCurrentProject,
    "native-menu:search": openSearch,
    "native-menu:providers": () => openConfig("providers"),
    "native-menu:theme-system": () => setTheme("system"),
    "native-menu:theme-light": () => setTheme("light"),
    "native-menu:theme-dark": () => setTheme("dark"),
    "native-menu:toggle-locale": switchLanguage,
    "native-menu:zoom-in": () => setZoomPercent(zoomPercent() + ZOOM_STEP_PERCENT),
    "native-menu:zoom-out": () => setZoomPercent(zoomPercent() - ZOOM_STEP_PERCENT),
    "native-menu:zoom-reset": () => setZoomPercent(100),
    "native-menu:reset-layout": resetLayout,
    "native-menu:docs": () => openDocumentation("quickstart"),
    "native-menu:sdk": () => openDocumentation("sdk"),
    "native-menu:logs": openLogs,
    "native-menu:devtools": toggleDevtools,
  }

  onMount(() => {
    // Tray requests use the same renderer listener on every desktop platform.
    if (receivesNativeMenuActions(hostTransport.kind)) {
      let disposed = false
      let unlisten: (() => void) | undefined
      void installNativeMenuListener((action) => runTitlebarMenuAction(action, nativeMenuActions[action]))
        .then((dispose) => {
          if (disposed) dispose()
          else unlisten = dispose
        })
        .catch((error) => {
          reportError({
            id: "native-menu:listener",
            title: t("common.error"),
            message: menuActionErrorMessage(error),
            details: formatErrorDetails(error),
          })
        })
      onCleanup(() => {
        disposed = true
        unlisten?.()
      })
    }
    // Editors and file rows may consume the rest of an Alt chord before it
    // bubbles to the menu. Observe the gesture without handling the action.
    const cancelBareAlt = (event: KeyboardEvent | PointerEvent) => {
      if (event instanceof KeyboardEvent && event.key === "Alt") return
      altPressedOnly = false
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeKeyboardEvent(event)) return
      const shortcutID = fileShortcutIDForEvent(event, { webHost, nativeMacosMenu })
      if (nativeMacosMenu && !shortcutID) return
      const searchRequested =
        event.key.toLowerCase() === SEARCH_SHORTCUT.key && event.ctrlKey &&
        !event.metaKey && !event.altKey && !event.shiftKey
      if (hasForegroundDialog()) {
        const menuAccessRequested = event.key === "Alt" || (
          event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
          menuIDForAccessKey(event.key) !== null
        )
        if (shortcutID || searchRequested || menuAccessRequested) event.preventDefault()
        altPressedOnly = false
        return
      }
      if (searchRequested) {
        event.preventDefault()
        altPressedOnly = false
        runTitlebarMenuAction(SEARCH_SHORTCUT.display, openSearch)
        return
      }
      if (shortcutID) {
        if (shortcutID === "open-folder" && !nativeCommands["workspace.pickDir"]) return
        if (shortcutID === "quit" && !nativeCommands["window.quit"]) return
        event.preventDefault()
        altPressedOnly = false
        if (shortcutID === "close" && !settingsStore.directory) return
        const resolved = shortcut(shortcutID)
        if (!resolved) return
        runTitlebarMenuAction(resolved.display, fileShortcutActions[shortcutID])
        return
      }
      if (event.key === "Alt" && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        if (!event.repeat) altPressedOnly = true
        event.preventDefault()
        return
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        const id = menuIDForAccessKey(event.key)
        altPressedOnly = false
        if (id) {
          event.preventDefault()
          openFromKeyboard(id)
          return
        }
        if (openMenu()) closeMenu()
        return
      } else if (event.key !== "Alt") {
        altPressedOnly = false
      }
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (hasForegroundDialog()) {
        if (event.key === "Alt") event.preventDefault()
        altPressedOnly = false
        return
      }
      if (event.key !== "Alt" || !altPressedOnly) return
      altPressedOnly = false
      event.preventDefault()
      const current = openMenu()
      if (current) {
        closeMenu()
        focusTrigger(current)
      } else {
        focusTrigger("file")
      }
    }
    document.addEventListener("keydown", onKeyDown)
    if (!nativeMacosMenu) {
      document.addEventListener("keydown", cancelBareAlt, true)
      document.addEventListener("pointerdown", cancelBareAlt, true)
      document.addEventListener("keyup", onKeyUp)
    }
    onCleanup(() => {
      document.removeEventListener("keydown", onKeyDown)
      document.removeEventListener("keydown", cancelBareAlt, true)
      document.removeEventListener("pointerdown", cancelBareAlt, true)
      document.removeEventListener("keyup", onKeyUp)
    })
  })

  const zoomPercent = createMemo(() => Math.round(settingsStore.zoom * 100))
  const formatPercent = createMemo(() => new Intl.NumberFormat(localeTag(), { style: "percent" }))
  const zoomText = () => formatPercent().format(zoomPercent() / 100)
  const themeOptions = themeOptionsForCurrentHost()

  return {
    openMenu, autoFocusMenu, setAutoFocusMenu, zoomOpen, setZoomOpen, nativeCommands, nextLocale,
    switchLanguage, shortcut, searchShortcut, menus, closeMenu, markExplicitActivation, markPointerDrift,
    handleMenuValueChange, findMenuTrigger, focusTrigger, focusInitialMenuItem, openConfig,
    openDocumentation, openDevtools, deferClose, openLogs, setTheme, setZoomPercent, resetLayout,
    startNewChat, openFolder, closeCurrentProject, openNewWindow, openSearch, requestQuit, zoomPercent,
    zoomText, themeOptions,
    get menubarRootCleanup() { return menubarRootCleanup },
    set menubarRootCleanup(value: typeof menubarRootCleanup) { menubarRootCleanup = value },
  }
}

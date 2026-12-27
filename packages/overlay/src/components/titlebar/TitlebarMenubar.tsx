import { For, Show, batch, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { Portal } from "solid-js/web"
import { settingsStore, setSettingsStore, saveSettings } from "../../store/settings"
import { setRightDockExpanded } from "../../store/right-dock"
import { applyLocalePreference } from "../../services/locale-preference"
import { applyThemePreference } from "../../services/theme-preference"
import { applyZoomPreference } from "../../services/zoom-preference"
import { openDocumentationEntry } from "../../services/documentation"
import { openConfigDialog } from "../../services/config-dialog-control"
import { MAX_UI_ZOOM, MIN_UI_ZOOM, toggleDevtools } from "../../services/theme"
import { themeOptionsForCurrentHost } from "../../services/theme-registry"
import { browseDirectory, closeProject } from "../../services/workspace"
import { confirmOverlayWindowClose } from "../../services/native-window-lifecycle"
import { getHostTransport } from "../../services/host-transport-runtime"
import { installNativeMenuListener, receivesNativeMenuActions, type NativeMenuActionID, usesNativeMacosMenu } from "../../services/native-menu"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import { formatErrorSummary } from "../../utils/error-details"
import { localeOptions, localeTag, t } from "../../utils/i18n"
import { isImeKeyboardEvent } from "../../utils/keyboard"
import { Button } from "../ui/Button"
import { Dialog } from "../ui/Dialog"
import { Icon } from "../ui/Icon"
import { Menubar } from "../ui/Menubar"
import { Slider } from "../ui/Slider"
import {
  type MenuID, type FileShortcutID, type MenuDef, MENU_IDS, MENU_ACCESS_KEYS, FILE_SHORTCUTS,
  MACOS_FILE_SHORTCUTS, SEARCH_SHORTCUT, MACOS_SEARCH_SHORTCUT, ZOOM_STEP_PERCENT, fileShortcutIDForEvent,
  menuIDForAccessKey, menuActionErrorMessage, hasForegroundDialog, runTitlebarAction, runTitlebarMenuAction,
  MenuItem, MenuGroup, MenuSeparator,
} from "./TitlebarMenubar.items"

export function TitlebarMenubar(props: { onNewChat: () => Promise<void> }) {
  const [openMenu, updateMenu] = createSignal<MenuID | null>(null)
  let menuOccurrence = 0
  function setOpenMenu(id: MenuID | null) {
    menuOccurrence++
    updateMenu(id)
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
  const nextLocale = createMemo(() => localeOptions().find((option) => option.value !== settingsStore.locale))

  async function switchLanguage(): Promise<void> {
    const target = nextLocale()
    try {
      if (target) await applyLocalePreference(target.value)
    } finally {
      closeMenu()
    }
  }

  function shortcut(id: FileShortcutID): { display: string; aria: string } {
    return nativeMacosMenu ? MACOS_FILE_SHORTCUTS[id] : FILE_SHORTCUTS[id]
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
      if (!opened) throw new Error(`Host did not open documentation entry: ${id}`)
    } catch (error) {
      reportError({
        id: `titlebar:documentation:${id}`,
        title: t("common.error"),
        message: formatErrorSummary(error),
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
    setRightDockExpanded(false)
    setSettingsStore({
      sidebarWidth: null,
      sidebarCollapsed: false,
      rightDockWidth: null,
    })
    try {
      await saveSettings({ fields: ["sidebarWidth", "sidebarCollapsed", "rightDockWidth"] })
    } finally {
      closeMenu()
    }
  }

  async function startNewChat() {
    closeMenu()
    await props.onNewChat()
  }

  async function openFolder() {
    try {
      await browseDirectory()
    } finally {
      closeMenu()
    }
  }

  async function closeCurrentProject() {
    try {
      await closeProject()
    } finally {
      closeMenu()
    }
  }

  function openNewWindow() {
    window.open(window.location.href, "_blank", "noopener")
    closeMenu()
  }

  function openSearch() {
    closeMenu()
    window.dispatchEvent(new CustomEvent("oc:open-command-palette"))
  }

  function requestQuit() {
    closeMenu()
    return confirmOverlayWindowClose()
  }

  const fileShortcutActions: Record<FileShortcutID, () => void | Promise<void>> = {
    "new-window": openNewWindow,
    "new-chat": startNewChat,
    "quick-chat": startNewChat,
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
    "native-menu:quick-chat": startNewChat,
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
    // AppKit owns the macOS accelerators.
    if (nativeMacosMenu) return

    const onKeyDown = (event: KeyboardEvent) => {
      // A child editor can consume an Alt chord. Its keydown still means this
      // is no longer a bare Alt press when the modifier is released.
      if (event.key !== "Alt") altPressedOnly = false
      if (event.defaultPrevented || isImeKeyboardEvent(event)) return
      const shortcutID = fileShortcutIDForEvent(event)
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
        runTitlebarMenuAction(FILE_SHORTCUTS[shortcutID].display, fileShortcutActions[shortcutID])
        return
      }
      if (event.key === "Alt" && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        altPressedOnly = true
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
    document.addEventListener("keyup", onKeyUp)
    onCleanup(() => {
      document.removeEventListener("keydown", onKeyDown)
      document.removeEventListener("keyup", onKeyUp)
    })
  })

  const zoomPercent = createMemo(() => Math.round(settingsStore.zoom * 100))
  const formatPercent = createMemo(() => new Intl.NumberFormat(localeTag(), { style: "percent" }))
  const zoomText = () => formatPercent().format(zoomPercent() / 100)
  const themeOptions = themeOptionsForCurrentHost()

  return (
    /* OpenCorvus is the visible product brand, so this menubar landmark keeps the literal brand label. */
    <Menubar.Root
      ref={(rootEl: HTMLElement) => {
        menubarRootCleanup?.()
        const onClosedArrow = (event: KeyboardEvent) => {
          if (
            openMenu() !== null ||
            isImeKeyboardEvent(event) ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            (event.key !== "ArrowRight" && event.key !== "ArrowLeft")
          ) {
            return
          }
          const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-menu-trigger]") : null
          const currentID = target?.dataset.menuTrigger as MenuID | undefined
          if (!currentID) return
          const currentIdx = MENU_IDS.indexOf(currentID)
          if (currentIdx < 0) return
          event.preventDefault()
          event.stopImmediatePropagation()
          const step = event.key === "ArrowRight" ? 1 : -1
          const nextID = MENU_IDS[(currentIdx + step + MENU_IDS.length) % MENU_IDS.length]!
          markPointerDrift()
          focusTrigger(nextID)
        }
        rootEl.addEventListener("keydown", onClosedArrow, true)
        menubarRootCleanup = () => rootEl.removeEventListener("keydown", onClosedArrow, true)
      }}
      class="titlebar-menubar"
      aria-label="OpenCorvus"
      data-no-drag="true"
      value={openMenu()}
      onValueChange={handleMenuValueChange}
      autoFocusMenu={autoFocusMenu()}
      onAutoFocusMenuChange={setAutoFocusMenu}
    >
      <For each={menus()}>
        {(menu) => (
          <Menubar.Menu
            value={menu.id}
            placement="bottom-start"
            gutter={7}
            fitViewport
            slide={false}
            flip={false}
            onOpenChange={(isOpen) => {
              if (isOpen) return
              // Kobalte closes a Menubar.Menu on Escape or item selection without calling
              // Menubar.closeMenu(), leaving controlled `openMenu()` stale. Defer to a
              // microtask so synchronous ArrowLeft/ArrowRight menu handoffs update
              // `openMenu()` first and are never clobbered.
              queueMicrotask(() => {
                if (openMenu() === menu.id) closeMenu()
              })
            }}
          >
            <div class="titlebar-menubar-slot">
              <Menubar.Trigger
                as={Button}
                type="button"
                variant="ghost"
                size="sm"
                tone="neutral"
                data-ui="titlebar-menubar-trigger"
                data-menu-trigger={menu.id}
                data-compact={menu.compact}
                data-access-key={menu.accessKey}
                aria-label={menu.label}
                aria-keyshortcuts={`Alt+${menu.accessKey.toUpperCase()}`}
                onPointerDown={(event) => {
                  if (event.button === 0) markExplicitActivation()
                }}
                onClick={markExplicitActivation}
                onKeyDown={(event) => {
                  if (
                    event.defaultPrevented ||
                    isImeKeyboardEvent(event) ||
                    event.altKey ||
                    event.ctrlKey ||
                    event.metaKey ||
                    event.shiftKey
                  ) {
                    return
                  }
                  if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown" || event.key === "ArrowUp") {
                    markExplicitActivation()
                    if (openMenu() === menu.id && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                      event.preventDefault()
                      focusInitialMenuItem(menu.id, event.key === "ArrowUp" ? "last" : "first")
                    }
                  }
                }}
                onMouseOver={markPointerDrift}
                onFocus={markPointerDrift}
              >
                <span class="titlebar-menu-trigger-label">{menu.label}</span>
                <span class="titlebar-menu-trigger-compact" aria-hidden="true">
                  {menu.compact}
                </span>
              </Menubar.Trigger>
            </div>
            <Portal>
              <Menubar.Content
                id={`titlebar-menu-${menu.id}`}
                class="titlebar-menubar-panel"
                data-menu={menu.id}
                data-testid={`titlebar-menu-${menu.id}`}
                onCloseAutoFocus={(event) => {
                  if (menu.id === "view" && zoomOpen()) event.preventDefault()
                }}
              >
                <Show when={menu.id === "file"}>
                  <MenuItem
                    onClick={openNewWindow}
                    meta={shortcut("new-window").display}
                    ariaKeyShortcuts={shortcut("new-window").aria}
                    testid="titlebar-file-new-window"
                  >
                    {t("titlebar.file.new_window")}
                  </MenuItem>
                  <MenuItem
                    onClick={startNewChat}
                    meta={shortcut("new-chat").display}
                    ariaKeyShortcuts={shortcut("new-chat").aria}
                    testid="titlebar-file-new-chat"
                  >
                    {t("titlebar.file.new_chat")}
                  </MenuItem>
                  <Show when={nativeCommands["workspace.pickDir"]}>
                    <MenuItem
                      onClick={openFolder}
                      meta={shortcut("open-folder").display}
                      ariaKeyShortcuts={shortcut("open-folder").aria}
                      testid="titlebar-file-open-folder"
                    >
                      {t("titlebar.file.open_folder")}
                    </MenuItem>
                  </Show>
                  <MenuItem
                    onClick={closeCurrentProject}
                    disabled={!settingsStore.directory}
                    meta={shortcut("close").display}
                    ariaKeyShortcuts={shortcut("close").aria}
                    testid="titlebar-file-close"
                  >
                    {t("titlebar.file.close")}
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem
                    onClick={() => openConfig("general")}
                    meta={shortcut("settings").display}
                    ariaKeyShortcuts={shortcut("settings").aria}
                    testid="titlebar-file-settings"
                  >
                    {t("titlebar.file.settings")}
                  </MenuItem>
                  <Show when={nativeCommands["window.quit"]}>
                    <MenuSeparator />
                    <MenuItem
                      onClick={requestQuit}
                      meta={shortcut("quit").display}
                      ariaKeyShortcuts={shortcut("quit").aria}
                      testid="titlebar-file-exit"
                    >
                      {t("titlebar.file.exit")}
                    </MenuItem>
                  </Show>
                </Show>

                <Show when={menu.id === "edit"}>
                  <MenuItem
                    onClick={openSearch}
                    meta={searchShortcut().display}
                    ariaKeyShortcuts={searchShortcut().aria}
                    testid="titlebar-edit-search"
                  >
                    {t("titlebar.edit.search")}
                  </MenuItem>
                  <MenuItem onClick={() => openConfig("providers")} testid="titlebar-edit-providers">
                    {t("cmdk.settings.providers")}
                  </MenuItem>
                </Show>

                <Show when={menu.id === "view"}>
                  <MenuGroup title={t("titlebar.menu.view")}>
                    <MenuItem
                      opensDialog
                      meta={zoomText()}
                      ariaLabel={`${t("titlebar.adjust_zoom")} ${zoomText()}`}
                      onClick={() => batch(() => {
                        closeMenu()
                        setZoomOpen(true)
                      })}
                    >
                      {t("titlebar.adjust_zoom")}
                    </MenuItem>
                    <MenuSeparator />
                    <Menubar.RadioGroup
                      class="titlebar-theme-options titlebar-theme-options-menubar"
                      aria-label={t("settings.theme.label")}
                      value={settingsStore.theme}
                      onChange={setTheme}
                    >
                      <For each={themeOptions}>
                        {(item) => (
                          <Menubar.RadioItem
                            as="button"
                            type="button"
                            class="titlebar-theme-option"
                            value={item.id}
                            textValue={t(`settings.theme.${item.i18nSlug}`)}
                            closeOnSelect={false}
                            data-testid={`titlebar-theme-${item.id}`}
                          >
                            <span class="titlebar-theme-option-swatch" data-theme={item.id} aria-hidden="true" />
                            <span class="titlebar-theme-option-label">{t(`settings.theme.${item.i18nSlug}`)}</span>
                            <Show when={settingsStore.theme === item.id}>
                              <Icon name="check" size="compact" class="titlebar-theme-option-check" />
                            </Show>
                          </Menubar.RadioItem>
                        )}
                      </For>
                    </Menubar.RadioGroup>
                    <MenuSeparator />
                    <Show when={nextLocale()}>
                      {(target) => (
                        <MenuItem onClick={switchLanguage} testid="titlebar-toggle-locale">
                          {t("titlebar.switch_language_to", { language: target().label })}
                        </MenuItem>
                      )}
                    </Show>
                    <MenuItem onClick={resetLayout}>{t("titlebar.reset_layout")}</MenuItem>
                  </MenuGroup>
                </Show>

                <Show when={menu.id === "help"}>
                  <Show when={nativeCommands["open-url"]}>
                    <MenuItem onClick={() => void openDocumentation("quickstart")} testid="titlebar-help-docs">
                      {t("titlebar.docs")}
                    </MenuItem>
                    <MenuItem onClick={() => void openDocumentation("sdk")} testid="titlebar-help-sdk">
                      {t("titlebar.sdk")}
                    </MenuItem>
                    <MenuSeparator />
                  </Show>
                  <MenuItem onClick={openLogs} testid="titlebar-help-logs">
                    {t("titlebar.logs")}
                  </MenuItem>
                  <Show when={nativeCommands["devtools.toggle"]}>
                    <MenuItem
                      onClick={async () => {
                        try {
                          await toggleDevtools()
                        } finally {
                          closeMenu()
                        }
                      }}
                      testid="titlebar-help-devtools"
                    >
                      {t("titlebar.devtools")}
                    </MenuItem>
                  </Show>
                  <MenuSeparator />
                  <MenuItem onClick={() => openConfig("about")} testid="titlebar-help-about">
                    {t("about.title")}
                  </MenuItem>
                </Show>
              </Menubar.Content>
            </Portal>
          </Menubar.Menu>
        )}
      </For>
      <Dialog
        open={zoomOpen()}
        title={t("titlebar.zoom")}
        returnFocusTarget={() => findMenuTrigger("view")}
        onClose={() => setZoomOpen(false)}
        footer={(
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              data-ui="titlebar-zoom-reset"
              disabled={zoomPercent() === 100}
              onClick={(event) => {
                const resetButton = event.currentTarget
                const shouldMoveFocus = resetButton.ownerDocument.activeElement === resetButton
                const dialog = resetButton.closest(".dialog")
                const sliderThumb = dialog?.querySelector<HTMLElement>('.oc-slider-thumb, [role="slider"]')
                const rangeInput = dialog?.querySelector<HTMLInputElement>('[data-testid="titlebar-zoom-range"]')
                if (shouldMoveFocus) {
                  if (sliderThumb?.isConnected) sliderThumb.focus()
                  else if (rangeInput?.isConnected) rangeInput.focus()
                }
                runTitlebarAction(t("about.shortcut_zoom_reset"), () => setZoomPercent(100))
              }}
            >
              {t("about.shortcut_zoom_reset")}
            </Button>
            <Button type="button" variant="outline" size="sm" tone="neutral" onClick={() => setZoomOpen(false)}>
              {t("common.close")}
            </Button>
          </>
        )}
      >
        <Slider.Root
          class="titlebar-zoom-slider"
          value={[zoomPercent()]}
          minValue={MIN_UI_ZOOM * 100}
          maxValue={MAX_UI_ZOOM * 100}
          step={ZOOM_STEP_PERCENT}
          getValueLabel={() => zoomText()}
          onChange={([value]) => {
            if (value !== undefined) runTitlebarAction(t("titlebar.zoom"), () => setZoomPercent(value))
          }}
        >
          <p class="titlebar-zoom-hint">{t("titlebar.zoom_hint")}</p>
          <div class="titlebar-zoom-control">
            <Slider.Track>
              <Slider.Fill />
              <Slider.Thumb aria-label={t("titlebar.zoom")}>
                <Slider.Input data-testid="titlebar-zoom-range" />
              </Slider.Thumb>
            </Slider.Track>
            <Slider.ValueLabel class="titlebar-zoom-value" aria-hidden="true" />
          </div>
        </Slider.Root>
      </Dialog>
    </Menubar.Root>
  )
}

import { For, Show, batch } from "solid-js"
import { Portal } from "solid-js/web"
import { settingsStore } from "../../store/settings"
import { MAX_UI_ZOOM, MIN_UI_ZOOM } from "../../services/theme"
import { t } from "../../utils/i18n"
import { isImeKeyboardEvent } from "../../utils/keyboard"
import { Button } from "../ui/Button"
import { Dialog } from "../ui/Dialog"
import { Icon } from "../ui/Icon"
import { Menubar } from "../ui/Menubar"
import { Slider } from "../ui/Slider"
import {
  type MenuID, MENU_IDS, ZOOM_STEP_PERCENT, runTitlebarAction, MenuItem, MenuGroup, MenuSeparator,
} from "./TitlebarMenubar.items"
import { createTitlebarMenubar } from "./TitlebarMenubar.controller"

export function TitlebarMenubar(props: { onNewChat: () => Promise<void> }) {
  const controller = createTitlebarMenubar(props)
  const {
    openMenu, autoFocusMenu, setAutoFocusMenu, zoomOpen, setZoomOpen, nativeCommands, nextLocale,
    switchLanguage, shortcut, searchShortcut, menus, closeMenu, markExplicitActivation, markPointerDrift,
    handleMenuValueChange, findMenuTrigger, focusTrigger, focusInitialMenuItem, openConfig,
    openDocumentation, openDevtools, deferClose, openLogs, setTheme, setZoomPercent, resetLayout,
    startNewChat, openFolder, closeCurrentProject, openNewWindow, openSearch, requestQuit, zoomPercent,
    zoomText, themeOptions,
  } = controller

  return (
    /* OpenCorvus is the visible product brand, so this menubar landmark keeps the literal brand label. */
    <Menubar.Root
      ref={(rootEl: HTMLElement) => {
        controller.menubarRootCleanup?.()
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
        controller.menubarRootCleanup = () => rootEl.removeEventListener("keydown", onClosedArrow, true)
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
                deferClose(menu.id)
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
                    meta={shortcut("new-window")?.display}
                    ariaKeyShortcuts={shortcut("new-window")?.aria}
                    testid="titlebar-file-new-window"
                  >
                    {t("titlebar.file.new_window")}
                  </MenuItem>
                  <MenuItem
                    onClick={startNewChat}
                    meta={shortcut("new-chat")?.display}
                    ariaKeyShortcuts={shortcut("new-chat")?.aria}
                    testid="titlebar-file-new-chat"
                  >
                    {t("titlebar.file.new_chat")}
                  </MenuItem>
                  <Show when={nativeCommands["workspace.pickDir"]}>
                    <MenuItem
                      onClick={openFolder}
                      meta={shortcut("open-folder")?.display}
                      ariaKeyShortcuts={shortcut("open-folder")?.aria}
                      testid="titlebar-file-open-folder"
                    >
                      {t("titlebar.file.open_folder")}
                    </MenuItem>
                  </Show>
                  <MenuItem
                    onClick={closeCurrentProject}
                    disabled={!settingsStore.directory}
                    meta={shortcut("close")?.display}
                    ariaKeyShortcuts={shortcut("close")?.aria}
                    testid="titlebar-file-close"
                  >
                    {t("titlebar.file.close")}
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem
                    onClick={() => openConfig("general")}
                    meta={shortcut("settings")?.display}
                    ariaKeyShortcuts={shortcut("settings")?.aria}
                    testid="titlebar-file-settings"
                  >
                    {t("titlebar.file.settings")}
                  </MenuItem>
                  <Show when={nativeCommands["window.quit"]}>
                    <MenuSeparator />
                    <MenuItem
                      onClick={requestQuit}
                      meta={shortcut("quit")?.display}
                      ariaKeyShortcuts={shortcut("quit")?.aria}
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
                      onClick={openDevtools}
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

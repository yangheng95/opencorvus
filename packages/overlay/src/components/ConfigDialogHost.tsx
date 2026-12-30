import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import type { Accessor, JSX } from "solid-js"
import { SettingsEmpty } from "./settings/layout"
import { Button } from "./ui/Button"
import { createSearchResultNavigation, SearchField } from "./ui/SearchField"
import { Tab, TabList, TabPanel, Tabs } from "./ui/Tabs"
import {
  closeConfigDialog,
  consumePendingConfigReturnFocus,
  consumeSuppressConfigReturnFocus,
  setConfigSidebarWidth,
  switchConfigTab,
} from "../services/config-dialog-control"
import { captureApiAuthority } from "../services/api"
import { activeProjectDirectory } from "../services/project-directory"
import { dialogStore, setDialogStore, configSectionSearchText } from "../store/dialog"
import { matchesSearchTerms, normalizeSearchText } from "../services/text-search"
import { t } from "../utils/i18n"
import { isImeKeyboardEvent } from "../utils/keyboard"
import { hasActiveModalDialog } from "./ui/Dialog"
import { currentUIScale } from "../utils/layout-tokens"
import { useHotkey } from "../solid/hotkey"
import { createAnimationFrameScheduler } from "../utils/animation-frame"
import { Icon } from "./ui/Icon"
import {
  clampConfigSidebarWidth,
  configSidebarResizeBounds,
  nextConfigSidebarKeyboardWidth,
} from "../utils/config-sidebar-resizer"
import type { AutomationRunSession } from "../services/automations"
import type { ConversationExperience } from "../services/conversation-capability"
import type { WorkLedgerItemRow } from "../services/work-ledger"
import { createConfigPanels, ScheduledAutomationsPanel } from "./ConfigPanels"
import {
  CONFIG_TABS, CONFIG_TAB_BY_ID, CONFIG_NAV_GROUPS, PRODUCT_INFO_TABS, type ConfigTabDef,
  activePanelBodyID, configTabID, configPanelID, useResizable,
} from "./ConfigDialogHost.navigation"

export interface ConfigDialogHostProps {
  onOpenAutomationSession: (session: AutomationRunSession) => void | Promise<void>
  onOpenArchivedItem: (row: WorkLedgerItemRow, trigger: HTMLButtonElement) => Promise<void>
}

export function ConfigDialogHost(props: ConfigDialogHostProps) {
  const [sidebarElement, setSidebarElement] = createSignal<HTMLElement>()
  const [sidebarGeometry, setSidebarGeometry] = createSignal<{ width?: number; containerWidth?: number; scale: number }>({
    scale: currentUIScale(),
  })
  createEffect(() => {
    const sidebar = sidebarElement()
    if (!dialogStore.config.open || !sidebar) return
    setSidebarGeometry({ scale: currentUIScale() })
    let active = true
    const measureOnFrame = createAnimationFrameScheduler(() => {
      if (!active || !dialogStore.config.open || sidebarElement() !== sidebar || !sidebar.isConnected) return
      const width = sidebar.getBoundingClientRect().width
      const host = page?.isConnected ? page : sidebar.parentElement
      const measuredContainerWidth = host?.getBoundingClientRect().width
      const containerWidth =
        measuredContainerWidth !== undefined && Number.isFinite(measuredContainerWidth) && measuredContainerWidth > 0
          ? measuredContainerWidth
          : undefined
      if (!Number.isFinite(width) || width <= 0) return
      const scale = currentUIScale()
      setSidebarGeometry((previous) =>
        previous.width === width && previous.containerWidth === containerWidth && previous.scale === scale
          ? previous
          : { width, containerWidth, scale },
      )
      const tablist = sidebar.querySelector<HTMLElement>('[data-ui="settings-dialog-tablist"]')
      const activeEl = document.activeElement
      if (tablist && activeEl instanceof HTMLElement && tablist.contains(activeEl)) {
        const listRect = tablist.getBoundingClientRect()
        const itemRect = activeEl.getBoundingClientRect()
        if (itemRect.top < listRect.top || itemRect.bottom > listRect.bottom) {
          activeEl.scrollIntoView({ block: "nearest" })
        }
      }
    })
    const sizeObserver = new ResizeObserver(measureOnFrame.schedule)
    sizeObserver.observe(sidebar, { box: "border-box" })
    const tablistEl = sidebar.querySelector<HTMLElement>('[data-ui="settings-dialog-tablist"]')
    if (tablistEl) sizeObserver.observe(tablistEl, { box: "border-box" })
    const host = page?.isConnected ? page : sidebar.parentElement
    if (host) sizeObserver.observe(host, { box: "border-box" })
    const scaleObserver = new MutationObserver(measureOnFrame.schedule)
    scaleObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] })
    measureOnFrame.schedule()
    onCleanup(() => {
      active = false
      sizeObserver.disconnect()
      scaleObserver.disconnect()
      measureOnFrame.cancel()
      setSidebarGeometry({ scale: currentUIScale() })
    })
  })
  const resizeBounds = createMemo(() =>
    configSidebarResizeBounds(sidebarGeometry().scale, sidebarGeometry().containerWidth),
  )
  const configuredSidebarWidth = createMemo(() => {
    const width = dialogStore.config.sidebarWidth
    if (typeof width !== "number" || !Number.isFinite(width) || width <= 0) return null
    return clampConfigSidebarWidth(width, resizeBounds())
  })
  const sidebarStyle = createMemo<Record<string, string>>(() => {
    const width = configuredSidebarWidth()
    if (width == null) return {}
    return {
      width: `${width}px`,
      "min-width": `${width}px`,
    }
  })
  const renderedSidebarWidth = () => {
    const width = sidebarGeometry().width
    return width === undefined ? undefined : Math.round(width)
  }

  const activeConfigTab = createMemo(() => dialogStore.config.activeTab)
  const [scheduledAuthor, setScheduledAuthor] = createSignal<{ revision: number; retain: Accessor<boolean> }>()
  const scheduledVisible = () => dialogStore.config.open && activeConfigTab() === "scheduled"
  const retainedScheduledAuthor = () => {
    const author = scheduledAuthor()
    return author?.revision === captureApiAuthority().revision && author.retain()
  }
  const scheduledMount = () => scheduledVisible() || retainedScheduledAuthor()
    ? String(captureApiAuthority().revision)
    : undefined
  const otherVisibleTab = () => {
    const tab = activeConfigTab()
    return dialogStore.config.open && tab !== "scheduled" ? tab : undefined
  }
  function registerScheduledAuthor(retain: Accessor<boolean>): () => void {
    const author = { revision: captureApiAuthority().revision, retain }
    setScheduledAuthor(author)
    return () => setScheduledAuthor((current) => current === author ? undefined : current)
  }
  const settingsSearch = () => dialogStore.config.search
  const setSettingsSearch = (value: string) => setDialogStore("config", "search", value)
  let settingsSearchInput: HTMLInputElement | undefined
  let contentPane: HTMLDivElement | undefined
  const normalizedSettingsSearch = createMemo(() => normalizeSearchText(settingsSearch()))
  const matchedConfigTabIDs = createMemo(() => {
    const query = normalizedSettingsSearch()
    const tabs = query
      ? CONFIG_TABS.filter((tab) => matchesSearchTerms(query, [configSectionSearchText(tab, t)]))
      : CONFIG_TABS
    return new Set<string>(tabs.map((tab) => tab.id))
  })
  const hasSettingsSearchMatches = () => Boolean(normalizedSettingsSearch() && matchedConfigTabIDs().size)
  const firstMatchedConfigTabID = createMemo(() => {
    if (!hasSettingsSearchMatches()) return undefined
    const matchedIDs = matchedConfigTabIDs()
    return [...CONFIG_NAV_GROUPS.flatMap((group) => group.tabs), ...PRODUCT_INFO_TABS].find((tab) =>
      matchedIDs.has(tab.id),
    )?.id
  })
  const handleSettingsSearchKeyDown: JSX.EventHandler<HTMLInputElement, KeyboardEvent> = (event) => {
    if (
      event.defaultPrevented ||
      isImeKeyboardEvent(event) ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.key !== "Enter"
    ) {
      return
    }
    const targetTabID = firstMatchedConfigTabID()
    if (!targetTabID) return
    event.preventDefault()
    switchConfigTab(targetTabID)
    queueMicrotask(() => {
      if (disposed || !dialogStore.config.open) return
      const targetButton = sidebarElement()?.querySelector<HTMLButtonElement>(
        `button[data-config-tab="${CSS.escape(targetTabID)}"]:enabled`,
      )
      if (targetButton?.isConnected) targetButton.focus()
    })
  }
  const isConfigTabVisible = (tab: ConfigTabDef) => tab.id === activeConfigTab() || matchedConfigTabIDs().has(tab.id)
  const settingsSearchNavigation = createSearchResultNavigation(
    () => {
      if (!hasSettingsSearchMatches()) return []
      const matchedIDs = matchedConfigTabIDs()
      return Array.from(sidebarElement()?.querySelectorAll<HTMLButtonElement>("button[data-config-tab]:enabled") ?? []).filter(
        (tab) => matchedIDs.has(tab.dataset.configTab ?? ""),
      )
    },
    {
      tabList: true,
      returnToSearch: () => settingsSearchInput,
      pageViewport: (tab) => tab.closest<HTMLElement>('[data-ui="settings-dialog-tablist"]'),
    },
  )
  const activeConfigTitle = createMemo(() => t(CONFIG_TAB_BY_ID.get(activeConfigTab())!.labelKey))
  let pageTitle: HTMLHeadingElement | undefined
  let mcpAssignmentTarget: { tab: "code" | "work"; directory: string; origin: Element | null } | undefined
  const currentMcpAssignmentTarget = () => {
    const open = dialogStore.config.open
    const tab = activeConfigTab()
    const directory = activeProjectDirectory()
    return open && mcpAssignmentTarget?.tab === tab && mcpAssignmentTarget.directory === directory
      ? mcpAssignmentTarget
      : undefined
  }
  createEffect(() => {
    if (!currentMcpAssignmentTarget()) mcpAssignmentTarget = undefined
  })
  let disposed = false
  let returnFocus: HTMLElement | undefined
  onCleanup(() => {
    disposed = true
    returnFocus = undefined
    mcpAssignmentTarget = undefined
  })
  const openMcpAssignment = (experience: ConversationExperience) => {
    const tab = experience === "chat" ? "code" : "work"
    const target = { tab, directory: activeProjectDirectory(), origin: document.activeElement } as const
    mcpAssignmentTarget = target
    switchConfigTab(tab)
    queueMicrotask(() => {
      if (disposed || currentMcpAssignmentTarget() !== target || !pageTitle?.isConnected) return
      if (document.activeElement === target.origin || document.activeElement === document.body) {
        pageTitle.focus()
      } else {
        mcpAssignmentTarget = undefined
      }
    })
  }
  const revealMcpAssignments = (section: HTMLElement) => {
    const target = currentMcpAssignmentTarget()
    if (!target) return
    queueMicrotask(() => {
      if (disposed || currentMcpAssignmentTarget() !== target || !section.isConnected) return
      mcpAssignmentTarget = undefined
      if (document.activeElement !== pageTitle) return
      section.scrollIntoView({ block: "nearest" })
      section.focus({ preventScroll: true })
    })
  }
  const openReleaseNotes = () => {
    const origin = document.activeElement
    switchConfigTab("changelog")
    queueMicrotask(() => {
      if (disposed || !dialogStore.config.open || activeConfigTab() !== "changelog" || !pageTitle?.isConnected) return
      if (document.activeElement !== origin && document.activeElement !== document.body) return
      pageTitle.focus()
    })
  }
  const closeSettings = closeConfigDialog
  let page: HTMLElement | undefined
  useHotkey({
    key: "Escape",
    cmdOrCtrl: false,
    alt: false,
    shift: false,
    target: "window",
    when: () => dialogStore.config.open,
    run: (event) => {
      // Dismissable layers on document own the first Escape inside a popup.
      if (event.defaultPrevented || hasActiveModalDialog()) return
      const target = event.target
      const withinSettings =
        target instanceof Node &&
        (Boolean(page?.contains(target)) || target === document.body || target === document.documentElement)
      if (!withinSettings) return
      event.preventDefault()
      void closeSettings().catch(() => {})
    },
  })
  const isFocusableReturnTarget = (element: HTMLElement | null | undefined): element is HTMLElement =>
    Boolean(
      element?.isConnected &&
        !element.matches(":disabled") &&
        element.getClientRects().length > 0 &&
        !element.closest('[hidden], [inert], [aria-hidden="true"]'),
    )
  createEffect(
    on(
      () => dialogStore.config.open,
      (open, previous) => {
        if (open) {
          const explicitReturnFocus = consumePendingConfigReturnFocus()
          returnFocus = explicitReturnFocus?.isConnected
            ? explicitReturnFocus
            : document.activeElement instanceof HTMLElement
              ? document.activeElement
              : undefined
          const focusSearch = () => {
            if (!disposed && dialogStore.config.open && settingsSearchInput?.isConnected) {
              const active = document.activeElement
              if (!active || active === document.body || !page?.contains(active)) {
                settingsSearchInput.focus({ preventScroll: true })
              }
            }
          }
          queueMicrotask(() => {
            focusSearch()
            requestAnimationFrame(focusSearch)
          })
          return
        }
        const suppressReturnFocus = consumeSuppressConfigReturnFocus()
        if (
          previous &&
          !suppressReturnFocus &&
          (document.activeElement === document.body || page?.contains(document.activeElement))
        ) {
          if (isFocusableReturnTarget(returnFocus)) {
            returnFocus.focus({ preventScroll: true })
          } else {
            const fallback = document.querySelector<HTMLButtonElement>('[data-ui="titlebar-sidebar-toggle"]')
            if (isFocusableReturnTarget(fallback)) {
              fallback.focus({ preventScroll: true })
            }
          }
        }
        returnFocus = undefined
      },
    ),
  )

  const renderActivePanel = createConfigPanels({
    onOpenArchivedItem: (row, trigger) => props.onOpenArchivedItem(row, trigger),
    openReleaseNotes, revealMcpAssignments, openMcpAssignment,
  })

  let resizeHandle: HTMLDivElement | undefined
  let resizeStartWidth = 0
  let resizeMin = 0
  let resizeMax = 0
  let resizeContainerWidth: number | undefined
  const currentContainerWidth = () => {
    const measured = page?.isConnected ? page.getBoundingClientRect().width : sidebarGeometry().containerWidth
    return measured !== undefined && Number.isFinite(measured) && measured > 0 ? measured : undefined
  }
  const startResize = useResizable({
    onStart: (event) => {
      if (event.button !== 0) return false
      const sidebar = sidebarElement()
      if (!sidebar?.isConnected) return false
      resizeHandle = event.currentTarget as HTMLDivElement
      resizeHandle.dataset.active = "true"
      document.body.dataset.resizing = "true"
      event.preventDefault()
      resizeContainerWidth = currentContainerWidth()
      const bounds = configSidebarResizeBounds(currentUIScale(), resizeContainerWidth)
      resizeStartWidth = sidebar.getBoundingClientRect().width
      resizeMin = bounds.min
      resizeMax = bounds.max
      return true
    },
    onMove: (dx) => {
      const next = clampConfigSidebarWidth(resizeStartWidth + dx, { min: resizeMin, max: resizeMax, step: 1 })
      setConfigSidebarWidth(next, resizeContainerWidth)
    },
    onEnd: () => {
      if (resizeHandle) delete resizeHandle.dataset.active
      resizeHandle = undefined
      resizeContainerWidth = undefined
      delete document.body.dataset.resizing
    },
  })
  const handleResizeKeyDown: JSX.EventHandlerUnion<HTMLDivElement, KeyboardEvent> = (event) => {
    if (event.defaultPrevented || isImeKeyboardEvent(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return
    }
    const sidebar = sidebarElement()
    if (!sidebar?.isConnected) return
    const containerWidth = currentContainerWidth()
    const bounds = configSidebarResizeBounds(currentUIScale(), containerWidth)
    const requestedWidth = dialogStore.config.sidebarWidth
    const width =
      requestedWidth == null ? sidebar.getBoundingClientRect().width : clampConfigSidebarWidth(requestedWidth, bounds)
    const next = nextConfigSidebarKeyboardWidth(width, event.key, bounds)
    if (next === undefined) return
    event.preventDefault()
    setConfigSidebarWidth(next, containerWidth)
  }

  function renderConfigNavTab(tab: ConfigTabDef) {
    const tabID = configTabID(tab.id)
    const labelID = `${tabID}-label`
    const descriptionID = `${tabID}-search-status`
    const isRetainedDuringSearch = () => tab.id === activeConfigTab() && !matchedConfigTabIDs().has(tab.id)
    return (
      <Tab
        value={tab.id}
        size="md"
        tone="neutral"
        data-config-tab={tab.id}
        id={tabID}
        aria-controls={configPanelID(tab.id)}
        aria-labelledby={labelID}
        aria-describedby={isRetainedDuringSearch() ? descriptionID : undefined}
        aria-keyshortcuts={hasSettingsSearchMatches() && matchedConfigTabIDs().has(tab.id)
          ? "ArrowUp ArrowDown Home End PageUp PageDown Escape"
          : undefined}
        onKeyDown={settingsSearchNavigation.handleResultKeyDown}
      >
        <Icon class="config-nav-icon" name={tab.icon} size="medium" />
        <span class="config-nav-label">
          <span id={labelID}>{t(tab.labelKey)}</span>
          <Show when={isRetainedDuringSearch()}>
            <span id={descriptionID} class="config-nav-search-status">
              {t("settings.search_retained_page")}
            </span>
          </Show>
        </span>
        <Show when={tab.badgeID}>
          <span class="config-nav-badge" id={tab.badgeID} />
        </Show>
      </Tab>
    )
  }

  createEffect(() => {
    if (!dialogStore.config.open) return
    activeConfigTab()
    if (contentPane) contentPane.scrollTop = 0
  })

  return (
    <Show when={dialogStore.config.open || retainedScheduledAuthor()}>
      <section
        ref={page}
        id="configDialog"
        class="config-page"
        hidden={!dialogStore.config.open}
        tabIndex={-1}
        aria-label={activeConfigTitle()}
      >
        <Tabs
          value={activeConfigTab()}
          onValueChange={switchConfigTab}
          orientation="vertical"
          class="config-dialog-layout"
        >
          <nav ref={setSidebarElement} class="config-sidebar" id="configSidebar" style={sidebarStyle()}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              tone="neutral"
              class="config-back-button oc-navigation-row"
              data-ui="config-back-to-app"
              onClick={() => void closeSettings().catch(() => {})}
            >
              <Icon name="nav-back" size="medium" />
              <span>{t("settings.back_to_app")}</span>
            </Button>
            <SearchField
              clearable
              class="config-search"
              size="md"
              value={settingsSearch()}
              inputRef={(element) => (settingsSearchInput = element)}
              placeholder={t("common.search")}
              ariaLabel={t("settings.search_placeholder")}
              ariaDescribedBy={hasSettingsSearchMatches() ? "config-search-keyboard-hint" : undefined}
              onValueChange={setSettingsSearch}
              onKeyDown={handleSettingsSearchKeyDown}
              resultFocusTarget={settingsSearchNavigation.resultFocusTarget}
              clearDataUI="config-search-clear"
            />
            <Show when={hasSettingsSearchMatches()}>
              <p id="config-search-keyboard-hint" class="config-search-keyboard-hint">{t("settings.search_paged_keyboard_hint")}</p>
            </Show>
            <Show when={normalizedSettingsSearch() && matchedConfigTabIDs().size === 0}>
              <div role="status">
                <SettingsEmpty>{t("settings.search_no_results")}</SettingsEmpty>
              </div>
            </Show>
            <TabList size="md" tone="neutral" layout="rail" data-ui="settings-dialog-tablist">
              <For each={CONFIG_NAV_GROUPS}>
                {(group) => (
                  <Show when={group.tabs.some(isConfigTabVisible)}>
                    <div class="config-nav-group-title oc-section-heading">{t(group.labelKey)}</div>
                    <For each={group.tabs.filter(isConfigTabVisible)}>{renderConfigNavTab}</For>
                  </Show>
                )}
              </For>
              <Show when={PRODUCT_INFO_TABS.some(isConfigTabVisible)}>
                <div class="config-nav-divider" role="separator" aria-hidden="true" />
              </Show>
              <For each={PRODUCT_INFO_TABS.filter(isConfigTabVisible)}>{renderConfigNavTab}</For>
            </TabList>
          </nav>
          <div
            class="config-resizer"
            id="configResizer"
            role="separator"
            aria-orientation="vertical"
            aria-controls="configSidebar"
            aria-label={t("config.title")}
            aria-valuemin={Math.round(resizeBounds().min)}
            aria-valuemax={Math.round(resizeBounds().max)}
            aria-valuenow={renderedSidebarWidth()}
            tabIndex={0}
            title={t("config.title")}
            onPointerDown={startResize}
            onKeyDown={handleResizeKeyDown}
          />
          <div ref={contentPane} class="config-content" id="configContent">
            <h1 ref={pageTitle} tabIndex={-1} class="config-page-title">{activeConfigTitle()}</h1>
            <For each={[...CONFIG_NAV_GROUPS.flatMap((group) => group.tabs), ...PRODUCT_INFO_TABS]}>
              {(tab) =>
                tab.id === "scheduled" ? (
                  <TabPanel
                    value="scheduled"
                    forceMount
                    hidden={!scheduledVisible()}
                    class="config-tab-panel"
                    data-config-panel="scheduled"
                    id={configPanelID("scheduled")}
                    aria-labelledby={configTabID("scheduled")}
                  >
                    <Show when={scheduledMount()} keyed>
                      {(_revision) => (
                        <div class="config-section-body" id={activePanelBodyID("scheduled")}>
                          <ScheduledAutomationsPanel
                            active={scheduledVisible()}
                            registerAuthor={registerScheduledAuthor}
                            onOpenSession={props.onOpenAutomationSession}
                          />
                        </div>
                      )}
                    </Show>
                  </TabPanel>
                ) : (
                  <TabPanel
                    value={tab.id}
                    forceMount
                    hidden={otherVisibleTab() !== tab.id}
                    class="config-tab-panel"
                    data-config-panel={tab.id}
                    id={configPanelID(tab.id)}
                    aria-labelledby={configTabID(tab.id)}
                  >
                    <Show when={otherVisibleTab() === tab.id}>
                      <div
                        classList={{ "config-section-body": true, "about-body": tab.id === "about" }}
                        id={activePanelBodyID(tab.id)}
                      >
                        {renderActivePanel(tab.id)}
                      </div>
                    </Show>
                  </TabPanel>
                )
              }
            </For>
          </div>
        </Tabs>
      </section>
    </Show>
  )
}

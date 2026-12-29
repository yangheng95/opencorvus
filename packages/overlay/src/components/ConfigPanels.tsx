import { ErrorBoundary, For, Show, Suspense, createComponent, createEffect, createMemo, createResource, createSignal } from "solid-js"
import type { Component } from "solid-js"
import { detectBundleDrift, isStaleChunkImportError, settingsLoadFailureKeys, shouldAutoRetrySettingsPanelLoad } from "../utils/bundle-drift"
import { SettingsPanel, SettingsRow, SettingsSurface } from "./settings/layout"
import { Disclosure } from "./ui/Disclosure"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { LinkButton } from "./ui/LinkButton"
import { appStore } from "../store/app"
import { boardStore } from "../store/board"
import { settingsStore } from "../store/settings"
import { activeProjectDirectory } from "../services/project-directory"
import { type ConfigDialogTab } from "../store/dialog"
import { usesNativeMacosMenu } from "../services/native-menu"
import { DOCK_SHORTCUTS, dockPanelShortcut, MACOS_SEARCH_SHORTCUT, SEARCH_SHORTCUT, resolveFileShortcut } from "./titlebar/file-shortcuts"
import { COMMAND_PALETTE_SHORTCUT, primaryShortcut, QUICK_OPEN_SHORTCUT } from "../solid/hotkey"
import { getHostTransport } from "../services/host-transport-runtime"
import { desktopUpdateSupported } from "../services/desktop-update"
import { formatErrorDetails } from "../services/diagnostics"
import { localeTag, t } from "../utils/i18n"
import {
  AUTHOR_EMAIL,
  AUTHOR_GITHUB_URL,
  AUTHOR_HOMEPAGE_URL,
  PROJECT_ISSUES_URL,
  PROJECT_URL,
} from "../utils/project-links"
import { OVERLAY_VERSION } from "../utils/version"
import { BrandLogo } from "./BrandLogo"
import { Icon, type IconName } from "./ui/Icon"
import NetworkPanel from "./settings/NetworkPanel"
import type { ConversationExperience } from "../services/conversation-capability"
import type { WorkLedgerItemRow } from "../services/work-ledger"

// Settings panels are the largest components in the app and none of them render
// until the operator opens this page and selects their tab, so they load on
// that click instead of riding in the startup bundle.
const ExpertSquadPanel = createSettingsPanel(() => import("./settings/ExpertSquadPanel"))
const ExpertSquadMarketPanel = createSettingsPanel(() => import("./settings/ExpertSquadMarketPanel"))
const ConversationCapabilityPanel = createSettingsPanel(() => import("./settings/ConversationCapabilityPanel"))
const McpResourceManagementPanel = createSettingsPanel(async () => ({
  default: (await import("./settings/SkillMarketPanel")).McpResourceManagementPanel,
}))
const BrowserComputerPanel = createSettingsPanel(() => import("./settings/BrowserComputerPanel"))
const SkillResourceManagementPanel = createSettingsPanel(async () => ({
  default: (await import("./settings/SkillMarketPanel")).SkillResourceManagementPanel,
}))
const ChannelsPanel = createSettingsPanel(() => import("./settings/ChannelsPanel"))
const MissionSkillPanel = createSettingsPanel(() => import("./settings/MissionSkillPanel"))
const ProvidersPanel = createSettingsPanel(() => import("./settings/ProvidersPanel"))
const GeneralPanel = createSettingsPanel(() => import("./settings/GeneralPanel"))
const AppearancePanel = createSettingsPanel(() => import("./settings/AppearancePanel"))
const ArchivePanel = createSettingsPanel(() => import("./settings/ArchivePanel"))
export const ScheduledAutomationsPanel = createSettingsPanel(() => import("./settings/ScheduledAutomationsPanel"))
const MemoryContextPanel = createSettingsPanel(async () => ({
  default: (await import("./settings/MemoryContextPanel")).MemoryContextPanel,
}))
const DesktopUpdatePanel = createSettingsPanel(() => import("./settings/DesktopUpdatePanel"))
const ReleaseNotesPanel = createSettingsPanel(() => import("./settings/ReleaseNotesPanel"))
const UsagePanel = createSettingsPanel(() => import("./settings/UsagePanel"))
async function probeSettingsBundleDrift(): Promise<boolean> {
  const entry = document.querySelector<HTMLScriptElement>('script[type="module"][src]')
  if (!entry) return false
  try {
    const response = await fetch("/ui/", { cache: "no-store", signal: AbortSignal.timeout(5000) })
    if (response.ok) return detectBundleDrift(entry.src, await response.text())
  } catch {
    // A disconnected host cannot confirm drift. Keep the original import error and Retry.
  }
  return false
}

function createSettingsPanel<Props extends object>(load: () => Promise<{ default: Component<Props> }>): Component<Props> {
  return (props) => {
    const [retiredBundle, setRetiredBundle] = createSignal(false)
    const [importFailed, setImportFailed] = createSignal(false)
    const failure = createMemo(() => settingsLoadFailureKeys(retiredBundle()))
    let boundaryReset: (() => void) | undefined
    let wasDisconnected = !appStore.connected
    let retriedForCurrentRecovery = false
    const [panel, { refetch }] = createResource(async () => {
      try {
        const loaded = await load()
        setImportFailed(false)
        setRetiredBundle(false)
        return loaded
      } catch (error) {
        const staleOrTransport = isStaleChunkImportError(error)
        setImportFailed(staleOrTransport)
        if (staleOrTransport) {
          const drifted = await probeSettingsBundleDrift()
          if (drifted) setRetiredBundle(true)
        }
        throw error
      }
    })
    createEffect(() => {
      const connected = appStore.connected
      if (!connected) {
        wasDisconnected = true
        retriedForCurrentRecovery = false
        return
      }
      if (
        !shouldAutoRetrySettingsPanelLoad({
          connected,
          wasDisconnected,
          hasImportFailure: importFailed(),
          retiredBundle: retiredBundle(),
          loading: panel.loading,
          alreadyRetried: retriedForCurrentRecovery,
        })
      ) {
        return
      }
      retriedForCurrentRecovery = true
      wasDisconnected = false
      void probeSettingsBundleDrift().then((drifted) => {
        if (drifted) {
          setRetiredBundle(true)
          return
        }
        if (!importFailed() || !appStore.connected) return
        void refetch()
        boundaryReset?.()
      })
    })
    return (
      <ErrorBoundary
        fallback={(error, reset) => {
          boundaryReset = reset
          return (
            <SettingsPanel>
              <Feedback
                tone="error"
                title={t(failure().title)}
                details={formatErrorDetails(error)}
                actions={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    aria-disabled={panel.loading || undefined}
                    aria-busy={panel.loading || undefined}
                    onClick={() => {
                      if (panel.loading) return
                      if (retiredBundle()) return window.location.reload()
                      void refetch()
                      reset()
                    }}
                  >
                    {t(retiredBundle() ? "common.reload" : panel.loading ? "common.retrying" : "common.retry")}
                  </Button>
                }
              >
                {t(failure().body)}
              </Feedback>
            </SettingsPanel>
          )
        }}
      >
        <Suspense
          fallback={
            <SettingsPanel>
              <Feedback>{t("settings.page_loading")}</Feedback>
            </SettingsPanel>
          }
        >
          <Show when={panel()}>{(loaded) => createComponent(loaded().default, props)}</Show>
        </Suspense>
      </ErrorBoundary>
    )
  }
}

const ABOUT_LINKS: Array<{ href: string; icon: IconName; label: () => string }> = [
  { href: PROJECT_URL, icon: "github", label: () => t("about.source_code") },
  { href: AUTHOR_HOMEPAGE_URL, icon: "web-search", label: () => t("about.homepage") },
  { href: `mailto:${AUTHOR_EMAIL}`, icon: "mailbox", label: () => t("about.email") },
  { href: PROJECT_ISSUES_URL, icon: "info-circle", label: () => t("about.issues") },
]

function runtimeTypeLabel(): string {
  const hostKind = getHostTransport().kind
  return t(hostKind === "tauri" ? "about.runtime_tauri" : "about.runtime_browser")
}

function loadedTaskCountLabel(): string {
  if (!activeProjectDirectory()) return t("about.rt_tasks_no_project")
  if (!appStore.connected || boardStore.tasksError) return t("about.rt_unavailable")
  if (!boardStore.tasksLoaded) return t("about.rt_tasks_not_loaded")
  return boardStore.tasks.length.toLocaleString(localeTag())
}

export function createConfigPanels(props: {
  onOpenArchivedItem: (row: WorkLedgerItemRow, trigger: HTMLButtonElement) => Promise<void>
  openReleaseNotes: () => void
  revealMcpAssignments: (section: HTMLElement) => void
  openMcpAssignment: (experience: ConversationExperience) => void
}) {
  const { openReleaseNotes, revealMcpAssignments, openMcpAssignment } = props
  const aboutTechnicalRows = createMemo(() => {
    const rows: Array<[string, string]> = [
      [t("about.rt_core"), appStore.coreVersion || t("about.rt_unavailable")],
      [t("about.rt_server"), settingsStore.serverUrl || "-"],
      [t("about.rt_pid"), typeof appStore.serverPid === "number" ? String(appStore.serverPid) : "-"],
      [t("about.rt_directory"), settingsStore.directory || "-"],
    ]
    return rows
  })
  const renderActivePanel = (tab: Exclude<ConfigDialogTab, "scheduled">) => {
    switch (tab) {
      case "general":
        return <GeneralPanel />
      case "appearance":
        return <AppearancePanel />
      case "code":
        return (
          <ConversationCapabilityPanel
            experience="chat"
            directory={activeProjectDirectory}
            onMcpSectionReady={revealMcpAssignments}
          />
        )
      case "work":
        return (
          <ConversationCapabilityPanel
            experience="work"
            directory={activeProjectDirectory}
            onMcpSectionReady={revealMcpAssignments}
          />
        )
      case "expert-squad-install":
        return <ExpertSquadMarketPanel />
      case "expert-squad":
        return <ExpertSquadPanel />
      case "channel":
        return <ChannelsPanel directory={activeProjectDirectory()} />
      case "skill":
        return <SkillResourceManagementPanel directory={activeProjectDirectory} />
      case "mission-skill":
        return <MissionSkillPanel />
      case "mcp":
        return (
          <McpResourceManagementPanel directory={activeProjectDirectory} onOpenMcpAssignment={openMcpAssignment} />
        )
      case "browser-computer":
        return <BrowserComputerPanel />
      case "memory":
        return <MemoryContextPanel />
      case "network":
        return <NetworkPanel />
      case "providers":
        return <ProvidersPanel />
      case "usage":
        return <UsagePanel />
      case "archive":
        return <ArchivePanel onOpenItem={props.onOpenArchivedItem} />
      case "changelog":
        return <ReleaseNotesPanel />
      case "about": {
        const { capabilities, kind } = getHostTransport()
        const isMacosNativeMenu = usesNativeMacosMenu(__OPENCORVUS_BUILD_PLATFORM__, kind)
        const shortcutHost = { nativeMacosMenu: isMacosNativeMenu, webHost: kind === "browser" }
        const newChatShortcut = resolveFileShortcut("new-chat", shortcutHost)
        const settingsShortcut = resolveFileShortcut("settings", shortcutHost)
        return (
          <SettingsPanel class="about-panel">
            <section class="about-hero">
              <div class="about-hero__identity">
                <div class="about-hero__mark" aria-hidden="true">
                  <BrandLogo />
                </div>
                <div class="about-hero__copy">
                  <span class="about-hero__eyebrow">{runtimeTypeLabel()}</span>
                  <strong>OpenCorvus</strong>
                  <span class="about-hero__byline">
                    {t("about.by")}{" "}
                    <a href={AUTHOR_GITHUB_URL} target="_blank" rel="noopener noreferrer">
                      杨恒
                    </a>
                  </span>
                </div>
                <span class="about-hero__version">
                  {t("about.rt_overlay")} · v{OVERLAY_VERSION}
                </span>
              </div>
              <div class="about-hero__statement">
                <p class="about-hero__slogan">{t("about.slogan")}</p>
                <p class="about-hero__note">{t("about.self_built")}</p>
              </div>
              <nav class="about-hero__links" aria-label={t("about.links")}>
                <For each={ABOUT_LINKS}>
                  {(link) => (
                    <LinkButton
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      href={link.href}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <Icon name={link.icon} size="compact" />
                      {link.label()}
                    </LinkButton>
                  )}
                </For>
              </nav>
            </section>

            <section class="about-runtime" aria-label={t("about.runtime")}>
              <header class="about-section-heading">{t("about.runtime")}</header>
              <div class="about-runtime__summary">
                <div>
                  <span>{t("about.rt_connection")}</span>
                  <strong data-state={appStore.connectionStatus}>
                    {appStore.connectionStatus === "online"
                      ? t("about.rt_connected")
                      : appStore.connectionStatus === "connecting"
                        ? t("titlebar.connection.connecting")
                        : t("about.rt_disconnected")}
                  </strong>
                </div>
                <div>
                  <span>{t("about.runtime_type")}</span>
                  <strong>{runtimeTypeLabel()}</strong>
                </div>
                <div>
                  <span>{t("about.rt_tasks")}</span>
                  <strong>{loadedTaskCountLabel()}</strong>
                </div>
              </div>
              <Disclosure.Root class="about-disclosure">
                <Disclosure.Trigger indicatorPosition="end">{t("about.technical_details")}</Disclosure.Trigger>
                <Disclosure.Content>
                  <SettingsSurface id="aboutRuntimeGrid">
                    <For each={aboutTechnicalRows()}>{(row) => <SettingsRow title={row[0]} value={row[1]} />}</For>
                  </SettingsSurface>
                </Disclosure.Content>
              </Disclosure.Root>
            </section>
            <SettingsSurface class="about-card">
              <SettingsRow
                title={t("releases.title")}
                desc={t("releases.about_description")}
                actions={
                  <Button variant="outline" size="sm" tone="neutral" onClick={openReleaseNotes}>
                    {t("releases.read")}
                  </Button>
                }
              />
            </SettingsSurface>
            <Show when={desktopUpdateSupported()}>
              <DesktopUpdatePanel />
            </Show>
            <Disclosure.Root class="about-disclosure about-shortcuts">
              <Disclosure.Trigger indicatorPosition="end">{t("about.shortcuts")}</Disclosure.Trigger>
              <Disclosure.Content>
                <SettingsSurface>
                  <Show when={capabilities.nativeCommands["devtools.toggle"]}>
                    <SettingsRow align="center" title={t("about.shortcut_devtools")} actions={<kbd>F12</kbd>} />
                  </Show>
                  <Show when={capabilities.ui.overlayZoomHotkeys}>
                    <SettingsRow align="center" title={t("about.shortcut_zoom_in")} actions={<kbd>{primaryShortcut("=").display}</kbd>} />
                    <SettingsRow align="center" title={t("about.shortcut_zoom_out")} actions={<kbd>{primaryShortcut("-").display}</kbd>} />
                    <SettingsRow align="center" title={t("about.shortcut_zoom_reset")} actions={<kbd>{primaryShortcut("0").display}</kbd>} />
                  </Show>
                  <Show when={newChatShortcut}>
                    {(shortcut) => (
                      <SettingsRow align="center" title={t("titlebar.file.new_chat")} actions={<kbd>{shortcut().display}</kbd>} />
                    )}
                  </Show>
                  <SettingsRow align="center" title={t("command_palette.label")} actions={<kbd>{COMMAND_PALETTE_SHORTCUT.display}</kbd>} />
                  <SettingsRow align="center" title={t("titlebar.edit.search")} actions={<kbd>{isMacosNativeMenu ? MACOS_SEARCH_SHORTCUT.display : SEARCH_SHORTCUT.display}</kbd>} />
                  <SettingsRow align="center" title={t("quick_open.title")} actions={<kbd>{QUICK_OPEN_SHORTCUT.display}</kbd>} />
                  <SettingsRow align="center" title={t("explorer.browse_project_files")} actions={<kbd>{dockPanelShortcut("explorer")}</kbd>} />
                  <SettingsRow align="center" title={t("cmdk.right_dock.search")} actions={<kbd>{dockPanelShortcut("search")}</kbd>} />
                  <SettingsRow align="center" title={t("cmdk.right_dock.terminal")} actions={<kbd>{dockPanelShortcut("terminal")}</kbd>} />
                  <Show when={settingsShortcut}>
                    {(shortcut) => (
                      <SettingsRow align="center" title={t("cmdk.suggested.settings")} actions={<kbd>{shortcut().display}</kbd>} />
                    )}
                  </Show>
                  <SettingsRow align="center" title={t("about.shortcut_send")} actions={<kbd>Enter</kbd>} />
                  <SettingsRow align="center" title={t("about.shortcut_newline")} actions={<kbd>Shift+Enter</kbd>} />
                  <SettingsRow align="center" title={t("about.shortcut_toggle_dock")} actions={<kbd>{DOCK_SHORTCUTS.toggle.display}</kbd>} />
                  <SettingsRow align="center" title={t("about.shortcut_expand_dock")} actions={<kbd>{DOCK_SHORTCUTS.expand.display}</kbd>} />
                  <SettingsRow align="center" title={t("about.shortcut_close")} actions={<kbd>Esc</kbd>} />
                </SettingsSurface>
              </Disclosure.Content>
            </Disclosure.Root>
          </SettingsPanel>
        )
      }
    }
  }

  return renderActivePanel
}

import { createMemo, Show } from "solid-js"
import { formatErrorDetails } from "../../../services/diagnostics"
import { appStore } from "../../../store/app"
import { messageStore } from "../../../store/messages"
import { connectionPresentation } from "../../../utils/connection-presentation"
import { RsiInfoIcon } from "../RsiInfoIcon"
import { t } from "../../../utils/i18n"
import { Button } from "../../ui/Button"
import { Feedback } from "../../ui/Feedback"
import { Icon } from "../../ui/Icon"
import { SettingsPanel, SettingsSurface } from "../layout"
import { type GenomeModel } from "./controller"
import { StatusCard } from "./StatusCard"
import { DiffDrawer } from "./DiffDrawer"
import { EvolutionFeed } from "./EvolutionFeed"
import { Preferences } from "./Preferences"
import { DeveloperOptions } from "./DeveloperOptions"
import { revealSection } from "./presentation"

export function GenomeView(input: { model: GenomeModel }) {
  let settingsToggleButton: HTMLButtonElement | undefined
  const {
    refs,
    projectDirectory,
    overviewState,
    activePointer,
    effectiveScope,
    refresh,
    busyAction,
    actionBanner,
    settingsOpen,
    setSettingsOpen,
    diffState,
    switchScope,
    activeInventory,
    overviewEntries,
    currentReadiness,
    openCurrentConversation,
    operationEntries,
  } = input.model
  const replayIsolationNotice = createMemo(() => {
    const isolation = currentReadiness()?.replayIsolation
    if (isolation && !isolation.available) {
      return t("rsi.qualify.isolation_unavailable", { backend: isolation.backend })
    }
  })
  const closeSettings = () => {
    setSettingsOpen(false)
    queueMicrotask(() => {
      if (settingsToggleButton?.isConnected) settingsToggleButton.focus()
    })
  }
  return (
    <SettingsPanel
      ref={(node) => {
        refs.panelRoot = node
      }}
      class="rsi-genome-panel"
      data-ui="rsi-genome-panel"
      onKeyDown={(event) => {
        if (
          settingsOpen() &&
          !event.defaultPrevented &&
          event.key === "Escape" &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          !event.shiftKey
        ) {
          event.preventDefault()
          event.stopPropagation()
          closeSettings()
        }
      }}
    >
      <div class="rsi-topbar" data-ui="rsi-panel-heading" tabIndex={-1} aria-label={t("rsi.header_title")}>
        <div class="rsi-segmented" role="group" aria-label={t("rsi.scope.aria")}>
          <button
            type="button"
            class="rsi-segmented__item"
            data-active={effectiveScope() === "global" ? "true" : "false"}
            aria-pressed={effectiveScope() === "global"}
            data-ui="rsi-scope-global"
            onClick={() => switchScope("global")}
          >
            <span>{t("rsi.scope.global_short")}</span>
          </button>
          <button
            type="button"
            class="rsi-segmented__item"
            data-active={effectiveScope() === "project" ? "true" : "false"}
            aria-pressed={effectiveScope() === "project"}
            disabled={!projectDirectory()}
            data-ui="rsi-scope-project"
            onClick={() => switchScope("project")}
          >
            <span>{t("rsi.scope.project_short")}</span>
          </button>
        </div>

        <div class="rsi-topbar__tools">
          <Button
            type="button"
            size="icon"
            variant="ghost"
            tone="neutral"
            class="rsi-info-icon"
            data-ui="rsi-open-gateway-chat"
            data-active-dot={["running", "staged"].includes(currentReadiness()?.state ?? "") ? "true" : undefined}
            title={t("rsi.chat.label")}
            aria-label={t("rsi.chat.label")}
            disabled={!activePointer()}
            onClick={(event) => openCurrentConversation(event.currentTarget)}
          >
            <Icon name="message" size="compact" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            tone="neutral"
            class="rsi-info-icon"
            disabled={Boolean(busyAction())}
            title={t("common.refresh")}
            aria-label={t("common.refresh")}
            data-ui="rsi-refresh"
            onClick={refresh}
          >
            <Icon name="refresh" size="compact" />
          </Button>
          <Button
            ref={(node) => {
              settingsToggleButton = node
            }}
            type="button"
            size="icon"
            variant="ghost"
            tone="neutral"
            class="rsi-info-icon"
            data-ui="rsi-settings-toggle"
            title={t("rsi.settings.title")}
            aria-label={t("rsi.settings.title")}
            aria-pressed={settingsOpen()}
            onClick={() => setSettingsOpen(!settingsOpen())}
          >
            <Icon name="config-general" size="compact" />
          </Button>
          <RsiInfoIcon
            dataUi="rsi-overview-metrics"
            label={t("rsi.info.overview_label")}
            heading={t("rsi.info.overview_heading")}
            entries={overviewEntries()}
            note={replayIsolationNotice()}
            placement="bottom-end"
          />
        </div>
      </div>

      <Show when={overviewState().status === "refreshing"}>
        <SettingsSurface>
          <Feedback>{t("rsi.loading")}</Feedback>
        </SettingsSurface>
      </Show>

      <Show when={overviewState().status === "retired"}>
        <SettingsSurface>
          <Feedback tone="warning" data-ui="rsi-overview-disconnected">
            {t(
              connectionPresentation(appStore.connectionStatus, messageStore.sseStatus).status === "offline"
                ? "connection.banner_backend_offline"
                : "connection.banner_backend_connecting",
            )}
          </Feedback>
        </SettingsSurface>
      </Show>

      <Show when={overviewState().status === "failed" ? (overviewState() as { status: "failed"; error: unknown; stale?: unknown }) : null}>
        {(failed) => (
          <SettingsSurface>
            <Feedback
              tone="error"
              details={formatErrorDetails(failed().error)}
              actions={
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  tone="neutral"
                  aria-disabled={overviewState().status === "refreshing" || undefined}
                  aria-busy={overviewState().status === "refreshing" || undefined}
                  onClick={(event) => {
                    if (overviewState().status === "refreshing") return
                    const trigger = event.currentTarget
                    const hadFocus = document.activeElement === trigger || trigger.contains(document.activeElement)
                    refresh()
                    if (hadFocus) {
                      const refreshBtn = refs.panelRoot?.querySelector<HTMLButtonElement>('[data-ui="rsi-refresh"]')
                      if (refreshBtn?.isConnected && !refreshBtn.disabled) {
                        refreshBtn.focus({ preventScroll: true })
                      }
                    }
                  }}
                >
                  {t(overviewState().status === "refreshing" ? "common.retrying" : "common.retry")}
                </Button>
              }
            >
              {t(failed().stale ? "rsi.overview_stale" : "rsi.load_failed")}
            </Feedback>
          </SettingsSurface>
        )}
      </Show>

      <Show when={currentReadiness() && activeInventory()}>
        <Show when={settingsOpen()} fallback={<StatusCard model={input.model} replayIsolationNotice={replayIsolationNotice()} />}>
          <div class="rsi-settings-head">
            <h3 class="rsi-section-title">{t("rsi.settings.title")}</h3>
            <Button
              type="button"
              variant="ghost"
              tone="accent"
              size="sm"
              data-ui="rsi-settings-back"
              onClick={closeSettings}
            >
              {t("rsi.settings.done")}
            </Button>
          </div>
        </Show>
        <Show when={actionBanner()}>
          {(banner) => (
            <Feedback
              ref={(node) => {
                if (busyAction() === "qualify" || busyAction() === "reject") revealSection(node)
              }}
              tone={banner().tone}
              title={banner().message ? banner().title : undefined}
              details={banner().detail}
              actions={
                <RsiInfoIcon
                  label={t("rsi.info.operation_ids")}
                  heading={t("rsi.info.operation_ids")}
                  entries={operationEntries(banner())}
                />
              }
            >
              {banner().message || banner().title}
            </Feedback>
          )}
        </Show>
        <Show when={!settingsOpen()}>
          <Show when={diffState().status !== "idle"}>
            <DiffDrawer model={input.model} />
          </Show>
          <EvolutionFeed model={input.model} />
        </Show>
        <Show when={settingsOpen()}>
          <Preferences model={input.model} />
          <DeveloperOptions model={input.model} />
        </Show>
      </Show>
    </SettingsPanel>
  )
}

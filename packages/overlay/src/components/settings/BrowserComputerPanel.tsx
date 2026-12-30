import { createSignal, For, Show } from "solid-js"
import { appStore } from "../../store/app"
import { t } from "../../utils/i18n"
import { formatErrorSummary } from "../../utils/error-details"
import { BrowserExtensionCard } from "../BrowserExtensionCard"
import { Badge } from "../ui/Badge"
import { Button } from "../ui/Button"
import { Feedback } from "../ui/Feedback"
import { SegmentedControl } from "../ui/SegmentedControl"
import { Switch } from "../ui/Switch"
import { TextField } from "../ui/TextField"
import { SettingsGroup, SettingsPanel, SettingsRow } from "./layout"
import { SettingsProjectScope } from "./SettingsProjectScope"
import { SettingsProjectFolderButton } from "./SettingsProjectFolderButton"
import { createBrowserComputerPanel } from "./BrowserComputerPanel.controller"

export default function BrowserComputerPanel() {
  const controller = createBrowserComputerPanel()
  const [cdpEndpointFocused, setCdpEndpointFocused] = createSignal(false)
  const {
    directory, projectPicker, browserEnabled, setBrowserEnabled, extension, savedDraft, setBaseline,
    browserMode, setBrowserMode, cdpEndpoint, setCdpEndpoint, allowPrivateNetwork, setAllowPrivateNetwork,
    browserHeadless, setBrowserHeadless, computerEnabled, setComputerEnabled, captureScope, setCaptureScope,
    agentCursor, setAgentCursor, appDenylist, setAppDenylist, saving, saveNotice, setSaveNotice, saveError,
    setSaveError, cdpEndpointError, setCdpEndpointError, persistEphemeralDraft, applyEdit, dirty,
    computerEnabledSaved, healthSource, health, refetchHealth, healthSummary, browserModeOptions,
    captureScopeOptions, ready, canSave, handleDraftTextKeyDown, saveChanges, resetDraft,
  } = controller

  return (
    <SettingsPanel
      ref={(el) => {
        controller.panelRef = el
      }}
      tabIndex={-1}
      class="automation-settings-panel"
      data-ui="browser-computer-settings-panel"
    >
      <Show
        when={directory()}
        fallback={
          <Feedback
            tone="info"
            title={t("automation.project_required_title")}
            actions={<SettingsProjectFolderButton picker={projectPicker} primary />}
          >
            {t("automation.project_required_body")}
          </Feedback>
        }
      >
        {(dir) => (
          <SettingsProjectScope
            directory={dir()}
            triggerRef={(el) => {
              controller.projectScopeTrigger = el
            }}
          />
        )}
      </Show>

      <SettingsGroup
        title={t("automation.browser.title")}
        description={t("automation.browser.description")}
      >
        <SettingsRow
          title={<label for="settings-browser-enabled">{t("automation.browser.enabled")}</label>}
          desc={t("automation.browser.enabled_hint")}
          align="center"
          interactive
          actions={
            <Switch
              inputID="settings-browser-enabled"
              data-ui="settings-browser-enabled"
              checked={browserEnabled()}
              disabled={!ready() || saving()}
              onChange={(checked) => applyEdit(() => setBrowserEnabled(checked))}
            />
          }
        />

        <SettingsRow
          title={t("automation.browser.mode.label")}
          desc={t("automation.browser.mode.hint")}
        >
          <SegmentedControl
            class="browser-extension-modes"
            options={browserModeOptions().map((option) => ({ ...option, disabled: !ready() || saving() || extension()?.busy() }))}
            value={browserMode()}
            ariaLabel={t("automation.browser.mode.label")}
            size="sm"
            onChange={(next) => applyEdit(() => setBrowserMode(next))}
          />
        </SettingsRow>

        <SettingsRow>
          <BrowserExtensionCard variant="settings" monitor={extension} disabled={saving()}
            onModeChanged={() => {
              const mode = savedDraft().browserMode
              setBaseline(previous => ({ ...previous, browserMode: mode }))
              setBrowserMode(mode)
              persistEphemeralDraft()
              setSaveNotice("")
              setSaveError(null)
              setCdpEndpointError(null)
            }}
          />
        </SettingsRow>

        <Show when={browserMode() === "cdp_endpoint" || cdpEndpoint().trim().length > 0 || cdpEndpointFocused()}>
          <SettingsRow>
            <TextField.Root as="label" invalid={Boolean(cdpEndpointError())}>
              <TextField.Label>{t("automation.browser.cdp_endpoint_label")}</TextField.Label>
              <TextField.Input
                ref={(el) => {
                  controller.cdpEndpointInput = el
                }}
                type="url"
                spellcheck={false}
                autocomplete="off"
                data-ui="settings-browser-cdp-endpoint"
                value={cdpEndpoint()}
                placeholder="http://127.0.0.1:9222"
                disabled={!ready() || saving()}
                onFocus={() => setCdpEndpointFocused(true)}
                onBlur={() => setCdpEndpointFocused(false)}
                onKeyDown={(e) => handleDraftTextKeyDown(e, false)}
                onInput={(e) => applyEdit(() => setCdpEndpoint(e.currentTarget.value))}
              />
              <Show when={cdpEndpointError()}>
                {(issue) => (
                  <TextField.ErrorMessage role="alert">
                    {t(
                      issue() === "required"
                        ? "automation.browser.cdp_endpoint_required"
                        : "automation.browser.cdp_endpoint_invalid",
                    )}
                  </TextField.ErrorMessage>
                )}
              </Show>
            </TextField.Root>
          </SettingsRow>
        </Show>

        <SettingsRow
          title={<label for="settings-browser-private-net">{t("automation.browser.allow_private_network")}</label>}
          desc={t("automation.browser.allow_private_network_hint")}
          align="center"
          interactive
          actions={
            <Switch
              inputID="settings-browser-private-net"
              data-ui="settings-browser-private-net"
              checked={allowPrivateNetwork()}
              disabled={!ready() || saving()}
              onChange={(checked) => applyEdit(() => setAllowPrivateNetwork(checked))}
            />
          }
        />

        <SettingsRow
          title={<label for="settings-browser-headless">{t("automation.browser.headless")}</label>}
          desc={t("automation.browser.headless_hint")}
          align="center"
          interactive
          actions={
            <Switch
              inputID="settings-browser-headless"
              data-ui="settings-browser-headless"
              checked={browserHeadless()}
              disabled={!ready() || saving()}
              onChange={(checked) => applyEdit(() => setBrowserHeadless(checked))}
            />
          }
        />
      </SettingsGroup>

      <SettingsGroup
        title={t("automation.computer.title")}
        description={t("automation.computer.description")}
      >
        <SettingsRow
          title={<label for="settings-computer-enabled">{t("automation.computer.enabled")}</label>}
          desc={t("automation.computer.enabled_hint")}
          align="center"
          interactive
          actions={
            <Switch
              inputID="settings-computer-enabled"
              data-ui="settings-computer-enabled"
              checked={computerEnabled()}
              disabled={!ready() || saving()}
              onChange={(checked) => applyEdit(() => setComputerEnabled(checked))}
            />
          }
        />

        <SettingsRow
          title={t("automation.computer.scope.label")}
          desc={t("automation.computer.scope.hint")}
          align="center"
          actions={
            <SegmentedControl
              options={captureScopeOptions().map((option) => ({ ...option, disabled: !ready() || saving() }))}
              value={captureScope()}
              ariaLabel={t("automation.computer.scope.label")}
              size="sm"
              onChange={(next) => applyEdit(() => setCaptureScope(next))}
            />
          }
        />

        <SettingsRow
          title={<label for="settings-computer-cursor">{t("automation.computer.agent_cursor")}</label>}
          desc={t("automation.computer.agent_cursor_hint")}
          align="center"
          interactive
          actions={
            <Switch
              inputID="settings-computer-cursor"
              data-ui="settings-computer-cursor"
              checked={agentCursor()}
              disabled={!ready() || saving()}
              onChange={(checked) => applyEdit(() => setAgentCursor(checked))}
            />
          }
        />

        <SettingsRow
          title={t("automation.computer.self_control_title")}
          desc={t("automation.computer.self_control_hint")}
          align="center"
          actions={<Badge tone="ok">{t("automation.computer.self_control_badge")}</Badge>}
        />

        <SettingsRow>
          <TextField.Root as="label" variant="multiline">
            <TextField.Label>{t("automation.computer.app_denylist_label")}</TextField.Label>
            <TextField.TextArea
              rows={2}
              spellcheck={false}
              autocomplete="off"
              data-ui="settings-computer-app-denylist"
              value={appDenylist()}
              placeholder="1Password, Bitwarden, Keychain Access"
              disabled={!ready() || saving()}
              onKeyDown={(e) => handleDraftTextKeyDown(e, true)}
              onInput={(e) => applyEdit(() => setAppDenylist(e.currentTarget.value))}
            />
          </TextField.Root>
        </SettingsRow>

        <SettingsRow
          title={t("automation.computer.driver_health_title")}
          desc={
            !computerEnabledSaved()
              ? t("automation.computer.driver_health_disabled")
              : health.loading
                ? t("automation.computer.driver_health_checking")
                : health.error
                  ? t("automation.computer.driver_health_error", { error: formatErrorSummary(health.error) })
                  : healthSummary()
                    ? healthSummary()!.status === "ok"
                      ? t("automation.computer.driver_health_ready", {
                          version: healthSummary()!.version,
                          platform: healthSummary()!.platform,
                        })
                      : t("automation.computer.driver_health_degraded", {
                          version: healthSummary()!.version,
                          platform: healthSummary()!.platform,
                          overall: healthSummary()!.overall,
                        })
                    : t("automation.computer.driver_health_disconnected")
          }
          align="center"
          actions={
            <div class="automation-settings-panel__health-actions">
              <Show when={!computerEnabledSaved() || !health.loading}>
                <Badge
                  tone={
                    !computerEnabledSaved()
                      ? "neutral"
                      : health.error || !healthSummary() || healthSummary()!.status !== "ok"
                        ? "warn"
                        : "ok"
                  }
                >
                  {!computerEnabledSaved()
                    ? t("automation.computer.driver_health_disabled_badge")
                    : health.error || !healthSummary()
                      ? t("automation.computer.driver_health_unavailable")
                      : healthSummary()!.status === "ok"
                        ? t("automation.computer.driver_health_ok")
                        : t("automation.computer.driver_health_attention")}
                </Badge>
              </Show>
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                data-ui="settings-computer-health-recheck"
                disabled={!appStore.connected || !directory() || !computerEnabledSaved()}
                aria-disabled={health.loading || undefined}
                aria-busy={health.loading || undefined}
                onClick={() => {
                  if (!health.loading && healthSource()) void refetchHealth()
                }}
              >
                {t("automation.computer.driver_health_recheck")}
              </Button>
            </div>
          }
        />
        <Show when={healthSummary()}>
          {(summary) => (
            <For each={["discovery", "capture", "control"] as const}>
              {(capability) => (
                <SettingsRow
                  title={t(`automation.computer.readiness.${capability}`)}
                  align="center"
                  actions={
                    <Badge tone={summary().readiness[capability] ? "ok" : "warn"}>
                      {t(summary().readiness[capability]
                        ? "automation.computer.driver_health_ok"
                        : "automation.computer.driver_health_unavailable")}
                    </Badge>
                  }
                />
              )}
            </For>
          )}
        </Show>
        <Show when={healthSummary()} keyed>
          {(summary) => summary.status === "degraded" && (
            <Feedback
              tone="warning"
              data-ui="settings-computer-health-issues"
              title={t("automation.computer.driver_health_issues_heading")}
              details={summary.issues.map((check) => `[${check.status}] ${check.name}: ${check.message}`).join("\n")}
            >
              {t(summary.remediationKey)}
            </Feedback>
          )}
        </Show>
      </SettingsGroup>

      <Show when={saveError()}>
        {(err) => (
          <div ref={(el) => { controller.saveFeedbackRef = el }} tabIndex={-1}>
            <Feedback tone={err().warning ? "warning" : "error"} details={err().details}>
              {t(err().key, { error: err().error ?? "" })}
            </Feedback>
          </div>
        )}
      </Show>
      <Show when={saveNotice()}>
        {(notice) => (
          <div ref={(el) => { controller.saveFeedbackRef = el }} tabIndex={-1}>
            <Feedback tone="success">{t(notice())}</Feedback>
          </div>
        )}
      </Show>

      <div class="automation-settings-panel__footer">
        <Button
          type="button"
          variant="outline"
          size="sm"
          tone="neutral"
          data-ui="settings-automation-reset"
          disabled={!dirty()}
          aria-disabled={saving() || undefined}
          onClick={(event) => {
            if (!saving()) resetDraft(event.currentTarget)
          }}
        >
          {t("automation.reset")}
        </Button>
        <Button
          type="button"
          variant="solid"
          size="sm"
          tone="accent"
          data-ui="settings-automation-save"
          disabled={!ready() || !dirty()}
          aria-disabled={saving() || Boolean(extension()?.busy()) || undefined}
          aria-busy={saving() || undefined}
          onClick={(event) => {
            if (canSave()) void saveChanges(event.currentTarget)
          }}
        >
          {saving() ? t("common.saving") : t("common.save")}
        </Button>
      </div>
    </SettingsPanel>
  )
}

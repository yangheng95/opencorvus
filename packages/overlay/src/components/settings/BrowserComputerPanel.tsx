import { createEffect, createMemo, createResource, createSignal, Show } from "solid-js"
import type { BrowserExtensionStatus, ConfigGetResponse } from "@opencorvus-ai/sdk"
import { appStore } from "../../store/app"
import { currentProjectConfigRequestOptions, patchConfig, projectConfigWriteEvidence } from "../../services/config"
import { captureApiAuthority } from "../../services/api"
import { getComputerHealth, summarizeComputerHealth } from "../../services/computer"
import { activeProjectDirectory } from "../../services/project-directory"
import { t } from "../../utils/i18n"
import { formatErrorDetails, formatErrorSummary } from "../../utils/error-details"
import { BrowserExtensionCard, createBrowserExtensionMonitor } from "../BrowserExtensionCard"
import { Badge } from "../ui/Badge"
import { Button } from "../ui/Button"
import { Feedback } from "../ui/Feedback"
import { SegmentedControl, type SegmentedControlOption } from "../ui/SegmentedControl"
import { Switch } from "../ui/Switch"
import { TextField } from "../ui/TextField"
import { SettingsGroup, SettingsPanel, SettingsRow } from "./layout"
import { SettingsProjectScope } from "./SettingsProjectScope"
import { createSettingsProjectFolderPicker, SettingsProjectFolderButton } from "./SettingsProjectFolderButton"

type BrowserMode = BrowserExtensionStatus["currentMode"]
type ComputerCaptureScope = "auto" | "window" | "desktop"

const DEFAULT_SENSITIVE_APPS = [
  "1Password",
  "Bitwarden",
  "KeePass",
  "KeePassXC",
  "LastPass",
  "Dashlane",
  "Keychain Access",
  "Credential Manager",
  "SecurityAgent",
  "CoreServicesUIAgent",
  "UserAccountControl",
  "consent",
  "CredentialUIBroker",
  "polkit-gnome-authentication-agent",
  "polkit-kde-authentication-agent",
  "gcr-prompter",
  "seahorse",
]

function parseBrowserConfig(config: ConfigGetResponse | null | undefined) {
  const browser = config?.browser && typeof config.browser === "object" ? config.browser : {}
  const mode: BrowserMode =
    browser.mode === "extension" ||
    browser.mode === "remote_debugging" ||
    browser.mode === "attached_chrome" ||
    browser.mode === "cdp_endpoint"
      ? browser.mode
      : "isolated"
  return {
    enabled: browser.enabled !== false,
    mode,
    cdpEndpoint: typeof browser.cdp_endpoint === "string" ? browser.cdp_endpoint : "",
    allowPrivateNetwork: browser.allow_private_network === true,
    headless: browser.headless === true,
  }
}

function parseComputerConfig(config: ConfigGetResponse | null | undefined) {
  const computer = config?.computer && typeof config.computer === "object" ? config.computer : {}
  const rawScope: unknown = computer.default_capture_scope
  const scope: ComputerCaptureScope = rawScope === "window" || rawScope === "desktop" ? rawScope : "auto"
  const denylist = Array.isArray(computer.app_denylist)
    ? computer.app_denylist.filter((item: unknown): item is string => typeof item === "string" && item.trim().length > 0)
    : DEFAULT_SENSITIVE_APPS
  return {
    enabled: computer.enabled !== false,
    defaultCaptureScope: scope,
    agentCursor: computer.agent_cursor !== false,
    appDenylist: denylist.join(", "),
  }
}


export default function BrowserComputerPanel() {
  const directory = createMemo(() => activeProjectDirectory().trim())
  let projectScopeTrigger: HTMLElement | undefined
  const projectPicker = createSettingsProjectFolderPicker({
    directory,
    projectScopeTrigger: () => projectScopeTrigger,
  })

  const [browserEnabled, setBrowserEnabled] = createSignal(true)
  const extension = createBrowserExtensionMonitor()
  const savedMode = createMemo(() => parseBrowserConfig(appStore.config).mode)
  const [modeDraft, setModeDraft] = createSignal<BrowserMode>()
  const browserMode = () => modeDraft() ?? savedMode()
  const [cdpEndpoint, setCdpEndpoint] = createSignal("")
  const [allowPrivateNetwork, setAllowPrivateNetwork] = createSignal(false)
  const [browserHeadless, setBrowserHeadless] = createSignal(false)

  const [computerEnabled, setComputerEnabled] = createSignal(true)
  const [captureScope, setCaptureScope] = createSignal<ComputerCaptureScope>("auto")
  const [agentCursor, setAgentCursor] = createSignal(true)
  const [appDenylist, setAppDenylist] = createSignal(DEFAULT_SENSITIVE_APPS.join(", "))

  const [saving, setSaving] = createSignal(false)
  const [saveNotice, setSaveNotice] = createSignal("")
  const [saveError, setSaveError] = createSignal<{ key: string; error?: string; details?: string; warning?: boolean } | null>(null)
  const [otherEdits, setDirty] = createSignal(false)
  const scope = createMemo(() => {
    return directory() ? Object.freeze(currentProjectConfigRequestOptions()) : undefined
  })
  let draftOwner: ReturnType<typeof scope>
  let editRevision = 0
  function edited() {
    draftOwner = scope()
    editRevision++
    setSaveError(null)
    setSaveNotice("")
  }
  createEffect(() => {
    scope()
    draftOwner = undefined
    editRevision++
    setSaving(false)
    setModeDraft(undefined)
    setDirty(false)
    setSaveError(null)
    setSaveNotice("")
  })
  const dirty = () => otherEdits() || browserMode() !== savedMode()

  const [health, { refetch: refetchHealth }] = createResource(
    () => (appStore.connected && directory() ? { authority: captureApiAuthority(), directory: directory() } : undefined),
    async (source) => {
      if (!source) return null
      return await getComputerHealth()
    },
  )
  const healthSummary = createMemo(() => {
    if (health.loading || health.error) return null
    const report = health()
    return report ? summarizeComputerHealth(report) : null
  })

  createEffect(() => {
    scope()
    const cfg = appStore.config
    if (dirty()) return
    const browser = parseBrowserConfig(cfg)
    setBrowserEnabled(browser.enabled)
    setCdpEndpoint(browser.cdpEndpoint)
    setAllowPrivateNetwork(browser.allowPrivateNetwork)
    setBrowserHeadless(browser.headless)

    const computer = parseComputerConfig(cfg)
    setComputerEnabled(computer.enabled)
    setCaptureScope(computer.defaultCaptureScope)
    setAgentCursor(computer.agentCursor)
    setAppDenylist(computer.appDenylist)
  })

  const browserModeOptions = (): SegmentedControlOption<BrowserMode>[] => [
    { value: "isolated", label: t("automation.browser.mode.isolated"), tone: "accent" },
    { value: "remote_debugging", label: t("automation.browser.mode.remote_debugging"), tone: "ok" },
    { value: "extension", label: t("automation.browser.mode.extension"), tone: "ok" },
    { value: "attached_chrome", label: t("automation.browser.mode.attached_chrome"), tone: "warn" },
    { value: "cdp_endpoint", label: t("automation.browser.mode.cdp_endpoint"), tone: "neutral" },
  ]

  const captureScopeOptions = (): SegmentedControlOption<ComputerCaptureScope>[] => [
    { value: "auto", label: t("automation.computer.scope.auto"), tone: "accent" },
    { value: "window", label: t("automation.computer.scope.window"), tone: "neutral" },
    { value: "desktop", label: t("automation.computer.scope.desktop"), tone: "warn" },
  ]

  const ready = () => Boolean(scope()) && appStore.config != null && appStore.connected && !projectPicker.choosing()

  async function saveChanges() {
    const owner = draftOwner
    if (!owner || scope() !== owner || !ready() || saving() || extension()?.busy()) return
    const revision = editRevision
    const accepted = () => {
      if (revision !== editRevision) return
      setModeDraft(undefined)
      setDirty(false)
    }
    setSaving(true)
    setSaveNotice("")
    setSaveError(null)

    const trimmedEndpoint = cdpEndpoint().trim()
    if (browserMode() === "cdp_endpoint" && trimmedEndpoint) {
      try {
        new URL(trimmedEndpoint)
      } catch {
        setSaveError({ key: "automation.browser.cdp_endpoint_invalid" })
        setSaving(false)
        return
      }
    }

    const parsedDenylist = appDenylist()
      .split(/[,;\n]/)
      .map((item) => item.trim())
      .filter(Boolean)

    try {
      await patchConfig(
        {
          browser: {
            enabled: browserEnabled(),
            mode: browserMode(),
            cdp_endpoint: trimmedEndpoint || null,
            allow_private_network: allowPrivateNetwork(),
            headless: browserHeadless(),
          },
          computer: {
            enabled: computerEnabled(),
            default_capture_scope: captureScope(),
            agent_cursor: agentCursor(),
            app_denylist: parsedDenylist,
          },
        },
        owner,
      )
      if (scope() !== owner) return
      accepted()
      setSaveNotice(revision === editRevision ? "automation.saved" : "settings.earlier_saved")
    } catch (error) {
      if (scope() !== owner) return
      const warning = projectConfigWriteEvidence(error).kind === "committed"
      if (warning) accepted()
      setSaveError({
        warning,
        key: warning ? revision === editRevision ? "channel.config_saved_with_issues" : "settings.earlier_saved_warning" : "automation.save_failed",
        error: formatErrorSummary(error),
        details: formatErrorDetails(error),
      })
    } finally {
      if (scope() === owner) setSaving(false)
    }
  }

  function resetDraft() {
    draftOwner = undefined
    editRevision++
    const cfg = appStore.config
    const browser = parseBrowserConfig(cfg)
    setBrowserEnabled(browser.enabled)
    setModeDraft(undefined)
    setCdpEndpoint(browser.cdpEndpoint)
    setAllowPrivateNetwork(browser.allowPrivateNetwork)
    setBrowserHeadless(browser.headless)

    const computer = parseComputerConfig(cfg)
    setComputerEnabled(computer.enabled)
    setCaptureScope(computer.defaultCaptureScope)
    setAgentCursor(computer.agentCursor)
    setAppDenylist(computer.appDenylist)
    setDirty(false)
    setSaveError(null)
    setSaveNotice("")
  }

  return (
    <SettingsPanel class="automation-settings-panel" data-ui="browser-computer-settings-panel">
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
              projectScopeTrigger = el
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
              onChange={(checked) => {
                setBrowserEnabled(checked)
                setDirty(true)
                edited()
              }}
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
            onChange={(next) => {
              setModeDraft(next === savedMode() ? undefined : next)
              edited()
            }}
          />
        </SettingsRow>

        <SettingsRow>
          <BrowserExtensionCard variant="settings" monitor={extension} disabled={saving()}
            onModeChanged={() => {
              setModeDraft(undefined)
              setSaveNotice("")
              setSaveError(null)
            }}
          />
        </SettingsRow>

        <Show when={browserMode() === "cdp_endpoint" || cdpEndpoint().trim().length > 0}>
          <SettingsRow>
            <TextField.Root as="label">
              <TextField.Label>{t("automation.browser.cdp_endpoint_label")}</TextField.Label>
              <TextField.Input
                type="url"
                value={cdpEndpoint()}
                placeholder="http://127.0.0.1:9222"
                disabled={!ready() || saving()}
                onInput={(e) => {
                  setCdpEndpoint(e.currentTarget.value)
                  setDirty(true)
                  edited()
                }}
              />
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
              onChange={(checked) => {
                setAllowPrivateNetwork(checked)
                setDirty(true)
                edited()
              }}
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
              onChange={(checked) => {
                setBrowserHeadless(checked)
                setDirty(true)
                edited()
              }}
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
              onChange={(checked) => {
                setComputerEnabled(checked)
                setDirty(true)
                edited()
              }}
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
              onChange={(next) => {
                setCaptureScope(next)
                setDirty(true)
                edited()
              }}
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
              onChange={(checked) => {
                setAgentCursor(checked)
                setDirty(true)
                edited()
              }}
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
              value={appDenylist()}
              placeholder="1Password, Bitwarden, Keychain Access"
              disabled={!ready() || saving()}
              onInput={(e) => {
                setAppDenylist(e.currentTarget.value)
                setDirty(true)
                edited()
              }}
            />
          </TextField.Root>
        </SettingsRow>

        <SettingsRow
          title={t("automation.computer.driver_health_title")}
          desc={
            health.loading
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
              <Show when={!health.loading}>
                <Badge tone={health.error || !healthSummary() || healthSummary()!.status !== "ok" ? "warn" : "ok"}>
                  {health.error || !healthSummary()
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
                disabled={health.loading || !appStore.connected || !directory()}
                onClick={() => void refetchHealth()}
              >
                {t("automation.computer.driver_health_recheck")}
              </Button>
            </div>
          }
        />
        <Show when={!health.loading && !health.error && healthSummary()?.status === "degraded"}>
          <Feedback
            tone="warning"
            data-ui="settings-computer-health-issues"
            details={
              healthSummary()!.issues.length > 0
                ? healthSummary()!
                    .issues.map((check) => `[${check.status}] ${check.name}: ${check.message}`)
                    .join("\n")
                : undefined
            }
          >
            {healthSummary()!.issues.length > 0
              ? `${t("automation.computer.driver_health_issues_heading")} ${healthSummary()!
                  .issues.map((check) => `${check.name} — ${check.message.trim().replace(/[.\u3002]+$/, "")}`)
                  .join("; ")}`
              : t("automation.computer.driver_health_degraded", {
                  version: healthSummary()!.version,
                  platform: healthSummary()!.platform,
                  overall: healthSummary()!.overall,
                })}
          </Feedback>
        </Show>
      </SettingsGroup>

      <Show when={saveError()}>
        {(err) => (
          <Feedback tone={err().warning ? "warning" : "error"} details={err().details}>
            {t(err().key, { error: err().error ?? "" })}
          </Feedback>
        )}
      </Show>
      <Show when={saveNotice()}>
        {(notice) => <Feedback tone="success">{t(notice())}</Feedback>}
      </Show>

      <div class="automation-settings-panel__footer">
        <Button
          type="button"
          variant="outline"
          size="sm"
          tone="neutral"
          disabled={!dirty() || saving()}
          onClick={resetDraft}
        >
          {t("automation.reset")}
        </Button>
        <Button
          type="button"
          variant="solid"
          size="sm"
          tone="accent"
          data-ui="settings-automation-save"
          disabled={!ready() || !dirty() || saving() || extension()?.busy()}
          onClick={() => void saveChanges()}
        >
          {saving() ? t("common.saving") : t("common.save")}
        </Button>
      </div>
    </SettingsPanel>
  )
}

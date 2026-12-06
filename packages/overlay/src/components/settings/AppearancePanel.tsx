import { Feedback } from "../ui/Feedback"
import { For, createMemo, createSignal, createUniqueId } from "solid-js"
import type { PersistedOverlaySettings } from "../../services/persisted-overlay-settings"
import { saveSettings, setSettingsStore, settingsStore } from "../../store/settings"
import { applyZoom, sanitizeZoom } from "../../services/theme"
import { applyThemePreference } from "../../services/theme-preference"
import { themeOptionsForCurrentHost } from "../../services/theme-registry"
import { localeOptions, t } from "../../utils/i18n"
import { applyLocalePreference } from "../../services/locale-preference"
import { Icon } from "../ui/Icon"
import { SegmentedControl, type SegmentedControlOption } from "../ui/SegmentedControl"
import { SelectField } from "../ui/SelectField"
import { SettingsGroup, SettingsPanel, SettingsRow } from "./layout"

type ScalePresetValue = "0.9" | "1" | "1.1"

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function zoomPresetValue(zoom: number): ScalePresetValue | "" {
  if (Math.abs(zoom - 0.9) < 0.015) return "0.9"
  if (Math.abs(zoom - 1) < 0.015) return "1"
  if (Math.abs(zoom - 1.1) < 0.015) return "1.1"
  return ""
}

export default function AppearancePanel() {
  const [error, setError] = createSignal("")
  const [pendingPreference, setPendingPreference] = createSignal<"theme" | "locale" | "zoom" | "">("")
  const themeGroupName = createUniqueId()
  const themeLabelID = createUniqueId()
  let operationGeneration = 0

  function focusPreference(testid: string): void {
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="${testid}"]`)?.focus())
  }

  async function handleThemeChange(value: string): Promise<void> {
    const generation = ++operationGeneration
    setPendingPreference("theme")
    try {
      if (await applyThemePreference(value)) setError("")
    } catch (nextError) {
      if (generation !== operationGeneration) return
      setError(t("settings.save_failed", { error: errorMessage(nextError) }))
      focusPreference("settings-appearance-theme")
    } finally {
      if (generation === operationGeneration) setPendingPreference("")
    }
  }

  async function handleLocaleChange(value: string): Promise<void> {
    const generation = ++operationGeneration
    setPendingPreference("locale")
    try {
      if (await applyLocalePreference(value)) setError("")
    } catch (nextError) {
      if (generation !== operationGeneration) return
      setError(t("settings.save_failed", { error: errorMessage(nextError) }))
      focusPreference("settings-appearance-locale")
    } finally {
      if (generation === operationGeneration) setPendingPreference("")
    }
  }

  async function handleZoomChange(value: ScalePresetValue): Promise<void> {
    const generation = ++operationGeneration
    const next = sanitizeZoom(value)
    let confirmed: Readonly<PersistedOverlaySettings> | undefined
    setPendingPreference("zoom")
    setSettingsStore("zoom", next)
    applyZoom(next)
    try {
      await saveSettings({
        overrides: { zoom: next },
        onFailure(failure) {
          confirmed = failure.confirmed
        },
      })
      if (generation === operationGeneration) setError("")
    } catch (nextError) {
      if (generation !== operationGeneration) return
      if (confirmed) {
        setSettingsStore("zoom", confirmed.zoom)
        applyZoom(confirmed.zoom)
      }
      setError(t("settings.save_failed", { error: errorMessage(nextError) }))
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>('.appearance-scale-control input[type="radio"]:checked, .appearance-scale-control input[type="radio"]')
          ?.focus(),
      )
    } finally {
      if (generation === operationGeneration) setPendingPreference("")
    }
  }

  const themeOptions = themeOptionsForCurrentHost()
  const scaleOptions = createMemo<SegmentedControlOption<ScalePresetValue>[]>(() => [
    {
      value: "0.9",
      label: t("settings.scale.compact"),
      title: "90%",
      disabled: pendingPreference() === "zoom",
    },
    {
      value: "1",
      label: t("settings.scale.standard"),
      title: "100%",
      disabled: pendingPreference() === "zoom",
    },
    {
      value: "1.1",
      label: t("settings.scale.comfortable"),
      title: "110%",
      disabled: pendingPreference() === "zoom",
    },
  ])

  return (
    <SettingsPanel class="general-panel appearance-panel">
      <SettingsGroup>
        <div class="appearance-theme-section">
          <div class="appearance-theme-section__head">
            <strong id={themeLabelID} class="appearance-theme-section__title">
              {t("settings.theme.label")}
            </strong>
            <span class="appearance-theme-section__desc">{t("settings.theme_hint")}</span>
          </div>
          <div
            class="appearance-theme-grid"
            role="radiogroup"
            aria-labelledby={themeLabelID}
            data-testid="settings-appearance-theme"
          >
            <For each={themeOptions}>
              {(theme) => {
                const selected = () => settingsStore.theme === theme.id
                return (
                  <label
                    class="appearance-theme-card"
                    data-theme-preview={theme.id}
                    data-selected={selected() ? "true" : "false"}
                    data-disabled={pendingPreference() === "theme" ? "true" : undefined}
                  >
                    <input
                      type="radio"
                      class="appearance-theme-card__input"
                      name={themeGroupName}
                      value={theme.id}
                      checked={selected()}
                      disabled={pendingPreference() === "theme"}
                      onChange={() => void handleThemeChange(theme.id)}
                    />
                    <span class="appearance-theme-card__stage" aria-hidden="true">
                      <span class="appearance-theme-card__rail">
                        <span class="appearance-theme-card__rail-pill" />
                        <span class="appearance-theme-card__rail-line" />
                        <span class="appearance-theme-card__rail-line appearance-theme-card__rail-line--short" />
                      </span>
                      <span class="appearance-theme-card__canvas">
                        <span class="appearance-theme-card__hero-line" />
                        <span class="appearance-theme-card__composer">
                          <span class="appearance-theme-card__accent-dot" />
                        </span>
                      </span>
                    </span>
                    <span class="appearance-theme-card__footer">
                      <span class="appearance-theme-card__label">{t(`settings.theme.${theme.i18nSlug}`)}</span>
                      <span class="appearance-theme-card__check" aria-hidden="true">
                        <Icon name="check" size="compact" />
                      </span>
                    </span>
                  </label>
                )
              }}
            </For>
          </div>
        </div>
        <SettingsRow
          title={t("settings.language")}
          desc={t("settings.language_hint")}
          align="center"
          actions={
            <SelectField
              options={localeOptions()}
              value={settingsStore.locale}
              ariaLabel={t("settings.language")}
              testid="settings-appearance-locale"
              disabled={pendingPreference() === "locale"}
              onChange={(value) => void handleLocaleChange(value)}
            />
          }
        />
        <SettingsRow
          title={t("settings.scale")}
          desc={t("settings.scale_hint")}
          align="center"
          actions={
            <SegmentedControl
              class="appearance-scale-control"
              size="sm"
              options={scaleOptions()}
              value={zoomPresetValue(settingsStore.zoom) as ScalePresetValue}
              ariaLabel={t("settings.scale")}
              onChange={(value) => void handleZoomChange(value)}
            />
          }
        />
        {error() ? (
          <Feedback tone="error" data-ui="settings-appearance-status">
            {error()}
          </Feedback>
        ) : null}
      </SettingsGroup>
    </SettingsPanel>
  )
}

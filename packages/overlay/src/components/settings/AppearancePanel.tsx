import { Feedback } from "../ui/Feedback"
import { For, createSignal, createUniqueId } from "solid-js"
import { settingsStore } from "../../store/settings"
import { applyThemePreference } from "../../services/theme-preference"
import { themeOptionsForCurrentHost } from "../../services/theme-registry"
import { localeOptions, t } from "../../utils/i18n"
import { applyLocalePreference } from "../../services/locale-preference"
import { Icon } from "../ui/Icon"
import { SelectField } from "../ui/SelectField"
import { SettingsGroup, SettingsPanel, SettingsRow } from "./layout"

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export default function AppearancePanel() {
  const [error, setError] = createSignal("")
  const [pendingPreference, setPendingPreference] = createSignal<"theme" | "locale" | "">("")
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

  const themeOptions = themeOptionsForCurrentHost()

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
        {error() ? (
          <Feedback tone="error" data-ui="settings-appearance-status">
            {error()}
          </Feedback>
        ) : null}
      </SettingsGroup>
    </SettingsPanel>
  )
}

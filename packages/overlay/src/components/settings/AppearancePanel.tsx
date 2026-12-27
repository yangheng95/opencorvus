import { formatErrorSummary } from "../../utils/error-details"
import { Feedback } from "../ui/Feedback"
import { For, Show, createMemo, createSignal, createUniqueId, onCleanup } from "solid-js"
import { settingsStore } from "../../store/settings"
import { applyThemePreference } from "../../services/theme-preference"
import { applyZoomPreference } from "../../services/zoom-preference"
import { themeOptionsForCurrentHost } from "../../services/theme-registry"
import { formatPercent, localeOptions, t } from "../../utils/i18n"
import { applyLocalePreference } from "../../services/locale-preference"
import { Badge } from "../ui/Badge"
import { Icon } from "../ui/Icon"
import { SegmentedControl, type SegmentedControlOption } from "../ui/SegmentedControl"
import { SelectField } from "../ui/SelectField"
import { SettingsGroup, SettingsPanel, SettingsRow } from "./layout"

type ScalePresetValue = "0.9" | "1" | "1.1"


function zoomPresetValue(zoom: number): ScalePresetValue | "" {
  if (Math.abs(zoom - 0.9) < 0.015) return "0.9"
  if (Math.abs(zoom - 1) < 0.015) return "1"
  if (Math.abs(zoom - 1.1) < 0.015) return "1.1"
  return ""
}

type AppearancePreferenceKind = "theme" | "locale" | "zoom"

export default function AppearancePanel() {
  const [error, setError] = createSignal("")
  const [pendingPreferences, setPendingPreferences] = createSignal<ReadonlySet<AppearancePreferenceKind>>(new Set())
  const themeGroupName = createUniqueId()
  const themeLabelID = createUniqueId()
  let panelRef: HTMLDivElement | undefined
  let mounted = true
  const pendingFocusFrames = new Set<number>()
  const generationByKind: Record<AppearancePreferenceKind, number> = { theme: 0, locale: 0, zoom: 0 }

  onCleanup(() => {
    mounted = false
    for (const frameID of pendingFocusFrames) cancelAnimationFrame(frameID)
    pendingFocusFrames.clear()
    generationByKind.theme += 1
    generationByKind.locale += 1
    generationByKind.zoom += 1
  })

  const isPending = (kind: AppearancePreferenceKind) => pendingPreferences().has(kind)
  const setKindPending = (kind: AppearancePreferenceKind, active: boolean) => {
    setPendingPreferences((current) => {
      const next = new Set(current)
      if (active) next.add(kind)
      else next.delete(kind)
      return next
    })
  }

  function scheduleFocus(resolveTarget: (root: HTMLDivElement) => HTMLElement | null): void {
    const frameID = requestAnimationFrame(() => {
      pendingFocusFrames.delete(frameID)
      if (!mounted || !panelRef?.isConnected) return
      resolveTarget(panelRef)?.focus()
    })
    pendingFocusFrames.add(frameID)
  }

  async function handleThemeChange(value: string): Promise<void> {
    if (isPending("theme")) return
    const generation = ++generationByKind.theme
    const owns = () => mounted && generation === generationByKind.theme
    setKindPending("theme", true)
    try {
      if ((await applyThemePreference(value)) && owns()) setError("")
    } catch (nextError) {
      if (!owns()) return
      setError(formatErrorSummary(nextError))
      scheduleFocus((root) =>
        root.querySelector<HTMLElement>(
          '[data-testid="settings-appearance-theme"] input[type="radio"]:checked, [data-testid="settings-appearance-theme"] input[type="radio"]',
        ),
      )
    } finally {
      if (owns()) setKindPending("theme", false)
    }
  }

  async function handleLocaleChange(value: string): Promise<void> {
    if (isPending("locale")) return
    const generation = ++generationByKind.locale
    const owns = () => mounted && generation === generationByKind.locale
    setKindPending("locale", true)
    try {
      if ((await applyLocalePreference(value)) && owns()) setError("")
    } catch (nextError) {
      if (!owns()) return
      setError(formatErrorSummary(nextError))
      scheduleFocus((root) => root.querySelector<HTMLElement>('[data-testid="settings-appearance-locale"]'))
    } finally {
      if (owns()) setKindPending("locale", false)
    }
  }

  async function handleZoomChange(value: ScalePresetValue): Promise<void> {
    if (isPending("zoom")) return
    const generation = ++generationByKind.zoom
    const owns = () => mounted && generation === generationByKind.zoom
    setKindPending("zoom", true)
    try {
      if ((await applyZoomPreference(value)) && owns()) setError("")
    } catch (nextError) {
      if (!owns()) return
      setError(formatErrorSummary(nextError))
      scheduleFocus((root) =>
        root.querySelector<HTMLElement>(
          '.appearance-scale-control input[type="radio"]:checked, .appearance-scale-control input[type="radio"]',
        ),
      )
    } finally {
      if (owns()) setKindPending("zoom", false)
    }
  }

  const themeOptions = themeOptionsForCurrentHost()
  const scaleOptions = createMemo<SegmentedControlOption<ScalePresetValue>[]>(() => [
    {
      value: "0.9",
      label: t("settings.scale.compact"),
      title: formatPercent(90, 0),
    },
    {
      value: "1",
      label: t("settings.scale.standard"),
      title: formatPercent(100, 0),
    },
    {
      value: "1.1",
      label: t("settings.scale.comfortable"),
      title: formatPercent(110, 0),
    },
  ])

  const activeScalePreset = createMemo(() => zoomPresetValue(settingsStore.zoom))
  const customScalePercent = createMemo(() =>
    activeScalePreset() ? undefined : formatPercent(Math.round(settingsStore.zoom * 100), 0),
  )

  return (
    <SettingsPanel ref={(element) => { panelRef = element }} class="general-panel appearance-panel">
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
            aria-busy={isPending("theme") || undefined}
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
                    data-disabled={isPending("theme") ? "true" : undefined}
                  >
                    <input
                      type="radio"
                      class="appearance-theme-card__input"
                      name={themeGroupName}
                      value={theme.id}
                      checked={selected()}
                      aria-disabled={isPending("theme") || undefined}
                      onClick={(event) => {
                        if (isPending("theme")) event.preventDefault()
                      }}
                      onChange={(event) => {
                        if (isPending("theme")) {
                          event.currentTarget.checked = selected()
                          return
                        }
                        void handleThemeChange(theme.id)
                      }}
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
              readOnly={isPending("locale")}
              ariaBusy={isPending("locale")}
              onChange={(value) => void handleLocaleChange(value)}
            />
          }
        />
        <SettingsRow
          title={t("settings.scale")}
          desc={t("settings.scale_hint")}
          align="center"
          actions={
            <div class="appearance-scale-actions">
              <Show when={customScalePercent()}>
                {(percent) => (
                  <Badge
                    size="sm"
                    tone="accent"
                    data-ui="appearance-scale-current"
                    aria-label={`${t("settings.scale")}: ${percent()}`}
                  >
                    {percent()}
                  </Badge>
                )}
              </Show>
              <SegmentedControl
                class="appearance-scale-control"
                size="sm"
                options={scaleOptions()}
                value={activeScalePreset() as ScalePresetValue}
                readOnly={isPending("zoom")}
                ariaBusy={isPending("zoom")}
                ariaLabel={t("settings.scale")}
                onChange={(value) => void handleZoomChange(value)}
              />
            </div>
          }
        />
        {error() ? (
          <Feedback tone="error" data-ui="settings-appearance-status">
            {t("settings.save_failed", { error: error() })}
          </Feedback>
        ) : null}
      </SettingsGroup>
    </SettingsPanel>
  )
}

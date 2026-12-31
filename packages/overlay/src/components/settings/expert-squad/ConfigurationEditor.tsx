import { formatErrorDetails } from "../../../services/diagnostics"
import { Feedback } from "../../ui/Feedback"
import { For, Show } from "solid-js"
import { t } from "../../../utils/i18n"
import { expertSquadConfigurationFieldCopy } from "../../../utils/expert-squad-description"
import { isFormSubmitShortcut } from "../../../utils/keyboard"
import { Button } from "../../ui/Button"
import { Badge } from "../../ui/Badge"
import { SettingsEmpty } from "../layout"
import { TextField } from "../../ui/TextField"
import { SegmentedControl } from "../../ui/SegmentedControl"
import { canSaveSquadConfiguration, shouldRestoreSquadConfigurationFocus } from "./configuration-draft"
import { type ExpertSquadModel } from "./actions"

export function ConfigurationEditor(input: { model: ExpertSquadModel }) {
  const {
    configuration,
    configurationValues,
    configurationClears,
    configurationLoading,
    configurationSaving,
    configurationFeedback,
    configurationBusy,
    currentSquad,
    openConfiguration,
    updateConfigurationValue,
    toggleConfigurationClear,
    canSaveConfiguration,
    saveConfiguration,
  } = input.model
  const squad = () => currentSquad()
  let reloadButton: HTMLButtonElement | undefined
  let saveButton: HTMLButtonElement | undefined
  const restoreActionFocus = (hadTriggerFocus: boolean, target: () => HTMLButtonElement | undefined) => {
    const attempt = () => {
      const active = document.activeElement
      const shouldRestore = shouldRestoreSquadConfigurationFocus({
        hadTriggerFocus,
        activeTag: active?.tagName ?? null,
        activeConnected: Boolean(active?.isConnected),
        activeDisabled: Boolean(active?.matches(":disabled")),
      })
      const button = target()
      if (shouldRestore && button?.isConnected && !button.disabled && button.getAttribute("aria-disabled") !== "true") {
        button.focus({ preventScroll: true })
      }
    }
    queueMicrotask(() => {
      attempt()
      requestAnimationFrame(attempt)
    })
  }
  const handleSave = async () => {
    if (!canSaveConfiguration()) return
    const hadSaveFocus = document.activeElement === saveButton
    const saved = await saveConfiguration()
    if (saved) restoreActionFocus(hadSaveFocus, () => reloadButton)
  }
  const handleReload = async () => {
    if (configurationBusy()) return
    const hadReloadFocus = document.activeElement === reloadButton
    const reloaded = await openConfiguration({ confirmDiscard: true })
    if (reloaded) restoreActionFocus(hadReloadFocus, () => reloadButton)
  }
  return (
    <div class="expert-squad-configuration-page" data-ui="expert-squad-configuration-page">
      <Show
        when={squad()?.configuration}
        fallback={<SettingsEmpty>{t("expert_squad.configuration_unavailable")}</SettingsEmpty>}
      >
        <div class="expert-squad-configuration" data-ui="expert-squad-configuration-fields">
          <Show when={configurationLoading() && !configuration()}>
            <Feedback>{t("expert_squad.configuration_loading")}</Feedback>
          </Show>
          <Show when={configuration()} keyed>
            {(current) => (
              <>
                <p>
                  {t(
                    current.installationScope === "project"
                      ? "expert_squad.configuration_scope_project"
                      : "expert_squad.configuration_scope_global",
                  )}{" "}
                  {t("expert_squad.configuration_description")}
                </p>
                <For each={current.fields}>
                  {(field) => {
                    const value = () => configurationValues()[field.key]
                    const clearing = () => configurationClears()[field.key] === true
                    const fieldCopy = () => expertSquadConfigurationFieldCopy(squad(), field)
                    if (field.type === "boolean") {
                      return (
                        <div class="expert-squad-configuration-boolean">
                          <div>
                            <TextField.Label>{fieldCopy().label}</TextField.Label>
                            <Show when={fieldCopy().description}>
                              <TextField.Description>{fieldCopy().description}</TextField.Description>
                            </Show>
                          </div>
                          <SegmentedControl
                            ariaLabel={fieldCopy().label}
                            size="sm"
                            value={clearing() || value() === undefined ? "none" : value() ? "yes" : "no"}
                            options={[
                              { value: "none", label: t("expert_squad.access_none") },
                              { value: "yes", label: t("artifact.table.yes") },
                              { value: "no", label: t("artifact.table.no") },
                            ]}
                            readOnly={configurationBusy()}
                            onChange={(next) => updateConfigurationValue(field.key, next === "none" ? undefined : next === "yes")}
                          />
                        </div>
                      )
                    }
                    return (
                      <div class="expert-squad-configuration-field">
                        <TextField.Root as="label">
                          <span class="expert-squad-configuration-label">
                            <TextField.Label>{fieldCopy().label}</TextField.Label>
                            <Show when={field.required}>
                              <Badge tone="muted">{t("expert_squad.configuration_required")}</Badge>
                            </Show>
                            <Show when={field.type === "secret" && field.configured && !clearing()}>
                              <Badge tone="ok">{t("expert_squad.configuration_configured")}</Badge>
                            </Show>
                          </span>
                          <div class="expert-squad-configuration-input-row">
                            <TextField.Input
                              type={field.type === "secret" ? "password" : "text"}
                              name={`expert_squad_${current.id}_${field.key}`}
                              value={clearing() ? "" : String(value() ?? "")}
                              placeholder={field.placeholder ?? ""}
                              disabled={clearing()}
                              readOnly={configurationBusy()}
                              spellcheck={false}
                              autocomplete="off"
                              onInput={(event) => updateConfigurationValue(field.key, event.currentTarget.value)}
                              onKeyDown={(event) => {
                                if (!isFormSubmitShortcut(event, false)) return
                                event.preventDefault()
                                if (canSaveConfiguration()) void saveConfiguration()
                              }}
                            />
                            <Show when={field.configured || clearing()}>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                tone={clearing() ? "accent" : "neutral"}
                                aria-disabled={configurationBusy() || undefined}
                                onClick={() => {
                                  if (!configurationBusy()) toggleConfigurationClear(field.key)
                                }}
                              >
                                {clearing() ? t("expert_squad.configuration_keep") : t("expert_squad.configuration_clear")}
                              </Button>
                            </Show>
                          </div>
                          <Show when={fieldCopy().description}>
                            <TextField.Description>{fieldCopy().description}</TextField.Description>
                          </Show>
                        </TextField.Root>
                      </div>
                    )
                  }}
                </For>
              </>
            )}
          </Show>
          <Show when={configurationFeedback()} keyed>
            {(feedback) =>
              feedback.kind === "failed" && (
                <Feedback
                  tone="error"
                  data-ui="expert-squad-configuration-error"
                  details={formatErrorDetails(feedback.error)}
                >
                  {t(
                    feedback.operation === "load"
                      ? "expert_squad.configuration_load_failed"
                      : "expert_squad.configuration_save_failed",
                  )}
                </Feedback>
              )
            }
          </Show>
          <div class="expert-squad-configuration-actions">
            <Show when={configurationFeedback()?.kind === "saved"}>
              <Badge tone="ok" role="status">
                {t("common.saved")}
              </Badge>
            </Show>
            <Button
              ref={(el) => {
                reloadButton = el
              }}
              type="button"
              variant="outline"
              size="md"
              tone="neutral"
              data-ui="expert-squad-configuration-reload"
              onClick={() => void handleReload()}
              aria-disabled={configurationBusy() || undefined}
              aria-busy={configurationLoading() || undefined}
            >
              {t(configurationLoading() ? "common.loading" : "common.reload")}
            </Button>
            <Button
              ref={(el) => {
                saveButton = el
              }}
              type="button"
              variant="solid"
              size="md"
              tone="accent"
              data-ui="expert-squad-configuration-save"
              onClick={() => void handleSave()}
              disabled={!canSaveSquadConfiguration(configuration(), configurationValues(), configurationClears(), false)}
              aria-disabled={configurationBusy() || undefined}
              aria-busy={configurationSaving() || undefined}
            >
              {t(configurationSaving() ? "common.saving" : "common.save")}
            </Button>
          </div>
        </div>
      </Show>
    </div>
  )
}

import { Feedback } from "../../ui/Feedback"
import { createMemo, createUniqueId, For } from "solid-js"
import { t } from "../../../utils/i18n"
import { preciseStamp } from "../../../utils/time"
import { useNowTick } from "../../../services/clock"
import { CUSTOM_PROVIDER_PROTOCOLS } from "../../../services/provider-form"
import { Button } from "../../ui/Button"
import { createSearchResultNavigation } from "../../ui/SearchField"
import type { SelectFieldOption } from "../../ui/SelectField"
import { TextField } from "../../ui/TextField"
import { Tooltip } from "../../ui/Tooltip"
import { type ProviderFeedback, formatRelative, protocolDisplayLabel, type ProvidersController } from "./model"

export function RefreshTimestamp(props: {
  value: number
  labelKey:
    | "provider.catalog_refresh.last"
    | "provider.model_refresh.last"
    | "discovery.settings.last_scanned"
}) {
  const now = useNowTick()
  return (
    <Tooltip.Root placement="bottom-start" gutter={6} fitViewport>
      <Tooltip.Trigger as="span" tabIndex={0} class="provider-refresh-meta">
        {t(props.labelKey, { when: formatRelative(props.value, now()) })}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content>{preciseStamp(props.value)}</Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

export function ProviderMessages(props: { messages: ProviderFeedback[]; testID?: string }) {
  return (
    <For each={props.messages}>
      {(message) => (
        <Feedback tone="error" details={message.details} data-testid={props.testID}>
          {t(message.key, message.vars)}
        </Feedback>
      )}
    </For>
  )
}

export function createProviderViewModel(controller: ProvidersController) {
  const {
    refs, savingKey, formNpm, apiKeyPlaceholder, apiKeyInput, setApiKeyInput, handleSaveApiKey, visibleProviderCount,
  } = controller
  const modelsLabelID = createUniqueId()
  const elements: {
    panel?: HTMLDivElement
  } = {}
  const protocolOptions = createMemo<SelectFieldOption[]>(() => {
    const options: SelectFieldOption[] = CUSTOM_PROVIDER_PROTOCOLS.map((value) => ({
      value,
      label: protocolDisplayLabel(value),
      description: value,
    }))
    const current = formNpm().trim()
    if (current && !options.some((option) => option.value === current)) {
      options.push({ value: current, label: current })
    }
    return options
  })

  function ApiKeyEditor(props: { providerId: string }) {
    const id = () => props.providerId
    return (
      <div class="provider-api-key-row">
        <TextField.Root as="label" class="provider-api-key-field">
          <TextField.Label>{t("provider.api_key.label")}</TextField.Label>
          <TextField.Input
            type="password"
            autocomplete="off"
            placeholder={apiKeyPlaceholder(id())}
            value={apiKeyInput(id())}
            onInput={(e) => setApiKeyInput(id(), e.currentTarget.value)}
            data-testid={`provider-api-key-input-${id()}`}
          />
        </TextField.Root>
        <Button
          type="button"
          variant="outline"
          size="control"
          tone="neutral"
          onClick={() => void handleSaveApiKey(id())}
          disabled={savingKey().has(id()) || !apiKeyInput(id()).trim()}
          data-testid={`provider-api-key-save-${id()}`}
        >
          {savingKey().has(id()) ? t("common.loading") : t("provider.api_key.save")}
        </Button>
      </div>
    )
  }

  const canBrowseProviders = () => visibleProviderCount() > 0
  const searchKeyboardHintID = "provider-search-keyboard-hint"
  const providerNavigation = createSearchResultNavigation(() => {
    if (!canBrowseProviders() || !elements.panel?.isConnected) return []
    return Array.from(elements.panel.querySelectorAll<HTMLButtonElement>("button[data-provider-search-action]:enabled"))
  }, {
    returnToSearch: () => refs.providerSearchInput,
    pageViewport: (action) => action.closest<HTMLElement>(".config-content"),
    pageRow: (action) => action.closest(".provider-settings-row")?.querySelector<HTMLElement>(".provider-row-main") ?? null,
  })

  return {
    elements, modelsLabelID, protocolOptions, ApiKeyEditor, canBrowseProviders, searchKeyboardHintID,
    providerNavigation,
  }
}

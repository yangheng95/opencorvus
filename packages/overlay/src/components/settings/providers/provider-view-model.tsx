import { Feedback } from "../../ui/Feedback"
import { createMemo, createUniqueId, For, Show } from "solid-js"
import { t } from "../../../utils/i18n"
import { isFormSubmitShortcut } from "../../../utils/keyboard"
import { preciseStamp } from "../../../utils/time"
import { useNowTick } from "../../../services/clock"
import { CUSTOM_PROVIDER_PROTOCOLS, type LanguageProtocol } from "../../../services/provider-form"
import { GOOGLE_AI_PLAN, providerAuthMethods } from "../../../services/llm"
import { Button } from "../../ui/Button"
import { Icon } from "../../ui/Icon"
import { createSearchResultNavigation } from "../../ui/SearchField"
import { SelectField, type SelectFieldOption } from "../../ui/SelectField"
import { TextField } from "../../ui/TextField"
import { Tooltip } from "../../ui/Tooltip"
import { handleInlineFormEscape } from "../inline-form-escape"
import {
  type ProviderFeedback, formatRelative, protocolDisplayLabel, type ProvidersController,
  connectionDetails, connectionResult, connectionSummary, type ProviderTestObservation,
} from "./model"

export function ProviderMark(props: { id: string; name: string; tone: string }) {
  return (
    <span class="provider-row-mark" data-tone={props.tone} aria-hidden="true">
      <Show when={props.id === GOOGLE_AI_PLAN} fallback={(props.name || props.id).slice(0, 1).toUpperCase()}>
        <Icon name="avatar-assistant" />
      </Show>
    </span>
  )
}

export function ConnectionFeedback(props: { observation: ProviderTestObservation }) {
  const result = () => connectionResult(props.observation)
  const tone = () =>
    result()?.ok ? "success" : result()?.code === "provider_disabled" ? "warning" : "error"
  return (
    <Feedback
      class="provider-connection-feedback"
      tone={tone()}
      details={connectionDetails(props.observation)}
    >
      {t(connectionSummary(props.observation))}
      <Show when={result()?.modelID || props.observation.targetModelID}>{(id) => <> · {id()}</>}</Show>
    </Feedback>
  )
}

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
        <Feedback
          tone="error"
          details={message.details}
          data-testid={props.testID}
          data-ui="provider-feedback"
          tabIndex={-1}
          actions={
            message.action ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                data-testid={message.action.testID}
                onClick={message.action.onClick}
              >
                {t(message.action.labelKey)}
              </Button>
            ) : undefined
          }
        >
          {t(message.key, message.vars)}
        </Feedback>
      )}
    </For>
  )
}

export function createProviderViewModel(controller: ProvidersController) {
  const {
    refs, savingKey, formProtocol, modelProtocols, edit, saving, apiKeyPlaceholder, apiKeyInput, setApiKeyInput,
    handleSaveApiKey, visibleProviderCount,
  } = controller
  const modelsLabelID = createUniqueId()
  const discoveryFeedbackID = createUniqueId()
  const elements: {
    panel?: HTMLDivElement
  } = {}
  const protocolOption = (value: LanguageProtocol) => ({ value, label: protocolDisplayLabel(value), description: value })
  const protocolOptions = createMemo(() => CUSTOM_PROVIDER_PROTOCOLS.map(protocolOption))
  const modelOptions = createMemo<SelectFieldOption[]>(() => [
    { value: "inherit", label: t("provider.form.protocol.inherit"), description: protocolDisplayLabel(formProtocol()) },
    ...protocolOptions(),
  ])

  function ProtocolSelect(props: { modelID?: string }) {
    const current = () => props.modelID ? modelProtocols().get(props.modelID) : formProtocol()
    const options = createMemo(() => {
      const list = props.modelID ? modelOptions() : protocolOptions()
      const value = current()
      return value && !list.some((option) => option.value === value) ? [...list, protocolOption(value)] : list
    })
    return (
      <SelectField
        disabled={saving()}
        value={current() ?? "inherit"}
        options={options()}
        ariaLabel={props.modelID
          ? t("provider.form.model_protocol", { id: props.modelID })
          : t("provider.form.protocol_label")}
        testid={props.modelID ? undefined : "provider-form-protocol"}
        onChange={(value) => {
          const protocol = CUSTOM_PROVIDER_PROTOCOLS.find((item) => item === value)
          if (props.modelID) edit.modelProtocol(props.modelID, protocol)
          else if (protocol) edit.protocol(protocol)
        }}
        optionData={(option) => ({ "data-value": option.value })}
      />
    )
  }

  function ApiKeyEditor(props: { providerId: string }) {
    const id = () => props.providerId
    if (id() === GOOGLE_AI_PLAN) {
      return (
        <p class="provider-form-hint">
          {t(providerAuthMethods(id()).length ? "provider.google_ai_plan.hint" : "provider.google_ai_plan.unavailable")}
        </p>
      )
    }
    const busy = () => savingKey().has(id())
    const canSaveKey = () => !busy() && Boolean(apiKeyInput(id()).trim())
    return (
      <div class="provider-api-key-row">
        <TextField.Root as="label" class="provider-api-key-field">
          <TextField.Label>{t("provider.api_key.label")}</TextField.Label>
          <TextField.Input
            type="password"
            spellcheck={false}
            autocomplete="off"
            disabled={busy()}
            aria-label={`${t("provider.api_key.label")} (${id()})`}
            placeholder={apiKeyPlaceholder(id())}
            value={apiKeyInput(id())}
            onKeyDown={(event) => {
              if (
                (apiKeyInput(id()).length > 0 || busy()) &&
                handleInlineFormEscape(event, () => setApiKeyInput(id(), ""), busy())
              ) {
                return
              }
              if (isFormSubmitShortcut(event, false)) {
                event.preventDefault()
                if (canSaveKey()) void handleSaveApiKey(id())
              }
            }}
            onInput={(e) => setApiKeyInput(id(), e.currentTarget.value)}
            data-testid={`provider-api-key-input-${id()}`}
          />
        </TextField.Root>
        <Button
          type="button"
          variant="outline"
          size="control"
          tone="neutral"
          aria-label={`${t("provider.api_key.save")} (${id()})`}
          onClick={() => void handleSaveApiKey(id())}
          disabled={!canSaveKey()}
          aria-busy={busy() || undefined}
          data-testid={`provider-api-key-save-${id()}`}
        >
          {busy() ? t("common.loading") : t("provider.api_key.save")}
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
    elements, modelsLabelID, discoveryFeedbackID, ProtocolSelect, ApiKeyEditor, canBrowseProviders, searchKeyboardHintID,
    providerNavigation,
  }
}

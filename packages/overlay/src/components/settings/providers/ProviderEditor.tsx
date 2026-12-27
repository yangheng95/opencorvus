import { modelLimitMessageKey } from "./fields"
import { modelLimitFields } from "../../../services/provider-form"
import { Feedback } from "../../ui/Feedback"
import { createSignal, For, Show } from "solid-js"
import { t, tc } from "../../../utils/i18n"
import { isFormSubmitShortcut } from "../../../utils/keyboard"
import { PROVIDER_ENCODINGS, validateProviderFormApi } from "../../../services/provider-form"
import { GOOGLE_AI_PLAN } from "../../../services/llm"
import { Icon } from "../../ui/Icon"
import { AutoGrowTextarea } from "../../ui/AutoGrowTextarea"
import { Button } from "../../ui/Button"
import { Checkbox } from "../../ui/Checkbox"
import { Dialog } from "../../ui/Dialog"
import { Disclosure } from "../../ui/Disclosure"
import { SelectField } from "../../ui/SelectField"
import { TextField } from "../../ui/TextField"
import { handleInlineFormEscape } from "../inline-form-escape"
import { type ProvidersController } from "./model"
import { type createProviderViewModel, ProviderMessages, ConnectionFeedback } from "./provider-view-model"

function TransportFields(props: { controller: ProvidersController }) {
  const { saving, transport, transportError, edit } = props.controller
  const automatic = () => ({ value: "auto", label: t("provider.form.transport.auto") })
  return (
    <>
      <div class="provider-transport-grid">
        <For each={["headerTimeout", "chunkTimeout"] as const}>
          {(key) => {
            const label = () => t(`provider.form.transport.${key}`)
            const disabled = () => transport()[key] === false
            return (
              <div class="provider-timeout-field">
                <TextField.Root as="label" invalid={transportError() === key}>
                  <TextField.Label>{label()}</TextField.Label>
                  <TextField.Input
                    disabled={saving() || disabled()}
                    inputmode="numeric"
                    spellcheck={false}
                    autocomplete="off"
                    placeholder={t(disabled() ? "provider.form.transport.off" : "provider.form.transport.auto")}
                    value={transport()[key] || ""}
                    onInput={(event) => edit.transport(key, event.currentTarget.value)}
                  />
                </TextField.Root>
                <Checkbox
                  disabled={saving()}
                  checked={disabled()}
                  aria-label={t("provider.form.transport.disable_named", { name: label() })}
                  onChange={(checked) => edit.transport(key, checked ? false : "")}
                >
                  {t("provider.form.transport.disable")}
                </Checkbox>
              </div>
            )
          }}
        </For>
        <TextField.Root>
          <TextField.Label>{t("provider.form.transport.encoding")}</TextField.Label>
          <SelectField
            disabled={saving()}
            ariaLabel={t("provider.form.transport.encoding")}
            value={transport().encoding || "auto"}
            options={[automatic(), ...PROVIDER_ENCODINGS.map((value) => ({ value, label: t(`provider.form.encoding.${value}`) }))]}
            onChange={(value) => edit.transport("encoding", PROVIDER_ENCODINGS.find((item) => item === value) ?? "")}
          />
        </TextField.Root>
        <TextField.Root>
          <TextField.Label>{t("provider.form.transport.multipart")}</TextField.Label>
          <SelectField
            disabled={saving()}
            ariaLabel={t("provider.form.transport.multipart")}
            value={transport().supportsMultiPartToolContent || "auto"}
            options={[
              automatic(),
              { value: "true", label: t("provider.form.transport.on") },
              { value: "false", label: t("provider.form.transport.off") },
            ]}
            onChange={(value) => edit.transport("supportsMultiPartToolContent",
              value === "true" || value === "false" ? value : "")}
          />
        </TextField.Root>
      </div>
      <For each={["headers", "body"] as const}>
        {(key) => (
          <TextField.Root as="label" invalid={transportError() === key}>
            <TextField.Label>{t(`provider.form.transport.${key}`)}</TextField.Label>
            <AutoGrowTextarea
              class="provider-models-textarea"
              disabled={saving()}
              spellcheck={false}
              autocomplete="off"
              rows={2}
              placeholder={t(`provider.form.transport.${key}_placeholder`)}
              value={transport()[key]}
              onInput={(event) => edit.transport(key, event.currentTarget.value)}
            />
          </TextField.Root>
        )}
      </For>
    </>
  )
}

export function ProviderEditor(props: { controller: ProvidersController; view: ReturnType<typeof createProviderViewModel> }) {
  const controller = props.controller
  const { modelsLabelID, ProtocolSelect } = props.view
  const {
    refs, saving, editing, showAdd, testing, testResults, formError, discoveringModels,
    discoveredModelCount, handleTest, formId, formName, formApi, formEnvKey, formApiKey, formModels,
    modelIDs, modelLimits, modelLimitError, edit, formApiValidation, apiErrorKey, apiInvalid, formDirty,
    transportError, formProviderId, handleDiscoverModels, handleSave, apiKeyPlaceholder, closeProviderForm,
  } = controller
  const canSubmitProviderForm = () =>
    !saving() &&
    Boolean(formProviderId()) &&
    formApiValidation().ok &&
    !transportError() &&
    !modelLimitError() &&
    (!editing() || formDirty())
  const [discardConfirmOpen, setDiscardConfirmOpen] = createSignal(false)
  let discardReturnFocus: HTMLElement | null = null
  const hasUnsavedProviderInput = () => {
    if (editing()) return formDirty()
    return Boolean(
      formDirty() ||
        formApi().trim() ||
        formModels().trim() ||
        formName().trim() ||
        formApiKey().trim() ||
        formEnvKey().trim() ||
        formId().trim(),
    )
  }
  const requestCloseProviderForm = () => {
    if (saving()) return
    if (hasUnsavedProviderInput()) {
      const active = document.activeElement
      discardReturnFocus =
        active instanceof HTMLElement && refs.providerForm?.contains(active) ? active : null
      setDiscardConfirmOpen(true)
      return
    }
    closeProviderForm(true)
  }
  const keepEditingProviderForm = () => {
    const returnTarget = discardReturnFocus
    discardReturnFocus = null
    setDiscardConfirmOpen(false)
    queueMicrotask(() => {
      const target =
        returnTarget?.isConnected && !returnTarget.matches(":disabled")
          ? returnTarget
          : refs.providerFormApiInput?.isConnected
            ? refs.providerFormApiInput
            : undefined
      if (!target) return
      target.scrollIntoView({ block: "nearest", inline: "nearest" })
      target.focus({ preventScroll: true })
    })
  }
  const confirmDiscardProviderForm = () => {
    discardReturnFocus = null
    setDiscardConfirmOpen(false)
    closeProviderForm(true)
  }


  return (
    <Show when={showAdd()}>
      <div
        class="provider-add-card"
        ref={(element) => { refs.providerForm = element }}
        aria-busy={saving() || undefined}
        onKeyDown={(event) => {
          if (discardConfirmOpen()) return
          if (handleInlineFormEscape(event, requestCloseProviderForm, saving())) return
          const target = event.target
          if (target instanceof HTMLTextAreaElement) {
            if (isFormSubmitShortcut(event, true)) {
              event.preventDefault()
              if (canSubmitProviderForm()) void handleSave()
            }
            return
          }
          if (target instanceof HTMLInputElement && target.type !== "checkbox" && target.type !== "radio") {
            if (isFormSubmitShortcut(event, false)) {
              event.preventDefault()
              if (canSubmitProviderForm()) void handleSave()
            }
          }
        }}
      >
        <h4 class="provider-add-title oc-section-heading">
          {editing() ? t("provider.form.edit_title", { id: editing() ?? "" }) : t("provider.form.add_title")}
        </h4>

        <TextField.Root as="label" invalid={apiInvalid()}>
          <TextField.Label>{t("provider.form.api_label")}</TextField.Label>
          <TextField.Input
            disabled={saving()}
            ref={(element) => { refs.providerFormApiInput = element }}
            type="url"
            spellcheck={false}
            autocomplete="off"
            data-ui="provider-form-api"
            required={formApiValidation().changed}
            placeholder={t("provider.form.api_placeholder", { value: "https://my-gateway.com/v1" })}
            value={formApi()}
            onInput={(e) => edit.api(e.currentTarget.value)}
          />
          <Show when={apiErrorKey()}>
            {(key) => <TextField.ErrorMessage role="alert">{t(key())}</TextField.ErrorMessage>}
          </Show>
        </TextField.Root>

        <TextField.Root>
          <TextField.Label>{t("provider.form.protocol_label")}</TextField.Label>
          <ProtocolSelect />
        </TextField.Root>

        <Show when={formProviderId() !== GOOGLE_AI_PLAN} fallback={
          <TextField.Description>{t("provider.google_ai_plan.hint")}</TextField.Description>
        }>
          <TextField.Root as="label">
            <TextField.Label>{t("provider.api_key.label")}</TextField.Label>
            <TextField.Input
              disabled={saving()}
              type="password"
              spellcheck={false}
              autocomplete="off"
              data-ui="provider-form-api-key"
              placeholder={apiKeyPlaceholder(editing() ?? undefined)}
              value={formApiKey()}
              onInput={(e) => edit.apiKey(e.currentTarget.value)}
            />
          </TextField.Root>
        </Show>

        <Disclosure.Root class="provider-advanced-fields" variant="surface">
          <Disclosure.Trigger class="provider-advanced-summary">
            <span>{t("provider.form.advanced")}</span>
            <span class="provider-advanced-derived">
              {t("provider.form.advanced_id", { id: formProviderId() || t("provider.form.advanced_id_pending") })}
            </span>
          </Disclosure.Trigger>

          <Disclosure.Content class="provider-advanced-grid">
            <Show when={!editing()}>
              <TextField.Root as="label">
                <TextField.Label>{t("provider.form.id_label")}</TextField.Label>
                <TextField.Input
                  disabled={saving()}
                  type="text"
                  spellcheck={false}
                  autocomplete="off"
                  data-ui="provider-form-id"
                  placeholder={t("provider.form.id_placeholder", { value: "opentoken" })}
                  value={formId()}
                  onInput={(e) => edit.id(e.currentTarget.value)}
                />
              </TextField.Root>
            </Show>

            <TextField.Root as="label">
              <TextField.Label>{t("provider.form.name_label")}</TextField.Label>
              <TextField.Input
                disabled={saving()}
                type="text"
                autocomplete="off"
                data-ui="provider-form-name"
                placeholder={t("provider.form.name_placeholder", { value: "OpenToken CN2" })}
                value={formName()}
                onInput={(e) => edit.name(e.currentTarget.value)}
              />
            </TextField.Root>

            <TextField.Root as="label">
              <TextField.Label>{t("provider.form.env_label")}</TextField.Label>
              <TextField.Input
                disabled={saving()}
                type="text"
                spellcheck={false}
                autocomplete="off"
                data-ui="provider-form-env"
                placeholder={t("provider.form.env_placeholder", { value: "OPENTOKEN_API_KEY" })}
                value={formEnvKey()}
                onInput={(e) => edit.envKey(e.currentTarget.value)}
              />
            </TextField.Root>
            <TransportFields controller={controller} />
          </Disclosure.Content>
        </Disclosure.Root>
        <Show when={transportError()}>
          {(field) => <Feedback tone="error">{t(`provider.form.transport.invalid.${field()}`)}</Feedback>}
        </Show>

        <TextField.Root>
          <div class="provider-model-field-head">
            <TextField.Label id={modelsLabelID}>{t("provider.form.models_label")}</TextField.Label>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              onClick={() => void handleDiscoverModels()}
              disabled={saving() || discoveringModels() || !validateProviderFormApi(formApi()).ok}
              aria-busy={discoveringModels() || undefined}
              data-testid="provider-discover-models"
            >
              <Icon name="refresh" />
              {discoveringModels() ? t("provider.form.discover.running") : t("provider.form.discover.button")}
            </Button>
          </div>
          <TextField.Description class="provider-form-hint">{t("provider.form.models_hint")}</TextField.Description>
          <AutoGrowTextarea
            disabled={saving()}
            class="provider-models-textarea"
            aria-labelledby={modelsLabelID}
            rows={2}
            spellcheck={false}
            autocomplete="off"
            data-ui="provider-form-models"
            placeholder={t("provider.form.models_placeholder")}
            value={formModels()}
            onInput={(e) => edit.models(e.currentTarget.value)}
          />
        </TextField.Root>

        <Show when={discoveredModelCount() !== null}>
          <Feedback tone="success">{tc("provider.form.discover.success", discoveredModelCount()!)}</Feedback>
        </Show>

        <Show when={modelIDs().length}>
          <p class="provider-form-hint">{t("provider.form.model_test_hint")}</p>
          <div class="provider-model-list" role="group" aria-label={t("provider.form.model_protocols")}>
            <For each={modelIDs()}>
              {(id) => {
                const limits = () => modelLimits().get(id) ?? { input: "", context: "", output: "" }
                const limitErr = () => modelLimitError()
                return (
                  <div class="provider-model-row" data-testid={`provider-model-row-${id}`}>
                    <span class="provider-model-id" title={id}>{id}</span>
                    <ProtocolSelect modelID={id} />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      disabled={saving() || !controller.canTestModel(id) || testing().has(editing() ?? "")}
                      aria-busy={testing().get(editing() ?? "") === id || undefined}
                      title={t(controller.canTestModel(id) ? "provider.test.button_title" : "provider.form.save_before_test")}
                      aria-label={t("provider.form.model_test", { id })}
                      onClick={() => {
                        const providerID = editing()
                        if (providerID) void handleTest(providerID, id)
                      }}
                    >
                      {t(testing().get(editing() ?? "") === id ? "provider.test.testing" : "provider.test.button")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      tone="neutral"
                      disabled={saving()}
                      aria-label={t("provider.form.model_remove", { id })}
                      title={t("provider.form.model_remove", { id })}
                      onClick={() => edit.models(modelIDs().filter((item) => item !== id).join("\n"))}
                    >
                      <Icon name="close" size="compact" />
                    </Button>
                    <div class="provider-model-limits">
                      <For each={modelLimitFields}>{(field) => (
                        <TextField.Root as="label" class="provider-model-limit-field"
                          invalid={limitErr()?.modelID === id && limitErr()?.field === field}>
                          <TextField.Label>{t(`provider.form.model_limits_${field}`)}</TextField.Label>
                          <TextField.Input
                            disabled={saving()}
                            inputmode="numeric"
                            spellcheck={false}
                            autocomplete="off"
                            aria-label={t(`provider.form.model_limits_${field}_aria`, { id })}
                            placeholder={t(`provider.form.model_limits_${field}_placeholder`)}
                            value={limits()[field]}
                            data-testid={`provider-model-${field}-${id}`}
                            onInput={(event) => edit.modelLimit(id, field, event.currentTarget.value)}
                          />
                        </TextField.Root>
                      )}</For>
                    </div>
                    <Show when={testResults().get(editing())?.targetModelID === id && testResults().get(editing())}>
                      {(result) => <ConnectionFeedback observation={result()} />}
                    </Show>
                  </div>
                )
              }}
            </For>
          </div>
        </Show>

        <Show when={modelLimitError()}>
          {(err) => (
            <Feedback tone="error">
              {t(modelLimitMessageKey(err()), { id: err().modelID })}
            </Feedback>
          )}
        </Show>

        <Show when={formError()}>{(messages) => <ProviderMessages messages={messages()} />}</Show>

        <div class="dialog-actions compact provider-form-actions">
          <Button type="button" variant="outline" size="md" tone="neutral" disabled={saving()} onClick={requestCloseProviderForm}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            variant="solid"
            size="md"
            tone="accent"
            data-ui="provider-form-submit"
            onClick={handleSave}
            disabled={!canSubmitProviderForm()}
            aria-busy={saving() || undefined}
          >
            {saving() ? t("common.saving") : editing() ? t("provider.form.update") : t("provider.form.add")}
          </Button>
        </div>
        <Dialog
          open={discardConfirmOpen()}
          title={t("mission_board.unsaved.title")}
          returnFocusTarget={() =>
            discardReturnFocus?.isConnected && !discardReturnFocus.matches(":disabled")
              ? discardReturnFocus
              : refs.providerFormApiInput?.isConnected
                ? refs.providerFormApiInput
                : null
          }
          onClose={keepEditingProviderForm}
          footer={(
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                data-ui="provider-discard-keep"
                onClick={keepEditingProviderForm}
              >
                {t("mission_board.unsaved.keep")}
              </Button>
              <Button
                type="button"
                variant="solid"
                size="sm"
                tone="danger"
                data-ui="provider-discard-confirm"
                onClick={confirmDiscardProviderForm}
              >
                {t("mission_board.unsaved.discard")}
              </Button>
            </>
          )}
        >
          <p>{t("mission_board.unsaved.message")}</p>
        </Dialog>
      </div>
    </Show>
  )
}

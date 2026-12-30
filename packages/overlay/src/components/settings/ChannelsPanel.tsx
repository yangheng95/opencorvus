import { Feedback } from "../ui/Feedback"
import { For, Show } from "solid-js"
import { channelDocsUrl, channelInfo, channelRequiredFields, ChannelId } from "../../../../channel-config/src"
import { t, getLocale } from "../../utils/i18n"
import { appStore } from "../../store/app"
import { formatErrorDetails } from "../../utils/error-details"
import { isFormSubmitShortcut } from "../../utils/keyboard"
import { workLedgerProject } from "../../services/work-ledger"
import { Dialog } from "../ui/Dialog"
import { Badge } from "../ui/Badge"
import { Button } from "../ui/Button"
import { TextField } from "../ui/TextField"
import { Switch } from "../ui/Switch"
import {
  channelConfigurationStatusLabelFromString, channelConfigurationStatusToneFromString,
  type SettingsStatusTone,
} from "../../utils/settings-status-labels"
import { handleInlineFormEscape } from "./inline-form-escape"
import { SettingsEmpty, SettingsGroup, SettingsPanel, SettingsRow } from "./layout"
import { SettingsProjectFolderButton } from "./SettingsProjectFolderButton"
import { SettingsProjectScope, SettingsProjectScopeLabel } from "./SettingsProjectScope"
import { createChannelsPanel, type ChannelsPanelProps, type ChannelEntry } from "./ChannelsPanel.controller"
import { channelRuntimeBadgeTooltip } from "../../utils/channel-runtime-tooltip"

const CHANNEL_RUNTIME_TONES: Record<ChannelEntry["runtime_status"], SettingsStatusTone> = {
  disabled: "muted",
  unavailable: "muted",
  starting: "warn",
  running: "ok",
  stopped: "neutral",
  error: "bad",
}

function tutorial(item: ChannelEntry) {
  const id = ChannelId.parse(item.id)
  return channelInfo(id).implementation.kind === "native" ? channelDocsUrl(id, getLocale()) : item.docs_url
}

function channelDocsSourceLabel(docsUrl: string): string {
  try {
    const hostname = new URL(docsUrl).hostname.toLowerCase()
    if (hostname === "opencorvus.com" || hostname.endsWith(".opencorvus.com")) return "OpenCorvus Docs"
    if (hostname === "openclaw.ai" || hostname.endsWith(".openclaw.ai")) return "OpenClaw Docs"
    return hostname
  } catch {
    return "OpenCorvus Docs"
  }
}

function configuredChannelBoolean(channelID: string, key: string): boolean | undefined {
  const channels = appStore.config?.channel as Record<string, Record<string, unknown>> | undefined
  const value = channels?.[channelID]?.[key]
  return typeof value === "boolean" ? value : undefined
}

export default function ChannelsPanel(props: ChannelsPanelProps) {
  const controller = createChannelsPanel(props)
  const {
    canOpenTutorialDocs, editingOwner, fieldValues, serverFieldErrors, notice, noticeFormIdentity, tutorialOwner,
    reads, publicUrl, setPublicUrlDraft, localPublicUrl, publicUrlDirty,
    publicUrlInvalid, setPublicUrlInvalid, editingEntry, channelEditable, channelDraftDirty, fieldValidationErrors,
    requiredFieldValidationErrors, hasChannelValidationError, isStoredSecretField, openEdit, requestCloseEdit,
    savePending, handleSaveChannel, validatePublicUrl, handleSavePublicUrl, clearNotice,
    openTutorial, handleFieldChange, noticeState,
  } = controller
  const { catalog, channels, catalogFailure, configurationFailure, projectPicker, configurationReady, settingsRetryButton } = reads

  return (
    <>
      <SettingsPanel class="channel-panel">
        <Show when={notice() && noticeFormIdentity() === "catalog"}>{noticeState()}</Show>

        <Show when={props.directory.trim()} fallback={
          <Feedback
            tone="info"
            title={t("channel.project_required_title")}
            actions={<SettingsProjectFolderButton picker={projectPicker} primary />}
          >
            {t("channel.project_required_body")}
          </Feedback>
        }>
          <Show when={props.directory.trim()} keyed>
            {(directory) => <SettingsProjectScope directory={directory} customName={workLedgerProject(directory)?.title} />}
          </Show>
          <SettingsGroup
            class="channel-public-url-group"
            title={<span ref={reads.externalAccessHeading} tabIndex={-1}>{t("channel.external_access")}</span>}
            description={t("channel.public_url_hint")}
            contentInset
          >
            <Show when={configurationReady()} fallback={
              <Show when={!projectPicker.choosing() && configurationFailure()} fallback={
                <Feedback>{t(appStore.connected ? "channel.configuration_loading" : "channel.configuration_disconnected")}</Feedback>
              }>
                {(failure) => (
                  <Feedback tone="error" details={formatErrorDetails(failure().cause)} actions={settingsRetryButton("config")}>
                    {t("channel.configuration_load_failed")}
                  </Feedback>
                )}
              </Show>
            }>
              <div class="extension-head">
                <TextField.Root as="label" class="channel-public-url-field" invalid={publicUrlInvalid()}>
                  <TextField.Label>{t("channel.public_url")}</TextField.Label>
                  {/* Fixed example URL; the locale-sensitive field label/hint already carries the instruction. */}
                  <TextField.Input
                    ref={(input) => {
                      controller.publicUrlInput = input
                    }}
                    type="url"
                    data-ui="channel-public-url-input"
                    spellcheck={false}
                    autocomplete="off"
                    autocapitalize="off"
                    readOnly={savePending("public-url")}
                    aria-label={t("channel.public_url")}
                    placeholder="https://opencorvus.example.com"
                    value={localPublicUrl()}
                    onInput={(e) => {
                      const value = e.currentTarget.value
                      controller.publicUrlEditRevision++
                      setPublicUrlInvalid(false)
                      if (noticeFormIdentity() === "public-url") clearNotice()
                      setPublicUrlDraft(value === publicUrl() && !savePending("public-url") ? undefined : value)
                    }}
                    onKeyDown={(event) => {
                      if (isFormSubmitShortcut(event, false)) {
                        event.preventDefault()
                        void handleSavePublicUrl()
                        return
                      }
                      if (savePending("public-url") || publicUrlDirty() || publicUrlInvalid()) {
                        handleInlineFormEscape(
                          event,
                          () => {
                            controller.publicUrlEditRevision++
                            setPublicUrlDraft(undefined)
                            setPublicUrlInvalid(false)
                            if (noticeFormIdentity() === "public-url") clearNotice()
                          },
                          savePending("public-url"),
                        )
                      }
                    }}
                    onBlur={(e) => validatePublicUrl(e.currentTarget.value)}
                  />
                  <Show when={publicUrlInvalid()}>
                    <TextField.ErrorMessage role="alert">{t("channel.public_url_invalid")}</TextField.ErrorMessage>
                  </Show>
                </TextField.Root>
                <div class="dialog-actions compact">
                  <Button
                    type="button"
                    class="channel-public-url-save"
                    data-ui="channel-public-url-save"
                    variant="solid"
                    size="md"
                    tone="accent"
                    onClick={() => void handleSavePublicUrl()}
                    disabled={!publicUrlDirty()}
                    aria-disabled={savePending("public-url") || undefined}
                    aria-busy={savePending("public-url") || undefined}
                  >
                    {t(savePending("public-url") ? "common.saving" : "common.save")}
                  </Button>
                </div>
              </div>
            </Show>
            <Show when={notice() && noticeFormIdentity() === "public-url"}>{noticeState()}</Show>
          </SettingsGroup>

          <SettingsGroup
            title={<span ref={reads.catalogHeading} tabIndex={-1}>{t("channel.available_channels")}</span>}
            actions={
              <Show when={catalogFailure()}>{settingsRetryButton("catalog")}</Show>
            }
          >
            <Show when={catalogFailure()}>
              {(failure) => (
                <Feedback tone="error" details={formatErrorDetails(failure().cause)}>
                  {t(catalog()?.entries ? "channel.catalog_refresh_failed" : "channel.catalog_load_failed")}
                </Feedback>
              )}
            </Show>
            <Show when={!catalog()?.entries && !catalogFailure()}>
              <Feedback>{t(appStore.connected ? "channel.catalog_loading" : "channel.catalog_disconnected")}</Feedback>
            </Show>
            <Show when={catalog()?.entries && channels().length === 0}>
              <SettingsEmpty>{t("channel.none")}</SettingsEmpty>
            </Show>
            <Show when={channels().length > 0}>
              <div id="channelList" ref={(el) => { reads.channelListElement = el }}>
                <For each={channels()}>
                  {(item) => (
                    <SettingsRow
                      class="channel-settings-row"
                      title={<strong>{item.name}</strong>}
                      desc={
                        item.runtime_reason === "planned"
                          ? t("channel.runtime_reason.planned")
                          : t(`channel.description.${item.status}`)
                      }
                      meta={
                        <small class="channel-doc-credit">
                          {t("channel.tutorial_credit", { source: channelDocsSourceLabel(tutorial(item)) })}
                        </small>
                      }
                      interactive
                      actions={
                        <div class="channel-row-actions">
                          <Badge tone={channelConfigurationStatusToneFromString(item.status)}>
                            {channelConfigurationStatusLabelFromString(item.status)}
                          </Badge>
                          <Badge tone={CHANNEL_RUNTIME_TONES[item.runtime_status]} title={channelRuntimeBadgeTooltip(item, t)}>
                            {t(`channel.runtime.${item.runtime_status}`)}
                          </Badge>
                          <Show when={canOpenTutorialDocs()}>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              tone="neutral"
                              title={t("channel.tutorial_action", { name: item.name })}
                              aria-label={t("channel.tutorial_action", { name: item.name })}
                              aria-disabled={
                                (tutorialOwner()?.target === tutorial(item) && tutorialOwner()?.formIdentity === "catalog") ||
                                undefined
                              }
                              aria-busy={
                                (tutorialOwner()?.target === tutorial(item) && tutorialOwner()?.formIdentity === "catalog") || undefined
                              }
                              onClick={(event) => void openTutorial(tutorial(item), event.currentTarget)}
                            >
                              {t("channel.tutorial")}
                            </Button>
                          </Show>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            tone="neutral"
                            data-ui="channel-edit-button"
                            data-channel-id={item.id}
                            title={t("channel.edit_title", { name: item.name })}
                            aria-label={t("channel.edit_title", { name: item.name })}
                            disabled={!configurationReady() || savePending("public-url")}
                            onClick={(event) => openEdit(item.id, event.currentTarget)}
                          >
                            {t("common.edit")}
                          </Button>
                        </div>
                      }
                    />
                  )}
                </For>
              </div>
            </Show>
          </SettingsGroup>
        </Show>
      </SettingsPanel>

      <Dialog
        open={editingEntry() !== null}
        backdropClose={!editingEntry() || !savePending("channel", editingEntry()!.id)}
        title={
          <Show when={editingEntry()}>
            {(entry) => (
              <>
                {t("channel.configuration_title", { name: entry().name })}
                <Show when={editingOwner()?.directory} keyed>
                  {(directory) => (
                    <span class="channel-editor-project-scope">
                      <SettingsProjectScopeLabel directory={directory} customName={workLedgerProject(directory)?.title} />
                    </span>
                  )}
                </Show>
              </>
            )}
          </Show>
        }
        onClose={() => void requestCloseEdit()}
        returnFocusTarget={() => controller.returnToEditTrigger?.() ?? null}
        footer={
          <Show when={editingEntry()}>
            {(entry) => (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  tone="neutral"
                  onClick={() => void requestCloseEdit()}
                  disabled={savePending("channel", entry().id)}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  type="button"
                  variant="solid"
                  size="md"
                  tone="accent"
                  data-ui="channel-edit-save"
                  onClick={() => void handleSaveChannel()}
                  disabled={!channelEditable() || !channelDraftDirty() || hasChannelValidationError()}
                  aria-disabled={savePending("channel", entry().id) || undefined}
                  aria-busy={savePending("channel", entry().id) || undefined}
                >
                  {savePending("channel", entry().id) ? t("common.saving") : t("common.save")}
                </Button>
              </>
            )}
          </Show>
        }
      >
        <Show when={editingEntry()}>
          {(entry) => (
            <>
              <div class="channel-doc-card">
                <div class="channel-doc-copy">
                  <span class="channel-doc-title">{t("channel.tutorial_hint")}</span>
                  <small class="channel-doc-credit">
                    {t("channel.tutorial_credit", { source: channelDocsSourceLabel(tutorial(entry())) })}
                  </small>
                </div>
                <Show when={canOpenTutorialDocs()}>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    tone="neutral"
                    title={t("channel.tutorial_action", { name: entry().name })}
                    aria-label={t("channel.tutorial_action", { name: entry().name })}
                    aria-disabled={
                      (tutorialOwner()?.target === tutorial(entry()) &&
                        tutorialOwner()?.formIdentity === `channel:${entry().id}`) ||
                      undefined
                    }
                    aria-busy={
                      (tutorialOwner()?.target === tutorial(entry()) &&
                        tutorialOwner()?.formIdentity === `channel:${entry().id}`) || undefined
                    }
                    onClick={(event) => void openTutorial(tutorial(entry()), event.currentTarget)}
                  >
                    {t("channel.tutorial")}
                  </Button>
                </Show>
              </div>

              <Show when={!channelEditable()}>
                <Feedback tone="warning" data-ui="channel-runtime-unavailable-notice">
                  {t("channel.runtime_reason.planned")}
                </Feedback>
              </Show>
              <For each={entry().fields}>
                {(field) => {
                  const name = `channel_${entry().id}_${field.key}`
                  const currentVal = () => fieldValues()[field.key]

                  if (field.type === "boolean") {
                    return (
                      <div class="channel-boolean-field">
                        <Switch
                          name={name}
                          checked={
                            !channelEditable()
                              ? configuredChannelBoolean(entry().id, field.key) === true
                              : currentVal() !== false
                          }
                          disabled={savePending("channel", entry().id) || !channelEditable()}
                          onChange={(checked) => handleFieldChange(field.key, checked)}
                        >
                          {t(field.labelKey)}
                        </Switch>
                      </div>
                    )
                  }

                  const inputType = field.type === "secret" ? "password" : "text"
                  const storedSecret = () => field.type === "secret" && isStoredSecretField(field.key)
                  const isRequired = () => {
                    if (fieldValues().enabled === false) return false
                    const parsed = ChannelId.safeParse(entry().id)
                    return parsed.success && channelRequiredFields(parsed.data).some((req) => req.key === field.key)
                  }
                  const fieldErrorMessage = () => {
                    const key =
                      fieldValidationErrors()[field.key] ??
                      (channelDraftDirty() ? requiredFieldValidationErrors()[field.key] : undefined)
                    if (key) return t(key)
                    return serverFieldErrors()[field.key]
                  }
                  return (
                    <TextField.Root
                      as="label"
                      invalid={Boolean(fieldErrorMessage())}
                      class={field.type === "secret" ? "channel-credential-field" : undefined}
                    >
                      <TextField.Label>
                        {t(field.labelKey)}
                        <Show when={isRequired()}> *</Show>
                      </TextField.Label>
                      {/* Catalog examples retain their identity; product hints use the current locale. */}
                      <TextField.Input
                        type={inputType}
                        name={name}
                        required={isRequired() && !storedSecret()}
                        aria-required={isRequired() ? "true" : undefined}
                        data-ui="channel-field-input"
                        data-field-key={field.key}
                        data-stored-secret={storedSecret() ? "true" : undefined}
                        spellcheck={false}
                        autocomplete="off"
                        autocapitalize="off"
                        readOnly={!channelEditable() || savePending("channel", entry().id)}
                        value={String(currentVal() ?? "")}
                        placeholder={
                          storedSecret()
                            ? t("channel.secret_stored_placeholder")
                            : field.placeholder?.kind === "hint"
                              ? t(field.placeholder.key)
                              : (field.placeholder?.value ?? "")
                        }
                        onInput={(e) => handleFieldChange(field.key, e.currentTarget.value)}
                        onKeyDown={(event) => {
                          if (!isFormSubmitShortcut(event, false)) return
                          event.preventDefault()
                          if (channelEditable() && channelDraftDirty() && !hasChannelValidationError() && !savePending("channel", entry().id)) {
                            void handleSaveChannel()
                          }
                        }}
                      />
                      <Show when={storedSecret()}>
                        <TextField.Description data-ui="channel-secret-stored-hint">
                          {t("channel.secret_stored_hint")}
                        </TextField.Description>
                      </Show>
                      <Show when={fieldErrorMessage()}>
                        {(message) => (
                          <TextField.ErrorMessage role="alert" data-ui="channel-field-error">
                            {message()}
                          </TextField.ErrorMessage>
                        )}
                      </Show>
                    </TextField.Root>
                  )
                }}
              </For>
              <Show when={notice() && noticeFormIdentity() === `channel:${entry().id}`}>{noticeState()}</Show>
            </>
          )}
        </Show>
      </Dialog>
    </>
  )
}

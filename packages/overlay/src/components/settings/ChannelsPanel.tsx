import { createRevision } from "../../utils/operation-revision"
import { Feedback } from "../ui/Feedback"
import type { ChannelListResponse } from "@opencorvus-ai/sdk"
// Solid.js component for channel configuration.
// Data source: the scoped channel catalog and configuration accepted by loadConfigInfo.
// Save: channel config via PATCH /config (same as pre-Solid original).
//        public URL via PATCH /config (updateConfig pattern).

import { createSignal, createMemo, createEffect, For, Show, onCleanup } from "solid-js"
import { channelDocsUrl, channelInfo, ChannelId } from "../../../../channel-config/src"
import { t, getLocale } from "../../utils/i18n"
import { appStore } from "../../store/app"
import { boardStore } from "../../store/board"
import { captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../services/api"
import {
  committedConfigFromError,
  currentProjectConfigRequestOptions,
  isChannelFieldsDraftDirty,
  isPublicUrlDraftDirty,
  isValidPublicUrl,
  updateConfig,
} from "../../services/config"
import { loadConfigInfo } from "../../services/config-load"
import { formatErrorDetails } from "../../utils/error-details"
import { isFormSubmitShortcut } from "../../utils/keyboard"
import { workLedgerProject } from "../../services/work-ledger"
import { getHostTransport } from "../../services/host-transport-runtime"
import { nativeOpen } from "../../utils/native"
import { Dialog } from "../ui/Dialog"
import { Badge } from "../ui/Badge"
import { Button } from "../ui/Button"
import { TextField } from "../ui/TextField"
import { Switch } from "../ui/Switch"
import {
  channelConfigurationStatusLabelFromString,
  channelConfigurationStatusToneFromString,
  type SettingsStatusTone,
} from "../../utils/settings-status-labels"
import { handleInlineFormEscape } from "./inline-form-escape"
import { SettingsEmpty, SettingsGroup, SettingsPanel, SettingsRow } from "./layout"
import { createSettingsProjectFolderPicker, SettingsProjectFolderButton } from "./SettingsProjectFolderButton"
import { SettingsProjectScope, SettingsProjectScopeLabel } from "./SettingsProjectScope"

type ChannelEntry = ChannelListResponse[number]
const CHANNEL_RUNTIME_TONES: Record<ChannelEntry["runtime_status"], SettingsStatusTone> = {
  disabled: "muted",
  unavailable: "muted",
  starting: "warn",
  running: "ok",
  stopped: "neutral",
  error: "bad",
}

type ChannelSaveKind = "channel" | "public-url"
type ChannelReadResource = "config" | "catalog"
type ChannelNoticeTone = "success" | "warning" | "error"

function configuredPublicUrl(config: typeof appStore.config): string {
  const server = config?.server as { publicUrl?: string } | undefined
  return server?.publicUrl ?? ""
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

interface ChannelNotice {
  key: string
  variables?: Record<string, string>
  details?: string
}

interface ChannelSaveOwner {
  readonly authority: ApiAuthority
  readonly selectionEpoch: number
  readonly directory: string
  readonly formKind: ChannelSaveKind
  readonly channelID: string
  readonly generation: number
}

interface TutorialOpenOwner {
  readonly authority: ApiAuthority
  readonly selectionEpoch: number
  readonly directory: string
  readonly formIdentity: string
  readonly target: string
  readonly generation: number
  readonly trigger: HTMLButtonElement
}

type ChannelFields = Record<string, string | boolean>

export default function ChannelsPanel(props: { directory: string }) {
  const nativeCommands = getHostTransport().capabilities.nativeCommands
  const canOpenTutorialDocs = createMemo(() => nativeCommands["open-url"])
  const [editingID, setEditingID] = createSignal<string | null>(null)
  const [editingOwner, setEditingOwner] = createSignal<ReturnType<typeof currentProjectConfigRequestOptions> | null>(
    null,
  )
  const [initialFieldValues, setInitialFieldValues] = createSignal<ChannelFields>({})
  const [fieldValues, setFieldValues] = createSignal<ChannelFields>({})
  const [notice, setNotice] = createSignal<ChannelNotice | null>(null)
  const [noticeTone, setNoticeTone] = createSignal<ChannelNoticeTone>("success")
  const [noticeFormIdentity, setNoticeFormIdentity] = createSignal("catalog")
  const [savingOwner, setSavingOwner] = createSignal<ChannelSaveOwner | null>(null)
  const [tutorialOwner, setTutorialOwner] = createSignal<TutorialOpenOwner | null>(null)
  let saveGeneration = 0
  let tutorialGeneration = 0
  const currentScopeIdentity = () =>
    `${captureApiAuthority().revision}\u0000${boardStore.selectEpoch}\u0000${props.directory.trim()}`
  let scopeIdentity = currentScopeIdentity()
  let returnToEditTrigger: (() => HTMLButtonElement | null) | undefined
  let noticeGeneration = 0
  let noticeTimer: ReturnType<typeof setTimeout> | undefined

  const catalog = createMemo(() => {
    const current = appStore.channelCatalog
    return current?.directory === props.directory.trim() && current.authorityRevision === captureApiAuthority().revision
      ? current
      : undefined
  })
  const channels = createMemo(() => (catalog()?.entries ?? []) as ChannelEntry[])
  const catalogFailure = () => catalog()?.failure
  const configurationFailure = () => appStore.configLoadIssues.find((issue) => issue.resource === "config")
  const [settingsRetry, setSettingsRetry] = createSignal<{
    resource: ChannelReadResource
    scope: string
    button: HTMLButtonElement
    focused: boolean
  }>()
  const currentSettingsRetry = () => {
    const retry = settingsRetry()
    return retry?.scope === currentScopeIdentity() ? retry : undefined
  }
  let catalogHeading: HTMLSpanElement | undefined
  let externalAccessHeading: HTMLSpanElement | undefined
  let panelMounted = true
  const projectPicker = createSettingsProjectFolderPicker({
    directory: () => props.directory.trim(),
    projectScopeTrigger: () => externalAccessHeading,
  })
  const configurationReady = () => !!props.directory.trim() && !projectPicker.choosing() && appStore.config != null
  const readFailure = (resource: ChannelReadResource) => resource === "config" ? configurationFailure() : catalogFailure()

  async function retrySettings(resource: ChannelReadResource, button: HTMLButtonElement): Promise<void> {
    if (!props.directory.trim() || projectPicker.choosing() || !appStore.connected || !readFailure(resource) || currentSettingsRetry()) return
    const options = currentProjectConfigRequestOptions()
    const authority = options.authority
    if (!authority || options.directory !== props.directory.trim()) return
    const retry = { resource, scope: currentScopeIdentity(), button, focused: document.activeElement === button }
    const owns = () => panelMounted && currentSettingsRetry() === retry && isApiAuthorityCurrent(authority)
    setSettingsRetry(retry)
    try {
      await loadConfigInfo(undefined, options)
      const target = resource === "config"
        ? (configurationReady() ? externalAccessHeading : undefined)
        : (catalog()?.entries ? catalogHeading : undefined)
      if (!owns() || !retry.focused || readFailure(resource) || !target?.isConnected) return
      if (document.activeElement === button || document.activeElement === document.body) target.focus()
    } catch (error) {
      if (owns()) {
        showNotice({
          key: resource === "config" ? "channel.configuration_load_failed" : "channel.catalog_load_failed",
          details: formatErrorDetails(error),
        }, "error", resource === "config" ? "public-url" : "catalog")
      }
    } finally {
      if (panelMounted && settingsRetry() === retry) setSettingsRetry(undefined)
    }
  }

  function settingsRetryButton(resource: ChannelReadResource) {
    const retrying = () => currentSettingsRetry()?.resource === resource
    return (
      <Button
        type="button"
        size={resource === "config" ? "md" : "sm"}
        variant="outline"
        tone="neutral"
        disabled={!appStore.connected}
        aria-disabled={projectPicker.choosing() || !!currentSettingsRetry() || undefined}
        aria-busy={retrying() || undefined}
        onBlur={(event) => {
          const retry = currentSettingsRetry()
          if (readFailure(resource) && retry?.button === event.currentTarget) retry.focused = false
        }}
        onClick={(event) => void retrySettings(resource, event.currentTarget)}
      >
        {t(retrying() ? "common.retrying" : "common.retry")}
      </Button>
    )
  }

  const publicUrl = createMemo(() => configuredPublicUrl(appStore.config))
  const [publicUrlDraft, setPublicUrlDraft] = createSignal<string>()
  const localPublicUrl = () => publicUrlDraft() ?? publicUrl()
  const publicUrlDirty = createMemo(() => isPublicUrlDraftDirty(localPublicUrl(), publicUrl()))
  const [publicUrlInvalid, setPublicUrlInvalid] = createSignal(false)
  const channelEdits = createRevision()
  let publicUrlEditRevision = 0
  let publicUrlInput: HTMLInputElement | undefined

  const editingEntry = createMemo(() =>
    configurationReady() && editingOwner()?.directory === props.directory.trim()
      ? channels().find((c) => c.id === editingID()) ?? null
      : null,
  )
  const channelDraftDirty = createMemo(() => {
    const entry = editingEntry()
    return entry ? isChannelFieldsDraftDirty(entry.fields, fieldValues(), initialFieldValues()) : false
  })
  createEffect(() => {
    const identity = currentScopeIdentity()
    if (identity === scopeIdentity) return
    scopeIdentity = identity
    setPublicUrlDraft(undefined)
    setPublicUrlInvalid(false)
    returnToEditTrigger = undefined
    invalidateSaveOwner()
    invalidateTutorialOwner()
    clearNotice()
    closeEditWithoutInvalidation()
  })

  onCleanup(() => {
    panelMounted = false
    saveGeneration++
    tutorialGeneration++
    noticeGeneration++
    returnToEditTrigger = undefined
    if (noticeTimer) clearTimeout(noticeTimer)
  })

  function configValueForChannel(channelID: string, key: string): unknown {
    const channels: Record<string, Record<string, unknown>> = appStore.config?.channel ?? {}
    return channels[channelID]?.[key]
  }

  function openEdit(channelID: string, trigger: HTMLButtonElement) {
    if (!configurationReady() || savePending("public-url")) return
    const entry = channels().find((c) => c.id === channelID)
    if (!entry) return
    const scope = currentScopeIdentity()
    returnToEditTrigger = () => currentScopeIdentity() === scope ? trigger : null
    invalidateSaveOwner()
    invalidateTutorialOwner()
    clearNotice()
    const initial: ChannelFields = {}
    for (const field of entry.fields) {
      const existing = configValueForChannel(entry.id, field.key)
      if (field.type === "boolean") {
        initial[field.key] = existing !== false
      } else {
        initial[field.key] = existing != null ? String(existing) : ""
      }
    }
    setInitialFieldValues({ ...initial })
    setFieldValues(initial)
    setEditingOwner(currentProjectConfigRequestOptions())
    setEditingID(channelID)
  }

  function closeEdit() {
    if (savePending("channel", editingID() ?? "")) return
    invalidateSaveOwner()
    invalidateTutorialOwner()
    clearNotice()
    closeEditWithoutInvalidation()
  }

  function closeEditWithoutInvalidation() {
    setEditingID(null)
    setEditingOwner(null)
    setInitialFieldValues({})
    setFieldValues({})
  }

  function invalidateSaveOwner() {
    saveGeneration++
    setSavingOwner(null)
  }

  function invalidateTutorialOwner() {
    tutorialGeneration++
    setTutorialOwner(null)
  }

  function formIdentity(): string {
    return editingID() ? `channel:${editingID()}` : "catalog"
  }

  function ownsSave(owner: ChannelSaveOwner): boolean {
    if (!panelMounted || !isApiAuthorityCurrent(owner.authority) || owner.selectionEpoch !== boardStore.selectEpoch) return false
    if (owner.generation !== saveGeneration || props.directory.trim() !== owner.directory) return false
    if (owner.formKind === "channel") {
      return editingID() === owner.channelID && editingOwner()?.directory === owner.directory
    }
    return true
  }

  function beginSave(
    formKind: ChannelSaveKind,
    directory: string,
    channelID = "",
    authority = captureApiAuthority(),
  ): ChannelSaveOwner {
    const owner = {
      authority,
      selectionEpoch: boardStore.selectEpoch,
      directory,
      formKind,
      channelID,
      generation: ++saveGeneration,
    }
    setSavingOwner(owner)
    return owner
  }

  function savePending(formKind: ChannelSaveKind, channelID = ""): boolean {
    const owner = savingOwner()
    return !!owner && owner.formKind === formKind && owner.channelID === channelID && ownsSave(owner)
  }

  async function handleSaveChannel() {
    const entry = editingEntry()
    const configOwner = editingOwner()
    if (!configurationReady() || !entry || !configOwner?.directory || configOwner.isCurrentDirectory?.(configOwner.directory) === false) {
      closeEdit()
      return
    }
    if (savePending("channel", entry.id) || !channelDraftDirty()) return
    const values: ChannelFields = {}
    const currentValues = fieldValues()
    for (const field of entry.fields) {
      if (field.type === "boolean") {
        values[field.key] = currentValues[field.key] !== false
      } else {
        const value = String(currentValues[field.key] ?? "").trim()
        if (value) values[field.key] = value
      }
    }
    const { revision, submitted } = channelEdits.snapshot({ submitted: values })
    const owner = beginSave("channel", configOwner.directory, entry.id, configOwner.authority)
    const requestOptions = {
      ...configOwner,
      ownsResponse: () => ownsSave(owner),
    }
    try {
      await updateConfig((config) => {
        config.channel = config.channel || {}
        config.channel[owner.channelID] = structuredClone(submitted)
      }, requestOptions)
      if (!ownsSave(owner)) return
      if (!channelEdits.current(revision)) {
        showNotice({ key: "settings.earlier_saved" }, "warning", `channel:${entry.id}`)
        return
      }
      showNotice({ key: "common.saved" }, "success", "catalog")
      setSavingOwner(null)
      closeEditWithoutInvalidation()
    } catch (e) {
      if (ownsSave(owner)) {
        showNotice(
          {
            key: committedConfigFromError(e)
              ? channelEdits.current(revision) ? "channel.config_saved_with_issues" : "settings.earlier_saved_warning"
              : "channel.save_failed",
            variables: { name: entry.name },
            details: formatErrorDetails(e),
          },
          "error",
          `channel:${owner.channelID}`,
        )
      }
    } finally {
      if (ownsSave(owner)) setSavingOwner(null)
    }
  }

  function validatePublicUrl(value = localPublicUrl()): boolean {
    const valid = isValidPublicUrl(value)
    setPublicUrlInvalid(!valid)
    return valid
  }

  function adoptPublicUrlSave(editRevision: number, confirmed: string): boolean {
    if (publicUrlEditRevision !== editRevision && localPublicUrl().trim() !== confirmed) return false
    setPublicUrlDraft(undefined)
    setPublicUrlInvalid(false)
    return true
  }

  async function handleSavePublicUrl() {
    const input = publicUrlInput
    if (!configurationReady() || !input || savePending("public-url") || !publicUrlDirty()) return
    if (!validatePublicUrl(localPublicUrl())) {
      if (noticeFormIdentity() === "public-url") clearNotice()
      if (input.isConnected) input.focus({ preventScroll: true })
      return
    }
    if (noticeFormIdentity() === "public-url") clearNotice()
    const configOwner = currentProjectConfigRequestOptions()
    const publicUrlSnapshot = localPublicUrl().trim()
    const editRevision = publicUrlEditRevision
    const owner = beginSave("public-url", configOwner.directory, "", configOwner.authority)
    const requestOptions = {
      ...configOwner,
      ownsResponse: () => ownsSave(owner),
    }
    try {
      const saved = await updateConfig((current) => {
        current.server = current.server || {}
        current.server.publicUrl = publicUrlSnapshot || undefined
        if (current.server.publicUrl === undefined) delete current.server.publicUrl
        if (Object.keys(current.server).length === 0) delete current.server
      }, requestOptions)
      if (ownsSave(owner)) {
        const adopted = adoptPublicUrlSave(editRevision, configuredPublicUrl(saved))
        showNotice(
          { key: adopted ? "common.saved" : "channel.public_url_earlier_saved" },
          adopted ? "success" : "warning",
          "public-url",
        )
      }
    } catch (e) {
      if (ownsSave(owner)) {
        const committed = committedConfigFromError(e)
        const newerDraft = committed && !adoptPublicUrlSave(editRevision, configuredPublicUrl(committed))
        const key = newerDraft
          ? "channel.public_url_earlier_saved_with_issues"
          : committed ? "channel.config_saved_with_issues" : "channel.public_url_save_failed"
        showNotice(
          { key, details: formatErrorDetails(e) },
          "error",
          "public-url",
        )
      }
    } finally {
      if (ownsSave(owner)) setSavingOwner(null)
    }
  }

  function showNotice(value: ChannelNotice, tone: ChannelNoticeTone = "success", ownerFormIdentity = formIdentity()) {
    if (noticeTimer) clearTimeout(noticeTimer)
    noticeTimer = undefined
    const generation = ++noticeGeneration
    setNotice(value)
    setNoticeTone(tone)
    setNoticeFormIdentity(ownerFormIdentity)
    if (tone === "success") {
      noticeTimer = setTimeout(() => {
        if (!panelMounted || generation !== noticeGeneration) return
        setNotice(null)
        noticeTimer = undefined
      }, 2600)
    }
  }

  function clearNotice() {
    noticeGeneration++
    if (noticeTimer) clearTimeout(noticeTimer)
    noticeTimer = undefined
    setNotice(null)
    setNoticeTone("success")
    setNoticeFormIdentity("catalog")
  }

  function ownsTutorial(owner: TutorialOpenOwner): boolean {
    return (
      panelMounted &&
      isApiAuthorityCurrent(owner.authority) &&
      owner.selectionEpoch === boardStore.selectEpoch &&
      owner.generation === tutorialGeneration &&
      props.directory.trim() === owner.directory &&
      formIdentity() === owner.formIdentity
    )
  }

  async function openTutorial(target: string, trigger: HTMLButtonElement) {
    const activeTutorial = tutorialOwner()
    if (activeTutorial?.target === target && activeTutorial.formIdentity === formIdentity() && ownsTutorial(activeTutorial)) {
      return
    }
    const owner: TutorialOpenOwner = {
      authority: captureApiAuthority(),
      selectionEpoch: boardStore.selectEpoch,
      directory: props.directory.trim(),
      formIdentity: formIdentity(),
      target,
      generation: ++tutorialGeneration,
      trigger,
    }
    setTutorialOwner(owner)
    try {
      const opened = await nativeOpen(target)
      if (!opened) throw new Error("native open returned false")
      if (ownsTutorial(owner)) clearNotice()
    } catch (error) {
      if (!ownsTutorial(owner)) return
      showNotice(
        { key: "channel.tutorial_open_failed", details: formatErrorDetails(error) },
        "error",
        owner.formIdentity,
      )
      queueMicrotask(() => {
        if (ownsTutorial(owner) && owner.trigger.isConnected) owner.trigger.focus()
      })
    } finally {
      if (ownsTutorial(owner)) setTutorialOwner(null)
    }
  }

  function handleFieldChange(key: string, value: string | boolean) {
    channelEdits.advance()
    setFieldValues((prev) => ({ ...prev, [key]: value }))
  }

  function noticeState() {
    return (
      <Feedback
        tone={noticeTone()}
        data-ui="channel-settings-notice"
        role={noticeTone() === "error" ? "alert" : "status"}
        aria-live={noticeTone() === "error" ? "assertive" : "polite"}
        details={notice()?.details}
      >
        {notice() ? t(notice()!.key, notice()!.variables) : null}
      </Feedback>
    )
  }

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
            title={<span ref={externalAccessHeading} tabIndex={-1}>{t("channel.external_access")}</span>}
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
                      publicUrlInput = input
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
                      publicUrlEditRevision++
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
                            publicUrlEditRevision++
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
            title={<span ref={catalogHeading} tabIndex={-1}>{t("channel.available_channels")}</span>}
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
              <div id="channelList">
                <For each={channels()}>
                  {(item) => (
                    <SettingsRow
                      class="channel-settings-row"
                      title={<strong>{item.name}</strong>}
                      desc={t(`channel.description.${item.status}`)}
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
                          <Badge tone={CHANNEL_RUNTIME_TONES[item.runtime_status]} title={item.runtime_detail}>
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
        onClose={closeEdit}
        returnFocusTarget={() => returnToEditTrigger?.() ?? null}
        footer={
          <Show when={editingEntry()}>
            {(entry) => (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  tone="neutral"
                  onClick={closeEdit}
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
                  disabled={!channelDraftDirty()}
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
              <Show when={notice() && noticeFormIdentity() === `channel:${entry().id}`}>{noticeState()}</Show>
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

              <For each={entry().fields}>
                {(field) => {
                  const name = `channel_${entry().id}_${field.key}`
                  const currentVal = () => fieldValues()[field.key]

                  if (field.type === "boolean") {
                    return (
                      <div class="channel-boolean-field">
                        <Switch
                          name={name}
                          checked={currentVal() !== false}
                          disabled={savePending("channel", entry().id)}
                          onChange={(checked) => handleFieldChange(field.key, checked)}
                        >
                          {t(field.labelKey)}
                        </Switch>
                      </div>
                    )
                  }

                  const inputType = field.type === "secret" ? "password" : "text"
                  return (
                    <TextField.Root
                      as="label"
                      class={field.type === "secret" ? "channel-credential-field" : undefined}
                    >
                      <TextField.Label>{t(field.labelKey)}</TextField.Label>
                      {/* Catalog examples retain their identity; product hints use the current locale. */}
                      <TextField.Input
                        type={inputType}
                        name={name}
                        data-ui="channel-field-input"
                        data-field-key={field.key}
                        spellcheck={false}
                        autocomplete="off"
                        autocapitalize="off"
                        readOnly={savePending("channel", entry().id)}
                        value={String(currentVal() ?? "")}
                        placeholder={
                          field.placeholder?.kind === "hint"
                            ? t(field.placeholder.key)
                            : (field.placeholder?.value ?? "")
                        }
                        onInput={(e) => handleFieldChange(field.key, e.currentTarget.value)}
                        onKeyDown={(event) => {
                          if (!isFormSubmitShortcut(event, false)) return
                          event.preventDefault()
                          if (channelDraftDirty() && !savePending("channel", entry().id)) {
                            void handleSaveChannel()
                          }
                        }}
                      />
                    </TextField.Root>
                  )
                }}
              </For>
            </>
          )}
        </Show>
      </Dialog>
    </>
  )
}

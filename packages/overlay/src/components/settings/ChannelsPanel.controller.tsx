import { createRevision } from "../../utils/operation-revision"
import { Feedback } from "../ui/Feedback"
import type { ChannelListResponse } from "@opencorvus-ai/sdk"
import { createSignal, createMemo, createEffect, createComputed, on, onCleanup } from "solid-js"
import { t } from "../../utils/i18n"
import { appStore } from "../../store/app"
import { boardStore } from "../../store/board"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../../services/api"
import {
  committedConfigFromError, currentProjectConfigRequestOptions, isChannelFieldsDraftDirty,
  isPublicUrlDraftDirty, isValidPublicUrl, updateConfig, validateChannelFieldValue,
} from "../../services/config"
import { loadConfigInfo } from "../../services/config-load"
import { formatErrorDetails } from "../../utils/error-details"
import { getHostTransport } from "../../services/host-transport-runtime"
import { nativeOpen } from "../../utils/native"
import { Button } from "../ui/Button"
import { createSettingsProjectFolderPicker } from "./SettingsProjectFolderButton"
import {
  clearEphemeralChannelPublicUrlDraft,
  readEphemeralChannelPublicUrlDraft,
  writeEphemeralChannelPublicUrlDraft,
} from "./channel-public-url-draft"
import { showAppDialog } from "../../services/app-dialog"
import { resolveChannelEditReturnTarget } from "./channel-focus"

export type ChannelEntry = ChannelListResponse[number]

type ChannelSaveKind = "channel" | "public-url"
type ChannelReadResource = "config" | "catalog"
type ChannelNoticeTone = "success" | "warning" | "error"

function configuredPublicUrl(config: typeof appStore.config): string {
  const server = config?.server as { publicUrl?: string } | undefined
  return server?.publicUrl ?? ""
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


function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function extractChannelFieldErrors(
  error: unknown,
  channelID: string,
  fields: readonly ChannelEntry["fields"][number][],
): Record<string, string> {
  if (!(error instanceof ApiError) || error.status !== 400) return {}
  const fieldKeys = new Set(fields.map((field) => field.key))
  const matched: Record<string, string> = {}
  const recordMatch = (key: string, message: string) => {
    if (!fieldKeys.has(key) || matched[key]) return
    const trimmed = message.trim()
    if (trimmed) matched[key] = trimmed
  }
  const matchByMessage = (message: string) => {
    for (const field of fields) {
      if (new RegExp(`\\b${escapeRegExp(field.key)}\\b`).test(message)) {
        recordMatch(field.key, message)
      }
    }
  }
  const body = error.body
  if (body && typeof body === "object") {
    const record = body as {
      error?: Array<{ path?: unknown; message?: unknown }>
      data?: { message?: unknown; issues?: Array<{ path?: unknown; message?: unknown }> }
      message?: unknown
    }
    const issues = [
      ...(Array.isArray(record.error) ? record.error : []),
      ...(Array.isArray(record.data?.issues) ? record.data.issues : []),
    ]
    for (const issue of issues) {
      if (!issue || typeof issue !== "object" || typeof issue.message !== "string") continue
      const path = Array.isArray(issue.path) ? issue.path.map((segment) => String(segment)) : []
      let matchedFromPath = false
      const channelIndex = path.indexOf(channelID)
      const candidates = channelIndex >= 0 ? path.slice(channelIndex + 1) : path
      for (let i = candidates.length - 1; i >= 0; i--) {
        const segment = candidates[i]!
        if (fieldKeys.has(segment)) {
          recordMatch(segment, issue.message)
          matchedFromPath = true
          break
        }
      }
      if (!matchedFromPath) matchByMessage(issue.message)
    }
    if (typeof record.data?.message === "string") matchByMessage(record.data.message)
    if (typeof record.message === "string") matchByMessage(record.message)
  }
  if (typeof error.message === "string") matchByMessage(error.message)
  return matched
}

export type ChannelsPanelProps = { directory: string }

export function createChannelsPanel(props: ChannelsPanelProps) {
  const nativeCommands = getHostTransport().capabilities.nativeCommands
  const canOpenTutorialDocs = createMemo(() => nativeCommands["open-url"])
  const [editingID, setEditingID] = createSignal<string | null>(null)
  const [editingOwner, setEditingOwner] = createSignal<ReturnType<typeof currentProjectConfigRequestOptions> | null>(
    null,
  )
  const [storedSecretKeys, setStoredSecretKeys] = createSignal<ReadonlySet<string>>(new Set())
  let discardConfirmOpen = false
  const [initialFieldValues, setInitialFieldValues] = createSignal<ChannelFields>({})
  const [fieldValues, setFieldValues] = createSignal<ChannelFields>({})
  const [serverFieldErrors, setServerFieldErrors] = createSignal<Record<string, string>>({})
  const [notice, setNotice] = createSignal<ChannelNotice | null>(null)
  const [noticeTone, setNoticeTone] = createSignal<ChannelNoticeTone>("success")
  const [noticeFormIdentity, setNoticeFormIdentity] = createSignal("catalog")
  let noticeElement: HTMLDivElement | undefined
  const [savingOwner, setSavingOwner] = createSignal<ChannelSaveOwner | null>(null)
  const [tutorialOwner, setTutorialOwner] = createSignal<TutorialOpenOwner | null>(null)
  let saveGeneration = 0
  let tutorialGeneration = 0
  const currentScopeIdentity = () =>
    `${captureApiAuthority().revision}\u0000${boardStore.selectEpoch}\u0000${props.directory.trim()}`
  let scopeIdentity = currentScopeIdentity()
  let returnToEditTrigger: (() => HTMLElement | null) | undefined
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
  let channelListElement: HTMLDivElement | undefined
  let panelMounted = true

  createComputed(
    on(
      channels,
      () => {
        const list = channelListElement
        if (!list) return
        const owner = list.ownerDocument
        const active = owner.activeElement
        if (!(active instanceof HTMLButtonElement) || !list.contains(active)) return
        const channelID = active.dataset.channelId
        const actionUI = active.dataset.ui
        if (!channelID || !actionUI) return
        const scope = currentScopeIdentity()
        queueMicrotask(() => {
          if (!panelMounted || currentScopeIdentity() !== scope || channelListElement !== list) return
          if (owner.activeElement !== owner.body) return
          const buttons = list.querySelectorAll<HTMLButtonElement>("button[data-channel-id]")
          const replacement = Array.from(buttons).find(
            (button) =>
              button.isConnected &&
              button.dataset.channelId === channelID &&
              button.dataset.ui === actionUI &&
              !button.matches(':disabled, [aria-disabled="true"]'),
          )
          replacement?.focus({ preventScroll: true })
        })
      },
      { defer: true },
    ),
  )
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
  const [publicUrlDraft, setPublicUrlDraftState] = createSignal<string>(
    readEphemeralChannelPublicUrlDraft(currentScopeIdentity(), publicUrl()),
  )
  const setPublicUrlDraft = (value: string | undefined) => {
    setPublicUrlDraftState(value)
    writeEphemeralChannelPublicUrlDraft(currentScopeIdentity(), value, publicUrl())
  }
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
  const fieldValidationErrors = createMemo<Record<string, string>>(() => {
    const entry = editingEntry()
    if (!entry) return {}
    const values = fieldValues()
    const errors: Record<string, string> = {}
    for (const field of entry.fields) {
      const key = validateChannelFieldValue(field, values[field.key])
      if (key) errors[field.key] = key
    }
    return errors
  })
  const hasChannelValidationError = createMemo(() => Object.keys(fieldValidationErrors()).length > 0)
  const isStoredSecretField = (key: string) => storedSecretKeys().has(key)
  createEffect(() => {
    const identity = currentScopeIdentity()
    if (identity === scopeIdentity) return
    scopeIdentity = identity
    setPublicUrlDraftState(readEphemeralChannelPublicUrlDraft(identity, publicUrl()))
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
    returnToEditTrigger = () =>
      currentScopeIdentity() === scope
        ? resolveChannelEditReturnTarget({
            trigger,
            channelID,
            listRoot: channelListElement ?? trigger.ownerDocument.getElementById("channelList"),
            fallback: catalogHeading,
          })
        : null
    invalidateSaveOwner()
    invalidateTutorialOwner()
    clearNotice()
    const initial: ChannelFields = {}
    const redactedKeys = new Set<string>()
    for (const field of entry.fields) {
      const existing = configValueForChannel(entry.id, field.key)
      if (field.type === "boolean") {
        initial[field.key] = existing !== false
      } else if (field.type === "secret" && existing === "<redacted>") {
        initial[field.key] = ""
        redactedKeys.add(field.key)
      } else {
        initial[field.key] = existing != null ? String(existing) : ""
      }
    }
    setStoredSecretKeys(redactedKeys)
    setServerFieldErrors({})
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

  async function requestCloseEdit() {
    const id = editingID()
    if (!id || savePending("channel", id) || discardConfirmOpen) return
    if (!channelDraftDirty()) {
      closeEdit()
      return
    }
    const scope = currentScopeIdentity()
    discardConfirmOpen = true
    try {
      const result = await showAppDialog({
        title: t("channel.discard_changes_title"),
        message: t("channel.discard_changes_message"),
        kind: "warning",
        cancel: true,
        okLabel: t("channel.discard_changes_confirm"),
        okTone: "danger",
        openingGuard: () => panelMounted && currentScopeIdentity() === scope && editingID() === id,
      })
      if (!result.confirmed || !panelMounted || currentScopeIdentity() !== scope || editingID() !== id) return
      closeEdit()
    } finally {
      discardConfirmOpen = false
    }
  }

  function closeEditWithoutInvalidation() {
    setEditingID(null)
    setEditingOwner(null)
    setStoredSecretKeys(new Set<string>())
    setServerFieldErrors({})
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
    if (savePending("channel", entry.id) || !channelDraftDirty() || hasChannelValidationError()) return
    const values: ChannelFields = {}
    const preservedSecretKeys = new Set<string>()
    const currentValues = fieldValues()
    for (const field of entry.fields) {
      if (field.type === "boolean") {
        values[field.key] = currentValues[field.key] !== false
      } else {
        const value = String(currentValues[field.key] ?? "").trim()
        if (value) {
          values[field.key] = value
        } else if (field.type === "secret" && configValueForChannel(entry.id, field.key) === "<redacted>") {
          preservedSecretKeys.add(field.key)
        }
      }
    }
    const { revision, submitted } = channelEdits.snapshot({ submitted: values })
    const owner = beginSave("channel", configOwner.directory, entry.id, configOwner.authority)
    setServerFieldErrors({})
    const requestOptions = {
      ...configOwner,
      ownsResponse: () => ownsSave(owner),
    }
    try {
      await updateConfig((config) => {
        config.channel = config.channel || {}
        const existingChannel = config.channel[owner.channelID]
        const nextChannel: Record<string, unknown> = structuredClone(submitted)
        if (existingChannel && typeof existingChannel === "object") {
          for (const key of preservedSecretKeys) {
            if (Object.hasOwn(existingChannel, key)) nextChannel[key] = existingChannel[key]
          }
        }
        config.channel[owner.channelID] = nextChannel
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
        const matchedFields = extractChannelFieldErrors(e, entry.id, entry.fields)
        setServerFieldErrors(matchedFields)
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
        const firstInvalidKey = entry.fields.find((field) => Boolean(matchedFields[field.key]))?.key
        const failureGeneration = noticeGeneration
        requestAnimationFrame(() => {
          if (!panelMounted || editingID() !== owner.channelID || failureGeneration !== noticeGeneration) return
          if (firstInvalidKey) {
            const input = document.querySelector<HTMLInputElement>(
              `[data-ui="channel-field-input"][data-field-key="${CSS.escape(firstInvalidKey)}"]`,
            )
            if (input?.isConnected) {
              input.scrollIntoView({ block: "center" })
              input.focus({ preventScroll: true })
              return
            }
          }
          noticeElement?.scrollIntoView({ block: "nearest" })
        })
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
    clearEphemeralChannelPublicUrlDraft(currentScopeIdentity())
    setPublicUrlDraftState(undefined)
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
    } else if (ownerFormIdentity.startsWith("channel:")) {
      requestAnimationFrame(() => {
        if (!panelMounted || generation !== noticeGeneration) return
        noticeElement?.scrollIntoView({ block: "nearest" })
      })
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
    setServerFieldErrors((prev) => {
      if (!Object.hasOwn(prev, key)) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
    setFieldValues((prev) => ({ ...prev, [key]: value }))
  }

  function noticeState() {
    return (
      <Feedback
        ref={(el) => {
          noticeElement = el
        }}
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

  return {
    canOpenTutorialDocs, editingOwner, fieldValues, serverFieldErrors, notice, noticeFormIdentity, tutorialOwner,
    catalog, channels, catalogFailure, configurationFailure, projectPicker, configurationReady,
    settingsRetryButton, publicUrl, setPublicUrlDraft, localPublicUrl, publicUrlDirty,
    publicUrlInvalid, setPublicUrlInvalid, editingEntry, channelDraftDirty, fieldValidationErrors,
    hasChannelValidationError, isStoredSecretField, openEdit, closeEdit, requestCloseEdit,
    savePending, handleSaveChannel, validatePublicUrl, handleSavePublicUrl, clearNotice,
    openTutorial, handleFieldChange, noticeState,
    get channelListElement() { return channelListElement },
    set channelListElement(value: typeof channelListElement) { channelListElement = value },
    get returnToEditTrigger() { return returnToEditTrigger },
    set returnToEditTrigger(value: typeof returnToEditTrigger) { returnToEditTrigger = value },
    get catalogHeading() { return catalogHeading },
    set catalogHeading(value: typeof catalogHeading) { catalogHeading = value },
    get externalAccessHeading() { return externalAccessHeading },
    set externalAccessHeading(value: typeof externalAccessHeading) { externalAccessHeading = value },
    get publicUrlEditRevision() { return publicUrlEditRevision },
    set publicUrlEditRevision(value: typeof publicUrlEditRevision) { publicUrlEditRevision = value },
    get publicUrlInput() { return publicUrlInput },
    set publicUrlInput(value: typeof publicUrlInput) { publicUrlInput = value },
  }
}

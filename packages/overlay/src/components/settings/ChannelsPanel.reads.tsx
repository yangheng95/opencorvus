import type { ChannelListResponse } from "@opencorvus-ai/sdk"
import { createSignal, createMemo, createComputed, on, onCleanup } from "solid-js"
import { t } from "../../utils/i18n"
import { appStore } from "../../store/app"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { currentProjectConfigRequestOptions } from "../../services/config"
import { loadConfigInfo } from "../../services/config-load"
import { formatErrorDetails } from "../../utils/error-details"
import { Button } from "../ui/Button"
import { createSettingsProjectFolderPicker } from "./SettingsProjectFolderButton"

export type ChannelEntry = ChannelListResponse[number]
export type ChannelsPanelProps = { directory: string }
type ChannelReadResource = "config" | "catalog"
export type ChannelNoticeTone = "success" | "warning" | "error"

export interface ChannelNotice {
  key: string
  variables?: Record<string, string>
  details?: string
}

export function extractChannelFieldErrors(
  error: unknown,
  channelID: string,
  fields: readonly Pick<ChannelEntry["fields"][number], "key">[],
): Record<string, string> {
  if (!(error instanceof ApiError) || error.status !== 400 || !error.body || typeof error.body !== "object") return {}
  const record = error.body as { error?: unknown; data?: { issues?: unknown } }
  const fieldKeys = new Set(fields.map((field) => field.key))
  const matched = new Map<string, string>()
  for (const issues of [record.error, record.data?.issues]) {
    if (!Array.isArray(issues)) continue
    for (const issue of issues) {
      if (!issue || !Array.isArray(issue.path) || issue.path.length !== 3) continue
      const [section, id, key] = issue.path
      if (section !== "channel" || id !== channelID || !fieldKeys.has(key) || matched.has(key)) continue
      const message = typeof issue.message === "string" ? issue.message.trim() : ""
      if (message) matched.set(key, message)
    }
  }
  return Object.fromEntries(matched)
}

export function createChannelReads(
  props: ChannelsPanelProps,
  currentScopeIdentity: () => string,
  showNotice: (notice: ChannelNotice, tone: ChannelNoticeTone, owner: string) => void,
) {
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
  onCleanup(() => { panelMounted = false })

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

  return {
    catalog, channels, catalogFailure, configurationFailure, projectPicker, configurationReady, settingsRetryButton,
    get channelListElement() { return channelListElement },
    set channelListElement(value: typeof channelListElement) { channelListElement = value },
    get catalogHeading() { return catalogHeading },
    set catalogHeading(value: typeof catalogHeading) { catalogHeading = value },
    get externalAccessHeading() { return externalAccessHeading },
    set externalAccessHeading(value: typeof externalAccessHeading) { externalAccessHeading = value },
  }
}

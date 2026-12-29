import { Feedback } from "../ui/Feedback"
import { createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, Show, untrack } from "solid-js"
import { ServerBaseUrlError } from "@opencorvus-ai/transport-protocol"
import { checkConnection } from "../../services/connection"
import { refreshConnectionWorkspace } from "../../services/connection-projection"
import { appStore } from "../../store/app"
import { settingsStore, SettingsActivationError } from "../../store/settings"
import {
  canSaveServerConnection,
  isServerConnectionDraftDirty,
  saveConnectionSettings,
  type ConnectionSettingsInput,
} from "../../services/connection-settings"
import { isApiAuthorityCurrent, ApiAuthorityChangedError, type ApiAuthority } from "../../services/api"
import { FileEditorAdmissionError } from "../../services/file-workbench"
import { setUnsavedExitGuardState } from "../../services/unsaved-exit-guard"
import { t } from "../../utils/i18n"
import { formatErrorDetails } from "../../utils/error-details"
import { guardNativeFormEnter } from "../../utils/keyboard"
import { Button } from "../ui/Button"
import { handleInlineFormEscape } from "./inline-form-escape"
import { SettingsGroup, SettingsRow } from "./layout"
import { TextField } from "../ui/TextField"

type ConnectionFailure =
  | { kind: "save"; cause: unknown }
  | { kind: "unavailable"; authority: ApiAuthority; cause: unknown }

function connectionFailureMessage(error: unknown): string {
  if (error instanceof ServerBaseUrlError) {
    switch (error.reason) {
      case "malformed": return t("settings.server_url_error.malformed")
      case "unsupported_protocol": return t("settings.server_url_error.unsupported_protocol")
      case "query": return t("settings.server_url_error.query")
      case "fragment": return t("settings.server_url_error.fragment")
      case "user_info": return t("settings.server_url_error.user_info")
    }
  }
  return t(error instanceof SettingsActivationError
    ? "settings.connection_apply_failed"
    : "settings.connection_update_failed")
}

const retainedConnectionDrafts = new Map<string, { serverUrl: string; username: string }>()

function syncConnectionExitGuard(liveDirty = false): void {
  setUnsavedExitGuardState("settings:server-connection", liveDirty || retainedConnectionDrafts.size > 0)
}

export function ServerConnectionSettingsGroup() {
  const savedSnapshot = (): ConnectionSettingsInput => ({
    serverUrl: settingsStore.serverUrl,
    username: settingsStore.username,
    password: settingsStore.password,
  })
  const connectionDraftKey = (snap: ConnectionSettingsInput) => `${snap.serverUrl}\0${snap.username}`
  let adoptedSnapshot = savedSnapshot()
  const initialRetained = retainedConnectionDrafts.get(connectionDraftKey(adoptedSnapshot))
  const [draft, setDraft] = createSignal<ConnectionSettingsInput>(
    initialRetained
      ? { ...adoptedSnapshot, serverUrl: initialRetained.serverUrl, username: initialRetained.username }
      : adoptedSnapshot,
  )
  const [saved, setSaved] = createSignal(false)
  const [error, setError] = createSignal<ConnectionFailure | null>(null)
  const [saving, setSaving] = createSignal(false)
  const [referencesRetired, setReferencesRetired] = createSignal(false)
  const addressErrorID = createUniqueId()
  const canSubmit = createMemo(() => canSaveServerConnection(draft(), savedSnapshot(), appStore.connected, false))
  const canSave = createMemo(() => canSaveServerConnection(draft(), savedSnapshot(), appStore.connected, saving()))
  const addressInvalid = () => {
    const failure = error()
    return failure?.kind === "save" && failure.cause instanceof ServerBaseUrlError
  }
  let saveGeneration = 0
  let savedTimer: ReturnType<typeof setTimeout> | undefined
  let serverUrlInput: HTMLInputElement | undefined

  const clearSavedTimer = () => {
    if (savedTimer) clearTimeout(savedTimer)
    savedTimer = undefined
  }

  createEffect(
    on(
      () => [settingsStore.serverUrl, settingsStore.username, settingsStore.password] as const,
      ([serverUrl, username, password]) => {
        const nextSaved: ConnectionSettingsInput = { serverUrl, username, password }
        const currentDraft = untrack(draft)
        if (
          !untrack(saving) &&
          !isServerConnectionDraftDirty(currentDraft, adoptedSnapshot) &&
          isServerConnectionDraftDirty(currentDraft, nextSaved)
        ) {
          setDraft(nextSaved)
        }
        adoptedSnapshot = nextSaved
      },
      { defer: true },
    ),
  )

  createEffect(() => {
    const failure = error()
    if (failure?.kind === "unavailable" && (!isApiAuthorityCurrent(failure.authority) || appStore.connected)) {
      setError(null)
    }
  })

  createEffect(() => {
    const key = connectionDraftKey(adoptedSnapshot)
    const current = draft()
    if (current.serverUrl !== adoptedSnapshot.serverUrl || current.username !== adoptedSnapshot.username) {
      retainedConnectionDrafts.set(key, { serverUrl: current.serverUrl, username: current.username })
    } else {
      retainedConnectionDrafts.delete(key)
    }
    syncConnectionExitGuard(isServerConnectionDraftDirty(current, adoptedSnapshot))
  })

  const clearFeedback = () => {
    saveGeneration += 1
    clearSavedTimer()
    setSaved(false)
    setError(null)
    setReferencesRetired(false)
  }

  async function saveConnection(): Promise<void> {
    if (!canSave()) return
    const current = draft()
    const snapshot: ConnectionSettingsInput = {
      serverUrl: current.serverUrl.trim(),
      username: current.username.trim(),
      password: current.password,
    }
    const originalDraftKey = connectionDraftKey(adoptedSnapshot)
    const generation = ++saveGeneration
    const ownsSave = () => saveGeneration === generation
    clearSavedTimer()
    setSaving(true)
    setSaved(false)
    setError(null)
    let persistenceConfirmed = false
    try {
      const { authority, retiredReferences, serverUrl } = await saveConnectionSettings(snapshot)
      persistenceConfirmed = true
      retainedConnectionDrafts.delete(originalDraftKey)
      retainedConnectionDrafts.delete(connectionDraftKey(adoptedSnapshot))
      adoptedSnapshot = { ...snapshot, serverUrl }
      retainedConnectionDrafts.delete(connectionDraftKey(adoptedSnapshot))
      syncConnectionExitGuard(false)
      if (!ownsSave()) return
      setDraft({ ...snapshot, serverUrl })
      setReferencesRetired(retiredReferences)
      const connected = await checkConnection({
        authority,
        onUnavailable(probeAuthority, cause) {
          if (ownsSave() && isApiAuthorityCurrent(probeAuthority)) {
            setError({ kind: "unavailable", authority: probeAuthority, cause })
          }
          return undefined
        },
      })
      if (!connected || !ownsSave() || !isApiAuthorityCurrent(authority)) return
      await refreshConnectionWorkspace(authority)
      if (!ownsSave() || !isApiAuthorityCurrent(authority)) return
      setError(null)
      setSaved(true)
      clearSavedTimer()
      const timer = setTimeout(() => {
        if (savedTimer === timer) savedTimer = undefined
        if (ownsSave()) setSaved(false)
      }, 1800)
      savedTimer = timer
    } catch (nextError) {
      if (!ownsSave()) return
      if (nextError instanceof FileEditorAdmissionError && nextError.reason !== "busy") return
      if (persistenceConfirmed && nextError instanceof ApiAuthorityChangedError) {
        setSaved(true)
        return
      }
      setSaved(false)
      setError({ kind: "save", cause: nextError })
      if (nextError instanceof ServerBaseUrlError && serverUrlInput?.isConnected) {
        serverUrlInput.focus()
      }
    } finally {
      if (ownsSave()) setSaving(false)
    }
  }

  onCleanup(() => {
    saveGeneration += 1
    clearSavedTimer()
    syncConnectionExitGuard(false)
  })

  return (
    <form
      noValidate
      onKeyDown={(event) => {
        if (guardNativeFormEnter(event)) return
        const hasPendingChanges = saving() || isServerConnectionDraftDirty(draft(), savedSnapshot()) || error() !== null
        if (!hasPendingChanges) return
        handleInlineFormEscape(
          event,
          () => {
            clearFeedback()
            setDraft(savedSnapshot())
          },
          saving(),
        )
      }}
      onSubmit={(event) => {
        event.preventDefault()
        void saveConnection()
      }}
    >
      <SettingsGroup title={t("settings.section.connection")} data-ui="settings-server-connection-group">
        <SettingsRow>
          <TextField.Root as="label" invalid={addressInvalid()}>
            <TextField.Label>{t("settings.server_url")}</TextField.Label>
            <TextField.Input
              ref={(element) => {
                serverUrlInput = element
              }}
              type="url"
              data-ui="settings-server-url-input"
              spellcheck={false}
              autocomplete="off"
              autocapitalize="off"
              value={draft().serverUrl}
              placeholder="http://127.0.0.1:7878"
              readOnly={saving()}
              aria-describedby={addressInvalid() ? addressErrorID : undefined}
              onInput={(event) => {
                clearFeedback()
                setDraft((value) => ({ ...value, serverUrl: event.currentTarget.value }))
              }}
            />
          </TextField.Root>
        </SettingsRow>
        <SettingsRow>
          <TextField.Root as="label">
            <TextField.Label>{t("settings.username")}</TextField.Label>
            <TextField.Input
              type="text"
              data-ui="settings-server-username-input"
              spellcheck={false}
              autocomplete="username"
              autocapitalize="off"
              value={draft().username}
              readOnly={saving()}
              onInput={(event) => {
                clearFeedback()
                setDraft((value) => ({ ...value, username: event.currentTarget.value }))
              }}
            />
          </TextField.Root>
        </SettingsRow>
        <SettingsRow>
          <TextField.Root as="label">
            <TextField.Label>{t("settings.password")}</TextField.Label>
            <TextField.Input
              type="password"
              data-ui="settings-server-password-input"
              spellcheck={false}
              autocomplete="current-password"
              value={draft().password}
              readOnly={saving()}
              onInput={(event) => {
                clearFeedback()
                setDraft((value) => ({ ...value, password: event.currentTarget.value }))
              }}
            />
          </TextField.Root>
        </SettingsRow>
        <SettingsRow
          align="center"
          actions={
            <Button
              type="submit"
              variant="solid"
              size="md"
              tone="accent"
              data-ui="settings-server-save"
              disabled={!canSubmit()}
              aria-disabled={saving() || undefined}
              aria-busy={saving() || undefined}
            >
              {saving() ? t("common.saving") : saved() ? t("common.saved") : t("common.save")}
            </Button>
          }
        />
        <Show when={error()}>{(failure) => (
          <Feedback tone="error" data-ui="settings-server-status" details={formatErrorDetails(failure().cause)}>
            <span id={addressInvalid() ? addressErrorID : undefined}>
              {failure().kind === "unavailable"
                ? t("settings.connection_saved_unavailable")
                : connectionFailureMessage(failure().cause)}
            </span>
          </Feedback>
        )}</Show>
        {referencesRetired() ? <Feedback tone="info">{t("settings.connection_references_retired")}</Feedback> : null}
      </SettingsGroup>
    </form>
  )
}

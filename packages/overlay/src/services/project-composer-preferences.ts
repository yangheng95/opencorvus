import { createSignal } from "solid-js"
import {
  DEFAULT_COMPOSER_INTENT,
  type ComposerIntent,
  type ProjectComposerIntent,
} from "@opencorvus-ai/transport-protocol"
import { saveSettings, settingsStore, setSettingsStore } from "../store/settings"
import { projectComposerIntentKey, replaceProjectComposerIntent } from "./persisted-overlay-settings"
import { composerDraftStore, workspaceComposerDraftKey } from "./composer-draft-records"

const LAST_COMPOSER_INTENT_STORAGE_PREFIX = "opencorvus.overlay.lastComposerIntent.v1:"

const pendingPreferences = new Map<string, symbol>()
// Project writes settle in settings queue order. A global choice or a storage
// notification supersedes all queued cache publications for that server.
const serverCacheEpochs = new Map<string, symbol>()
let storageListenerAttached = false
const memoryCachedIntents = new Map<string, ComposerIntent>()
const [cachedIntentVersion, setCachedIntentVersion] = createSignal(0)

function normalizeServerKey(serverUrl: string): string {
  return String(serverUrl || "").trim().replace(/\/+$/, "")
}

function cachedIntentStorageKey(serverUrl: string): string {
  return `${LAST_COMPOSER_INTENT_STORAGE_PREFIX}${normalizeServerKey(serverUrl)}`
}

function parseCachedComposerIntent(raw: string | null | undefined): ComposerIntent | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null
    const productPillar = parsed.productPillar
    const conversationTarget = parsed.conversationTarget
    if (
      (productPillar === "code" || productPillar === "work") &&
      (conversationTarget === "chat" || conversationTarget === "mission")
    ) {
      return { productPillar, conversationTarget }
    }
    return null
  } catch {
    return null
  }
}

function defaultStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined {
  try {
    return typeof localStorage !== "undefined" ? localStorage : undefined
  } catch {
    return undefined
  }
}

function ensureStorageListener() {
  if (storageListenerAttached || typeof globalThis.addEventListener !== "function") return
  storageListenerAttached = true
  globalThis.addEventListener("storage", (event: StorageEvent) => {
    if (event.storageArea && event.storageArea !== defaultStorage()) return
    if (event.key === null) {
      memoryCachedIntents.clear()
      serverCacheEpochs.clear()
    } else {
      if (!event.key.startsWith(LAST_COMPOSER_INTENT_STORAGE_PREFIX)) return
      const serverKey = event.key.slice(LAST_COMPOSER_INTENT_STORAGE_PREFIX.length)
      memoryCachedIntents.delete(serverKey)
      serverCacheEpochs.delete(serverKey)
    }
    // Re-read storage on demand so a queued event cannot publish an older value.
    setCachedIntentVersion(value => value + 1)
  })
}

export function readCachedComposerIntent(
  serverUrl: string,
  storage: Pick<Storage, "getItem"> | undefined = defaultStorage(),
): ComposerIntent | null {
  ensureStorageListener()
  cachedIntentVersion()
  const serverKey = normalizeServerKey(serverUrl)
  const inMemory = memoryCachedIntents.get(serverKey)
  if (inMemory) return { ...inMemory }
  if (!storage) return null
  try {
    const parsed = parseCachedComposerIntent(storage.getItem(cachedIntentStorageKey(serverUrl)))
    if (parsed) {
      memoryCachedIntents.set(serverKey, parsed)
      return { ...parsed }
    }
  } catch {
    // Storage may be unavailable in restricted contexts; fall back to defaults.
  }
  return null
}

function writeCachedComposerIntent(
  serverUrl: string,
  intent: ComposerIntent,
): void {
  const serverKey = normalizeServerKey(serverUrl)
  const copy = { productPillar: intent.productPillar, conversationTarget: intent.conversationTarget }
  memoryCachedIntents.set(serverKey, copy)
  try {
    defaultStorage()?.setItem(cachedIntentStorageKey(serverUrl), JSON.stringify(copy))
  } catch {
    // A restricted browser can still use the last confirmed choice in memory.
  }
  setCachedIntentVersion((value) => value + 1)
}

export function resetCachedComposerIntentsForTest(
  storage: Pick<Storage, "removeItem"> | undefined = defaultStorage(),
): void {
  if (storage) {
    for (const serverKey of memoryCachedIntents.keys()) {
      try {
        storage.removeItem(`${LAST_COMPOSER_INTENT_STORAGE_PREFIX}${serverKey}`)
      } catch {
        // Ignore restricted-mode storage errors.
      }
    }
  }
  memoryCachedIntents.clear()
  serverCacheEpochs.clear()
  pendingPreferences.clear()
  setCachedIntentVersion((value) => value + 1)
}

export function projectComposerIntent(serverUrl: string, directory: string): ComposerIntent {
  const trimmed = directory.trim()
  if (trimmed) {
    const key = projectComposerIntentKey({ serverUrl, directory: trimmed })
    const saved = settingsStore.projectComposerIntents.find((entry) => projectComposerIntentKey(entry) === key)
    if (saved) {
      return { productPillar: saved.productPillar, conversationTarget: saved.conversationTarget }
    }
  }
  return readCachedComposerIntent(serverUrl) ?? { ...DEFAULT_COMPOSER_INTENT }
}

/** An authored request owns its route. A new page still follows the project preference. */
export function launcherComposerIntent(serverUrl: string, directory: string, requested?: ComposerIntent): ComposerIntent {
  const intent = composerDraftStore.drafts[workspaceComposerDraftKey("", "", directory)]?.intent
  return intent ? { ...intent } : requested ?? projectComposerIntent(serverUrl, directory)
}

export async function rememberProjectComposerIntent(directory: string, intent: ComposerIntent): Promise<void> {
  const serverUrl = settingsStore.serverUrl
  const serverKey = normalizeServerKey(serverUrl)
  ensureStorageListener()
  const trimmed = directory.trim()
  if (!trimmed) {
    serverCacheEpochs.delete(serverKey)
    writeCachedComposerIntent(serverUrl, intent)
    return
  }
  const epoch = serverCacheEpochs.get(serverKey) ?? Symbol()
  serverCacheEpochs.set(serverKey, epoch)

  const entry: ProjectComposerIntent = {
    serverUrl,
    directory: trimmed,
    productPillar: intent.productPillar,
    conversationTarget: intent.conversationTarget,
  }
  const key = projectComposerIntentKey(entry)
  const operation = Symbol()
  pendingPreferences.set(key, operation)
  const belongs = (candidate: ProjectComposerIntent) => projectComposerIntentKey(candidate) === key
  const pending = (candidate: ProjectComposerIntent) => pendingPreferences.has(projectComposerIntentKey(candidate))
  setSettingsStore("projectComposerIntents", (entries) => replaceProjectComposerIntent(entries, entry))
  await saveSettings({
    projectComposerIntent: entry,
    onConfirmed(confirmed) {
      if (serverCacheEpochs.get(serverKey) === epoch) writeCachedComposerIntent(serverUrl, entry)
      if (pendingPreferences.get(key) === operation) pendingPreferences.delete(key)
      setSettingsStore("projectComposerIntents", (entries) => [
        ...(confirmed.projectComposerIntents ?? []).filter((candidate) => !pending(candidate)),
        ...entries.filter(pending),
      ])
      return undefined
    },
    onFailure: ({ confirmed }) => {
      if (pendingPreferences.get(key) !== operation) return
      pendingPreferences.delete(key)
      const saved = confirmed.projectComposerIntents?.find(belongs)
      setSettingsStore("projectComposerIntents", (entries) => [
        ...entries.filter((candidate) => !belongs(candidate)),
        ...(saved ? [saved] : []),
      ])
    },
  })
}

import { batch, createSignal } from "solid-js"
import { appStore, dismissProviderAuth } from "../store/app"
import { boardStore } from "../store/board"
import { settingsStore } from "../store/settings"
import {
  apiJson,
  assertApiAuthorityCurrent,
  captureApiAuthority,
  isApiAuthorityCurrent,
  type ApiAuthority,
} from "./api"
import { nativeMessage } from "./app-dialog"
import { selectComposerModel } from "./composer-model"
import { loadProviderInfo } from "./config-load"
import { getHostTransport } from "./host-transport-runtime"
import {
  authenticateSelectedProvider,
  providerAuthMethods,
  providerEntry,
  runProviderAuthMethod,
  type AuthDialogCallbacks,
} from "./llm"
import { onProviderMutation, publishProviderMutation } from "./provider-mutation"
import { activeDirectory } from "./workspace"
import { formatErrorDetails } from "../utils/error-details"
import { t } from "../utils/i18n"
import { AppLog } from "../utils/log"
import { nativeConfirm, nativeOpen, nativePrompt, nativeSelect } from "../utils/native"

export type ProviderDiscoveryStatus = "ready" | "activatable" | "auth_required" | "installed_inactive"

export type ProviderDiscoverySourceKind =
  | "process_env"
  | "saved_auth"
  | "shell_env"
  | "windows_registry_env"
  | "external_cli"
  | "local_runtime"

export type ProviderDiscoveryAction =
  | {
      kind: "use_model"
      defaultModelID: string
      defaultModelName: string
      modelCount: number
      sampleModels: string[]
    }
  | {
      kind: "activate"
      targetID: string
      credentialKind: "api_key" | "oauth" | "external" | "local"
      modelCount?: number
      sampleModels?: string[]
      hasCustomBaseURL?: boolean
    }
  | {
      kind: "provider_auth"
      methodIndex?: number
      methodType: "oauth" | "api" | "external"
      methodLabel: string
    }
  | {
      kind: "none"
    }

export interface ProviderDiscoveryItem {
  id: string
  fingerprint: string
  providerID: string
  providerName: string
  status: ProviderDiscoveryStatus
  sourceKind: ProviderDiscoverySourceKind
  sourceName: string
  envVarName?: string
  detail?: string
  dismissed: boolean
  action: ProviderDiscoveryAction
}

export interface ProviderDiscoveryReport {
  scannedAt: number
  scope: "project" | "global"
  items: ProviderDiscoveryItem[]
  issues: Array<{ phase: string; providerID?: string; modelID?: string; message: string }>
}

export interface ProviderDiscoveryActivationResult {
  ok: boolean
  providerID: string
  providerName: string
  connected: boolean
  modelCount: number
  defaultModelID?: string
  defaultModelName?: string
  sampleModels: string[]
  issues: Array<{ phase: string; providerID?: string; modelID?: string; message: string }>
}

export interface ProviderActivationReceipt {
  providerID: string
  providerName: string
  modelCount: number
  defaultModelID: string
  defaultModelName: string
  readyFingerprint?: string
}

export type BannerDiscoveryEntry =
  | {
      entryKind: "just_activated"
      key: string
      providerID: string
      providerName: string
      modelCount: number
      defaultModelID: string
      defaultModelName: string
      fingerprint?: string
    }
  | {
      entryKind: "discovered"
      key: string
      item: ProviderDiscoveryItem
    }

export interface SelectedBannerDiscoveryView {
  visible: BannerDiscoveryEntry[]
  allFingerprints: string[]
  totalCount: number
  overflowCount: number
}

const DEFAULT_BANNER_VISIBLE_LIMIT = 3

/**
 * Pure deterministic projection of which discovery entries belong in the
 * non-blocking conversation banner (excluding inactive tools, already-dismissed
 * fingerprints, and providers already selected in the active Composer).
 */
export function selectBannerDiscoveryItems(input: {
  items: readonly ProviderDiscoveryItem[]
  receipts: ReadonlyMap<string, ProviderActivationReceipt>
  currentComposerModel: string
  maxVisible?: number
}): SelectedBannerDiscoveryView {
  const maxVisible = input.maxVisible ?? DEFAULT_BANNER_VISIBLE_LIMIT
  const currentModel = input.currentComposerModel.trim()
  const entries: BannerDiscoveryEntry[] = []
  const allFingerprints = new Set<string>()

  for (const receipt of input.receipts.values()) {
    const modelRef = `${receipt.providerID}/${receipt.defaultModelID}`
    if (!receipt.defaultModelID || currentModel === modelRef) continue
    if (receipt.readyFingerprint) allFingerprints.add(receipt.readyFingerprint)
    entries.push({
      entryKind: "just_activated",
      key: `receipt:${receipt.providerID}:${receipt.defaultModelID}`,
      providerID: receipt.providerID,
      providerName: receipt.providerName,
      modelCount: receipt.modelCount,
      defaultModelID: receipt.defaultModelID,
      defaultModelName: receipt.defaultModelName,
      ...(receipt.readyFingerprint ? { fingerprint: receipt.readyFingerprint } : {}),
    })
  }

  for (const item of input.items) {
    if (item.dismissed) continue
    if (input.receipts.has(item.providerID)) continue
    if (item.status === "installed_inactive") continue

    if (item.status === "ready") {
      if (currentModel.startsWith(`${item.providerID}/`)) continue
      // Saved credentials only prompt in the inline banner when no Composer model is selected yet;
      // process environment credentials prompt until dismissed or selected.
      if (item.sourceKind === "saved_auth" && currentModel.length > 0) continue
    }

    allFingerprints.add(item.fingerprint)
    entries.push({
      entryKind: "discovered",
      key: item.fingerprint,
      item,
    })
  }

  return {
    visible: entries.slice(0, maxVisible),
    allFingerprints: Array.from(allFingerprints),
    totalCount: entries.length,
    overflowCount: Math.max(0, entries.length - maxVisible),
  }
}

interface DiscoveryStoreSnapshot {
  authorityRevision: number
  directory: string
  directoryEpoch: number
  report: ProviderDiscoveryReport
}

const [discoverySnapshot, setDiscoverySnapshot] = createSignal<DiscoveryStoreSnapshot | null>(null)
const [scanningDiscovery, setScanningDiscovery] = createSignal(false)
const [busyProviderIDs, setBusyProviderIDs] = createSignal<Set<string>>(new Set())
const [discoveryError, setDiscoveryError] = createSignal<string | null>(null)
const [activationReceipts, setActivationReceipts] = createSignal<Map<string, ProviderActivationReceipt>>(new Map())

let scanSequence = 0
let mutationSubscriptionInstalled = false

function discoveryScopedPath(subpath: string, directory: string): string {
  const trimmed = directory.trim()
  if (trimmed) {
    return `provider/${subpath}?directory=${encodeURIComponent(trimmed)}`
  }
  return `global/providers/${subpath}`
}

function addBusyProvider(providerID: string): void {
  setBusyProviderIDs((prev) => new Set(prev).add(providerID))
}

function removeBusyProvider(providerID: string): void {
  setBusyProviderIDs((prev) => {
    const next = new Set(prev)
    next.delete(providerID)
    return next
  })
}

export function currentDiscoveryReport(): ProviderDiscoveryReport | null {
  const snap = discoverySnapshot()
  if (!snap || !appStore.connected) return null
  const authority = captureApiAuthority()
  if (
    snap.authorityRevision !== authority.revision ||
    snap.directory !== activeDirectory().trim()
  ) {
    return null
  }
  return snap.report
}

export function isDiscoveryScanning(): boolean {
  return scanningDiscovery()
}

export function isDiscoveryProviderBusy(providerID: string): boolean {
  return busyProviderIDs().has(providerID)
}

export function currentDiscoveryError(): string | null {
  return discoveryError()
}

export function clearDiscoveryError(): void {
  setDiscoveryError(null)
}

export function currentActivationReceipts(): ReadonlyMap<string, ProviderActivationReceipt> {
  return activationReceipts()
}

export function clearActivationReceipt(providerID: string): void {
  setActivationReceipts((prev) => {
    if (!prev.has(providerID)) return prev
    const next = new Map(prev)
    next.delete(providerID)
    return next
  })
}

function ensureMutationSubscription(): void {
  if (mutationSubscriptionInstalled) return
  mutationSubscriptionInstalled = true
  onProviderMutation((event) => {
    if (!appStore.connected || !isApiAuthorityCurrent(event.authority)) return
    void scanLocalProviders({ refresh: true })
  })
}

export async function scanLocalProviders(options?: {
  refresh?: boolean
  directory?: string
  authority?: ApiAuthority
}): Promise<ProviderDiscoveryReport | null> {
  ensureMutationSubscription()
  if (!appStore.connected) return null
  const authority = options?.authority ?? captureApiAuthority()
  const directory = (options?.directory ?? activeDirectory()).trim()
  const directoryEpoch = settingsStore.directoryEpoch
  const sequence = ++scanSequence
  const owns = () =>
    sequence === scanSequence &&
    isApiAuthorityCurrent(authority) &&
    activeDirectory().trim() === directory

  setScanningDiscovery(true)
  try {
    const base = discoveryScopedPath("discovery", directory)
    const separator = base.includes("?") ? "&" : "?"
    const path = options?.refresh ? `${base}${separator}refresh=true` : base
    const report = (await apiJson(path, { authority })) as ProviderDiscoveryReport
    if (!owns()) return null

    batch(() => {
      setDiscoverySnapshot({
        authorityRevision: authority.revision,
        directory,
        directoryEpoch,
        report,
      })
      setDiscoveryError(null)
    })

    // Ensure providerCatalog & providerAuth are hydrated when actionable items exist so 1-click auth/model selection is instant.
    if ((!appStore.providerCatalog || !appStore.providerAuth) && report.items.length > 0) {
      void loadProviderInfo(undefined, { authority, directory }).catch((error) => {
        AppLog.warn("provider-discovery", "background loadProviderInfo failed", {
          error: formatErrorDetails(error),
        })
      })
    }

    return report
  } catch (error) {
    if (owns()) {
      AppLog.warn("provider-discovery", "local provider scan failed", {
        error: formatErrorDetails(error),
      })
    }
    return null
  } finally {
    if (sequence === scanSequence) setScanningDiscovery(false)
  }
}

export async function dismissDiscoveryFingerprints(
  fingerprints: readonly string[],
  options?: { restore?: boolean; clearReceiptProviders?: readonly string[] },
): Promise<void> {
  const clean = Array.from(new Set(fingerprints.map((fp) => fp.trim()).filter(Boolean)))
  if (options?.clearReceiptProviders?.length) {
    setActivationReceipts((prev) => {
      const next = new Map(prev)
      for (const id of options.clearReceiptProviders!) next.delete(id)
      return next
    })
  }
  if (clean.length === 0) return

  const authority = captureApiAuthority()
  const directory = activeDirectory().trim()

  // Optimistically update current snapshot so inline banner dismiss feels instantaneous.
  setDiscoverySnapshot((prev) => {
    if (!prev) return prev
    const fpSet = new Set(clean)
    return {
      ...prev,
      report: {
        ...prev.report,
        items: prev.report.items.map((item) =>
          fpSet.has(item.fingerprint) ? { ...item, dismissed: !options?.restore } : item,
        ),
      },
    }
  })

  try {
    await apiJson(discoveryScopedPath("discovery/dismiss", directory), {
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fingerprints: clean,
        ...(options?.restore ? { restore: true } : {}),
      }),
    })
  } catch (error) {
    if (isApiAuthorityCurrent(authority)) {
      setDiscoveryError(formatErrorDetails(error))
    }
  }
}

export async function activateDiscoveredProvider(
  item: ProviderDiscoveryItem,
): Promise<ProviderDiscoveryActivationResult | null> {
  if (item.action.kind !== "activate" || busyProviderIDs().has(item.providerID)) return null
  const authority = captureApiAuthority()
  const directory = activeDirectory().trim()
  const owns = () => isApiAuthorityCurrent(authority) && activeDirectory().trim() === directory

  setDiscoveryError(null)
  addBusyProvider(item.providerID)
  try {
    const result = (await apiJson(discoveryScopedPath("discovery/activate", directory), {
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetID: item.action.targetID }),
    })) as ProviderDiscoveryActivationResult

    publishProviderMutation({
      authority,
      scope: { kind: "global" },
      providerIDs: [item.providerID],
    })

    const [, refreshedReport] = await Promise.all([
      loadProviderInfo(undefined, { authority, directory }),
      scanLocalProviders({ refresh: true, directory, authority }),
    ])

    if (owns() && result.connected && result.defaultModelID) {
      const readyItem = refreshedReport?.items.find(
        (candidate) => candidate.providerID === result.providerID && candidate.status === "ready",
      )
      setActivationReceipts((prev) => {
        const next = new Map(prev)
        next.set(result.providerID, {
          providerID: result.providerID,
          providerName: result.providerName,
          modelCount: result.modelCount,
          defaultModelID: result.defaultModelID!,
          defaultModelName: result.defaultModelName || result.defaultModelID!,
          ...(readyItem ? { readyFingerprint: readyItem.fingerprint } : {}),
        })
        return next
      })
    } else if (owns() && !result.connected) {
      setDiscoveryError(t("discovery.error.no_models_projected", { provider: result.providerName }))
    }

    return result
  } catch (error) {
    if (owns()) {
      setDiscoveryError(formatErrorDetails(error))
    }
    return null
  } finally {
    removeBusyProvider(item.providerID)
  }
}

function buildDiscoveryAuthCallbacks(owns: () => boolean): AuthDialogCallbacks {
  return {
    nativePrompt: (message, opts) => nativePrompt(message, opts),
    nativeSelect: (message, opts) =>
      nativeSelect(message, {
        ...opts,
        options: opts.options.map((entry) => ({
          value: entry.value,
          label: entry.hint ? `${entry.label} - ${entry.hint}` : entry.label,
        })),
      }),
    nativeConfirm: (message, opts) => nativeConfirm(message, opts),
    nativeOpen,
    externalUrlNeedsUserGesture: getHostTransport().capabilities.ui.externalUrlNeedsUserGesture,
    showLlmNotice: (message, tone = "info", _duration, link) => {
      if (!owns()) return
      void nativeMessage(message, { title: t("llm.title"), kind: tone, link }).catch((error) => {
        if (owns()) setDiscoveryError(formatErrorDetails(error))
      })
    },
    onAuthCancelled: (providerID) => {
      if (owns()) dismissProviderAuth(providerID)
    },
  }
}

export async function authenticateDiscoveredProvider(item: ProviderDiscoveryItem): Promise<boolean> {
  if (busyProviderIDs().has(item.providerID)) return false
  const authority = captureApiAuthority()
  const directory = activeDirectory().trim()
  const selectionEpoch = boardStore.selectEpoch
  const owns = () =>
    isApiAuthorityCurrent(authority) &&
    activeDirectory().trim() === directory &&
    boardStore.selectEpoch === selectionEpoch

  setDiscoveryError(null)
  addBusyProvider(item.providerID)
  try {
    if (!appStore.providerCatalog || !appStore.providerAuth) {
      await loadProviderInfo(undefined, { authority, directory })
      assertApiAuthorityCurrent(authority)
    }

    const methods = providerAuthMethods(item.providerID)
    let authenticated = false

    if (methods.length > 0) {
      const callbacks = buildDiscoveryAuthCallbacks(owns)
      const explicitIndex = item.action.kind === "provider_auth" ? item.action.methodIndex : undefined
      const targetMethod =
        explicitIndex !== undefined ? methods.find((m) => m.index === explicitIndex) : undefined
      if (targetMethod && methods.length === 1) {
        authenticated = await runProviderAuthMethod(
          item.providerID,
          targetMethod,
          callbacks,
          { directory, authority },
        )
      } else if (targetMethod && item.action.kind === "provider_auth" && item.action.methodType === "api" && item.providerID === "google") {
        // When Google OAuth client env vars are unconfigured, go directly to the Gemini API key prompt.
        authenticated = await runProviderAuthMethod(
          item.providerID,
          targetMethod,
          callbacks,
          { directory, authority },
        )
      } else {
        authenticated = await authenticateSelectedProvider(item.providerID, callbacks, {
          directory,
          authority,
        })
      }
    } else {
      const enteredKey = await nativePrompt(t("provider.api_key.label"), {
        title: item.providerName,
        inputLabel: t("provider.api_key.label"),
        inputPlaceholder: t("provider.api_key.placeholder_empty"),
        inputType: "password",
        okLabel: t("common.submit"),
        cancelLabel: t("common.cancel"),
      })
      assertApiAuthorityCurrent(authority)
      if (enteredKey && enteredKey.trim()) {
        await apiJson(`auth/${encodeURIComponent(item.providerID)}`, {
          authority,
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "api", key: enteredKey.trim() }),
        })
        authenticated = true
      }
    }

    if (!authenticated) return false

    publishProviderMutation({
      authority,
      scope: { kind: "global" },
      providerIDs: [item.providerID],
    })

    const [, refreshedReport] = await Promise.all([
      loadProviderInfo(undefined, { authority, directory }),
      scanLocalProviders({ refresh: true, directory, authority }),
    ])

    if (owns()) {
      const readyItem = refreshedReport?.items.find(
        (candidate) => candidate.providerID === item.providerID && candidate.status === "ready",
      )
      if (readyItem && readyItem.action.kind === "use_model") {
        setActivationReceipts((prev) => {
          const next = new Map(prev)
          next.set(item.providerID, {
            providerID: readyItem.providerID,
            providerName: readyItem.providerName,
            modelCount: readyItem.action.kind === "use_model" ? readyItem.action.modelCount : 1,
            defaultModelID: readyItem.action.kind === "use_model" ? readyItem.action.defaultModelID : "",
            defaultModelName: readyItem.action.kind === "use_model" ? readyItem.action.defaultModelName : "",
            readyFingerprint: readyItem.fingerprint,
          })
          return next
        })
      } else {
        const defaultModelID = (appStore.providerCatalog as any)?.default?.[item.providerID]
        const entry = providerEntry(item.providerID)
        const modelCount = entry?.models ? Object.keys(entry.models).length : 0
        if (typeof defaultModelID === "string" && defaultModelID.trim()) {
          const defaultModelObj = entry?.models?.[defaultModelID]
          setActivationReceipts((prev) => {
            const next = new Map(prev)
            next.set(item.providerID, {
              providerID: item.providerID,
              providerName: entry?.name || item.providerName,
              modelCount: modelCount || 1,
              defaultModelID: defaultModelID.trim(),
              defaultModelName: defaultModelObj?.name || defaultModelID.trim(),
            })
            return next
          })
        }
      }
    }

    return true
  } catch (error) {
    if (owns()) {
      setDiscoveryError(formatErrorDetails(error))
    }
    return false
  } finally {
    removeBusyProvider(item.providerID)
  }
}

export async function useDiscoveredModel(input: {
  providerID: string
  modelID: string
  fingerprint?: string
}): Promise<boolean> {
  const providerID = input.providerID.trim()
  const modelID = input.modelID.trim()
  if (!providerID || !modelID || busyProviderIDs().has(providerID)) return false

  const authority = captureApiAuthority()
  const directory = activeDirectory().trim()
  setDiscoveryError(null)
  addBusyProvider(providerID)
  try {
    if (!appStore.providerCatalog) {
      await loadProviderInfo(undefined, { authority, directory })
      assertApiAuthorityCurrent(authority)
    }
    await selectComposerModel(`${providerID}/${modelID}`)
    await dismissDiscoveryFingerprints(input.fingerprint ? [input.fingerprint] : [], {
      clearReceiptProviders: [providerID],
    })
    return true
  } catch (error) {
    if (isApiAuthorityCurrent(authority)) {
      setDiscoveryError(formatErrorDetails(error))
    }
    return false
  } finally {
    removeBusyProvider(providerID)
  }
}

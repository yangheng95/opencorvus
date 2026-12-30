import { discoveryScope, discoverySignal, updateDismissal } from "./discovery-state"
import { batch, createSignal } from "solid-js"
import { appStore, dismissProviderAuth } from "../store/app"
import { boardStore, activeSessionID, rootTaskSessionID } from "../store/board"
import { settingsStore } from "../store/settings"
import {
  ApiAuthorityChangedError,
  apiJson,
  assertApiAuthorityCurrent,
  captureApiAuthority,
  isApiAuthorityCurrent,
  type ApiAuthority,
} from "./api"
import { nativeMessage } from "./app-dialog"
import { loadedConnectedModelIDs, selectComposerModel } from "./composer-model"
import { updateConfig, updateGlobalConfig } from "./config"
import { loadProviderInfo } from "./config-load"
import { getHostTransport } from "./host-transport-runtime"
import {
  authenticateSelectedProvider,
  GOOGLE_AI_PLAN,
  providerAuthMethods,
  runProviderAuthMethod,
  type AuthDialogCallbacks,
  type ProviderAuthReceipt,
} from "./llm"
import { settleProviderSaveFollowups } from "./provider-save"
import { onProviderMutation, publishProviderMutation, type ProviderMutation } from "./provider-mutation"
import { activeDirectory } from "./workspace"
import { formatErrorDetails } from "../utils/error-details"
import { feedbackText, t, type LocalizedFeedback } from "../utils/i18n"
import { AppLog } from "../utils/log"
import { nativeConfirm, nativeOpen, nativePrompt, nativeSelect } from "../utils/native"
import {
  activationReceipt,
  reconcileActivationReceipts,
  type ProviderDiscoveryItem,
  type ProviderDiscoveryReport,
  type ProviderDiscoveryActivationResult,
  type ProviderActivationReceipt,
} from "./provider-discovery.banner"

export {
  type ProviderDiscoveryItem,
  type ProviderDiscoveryReport,
  type ProviderDiscoveryActivationResult,
  type ProviderActivationReceipt,
  type BannerDiscoveryEntry,
  type SelectedBannerDiscoveryView,
  discoveryAuthMethodLabel,
  selectBannerDiscoveryItems,
} from "./provider-discovery.banner"

interface DiscoveryStoreSnapshot {
  authorityRevision: number
  directory: string
  directoryEpoch: number
  report: ProviderDiscoveryReport
}

const [discoverySnapshot, setDiscoverySnapshot] = createSignal<DiscoveryStoreSnapshot | null>(null)
const [scanningDiscovery, setScanningDiscovery] = discoverySignal(false)
const [busyProviderIDs, setBusyProviderIDs] = discoverySignal<Set<string>>(new Set())
const [discoveryError, setDiscoveryError] = discoverySignal<LocalizedFeedback | { cause: unknown } | null>(null)
const [activationReceipts, setActivationReceipts] = discoverySignal<Map<string, ProviderActivationReceipt>>(new Map())

let scanSequence = 0
let scanController: AbortController | undefined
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
    snap.authorityRevision !== authority.revision || snap.directoryEpoch !== settingsStore.directoryEpoch ||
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
  const failure = discoveryError()
  if (!failure) return null
  return "cause" in failure ? formatErrorDetails(failure.cause) : feedbackText(failure)
}

export function clearDiscoveryError(): void {
  setDiscoveryError(null)
}

export function currentActivationReceipts(): ReadonlyMap<string, ProviderActivationReceipt> {
  const report = currentDiscoveryReport()
  if (!report) return new Map()
  const receipts = activationReceipts()
  return receipts.size ? reconcileActivationReceipts(receipts, report, loadedConnectedModelIDs()) : receipts
}

const mutationScans = new WeakMap<ProviderMutation, Promise<ProviderDiscoveryReport | null>>()

async function refreshAfterActivation(
  providerID: string, authority: ApiAuthority, directory: string, accepted: () => boolean,
) {
  ensureMutationSubscription()
  const mutation: ProviderMutation = { authority, scope: { kind: "global" }, providerIDs: [providerID] }
  publishProviderMutation(mutation)
  const sequence = scanSequence
  const [issues, report] = await Promise.all([loadProviderInfo(undefined, { authority, directory }), mutationScans.get(mutation)])
  if (accepted() && report && sequence === scanSequence && report === currentDiscoveryReport()) {
    const receipt = activationReceipt(report, providerID, loadedConnectedModelIDs())
    if (receipt) setActivationReceipts(previous => new Map(previous).set(providerID, receipt))
  }
  return issues
}

function ensureMutationSubscription(): void {
  if (mutationSubscriptionInstalled) return
  mutationSubscriptionInstalled = true
  onProviderMutation((event) => {
    if (!appStore.connected || !isApiAuthorityCurrent(event.authority)) return
    if (event.scope.kind === "project" && activeDirectory().trim() !== event.scope.directory) return
    setActivationReceipts(previous => {
      if (event.providerIDs === "all") return new Map()
      const next = new Map(previous)
      for (const id of event.providerIDs) next.delete(id)
      return next
    })
    mutationScans.set(event, scanLocalProviders({ refresh: true, authority: event.authority }))
  })
}

export async function scanLocalProviders(options?: {
  refresh?: boolean
  reportFailure?: boolean
  directory?: string
  authority?: ApiAuthority
}): Promise<ProviderDiscoveryReport | null> {
  ensureMutationSubscription()
  if (!appStore.connected) return null
  const { directory, authority, directoryEpoch, owns: ownsScope } = discoveryScope(options)
  if (!ownsScope()) return null
  const sequence = ++scanSequence
  const owns = () => sequence === scanSequence && ownsScope()
  scanController?.abort()
  const controller = new AbortController()
  scanController = controller

  setScanningDiscovery(true)
  try {
    const base = discoveryScopedPath("discovery", directory)
    const separator = base.includes("?") ? "&" : "?"
    const path = options?.refresh ? `${base}${separator}refresh=true` : base
    const report = (await apiJson(path, { authority, signal: controller.signal })) as ProviderDiscoveryReport
    if (!owns() || controller.signal.aborted) return null

    batch(() => {
      if (activationReceipts().size) {
        setActivationReceipts(previous => reconcileActivationReceipts(previous, report, loadedConnectedModelIDs()))
      }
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
    if (
      owns() &&
      !controller.signal.aborted &&
      !(error instanceof ApiAuthorityChangedError) &&
      !(error instanceof DOMException && error.name === "AbortError")
    ) {
      if (options?.reportFailure) setDiscoveryError({ cause: error })
      AppLog.warn("provider-discovery", "local provider scan failed", {
        error: formatErrorDetails(error),
      })
    }
    return null
  } finally {
    if (scanController === controller) scanController = undefined
    if (owns()) setScanningDiscovery(false)
  }
}

export async function dismissDiscoveryFingerprints(
  fingerprints: readonly string[],
  options?: { restore?: boolean; clearReceiptProviders?: readonly string[] },
): Promise<void> {
  const clean = Array.from(new Set(fingerprints.map((fp) => fp.trim()).filter(Boolean)))
  const { authority, directory, owns } = discoveryScope()
  if (!owns()) return
  const receipts = currentActivationReceipts()
  try {
    const accepted = await updateDismissal({
      read: discoverySnapshot,
      publish: setDiscoverySnapshot,
      authorityRevision: authority.revision,
      directory,
      owns,
      fingerprints: clean,
      restore: options?.restore,
      submit: async () => {
        if (clean.length === 0) return
        await apiJson(discoveryScopedPath("discovery/dismiss", directory), {
          authority,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fingerprints: clean, ...(options?.restore ? { restore: true } : {}) }),
        })
      },
    })
    if (!accepted || !owns()) return
    if (options?.clearReceiptProviders?.length) {
      setActivationReceipts(previous => {
        const next = new Map(previous)
        for (const id of options.clearReceiptProviders!) {
          if (next.get(id) === receipts.get(id)) next.delete(id)
        }
        return next
      })
    }
    setDiscoveryError(null)
  } catch (error) {
    if (owns()) setDiscoveryError({ cause: error })
  }
}

export async function activateDiscoveredProvider(
  item: ProviderDiscoveryItem,
): Promise<ProviderDiscoveryActivationResult | null> {
  if (item.action.kind !== "activate" || busyProviderIDs().has(item.providerID)) return null
  const { directory, authority, owns } = discoveryScope()

  setDiscoveryError(null)
  addBusyProvider(item.providerID)
  try {
    const result = (await apiJson(discoveryScopedPath("discovery/activate", directory), {
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetID: item.action.targetID }),
    })) as ProviderDiscoveryActivationResult

    if (!owns()) return null
    await refreshAfterActivation(result.providerID, authority, directory, () => owns() && result.ok && result.connected)
    if (owns() && !result.connected) {
      setDiscoveryError({ key: "discovery.error.no_models_projected", vars: { provider: result.providerName } })
    }

    return result
  } catch (error) {
    if (owns()) {
      setDiscoveryError({ cause: error })
    }
    return null
  } finally {
    if (owns()) removeBusyProvider(item.providerID)
  }
}

function buildDiscoveryAuthCallbacks(owns: () => boolean): AuthDialogCallbacks {
  return {
    nativePrompt: (message, opts) => nativePrompt(message, { ...opts, openingGuard: owns }),
    nativeSelect: (message, opts) =>
      nativeSelect(message, {
        ...opts,
        openingGuard: owns,
        options: opts.options.map((entry) => ({
          value: entry.value,
          label: entry.hint ? `${entry.label} - ${entry.hint}` : entry.label,
        })),
      }),
    nativeConfirm: (message, opts) => nativeConfirm(message, { ...opts, openingGuard: owns }),
    nativeOpen,
    externalUrlNeedsUserGesture: getHostTransport().capabilities.ui.externalUrlNeedsUserGesture,
    showLlmNotice: (message, tone = "info", _duration, link) => {
      if (!owns()) return
      void nativeMessage(message, { title: t("llm.title"), kind: tone, link, openingGuard: owns }).catch((error) => {
        if (owns()) setDiscoveryError({ cause: error })
      })
    },
    onAuthCancelled: (providerID) => {
      if (owns()) dismissProviderAuth(providerID)
    },
  }
}

export async function authenticateDiscoveredProvider(item: ProviderDiscoveryItem): Promise<ProviderAuthReceipt | false> {
  if (busyProviderIDs().has(item.providerID)) return false
  const { authority, directory, owns: ownsScope } = discoveryScope()
  const selectionEpoch = boardStore.selectEpoch
  const owns = () => ownsScope() && boardStore.selectEpoch === selectionEpoch

  setDiscoveryError(null)
  addBusyProvider(item.providerID)
  try {
    if (!appStore.providerCatalog || !appStore.providerAuth) {
      await loadProviderInfo(undefined, { authority, directory })
      assertApiAuthorityCurrent(authority)
    }

    if (!owns()) return false
    const methods = providerAuthMethods(item.providerID)
    let receipt: ProviderAuthReceipt | false = false

    if (item.providerID === GOOGLE_AI_PLAN && !methods.some((method) => method.type === "oauth")) {
      setDiscoveryError({ key: "provider.google_ai_plan.unavailable" })
      return false
    }
    if (methods.length > 0) {
      const callbacks = buildDiscoveryAuthCallbacks(owns)
      const explicitIndex = item.action.kind === "provider_auth" ? item.action.methodIndex : undefined
      const targetMethod =
        explicitIndex !== undefined ? methods.find((m) => m.index === explicitIndex) : undefined
      if (targetMethod && methods.length === 1) {
        receipt = await runProviderAuthMethod(
          item.providerID,
          targetMethod,
          callbacks,
          { directory, authority, isCurrentDirectory: owns },
        )
      } else {
        receipt = await authenticateSelectedProvider(item.providerID, callbacks, {
          directory,
          authority,
          isCurrentDirectory: owns,
        })
      }
    } else {
      const enteredKey = await nativePrompt(t("provider.api_key.label"), {
        openingGuard: owns,
        title: item.providerName,
        inputLabel: t("provider.api_key.label"),
        inputPlaceholder: t("provider.api_key.placeholder_empty"),
        inputType: "password",
        okLabel: t("common.submit"),
        cancelLabel: t("common.cancel"),
      })
      assertApiAuthorityCurrent(authority)
      if (!owns()) return false
      if (enteredKey && enteredKey.trim()) {
        receipt = await apiJson<ProviderAuthReceipt>(`auth/${encodeURIComponent(item.providerID)}`, {
          authority,
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "api", key: enteredKey.trim() }),
        })
      }
    }

    if (!receipt) return false
    if (!owns()) {
      publishProviderMutation({ authority, scope: { kind: "global" }, providerIDs: [item.providerID] })
      return receipt
    }
    const refreshIssues = await settleProviderSaveFollowups([
      { phase: "provider.reload", run: () => refreshAfterActivation(item.providerID, authority, directory, owns) },
    ], owns)
    if (owns() && (receipt.issues.length || refreshIssues.length)) {
      const details = JSON.stringify([...receipt.issues, ...refreshIssues], null, 2)
      void nativeMessage(t("provider.auth.completed_with_issues"), {
        title: item.providerName, kind: "warning", details, openingGuard: owns,
      }).catch(() => {
        if (owns()) setDiscoveryError({ key: "provider.auth.completed_with_issues", diagnostic: details })
      })
    }
    return receipt
  } catch (error) {
    if (owns()) {
      setDiscoveryError({ cause: error })
    }
    return false
  } finally {
    if (ownsScope()) removeBusyProvider(item.providerID)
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

  const { authority, directory, owns: ownsScope } = discoveryScope()
  const selectedSession = () => activeSessionID() || rootTaskSessionID()
  const sessionID = selectedSession()
  const selectionEpoch = boardStore.selectEpoch
  const owns = () => ownsScope() && selectedSession() === sessionID && boardStore.selectEpoch === selectionEpoch
  setDiscoveryError(null)
  addBusyProvider(providerID)
  try {
    if (!appStore.providerCatalog) {
      await loadProviderInfo(undefined, { authority, directory })
      assertApiAuthorityCurrent(authority)
    }
    if (!owns()) return false
    const modelRef = `${providerID}/${modelID}`
    const available = () => owns() && loadedConnectedModelIDs().has(modelRef)
    if (!available()) {
      setDiscoveryError({ key: "provider.test.model_not_projected" })
      return false
    }
    // When the active project/global scope has no configured default model yet,
    // persist this selection to config.model first so General reasoning defaults
    // and Self-Evolution evaluation model checks resolve immediately even when
    // no Composer session is active.
    if (!appStore.config?.model) {
      const selectDefault = (cfg: { model?: string }) => {
        if (!available()) throw new Error(t("provider.test.model_not_projected"))
        if (!cfg.model) cfg.model = modelRef
      }
      if (directory) await updateConfig(selectDefault, { authority, directory })
      else await updateGlobalConfig(selectDefault, authority)
      if (!owns()) return false
    }
    await selectComposerModel(modelRef)
    if (!owns()) return false
    await dismissDiscoveryFingerprints(input.fingerprint ? [input.fingerprint] : [], {
      clearReceiptProviders: [providerID],
    })
    return true
  } catch (error) {
    if (owns()) {
      setDiscoveryError({ cause: error })
    }
    return false
  } finally {
    if (ownsScope()) removeBusyProvider(providerID)
  }
}

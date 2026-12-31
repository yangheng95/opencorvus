import { t } from "../../../utils/i18n"
import { appStore, dismissProviderAuth } from "../../../store/app"
import { settleProviderSaveFollowups } from "../../../services/provider-save"
import { publishProviderMutation } from "../../../services/provider-mutation"
import { modelTestTarget, providerTestTarget, type ProviderFormValues } from "../../../services/provider-form"
import { activeDirectory } from "../../../services/workspace"
import {
  authenticateSelectedProvider, disconnectProviderAuth, providerAuthMethods, testProviderConnection,
  authExchangeActive, type AuthDialogCallbacks, type ProviderAuthReceipt,
} from "../../../services/llm"
import { nativeConfirm, nativeOpen, nativePrompt, nativeSelect } from "../../../utils/native"
import { nativeMessage } from "../../../services/app-dialog"
import { getHostTransport } from "../../../services/host-transport-runtime"
import { formatErrorDetails } from "../../../utils/error-details"
import { describeProviderIssue, feedback } from "./model"
import type { createProviderScope } from "./provider-scope"

function formatAuthMethodSelectLabel(item: { label: string; hint?: string }): string {
  const rawLabel = item.label.trim()
  const hint = item.hint?.trim()
  const apiHint = t("llm.auth_type_api")
  const oauthHint = t("llm.auth_type_oauth")
  if (/^(?:manually enter api key|api key)$/i.test(rawLabel) && hint === apiHint) {
    return apiHint
  }
  if (hint === oauthHint) {
    if (/\(headless\b|headless\s*\//i.test(rawLabel)) {
      return rawLabel
    }
    const signInBrand = rawLabel.match(/^(?:sign in with|login with)\s+(.+?)(?:\s*\((?:external\s+)?browser\))?$/i)
    if (signInBrand) {
      return `${signInBrand[1]!.trim()} · ${oauthHint}`
    }
    const browserSuffix = rawLabel.match(/^(.+?)\s*\((?:external\s+)?browser\)$/i)
    if (browserSuffix) {
      return `${browserSuffix[1]!.trim()} · ${oauthHint}`
    }
  }
  return hint ? `${rawLabel} · ${hint}` : rawLabel
}

export function createProviderConnectionActions(
  scope: ReturnType<typeof createProviderScope>,
  currentFormValues: () => ProviderFormValues,
  formProviderId: () => string,
  clearApiKeyInput: (id: string) => void,
) {
  const {
    saving, editing, testing, setTesting, setTestResults, authing, setAuthing, disconnecting,
    setDisconnecting, savingKey, deletingProviders, providerEdits, setFormError, providerLoadOptions,
    providerTests, retireProviderTest, refreshProviderDetails, isDisposed,
  } = scope

  async function handleTest(providerId: string, modelID?: string) {
    if (modelID && editing() !== providerId) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const target = providerTestTarget(
      providerId,
      appStore.config?.model,
      modelID ? modelTestTarget(currentFormValues(), modelID) : undefined,
    )
    const directory = activeDirectory().trim()
    const options = providerLoadOptions(directory)
    retireProviderTest(providerId)
    const request = new AbortController()
    providerTests.set(providerId, request)
    const ownsResult = () =>
      request === providerTests.get(providerId) && options.isCurrentDirectory(directory)
    setTesting((prev) => new Map(prev).set(providerId, modelID))
    try {
      const result = await testProviderConnection(target.providerID, target.modelID, {
        ...options, protocol: target.protocol, signal: request.signal,
      })
      if (!ownsResult()) return
      setTestResults((prev) => {
        const next = new Map(prev)
        next.set(providerId, { kind: "result", result, targetModelID: modelID })
        return next
      })
    } catch (err) {
      if (!ownsResult()) return
      setTestResults((prev) => {
        const next = new Map(prev)
        next.set(providerId, { kind: "error", error: err, targetModelID: modelID })
        return next
      })
    } finally {
      if (!ownsResult()) return
      providerTests.delete(providerId)
      setTesting((prev) => {
        const next = new Map(prev)
        next.delete(providerId)
        return next
      })
      if (opener?.isConnected) {
        requestAnimationFrame(() => {
          if (
            isDisposed() ||
            !options.isCurrentDirectory(directory) ||
            testing().has(providerId) ||
            !opener.isConnected ||
            opener.matches(':disabled, [aria-disabled="true"]')
          ) {
            return
          }
          if (!document.activeElement || document.activeElement === document.body) {
            opener.focus({ preventScroll: true })
          }
        })
      }
    }
  }

  const authCallbacks = (owns: () => boolean): AuthDialogCallbacks => ({
    nativePrompt: (message, opts) => nativePrompt(message, { ...opts, openingGuard: owns }),
    nativeSelect: (message, opts) =>
      nativeSelect(message, {
        ...opts,
        openingGuard: owns,
        options: opts.options.map((item) => ({
          value: item.value,
          label: formatAuthMethodSelectLabel(item),
        })),
      }),
    nativeConfirm: (message, opts) => nativeConfirm(message, { ...opts, openingGuard: owns }),
    nativeOpen,
    externalUrlNeedsUserGesture: getHostTransport().capabilities.ui.externalUrlNeedsUserGesture,
    showLlmNotice: (message, tone = "info", _duration, link) => {
      if (!owns()) return
      void nativeMessage(message, { title: t("llm.title"), kind: tone, link, openingGuard: owns }).catch((error) => {
        if (owns()) setFormError(feedback("provider.auth.failed", formatErrorDetails(error)))
      })
    },
    onAuthCancelled: (providerID) => {
      if (owns()) dismissProviderAuth(providerID)
    },
  })

  async function showAuthResult(
    receipt: ProviderAuthReceipt,
    options: ReturnType<typeof providerLoadOptions>,
    successKey: "llm.status.connected" | "llm.auth_disconnected",
  ) {
    const owns = () => options.isCurrentDirectory(options.directory)
    const issues = await settleProviderSaveFollowups([
      { phase: "provider.reload", run: () => refreshProviderDetails(options) },
    ], owns)
    if (!owns()) return
    const diagnostics = [...receipt.issues, ...issues].map(describeProviderIssue)
    if (diagnostics.length) {
      setFormError(feedback("provider.auth.completed_with_issues", diagnostics.join("\n")))
      return
    }
    try {
      await nativeMessage(t(successKey), { title: t("llm.title"), kind: "success", openingGuard: owns })
    } catch (error) {
      if (owns()) setFormError(feedback("provider.auth.completed_with_issues", formatErrorDetails(error)))
    }
  }

  async function handleAuth(providerId: string) {
    if (!providerAuthMethods(providerId).length || providerMutationBusy(providerId)) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const directory = activeDirectory().trim()
    const options = providerLoadOptions(directory)
    const owns = () => options.isCurrentDirectory(directory)
    setFormError(null)
    setAuthing((prev) => new Set(prev).add(providerId))
    try {
      const receipt = await authenticateSelectedProvider(providerId, authCallbacks(owns), options)
      if (!receipt) return
      publishProviderMutation({ authority: options.authority, scope: { kind: "global" }, providerIDs: "all" })
      await showAuthResult(receipt, options, "llm.status.connected")
    } catch (e) {
      if (!owns()) return
      setFormError(
        authExchangeActive(e)
          ? feedback("provider.auth.in_progress", formatErrorDetails(e))
          : feedback("provider.auth.failed", formatErrorDetails(e)),
      )
    } finally {
      if (!owns()) return
      setAuthing((prev) => {
        const next = new Set(prev)
        next.delete(providerId)
        return next
      })
      if (opener?.isConnected) {
        requestAnimationFrame(() => {
          if (
            isDisposed() ||
            !owns() ||
            authing().has(providerId) ||
            !opener.isConnected ||
            opener.matches(':disabled, [aria-disabled="true"]')
          ) {
            return
          }
          if (!document.activeElement || document.activeElement === document.body) {
            opener.focus({ preventScroll: true })
          }
        })
      }
    }
  }

  function providerMutationBusy(id: string) {
    return authing().has(id) || savingKey().has(id) || disconnecting().has(id) || deletingProviders().has(id) ||
      (saving() && formProviderId() === id)
  }

  async function handleDisconnect(providerId: string) {
    if (providerMutationBusy(providerId)) return
    const submittedEdit = providerEdits.capture(providerId)
    const directory = activeDirectory().trim()
    const options = providerLoadOptions(directory)
    const owns = () => options.isCurrentDirectory(directory)
    setFormError(null)
    setDisconnecting((prev) => new Set(prev).add(providerId))
    try {
      const receipt = await disconnectProviderAuth(providerId, options)
      publishProviderMutation({ authority: options.authority, scope: { kind: "global" }, providerIDs: [providerId] })
      if (!owns()) return
      if (submittedEdit()) clearApiKeyInput(providerId)
      await showAuthResult(receipt, options, "llm.auth_disconnected")
    } catch (e) {
      if (!owns()) return
      setFormError(feedback("llm.auth_disconnect_failed", formatErrorDetails(e)))
    } finally {
      if (!owns()) return
      setDisconnecting((prev) => {
        const next = new Set(prev)
        next.delete(providerId)
        return next
      })
      requestAnimationFrame(() => {
        if (isDisposed() || !owns() || disconnecting().has(providerId)) return
        if (document.activeElement && document.activeElement !== document.body) return
        const row =
          document.querySelector<HTMLElement>(`[data-testid="provider-custom-row-${CSS.escape(providerId)}"]`) ??
          document.querySelector<HTMLElement>(`[data-testid="provider-catalog-row-${CSS.escape(providerId)}"]`)
        const target =
          row?.querySelector<HTMLElement>('input[type="password"]:not(:disabled)') ??
          row?.querySelector<HTMLElement>(`[data-testid="provider-auth-${CSS.escape(providerId)}"]:not(:disabled)`) ??
          row?.querySelector<HTMLElement>("button:not(:disabled)")
        if (target?.isConnected) target.focus({ preventScroll: true })
      })
    }
  }

  return { handleTest, handleAuth, handleDisconnect, providerMutationBusy }
}

import { directoryOwnedPath } from "./task-path"
// This module reads provider state from appStore; it does NOT write to appStore
// directly — callers are responsible for store mutations after API calls.

import { ApiError, apiJson, assertApiAuthorityCurrent, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import type {
  ProviderAuthAuthorization, ProviderAuthExecuteResponse, ProviderAuthPrompt, ProviderConnectionTestResult,
  ProviderDiscoverModelsData, ProviderDiscoverModelsResponse, ProviderTestData,
} from "@opencorvus-ai/sdk"
import type { LanguageProtocol } from "./provider-form"
import { t } from "../utils/i18n"
import {
  type AuthMethodItem,
  providerLabel,
  providerAuthMethods,
  providerPreferredOauthMethod,
  record,
  authText,
} from "./llm-catalog"
export {
  type AuthMethodItem,
  type ProviderStatusInfo,
  providerEntry,
  GOOGLE_AI_PLAN,
  providerLabel,
  providerConnected,
  providerApiKeyConfigured,
  providerAccountUsageCapability,
  decodeProviderAuth,
  providerAuthMethods,
  providerPreferredOauthMethod,
  providerState,
  type ConnectedModelOption,
  modelsForProvider,
  connectedModelOptions,
} from "./llm-catalog"

// ── Local helpers ──

type ProviderRequestOptions = {
  directory?: string
  authority?: ApiAuthority
  isCurrentDirectory?: (directory: string) => boolean
}

function authScopeCurrent(options: ProviderRequestOptions) {
  return !options.isCurrentDirectory || options.isCurrentDirectory(options.directory ?? "")
}

function providerOperationPath(projectPath: string, globalPath: string, options: ProviderRequestOptions = {}): string {
  const directory = options.directory?.trim()
  return directory ? directoryOwnedPath(projectPath, options) : globalPath
}

function providerAuthPath(providerID: string, operation: string, options: ProviderRequestOptions = {}): string {
  return providerOperationPath(
    `provider/${providerID}/${operation}`,
    `global/providers/${providerID}/${operation}`,
    options,
  )
}

// ── Types ──

export type ProviderTestResult = ProviderConnectionTestResult
export type ProviderAuthReceipt = ProviderAuthExecuteResponse
type AuthResult = ProviderAuthReceipt | false

export function authExchangeActive(error: unknown) {
  return error instanceof ApiError && record(error.body) && error.body.name === "ProviderAuthOAuthExchangeActiveError"
}

export const providerTestMessages = {
  connected: "provider.test.success",
  PROVIDER_PROTOCOL_UNSUPPORTED: "provider.test.protocol_unsupported",
  PROVIDER_PROTOCOL_AUTH_CONFLICT: "provider.test.protocol_auth_conflict",
  provider_unavailable: "provider.test.provider_unavailable",
  catalog_unreadable: "provider.test.catalog_unreadable",
  provider_disabled: "provider.test.provider_disabled",
  model_not_projected: "provider.test.model_not_projected",
  credentials_missing: "provider.test.credentials_missing",
  no_models: "provider.test.no_models",
  request_failed: "provider.test.failed",
} satisfies Record<ProviderTestResult["code"], string>

/** Read a connection result carried by an HTTP error without changing that error. */
export function readProviderTestResult(value: unknown): ProviderTestResult | undefined {
  if (
    !record(value) ||
    typeof value.ok !== "boolean" ||
    (value.status !== "connected" && value.status !== "error") ||
    typeof value.code !== "string" ||
    !Object.hasOwn(providerTestMessages, value.code) ||
    typeof value.providerID !== "string" ||
    typeof value.modelID !== "string" ||
    typeof value.message !== "string" ||
    typeof value.output !== "string"
  ) {
    return undefined
  }
  return value as ProviderTestResult
}

/** Callbacks injected by DOM-side callers into auth flows. */
export interface AuthDialogCallbacks {
  /** Show a text input dialog and return the entered value, or null if cancelled. */
  nativePrompt: (
    message: string,
    opts: {
      title: string
      inputLabel: string
      inputPlaceholder: string
      inputType?: "text" | "password"
      inputRequired?: boolean
      signal?: AbortSignal
      onConfirm?: (value: string | null) => Promise<void>
      okLabel: string
      cancelLabel: string
      link?: { url: string; label: string }
    },
  ) => Promise<string | null>

  /** Show a select/radio dialog and return the chosen value, or null if cancelled. */
  nativeSelect: (
    message: string,
    opts: {
      title: string
      selectLabel: string
      options: Array<{ label: string; value: string; hint?: string }>
      selectValue: string
      okLabel?: string
      cancelLabel?: string
    },
  ) => Promise<string | null>

  /** Show a confirm dialog and return true if user clicked OK. */
  nativeConfirm: (
    message: string,
    opts: {
      title: string
      okLabel: string
      cancelLabel: string
      kind?: string
    },
  ) => Promise<boolean>

  /** Open a URL in an external browser. */
  nativeOpen: (url: string) => Promise<boolean | void>

  /**
   * Whether this host only permits opening an external URL while a click is in
   * progress. Such a host is handed the authorization URL as a dialog action
   * instead of having the flow open it after an awaited request.
   */
  externalUrlNeedsUserGesture: boolean

  /** Show long-running provider auth instructions to the operator. */
  showLlmNotice: (message: string, tone?: string, duration?: number, link?: { url: string; label: string }) => void

  /** Mark provider auth as dismissed after the operator cancels an auth flow. */
  onAuthCancelled: (providerID: string) => void
}

export async function discoverProviderModels(
  input: Pick<ProviderDiscoverModelsData["body"], "api" | "apiKey" | "providerID" | "protocol">,
  options: ProviderRequestOptions & { signal?: AbortSignal } = {},
): Promise<ProviderDiscoverModelsResponse> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson(providerOperationPath("provider/discover-models", "global/providers/discover-models", options), {
    authority,
    signal: options.signal,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })
}

/** Test the selected model, or let the server select from the effective catalog. */
export async function testProviderConnection(
  providerID: string,
  modelID: string | undefined,
  options: ProviderRequestOptions & { protocol?: LanguageProtocol; signal?: AbortSignal } = {},
): Promise<ProviderTestResult> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson(providerAuthPath(encodeURIComponent(providerID), "test", options), {
    authority,
    signal: options.signal,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ modelID, protocol: options.protocol } satisfies ProviderTestData["body"]),
  })
}

// ── Provider auth prompt parsing ──

export function decodeProviderAuthPrompts(raw: unknown): ProviderAuthPrompt[] {
  if (!Array.isArray(raw)) throw new TypeError("Invalid provider auth prompts: expected array")
  const keys = new Set<string>()
  return raw.map((prompt: unknown): ProviderAuthPrompt => {
    if (!record(prompt) || !authText(prompt.key) || keys.has(prompt.key) || !authText(prompt.message))
      throw new TypeError("Invalid provider auth prompt")
    const { key, message, type, placeholder, selectValue } = prompt
    keys.add(key)
    if (type === "text") {
      if (placeholder !== undefined && typeof placeholder !== "string")
        throw new TypeError("Invalid provider auth placeholder")
      return { type, key, message, ...(typeof placeholder === "string" && { placeholder }) }
    }
    if (type !== "select" || !Array.isArray(prompt.options) || !authText(selectValue))
      throw new TypeError("Invalid provider auth select prompt")
    const values = new Set<string>()
    const options = prompt.options.map((item: unknown) => {
      if (!record(item) || !authText(item.label) || !authText(item.value) || values.has(item.value) ||
          (item.hint !== undefined && typeof item.hint !== "string"))
        throw new TypeError("Invalid provider auth prompt option")
      values.add(item.value)
      return { label: item.label, value: item.value, ...(typeof item.hint === "string" && { hint: item.hint }) }
    })
    if (!values.has(selectValue)) throw new TypeError("Invalid provider auth prompt selectValue")
    return { type, key, message, options, selectValue }
  })
}

function initialAuthMethod(providerID: string, methods: AuthMethodItem[]): AuthMethodItem {
  const preferred = methods.filter((method) => method.preferred)
  if (preferred.length === 1) return preferred[0]!
  if (preferred.length > 1) {
    throw new Error(`${providerLabel(providerID)} has multiple preferred auth methods`)
  }
  const declared = methods.at(0)
  if (!declared) throw new Error(`${providerLabel(providerID)} has no auth methods`)
  return declared
}

// ── Provider auth input collection ──

/**
 * Iteratively collect auth inputs for a provider method by fetching prompt
 * descriptors from the server and presenting native dialogs.
 * Returns the collected inputs map, or null if the user cancelled.
 */
export async function providerAuthInputs(
  providerID: string,
  methodIndex: number,
  callbacks: Pick<AuthDialogCallbacks, "nativePrompt" | "nativeSelect">,
  options: ProviderRequestOptions = {},
): Promise<Record<string, string> | null> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  options = { ...options, authority }
  const inputs: Record<string, string> = Object.create(null)
  const label = providerLabel(providerID)

  while (true) {
    const prompts = await apiJson(providerAuthPath(providerID, "auth/prompts", options), {
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method: methodIndex, inputs }),
      timeoutMilliseconds: 300_000,
    })

    assertApiAuthorityCurrent(authority)
    const list = decodeProviderAuthPrompts(prompts)

    const prompt = list.find((item) => !Object.hasOwn(inputs, item.key))
    if (!prompt) return inputs

    let value: string | null
    if (prompt.type === "select") {
      value = await callbacks.nativeSelect(prompt.message, {
        title: label,
        selectLabel: prompt.message,
        options: prompt.options,
        selectValue: prompt.selectValue,
        okLabel: t("common.ok"),
        cancelLabel: t("common.cancel"),
      })
    } else {
      value = await callbacks.nativePrompt(prompt.message, {
        title: label,
        inputLabel: prompt.message,
        inputPlaceholder: prompt.placeholder,
        okLabel: t("common.submit"),
        cancelLabel: t("common.cancel"),
      })
    }

    assertApiAuthorityCurrent(authority)
    if (value == null || !authScopeCurrent(options)) return null
    if (prompt.type === "select" && !prompt.options.some((option) => option.value === value))
      throw new TypeError("Invalid provider auth selection")
    inputs[prompt.key] = prompt.type === "select" ? value : value.trim()
  }
}

// ── Execute provider auth ──

/**
 * Send collected auth inputs to the server for a given provider/method.
 * A committed credential can carry cache invalidation issues.
 */
export async function executeProviderAuth(
  providerID: string,
  methodIndex: number,
  inputs: Record<string, string>,
  options: ProviderRequestOptions = {},
): Promise<ProviderAuthReceipt> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson<ProviderAuthReceipt>(providerAuthPath(providerID, "auth/execute", options), {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ method: methodIndex, inputs }),
    timeoutMilliseconds: 300_000,
  })
}

/**
 * Revoke (best-effort) and remove saved credentials for a provider.
 */
export async function disconnectProviderAuth(
  providerID: string,
  options: ProviderRequestOptions = {},
): Promise<ProviderAuthReceipt> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  return apiJson<ProviderAuthReceipt>(`auth/${encodeURIComponent(providerID)}`, {
    authority,
    method: "DELETE",
  })
}

// ── OAuth authorization flow ──

/**
 * Run the full OAuth authorization flow for a provider.
 * Returns the mutation receipt on success, false if the user cancelled.
 */
export async function authorizeProvider(
  providerID: string,
  methodIndex: number | undefined,
  callbacks: AuthDialogCallbacks,
  options: ProviderRequestOptions = {},
): Promise<AuthResult> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  options = { ...options, authority }
  const methods = providerAuthMethods(providerID)
  const explicitChoice = typeof methodIndex === "number"
  const match = explicitChoice ? methods.find((m) => m.index === methodIndex) : providerPreferredOauthMethod(providerID)

  if (!match) return false

  if (!explicitChoice) {
    const confirmed = await callbacks.nativeConfirm(
      `${providerLabel(providerID)} ${t("llm.status.auth_required")}: ${match.label}`,
      {
        title: t("llm.title"),
        okLabel: t("common.open"),
        cancelLabel: t("common.cancel"),
        kind: "info",
      },
    )
    assertApiAuthorityCurrent(authority)
    if (!confirmed || !authScopeCurrent(options)) {
      callbacks.onAuthCancelled(providerID)
      return false
    }
  }

  const collected = await providerAuthInputs(providerID, match.index, callbacks, options)
  assertApiAuthorityCurrent(authority)
  if (collected == null || !authScopeCurrent(options)) {
    callbacks.onAuthCancelled(providerID)
    return false
  }

  const authorization = await apiJson<ProviderAuthAuthorization>(providerAuthPath(providerID, "oauth/authorize", options), {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ method: match.index, inputs: collected }),
    timeoutMilliseconds: 300_000,
  })

  if (
    !record(authorization) ||
    typeof authorization.url !== "string" ||
    (authorization.method !== "auto" && authorization.method !== "code") ||
    typeof authorization.flowID !== "string" ||
    !authorization.flowID
  ) {
    throw new Error("OAuth authorization unavailable")
  }

  // Two network round trips have passed since the operator's click, so on a
  // host that requires transient activation there is none left and the browser
  // would refuse the window — silently, because window.open cannot report it.
  // Such a host gets the URL as a button on the dialog that follows: opening
  // it from that click is the one moment the browser will allow.
  assertApiAuthorityCurrent(authority)
  const authLink = callbacks.externalUrlNeedsUserGesture
    ? { url: authorization.url, label: t("llm.auth_open_page") }
    : undefined
  const identity = { method: match.index, flowID: authorization.flowID }
  const cancel = () =>
    apiJson(providerAuthPath(providerID, "oauth/cancel", options), {
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(identity),
    })
  if (!authLink && authScopeCurrent(options)) {
    try {
      const opened = await callbacks.nativeOpen(authorization.url)
      assertApiAuthorityCurrent(authority)
      if (opened === false) throw new Error(t("llm.auth_open_failed"))
    } catch (error) {
      // A retired observer cannot cancel the original flow through a new API.
      // Its durable owner retains the existing bounded pending lifetime.
      if (!isApiAuthorityCurrent(authority)) throw error
      try {
        await cancel()
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], "Could not open authorization and release its pending flow")
      }
      throw error
    }
  }

  if (!authScopeCurrent(options)) {
    await cancel()
    return false
  }
  const noticeLines = [authorization.notice, authorization.instructions].filter(
    (item): item is string => typeof item === "string" && item.trim().length > 0,
  )

  const complete = (code?: string) =>
    apiJson<ProviderAuthReceipt>(providerAuthPath(providerID, "oauth/callback", options), {
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...identity, code }),
      timeoutMilliseconds: 300_000,
    })
  const prompt = (signal?: AbortSignal, onConfirm?: (value: string | null) => Promise<void>) =>
    callbacks.nativePrompt([...noticeLines, authorization.url].filter(Boolean).join("\n\n"), {
      title: t("llm.title"),
      inputLabel: match.label,
      inputPlaceholder: t("llm.auth_code_placeholder"),
      inputRequired: authorization.method === "code",
      okLabel: t("common.submit"),
      cancelLabel: t("common.cancel"),
      link: authLink,
      signal,
      onConfirm,
    })

  if (authorization.method === "code") {
    const code = await prompt()
    assertApiAuthorityCurrent(authority)
    if (code !== null && authScopeCurrent(options)) return complete(code.trim())
    await cancel()
    callbacks.onAuthCancelled(providerID)
    return false
  }

  if (!authorization.supportsPaste) {
    callbacks.showLlmNotice(noticeLines.join("\n\n") || authorization.url, "warn", 0, authLink)
    return complete()
  }

  // The first callback owns completion. Submitting a redirect joins the same
  // server exchange. Keep the prompt available for correction if paste fails.
  const dialog = new AbortController()
  const completion = complete().finally(() => dialog.abort())
  let submitted: Promise<ProviderAuthReceipt> | undefined
  const input = prompt(dialog.signal, async (value) => {
    const code = value?.trim()
    if (!code || dialog.signal.aborted || !authScopeCurrent(options)) return
    assertApiAuthorityCurrent(authority)
    submitted = complete(code)
    await submitted
  })
  const result = await Promise.race([completion, input])
  if (result === null && !dialog.signal.aborted) {
    assertApiAuthorityCurrent(authority)
    try {
      await cancel()
      if (!dialog.signal.aborted) {
        callbacks.onAuthCancelled(providerID)
        return false
      }
    } catch (error) {
      if (!authExchangeActive(error)) throw error
      if (!dialog.signal.aborted) callbacks.showLlmNotice(t("provider.auth.in_progress"), "warn")
    }
  }
  const receipt = await completion
  if (!submitted) return receipt
  const [paste] = await Promise.allSettled([submitted])
  if (paste.status === "rejected") return receipt
  return { ok: true, issues: [...receipt.issues, ...paste.value.issues] }
}

// ── Run a single auth method ──

/**
 * Dispatch to the correct auth flow (OAuth, external CLI/cloud credentials, or API-key prompt) for one method.
 * Mirrors the upstream CLI: provider-specific prompts are collected first,
 * external methods execute directly without asking for a key, and every API
 * method asks for the API key before one execute request.
 */
export async function runProviderAuthMethod(
  providerID: string,
  method: AuthMethodItem,
  callbacks: AuthDialogCallbacks,
  options: ProviderRequestOptions = {},
): Promise<AuthResult> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  options = { ...options, authority }
  if (method.type === "oauth") {
    return authorizeProvider(providerID, method.index, callbacks, options)
  }
  const inputs = await providerAuthInputs(providerID, method.index, callbacks, options)
  assertApiAuthorityCurrent(authority)
  if (inputs == null || !authScopeCurrent(options)) {
    callbacks.onAuthCancelled(providerID)
    return false
  }
  if (method.type === "external") {
    return executeProviderAuth(providerID, method.index, inputs, options)
  }
  const key = await callbacks.nativePrompt(t("provider.api_key.label"), {
    title: providerLabel(providerID),
    inputLabel: t("provider.api_key.label"),
    inputPlaceholder: t("provider.api_key.placeholder_empty"),
    inputType: "password",
    okLabel: t("common.submit"),
    cancelLabel: t("common.cancel"),
  })
  assertApiAuthorityCurrent(authority)
  if (key == null || !authScopeCurrent(options)) {
    callbacks.onAuthCancelled(providerID)
    return false
  }
  const apiKey = key.trim()
  if (!apiKey) {
    throw new Error(`${providerLabel(providerID)} API key is required`)
  }
  return executeProviderAuth(providerID, method.index, { ...inputs, key: apiKey }, options)
}

// ── Authenticate the currently selected provider ──

/**
 * Authenticate a provider by prompting the user to choose an auth method and
 * running the appropriate flow.
 * The providerID must be passed explicitly by the canonical provider UI.
 */
export async function authenticateSelectedProvider(
  providerID: string,
  callbacks: AuthDialogCallbacks,
  options: ProviderRequestOptions = {},
): Promise<AuthResult> {
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  options = { ...options, authority }
  const methods = providerAuthMethods(providerID)
  if (!providerID || methods.length === 0) return false

  if (methods.length === 1) {
    const method = methods.at(0)
    if (!method) return false
    return runProviderAuthMethod(providerID, method, callbacks, options)
  }

  const value = await callbacks.nativeSelect(t("llm.auth_choose_method"), {
    title: providerLabel(providerID),
    selectLabel: t("llm.auth_method"),
    options: methods.map((m) => ({
      label: m.label,
      value: String(m.index),
      hint:
        m.type === "oauth"
          ? t("llm.auth_type_oauth")
          : m.type === "external"
            ? t("llm.auth_type_external")
            : t("llm.auth_type_api"),
    })),
    selectValue: String(initialAuthMethod(providerID, methods).index),
  })

  assertApiAuthorityCurrent(authority)
  if (value == null || !authScopeCurrent(options)) return false
  const method = methods.find((m) => String(m.index) === value)
  if (!method) return false

  return runProviderAuthMethod(providerID, method, callbacks, options)
}

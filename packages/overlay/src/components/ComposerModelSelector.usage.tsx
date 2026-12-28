import { createEffect, createMemo, createResource, createSignal, For, onCleanup, Show } from "solid-js"
import { appStore } from "../store/app"
import { getProviderAccountUsage, sessionConfigRefreshToken, type ProviderAccountUsageResponse } from "../services/config"
import { providerUsagePollDelay } from "../services/config-load"
import { ApiError, ApiAuthorityChangedError, captureApiAuthority, type ApiAuthority } from "../services/api"
import { activeDirectory } from "../services/workspace"
import { formatErrorSummary } from "../utils/error-details"
import { createVisibilityInterval } from "../utils/visibility-interval"
import { providerAccountUsageCapability, providerLabel } from "../services/llm"
import { localeTag, t } from "../utils/i18n"
import { formatDuration } from "../utils/time"

interface ModelParts {
  provider: string
  name: string
}
interface ProviderAccountUsageBaseResourceKey {
  authorityRevision: number
  capability: "monetary_balance" | "rate_limits"
  directory: string
  model: string
  providerID: string
  providerAuthRefresh: number
  refresh: number
  taskID: string
}

interface ProviderAccountUsageResourceKey extends ProviderAccountUsageBaseResourceKey {
  tick: number
}


export function splitModelID(modelID: string): ModelParts {
  const trimmed = modelID.trim()
  if (!trimmed) return { provider: "", name: "" }
  const slash = trimmed.indexOf("/")
  if (slash <= 0 || slash === trimmed.length - 1) {
    return { provider: "", name: trimmed }
  }
  return {
    provider: trimmed.slice(0, slash),
    name: trimmed.slice(slash + 1),
  }
}
function formatUsageAmount(value: number): string {
  return new Intl.NumberFormat(localeTag(), {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  }).format(value)
}

function usageErrorMessage(error: unknown): string {
  return error ? formatErrorSummary(error) : ""
}

function parseResourceKey(value: string, label: string): Record<string, unknown> {
  const parsed = JSON.parse(value) as unknown
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object`)
  }
  return parsed as Record<string, unknown>
}

function readResourceKeyString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${label} must be a non-empty string`)
  }
  return value
}

function readResourceKeyNumber(value: unknown, label: string): number {
  if (!Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number`)
  }
  return value as number
}

function encodeProviderAccountUsageBaseKey(input: ProviderAccountUsageBaseResourceKey): string {
  return JSON.stringify(input)
}

function parseProviderAccountUsageBaseKey(key: string): ProviderAccountUsageBaseResourceKey {
  const value = parseResourceKey(key, "Provider account usage base key")
  const capability = readResourceKeyString(value.capability, "Provider account usage base key capability")
  if (capability !== "monetary_balance" && capability !== "rate_limits") {
    throw new Error("Provider account usage base key capability is invalid")
  }
  if (typeof value.directory !== "string") {
    throw new Error("Provider account usage base key directory must be a string")
  }
  return {
    authorityRevision: readResourceKeyNumber(value.authorityRevision, "Provider account usage base key authorityRevision"),
    capability,
    directory: value.directory,
    model: readResourceKeyString(value.model, "Provider account usage base key model"),
    providerID: readResourceKeyString(value.providerID, "Provider account usage base key providerID"),
    providerAuthRefresh: readResourceKeyNumber(
      value.providerAuthRefresh,
      "Provider account usage base key providerAuthRefresh",
    ),
    refresh: readResourceKeyNumber(value.refresh, "Provider account usage base key refresh"),
    taskID: typeof value.taskID === "string" ? value.taskID : "",
  }
}

function encodeProviderAccountUsageKey(input: ProviderAccountUsageResourceKey): string {
  return JSON.stringify(input)
}

function parseProviderAccountUsageKey(key: string): ProviderAccountUsageResourceKey {
  const value = parseResourceKey(key, "Provider account usage key")
  const base = parseProviderAccountUsageBaseKey(key)
  return {
    ...base,
    tick: readResourceKeyNumber(value.tick, "Provider account usage key tick"),
  }
}

export function ProviderAccountUsageTooltip(props: {
  providerID: string
  response: ProviderAccountUsageResponse | undefined
  loading: boolean
  error: unknown
}) {
  const providerError = createMemo(() => {
    const response = props.response
    return response?.ok === false ? response.error.message : ""
  })
  const transportError = createMemo(() => usageErrorMessage(props.error))
  const errorDetail = createMemo(() => providerError() || transportError())
  const balances = createMemo(() => {
    const rows: { label: string; value: string; exceeded: boolean }[] = []
    if (props.loading || !props.response?.ok) return rows
    const usage = props.response.usage
    if (usage.kind === "monetary_balance") {
      rows.push({
        label: t("model_selector.account_usage_balance"),
        value: `${usage.currency} ${formatUsageAmount(usage.remaining)} / ${formatUsageAmount(usage.limit)}`,
        exceeded: usage.exceeded,
      })
      return rows
    }
    const percent = new Intl.NumberFormat(localeTag(), { style: "percent", maximumFractionDigits: 1 })
    for (const window of [usage.primary, usage.secondary]) {
      if (!window) continue
      rows.push({
        label: formatDuration(window.windowMinutes * 60_000),
        value: percent.format(window.remainingPercent / 100),
        exceeded: window.remainingPercent <= 0,
      })
    }
    const credits = usage.credits?.balance?.trim()
    if (credits) rows.push({ label: t("usage.credits_remaining"), value: credits, exceeded: false })
    return rows
  })
  return (
    <div
      class="composer-model-usage-card"
      data-ui="composer-model-account-usage"
      data-loading={props.loading ? "true" : "false"}
      data-exceeded={balances().some((row) => row.exceeded) ? "true" : "false"}
      role="status"
      aria-live="polite"
      aria-label={t("model_selector.account_usage_title", { provider: providerLabel(props.providerID) })}
    >
      <For each={balances()}>
        {(row) => (
          <>
            <span class="composer-model-usage-label">{row.label}</span>
            <strong class="composer-model-usage-value" data-exceeded={row.exceeded}>{row.value}</strong>
          </>
        )}
      </For>
      <Show when={!balances().length}>
        <span class="composer-model-usage-label">{t("model_selector.account_usage_balance")}</span>
        <span
          class="composer-model-usage-message"
          classList={{ "composer-model-usage-error": !props.loading && !!errorDetail() }}
          title={props.loading ? undefined : errorDetail() || undefined}
        >
          {props.loading ? t("model_selector.account_usage_loading")
            : errorDetail() ? t("model_selector.account_usage_error") : t("model_selector.account_usage_empty")}
        </span>
      </Show>
    </div>
  )
}

export function createProviderAccountUsageState(model: () => string, taskID: () => string) {
  const [refreshTick, setRefreshTick] = createSignal(0)
  const [delay, setDelay] = createSignal(providerUsagePollDelay(0))
  let failures = 0
  function refresh() {
    setRefreshTick(value => value + 1)
  }
  function resetPolling() {
    failures = 0
    setDelay(providerUsagePollDelay(0))
  }
  let usageController: AbortController | undefined
  let activeAuthority: ApiAuthority | undefined
  const abortUsage = () => {
    usageController?.abort()
    usageController = undefined
  }
  onCleanup(abortUsage)
  const capability = createMemo(() => providerAccountUsageCapability(splitModelID(model()).provider))
  const eligible = createMemo(() => !!capability())
  const baseKey = createMemo(() => {
    if (!appStore.connected) {
      activeAuthority = undefined
      return null
    }
    const parts = splitModelID(model())
    const currentCapability = capability()
    if (!currentCapability || !parts.provider || !parts.name) {
      activeAuthority = undefined
      return null
    }
    const authority = captureApiAuthority()
    activeAuthority = authority
    return encodeProviderAccountUsageBaseKey({
      authorityRevision: authority.revision,
      capability: currentCapability,
      directory: activeDirectory().trim(),
      model: parts.name,
      providerID: parts.provider,
      providerAuthRefresh: appStore.providerAuthRefreshRevision,
      refresh: sessionConfigRefreshToken(),
      taskID: taskID(),
    })
  })
  createEffect(() => {
    baseKey()
    resetPolling()
  })
  createEffect(() => {
    if (!baseKey()) {
      abortUsage()
      return
    }
    const next = delay()
    if (next === null) return
    const interval = createVisibilityInterval(refresh, next, { onVisible: refresh })
    interval.start()
    onCleanup(() => interval.dispose())
  })
  const key = createMemo(() => {
    const current = baseKey()
    return current
      ? encodeProviderAccountUsageKey({ ...parseProviderAccountUsageBaseKey(current), tick: refreshTick() })
      : null
  })
  const [accountUsage] = createResource(key, async (currentKey) => {
    abortUsage()
    const parsed = parseProviderAccountUsageKey(currentKey)
    const authority = activeAuthority?.revision === parsed.authorityRevision ? activeAuthority : captureApiAuthority()
    const controller = new AbortController()
    usageController = controller
    try {
      const response = await getProviderAccountUsage({
        providerID: parsed.providerID,
        directory: parsed.directory,
        authority,
        signal: controller.signal,
      })
      if (usageController !== controller) return undefined
      if (response?.ok === true) resetPolling()
      else setDelay(providerUsagePollDelay(++failures, response?.error?.code))
      return response
    } catch (error) {
      if (
        controller.signal.aborted ||
        error instanceof ApiAuthorityChangedError ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return undefined
      }
      setDelay(providerUsagePollDelay(++failures, error instanceof ApiError ? error.status : undefined))
      throw error
    } finally {
      if (usageController === controller) usageController = undefined
    }
  })
  const loading = createMemo(() => eligible() && (!key() || accountUsage.loading))
  const failed = () => !!key() && !loading() && (accountUsage.error !== undefined || accountUsage()?.ok === false)
  return { eligible, accountUsage, loading, failed, refresh }
}

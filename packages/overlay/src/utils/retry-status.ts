import type { CardRetryState } from "../store/card-tree"
import { localeTag, t } from "./i18n"

const RETRY_REASON_KEYS = {
  rate_limit: "chat.retry_reason.rate_limit",
  request_timeout: "chat.retry_reason.request_timeout",
  server_5xx: "chat.retry_reason.server_5xx",
  provider_overload: "chat.retry_reason.provider_overload",
  network: "chat.retry_reason.network",
  tls: "chat.retry_reason.tls",
  stream_protocol: "chat.retry_reason.stream_protocol",
  first_byte: "chat.retry_reason.first_byte",
  idle: "chat.retry_reason.idle",
} as const

type CanonicalRetryErrorClass = keyof typeof RETRY_REASON_KEYS

const CANONICAL_RETRY_DIAGNOSTIC_RE =
  /^([a-z0-9_]+):\s*backoff\s+(\d+(?:\.\d+)?)ms(?:;\s*last heartbeat\s+(.+))?$/i

export function localizeRetryReason(rawMessage: string): { display: string; diagnostic?: string } | undefined {
  const compact = rawMessage.replace(/\s+/g, " ").trim()
  if (!compact) return undefined
  const match = CANONICAL_RETRY_DIAGNOSTIC_RE.exec(compact)
  if (match) {
    const cls = match[1].toLowerCase() as CanonicalRetryErrorClass
    if (Object.hasOwn(RETRY_REASON_KEYS, cls)) {
      return {
        display: t(RETRY_REASON_KEYS[cls]),
        diagnostic: compact,
      }
    }
  }
  return {
    display: compact.length > 140 ? `${compact.slice(0, 139)}…` : compact,
    diagnostic: compact.length > 140 ? compact : undefined,
  }
}

export function formatPendingRetrySummary(retry: CardRetryState): { text: string; title?: string } {
  const parts = [`${t("automations.outcome.retry_wait")} (#${retry.attempt})`]
  if (retry.next > 0) {
    const time = new Intl.DateTimeFormat(localeTag(), {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(new Date(retry.next))
    parts.push(t("automations.retry_at", { value: time }))
  }
  const localized = retry.message ? localizeRetryReason(retry.message) : undefined
  if (localized?.display) parts.push(localized.display)
  return {
    text: parts.join(" · "),
    title: localized?.diagnostic,
  }
}

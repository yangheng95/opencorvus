import type { NetworkProxyTestResult } from "../../services/config"
import { t } from "../../utils/i18n"

const PROXY_TUNNEL_REFUSED_RE = /proxy refused to open a tunnel:\s*(\d{3})\b/i
const PROXY_AUTH_REQUIRED_RE = /\b407\b|proxy authentication required/i
const PROXY_CONN_REFUSED_RE = /\bECONNREFUSED\b|unable to connect|connection refused/i
const PROXY_TIMEOUT_RE = /\bETIMEDOUT\b|timed?\s*out|\bTimeoutError\b|\bAbortError\b/i
const PROXY_HOST_NOT_FOUND_RE = /\bENOTFOUND\b|\bEAI_AGAIN\b|getaddrinfo/i

export function formatNetworkProxyTestFeedback(result: NetworkProxyTestResult): {
  message: string
  details?: string
} {
  const durationMs = Math.round(result.durationMs)
  if (result.ok) {
    return {
      message: t("network.proxy.test_success", { code: result.statusCode ?? "-", ms: durationMs }),
      details: result.targetUrl || undefined,
    }
  }
  const rawMessage = String(result.message || "").trim()
  const details = [rawMessage, result.targetUrl].filter(Boolean).join("\n") || undefined
  if (typeof result.statusCode === "number") {
    return {
      message: t("network.proxy.test_failed_with_code", {
        code: result.statusCode,
        ms: durationMs,
        reason: rawMessage,
      }),
      details,
    }
  }
  if (PROXY_AUTH_REQUIRED_RE.test(rawMessage)) {
    return { message: t("network.proxy.test_error_auth_required"), details }
  }
  const tunnel = PROXY_TUNNEL_REFUSED_RE.exec(rawMessage)
  if (tunnel) {
    return { message: t("network.proxy.test_error_tunnel_refused", { code: tunnel[1]! }), details }
  }
  if (PROXY_CONN_REFUSED_RE.test(rawMessage)) {
    return { message: t("network.proxy.test_error_connection_refused"), details }
  }
  if (PROXY_TIMEOUT_RE.test(rawMessage)) {
    return { message: t("network.proxy.test_error_timeout"), details }
  }
  if (PROXY_HOST_NOT_FOUND_RE.test(rawMessage)) {
    return { message: t("network.proxy.test_error_host_not_found"), details }
  }
  return {
    message: t("network.proxy.test_error_generic"),
    details,
  }
}

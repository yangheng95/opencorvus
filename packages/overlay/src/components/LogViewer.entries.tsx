import { createMemo, For, Show } from "solid-js"
import type { LogEntry, LogLevel, LogSource } from "../store/app"
import { t } from "../utils/i18n"
import { apiJson, type ApiAuthority } from "../services/api"
import { Disclosure } from "./ui/Disclosure"
import { logDetailFields, parseServerLogLine, readServerRequestLog, stringifyLogValue } from "../utils/log"
import { orderLogEntries } from "../utils/log-clock"

export interface ServerLogTail {
  path: string
  lines: string[]
}

function parseServerLogTailResponse(data: unknown): ServerLogTail {
  const body = data as { path?: unknown; lines?: unknown }
  if (!body || typeof body.path !== "string" || !body.path.trim()) {
    throw new Error("log/tail response is missing the current log file path")
  }
  if (!Array.isArray(body.lines) || body.lines.some((line) => typeof line !== "string")) {
    throw new Error("log/tail response lines must be a string array")
  }
  return {
    path: body.path,
    lines: body.lines,
  }
}

export async function fetchServerLogs(authority: ApiAuthority, signal?: AbortSignal): Promise<ServerLogTail> {
  const data = await apiJson("log/tail?n=500", { authority, signal })
  return parseServerLogTailResponse(data)
}

function clipText(value: string, limit = 80): string {
  const text = String(value || "")
    .replace(/\s+/g, " ")
    .trim()
  if (!text) return ""
  if (text.length <= limit) return text
  return `${text.slice(0, Math.max(0, limit - 3)).trim()}...`
}

function logPreviewValue(value: unknown): string {
  return clipText(stringifyLogValue(value), 80)
}

const LOG_SOURCE_KEYS = {
  overlay: "log.source_overlay",
  server: "log.source_server",
} satisfies Record<LogSource, string>

export function logSourceLabel(source: LogSource): string {
  return t(LOG_SOURCE_KEYS[source])
}

export function requestLogSummary(entry: LogEntry): string | undefined {
  const request = readServerRequestLog(entry)
  if (!request) return undefined
  const { method, path } = request
  if (request.status === "completed") {
    return t("log.request_responded", { method, path, statusCode: request.statusCode })
  }
  return t(request.status === "started" ? "log.request_started" : "log.request_failed", { method, path })
}

// ── Merge all log sources (

export function buildLogEntries(
  serverLogLines: readonly string[],
  overlayEntries: LogEntry[],
  filterLevel: LogLevel,
): LogEntry[] {
  const levelOrder: Record<string, number> = {
    debug: 0,
    info: 1,
    warn: 2,
    error: 3,
  }
  const threshold = levelOrder[filterLevel] ?? 0

  // Local rows retain the original clock. Uploaded copies (including retries)
  // carry their identity under the server logger's nested data key.
  const seen = new Set(overlayEntries.map((entry) => entry.fields.overlayEventID))
  // Server log lines (parsed from raw strings)
  const serverLines: LogEntry[] = serverLogLines
    .map((line): LogEntry => {
      const entry = parseServerLogLine(line)
      const data = entry.fields.data
      if (entry.service.startsWith("overlay:") && data && typeof data === "object" &&
          "overlayEventID" in data && typeof data.overlayEventID === "string") {
        return {
          ...entry,
          level: entry.level as LogLevel,
          service: entry.service.slice("overlay:".length),
          fields: { ...data },
          source: "overlay",
        }
      }
      return {
        ...entry,
        level: entry.level as LogLevel,
        source: "server",
      }
    })
    .filter((entry) => {
      if ((levelOrder[entry.level] ?? 0) < threshold) return false
      if (entry.source === "server") return true
      const id = entry.fields.overlayEventID
      if (seen.has(id)) return false
      seen.add(id)
      return true
    })

  return orderLogEntries([...serverLines, ...overlayEntries])
}

// ── LogEntryDetail subcomponent ──
// Ports renderLogEntryDetail ( 10928–10944)

function LogEntryDetail(props: { entry: LogEntry; requestSummary?: string }) {
  const fields = createMemo(() => logDetailFields(props.entry.fields))
  const items = createMemo(() => Object.entries(fields()))

  return (
    <>
      <Show when={items().length > 0}>
        <div class="log-fields">
          <For each={items().slice(0, 6)}>
            {([key, value]) => (
              <span class="log-chip">
                {key}={logPreviewValue(value)}
              </span>
            )}
          </For>
        </div>
        <Disclosure.Root class="log-detail">
          <Disclosure.Trigger
            aria-label={props.requestSummary ? t("log.request_details", { summary: props.requestSummary }) : undefined}
          >
            {t("log.details")}
          </Disclosure.Trigger>
          <Disclosure.Content>
            <div class="log-detail-block">
              <div class="log-detail-title oc-section-heading">{t("log.fields")}</div>
              <pre class="log-detail-pre">{stringifyLogValue(fields(), 2)}</pre>
            </div>
            <Show when={!!props.entry.raw}>
              <div class="log-detail-block">
                <div class="log-detail-title oc-section-heading">{t("log.raw")}</div>
                <pre class="log-detail-pre">{props.entry.raw}</pre>
              </div>
            </Show>
          </Disclosure.Content>
        </Disclosure.Root>
      </Show>
      <Show when={items().length === 0 && !!props.entry.raw}>
        <Disclosure.Root class="log-detail">
          <Disclosure.Trigger>{t("log.details")}</Disclosure.Trigger>
          <Disclosure.Content>
            <div class="log-detail-block">
              <div class="log-detail-title oc-section-heading">{t("log.raw")}</div>
              <pre class="log-detail-pre">{props.entry.raw}</pre>
            </div>
          </Disclosure.Content>
        </Disclosure.Root>
      </Show>
    </>
  )
}

// ── LogLine subcomponent ──

export function LogLine(props: { entry: LogEntry; timestamp: string; delta: string }) {
  const summary = createMemo(() => requestLogSummary(props.entry))
  return (
    <div class="log-line" data-source={props.entry.source}>
      <div class="log-line-head">
        <span class="log-source" data-source={props.entry.source}>
          {logSourceLabel(props.entry.source)}
        </span>
        <span class={`log-level log-level-${props.entry.level}`}>{props.entry.level.toUpperCase()}</span>
        <Show when={!!props.delta}>
          <span class="log-delta">{props.delta}</span>
        </Show>
        <Show when={!!props.entry.service}>
          <span class="log-service">{props.entry.service}</span>
        </Show>
        <span class="log-ts" title={props.entry.ts || undefined}>{props.timestamp}</span>
      </div>
      <div class="log-msg">{summary() ?? (props.entry.message || props.entry.raw)}</div>
      <LogEntryDetail entry={props.entry} requestSummary={summary()} />
    </div>
  )
}

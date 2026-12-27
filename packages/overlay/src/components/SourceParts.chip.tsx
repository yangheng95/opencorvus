import { Match, Show, Switch } from "solid-js"
import type { ConversationSourcePart } from "../utils/conversation-source"
import { isProjectImageRead } from "../utils/read-source-images"
import { pathWithForwardSeparators } from "../utils/server-path"
import { localeTag, t } from "../utils/i18n"
import { Icon } from "./ui/Icon"
import { Tooltip } from "./ui/Tooltip"
import { pauseAutoScrollForReading } from "../utils/dom-utils"
import {
  sourceLabel, sourceDetail, sourceWhitespacePath, sourceFileTitle, sourceFileCaption, sourceDirectory, sourceIcon,
  readableSourceUrlText,
} from "./SourceParts.labels"

/** Preserve the publisher's calendar day; authored date text carries its own precision. */
function sourcePublishedDate(value: string | undefined): string {
  if (!value) return ""
  const raw = value.trim()
  const day = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.exec(raw)?.[1]
  if (!day || !Number.isFinite(Date.parse(raw))) return raw
  const calendarDate = new Date(`${day}T00:00:00.000Z`)
  if (calendarDate.getUTCFullYear() < 1 || calendarDate.toISOString().slice(0, 10) !== day) return raw
  return new Intl.DateTimeFormat(localeTag(), { dateStyle: "medium", timeZone: "UTC" }).format(calendarDate)
}

function sourceProviderLabel(provider: string | undefined): string {
  if (provider === "opencorvus-webfetch") return t("chat.source_provider.webfetch")
  if (provider === "opencorvus-read") return t("chat.source_provider.read")
  if (provider === "opencorvus-search-code") return t("chat.source_provider.search_code")
  if (provider === "exa") return "Exa"
  return provider || ""
}

function SourceTooltipContent(props: { source: ConversationSourcePart; attachmentCaption: string }) {
  return (
    <Tooltip.Content class="msg-source-tooltip" data-ui="message-source-tooltip" data-source-type={props.source.type}>
      <strong>{sourceLabel(props.source)}</strong>
      <Show when={props.attachmentCaption}>{(caption) => <span>{caption()}</span>}</Show>
      <Show when={sourceDetail(props.source) !== sourceLabel(props.source)}>
        <span>{sourceDetail(props.source)}</span>
      </Show>
      <Show when={sourceWhitespacePath(props.source)}>
        {(path) => <span>{t("chat.source_whitespace_details", { path: path() })}</span>}
      </Show>
      <Show when={isProjectImageRead(props.source)}>
        <span>{t("chat.source_image_hint")}</span>
      </Show>
      <Show when={props.source.type === "source-file" && props.source.snippet}>
        {(snippet) => (
          <div class="msg-source-tooltip__preview">
            <span>{t("chat.source_excerpt")}</span>
            <pre>{snippet()}</pre>
          </div>
        )}
      </Show>
      <span>
        {[props.source.author, sourcePublishedDate(props.source.publishedAt), sourceProviderLabel(props.source.provider)].filter(Boolean).join(" · ")}
      </span>
    </Tooltip.Content>
  )
}

export function SourceChip(props: { openFile: () => Promise<void>; source: ConversationSourcePart; index: number; showIndex: boolean; omitDirectoryCaption: boolean; attachmentCaption: string }) {
  const label = () => sourceLabel(props.source)
  const fileTitle = () => sourceFileTitle(props.source) || label()
  const fileRange = () => {
    const range = props.source.range
    if (!range) return ""
    if (range.startColumn !== undefined && range.startColumn > 1) {
      return t("chat.source_line_column", { line: range.startLine, column: range.startColumn })
    }
    return range.startLine === range.endLine
      ? t("chat.source_line", { line: range.startLine })
      : t("chat.source_lines", { start: range.startLine, end: range.endLine })
  }
  const detail = () => sourceDetail(props.source)
  const whitespacePath = () => sourceWhitespacePath(props.source)
  const fileCaption = () => props.omitDirectoryCaption || props.attachmentCaption ? "" : sourceFileCaption(props.source).text
  const fileCaptionParts = () => {
    const text = fileCaption()
    const normalized = pathWithForwardSeparators(text, props.source.path || sourceDirectory())
    const end = normalized.endsWith("/") ? normalized.length - 2 : normalized.length - 1
    const separator = normalized.lastIndexOf("/", end)
    return { prefix: text.slice(0, separator + 1), tail: text.slice(separator + 1) }
  }
  const icon = () => sourceIcon(props.source)
  const location = () => {
    if (props.source.type !== "source-url" || !props.source.url) return ""
    try {
      const url = new URL(props.source.url)
      const fragment = readableSourceUrlText(url.hash)
      if (label() === url.host) return fragment
      return fragment ? `${url.host} · ${fragment}` : url.host
    } catch {
      return ""
    }
  }

  return (
    <Tooltip.Root openDelay={180} closeDelay={80} placement="top-start" gutter={7} fitViewport>
      <Switch>
        <Match when={props.source.type === "source-url" && props.source.url}>
          <Tooltip.Trigger
            as="a"
            class="msg-source-chip"
            href={props.source.url}
            data-browser-preview-url={props.source.url}
            aria-label={`${t("chat.source_open_web")}: ${[label(), location()].filter(Boolean).join(" · ")}`}
            onClick={(event) => pauseAutoScrollForReading(event.currentTarget)}
          >
            <Show when={props.showIndex}>
              <span class="msg-source-chip__index">{props.index + 1}</span>
            </Show>
            <Icon name={icon()} size="compact" />
            <span class="msg-source-chip__content">
              <span class="msg-source-chip__label">{label()}</span>
              <Show when={location()}>{(value) => <span class="msg-source-chip__detail">{value()}</span>}</Show>
            </span>
          </Tooltip.Trigger>
        </Match>
        <Match when={props.source.type === "source-file" && props.source.path}>
          <Tooltip.Trigger
            as="button"
            type="button"
            class="msg-source-chip"
            onClick={(event) => {
              pauseAutoScrollForReading(event.currentTarget)
              void props.openFile()
            }}
            aria-label={`${t(props.source.origin === "attachment" ? "chat.source_open_file" : "chat.source_open_current_file")}: ${[detail(), props.attachmentCaption, whitespacePath() && t("chat.source_whitespace_details", { path: whitespacePath() })].filter(Boolean).join(" · ")}`}
          >
            <Show when={props.showIndex && !props.attachmentCaption}>
              <span class="msg-source-chip__index">{props.index + 1}</span>
            </Show>
            <Icon name={icon()} size="compact" />
            <span class="msg-source-chip__content">
              <span class="msg-source-chip__file-title">
                <span class="msg-source-chip__label msg-source-chip__filename">{fileTitle()}</span>
                <Show when={fileRange()}>{(range) => <span class="msg-source-chip__range">{range()}</span>}</Show>
                <Show when={whitespacePath()}>
                  <span class="msg-source-chip__whitespace" aria-hidden="true">{t("chat.source_whitespace_badge")}</span>
                </Show>
              </span>
              <Show when={props.attachmentCaption}>
                {(caption) => <span class="msg-source-chip__reference">{caption()}</span>}
              </Show>
              <Show when={fileCaption()}>
                <span class="msg-source-chip__detail msg-source-chip__file-location">
                  <Show when={fileCaptionParts().prefix}>
                    {(prefix) => <span class="msg-source-chip__path-prefix">{prefix()}</span>}
                  </Show>
                  <span class="msg-source-chip__path-tail">{fileCaptionParts().tail}</span>
                </span>
              </Show>
            </span>
          </Tooltip.Trigger>
        </Match>
        <Match when={true}>
          <Tooltip.Trigger
            as="span"
            class="msg-source-chip"
            tabIndex={0}
            aria-label={label()}
          >
            <Show when={props.showIndex}>
              <span class="msg-source-chip__index">{props.index + 1}</span>
            </Show>
            <Icon name={icon()} size="compact" />
            <span class="msg-source-chip__label">{label()}</span>
          </Tooltip.Trigger>
        </Match>
      </Switch>
      <Tooltip.Portal>
        <SourceTooltipContent source={props.source} attachmentCaption={props.attachmentCaption} />
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

import { Show, createSignal, onCleanup } from "solid-js"
import { boardStore, selectedTaskDirectory } from "../store/board"
import { openFileReference, openSourceFileEditor } from "../services/file-workbench"
import { shortRelativePath } from "../utils/tool"
import { pathWithForwardSeparators } from "../utils/server-path"
import { t } from "../utils/i18n"
import { Icon, type IconName } from "./ui/Icon"
import { fileIconName } from "../utils/file-icon"
import { captureApiAuthority, isApiAuthorityCurrent } from "../services/api"
import { formatErrorDetails } from "../utils/error-details"
import { type ConversationSourcePart, conversationSourceIdentity, fileSourceLabel, fileSourceLocation } from "../utils/conversation-source"

export function sourceDirectory(): string {
  const source = boardStore.selectedSource
  return source?.directory?.trim() || selectedTaskDirectory().trim()
}

/** Decode visible international URL text without changing encoded ASCII structure. */
export function readableSourceUrlText(value: string): string {
  return value.replace(/(?:%[89a-f][0-9a-f])+/gi, (encoded) => {
    try {
      const decoded = decodeURIComponent(encoded)
      return /[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}]/u.test(decoded) ? encoded : decoded
    } catch (error) {
      // An invalid UTF-8 sequence retains its exact visible URL representation.
      if (error instanceof URIError) return encoded
      throw error
    }
  })
}

export function sourceFileTitle(source: ConversationSourcePart): string | undefined {
  if (source.origin === "attachment" && source.title) return source.title
  const title = source.title || ""
  const filePath = source.filename || source.path || title
  const syntax = source.path || sourceDirectory()
  const filename = pathWithForwardSeparators(filePath, syntax).split("/").filter(Boolean).at(-1)
  return title && !pathWithForwardSeparators(title, syntax).includes("/") ? title : filename
}

export function sourceLabel(source: ConversationSourcePart): string {
  if (source.type === "source-file") {
    const title = sourceFileTitle(source)
    if (title) return fileSourceLabel(fileSourceLocation(title, source.range), source.symbol)
  }
  if (source.type === "source-url" && source.url) {
    const title = source.title?.trim() || ""
    try {
      const url = new URL(source.url)
      if (title) {
        try {
          if (new URL(title).href !== url.href) return title
        } catch {
          return title
        }
      }
      return url.pathname === "/" && !url.search ? url.host : readableSourceUrlText(`${url.pathname}${url.search}`)
    } catch {
      return title || source.url
    }
  }
  if (source.title?.trim()) return source.title.trim()
  return source.filename || source.mediaType || t("chat.source_document")
}

export function sourceDetail(source: ConversationSourcePart): string {
  if (source.type === "source-url") return source.url || ""
  if (source.type === "source-file") {
    if (source.origin === "attachment") return sourceLabel(source)
    const path = shortRelativePath(source.path || "", sourceDirectory())
    return fileSourceLocation(path, source.range)
  }
  return source.filename || source.mediaType || ""
}

/** A display annotation; the original path remains the open/copy resource. */
export function sourceWhitespacePath(source: ConversationSourcePart): string {
  if (source.type !== "source-file") return ""
  const value =
    source.origin === "attachment"
      ? sourceFileTitle(source) || ""
      : pathWithForwardSeparators(shortRelativePath(source.path || "", sourceDirectory()), source.path || sourceDirectory())
  let annotated = false
  const readable = [...value]
    .map((character) => {
      if (character === " " || character.trim() !== "") return character
      annotated = true
      return `⟦U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟧`
    })
    .join("")
  return annotated ? readable : ""
}

export function sourceFileCaption(source: ConversationSourcePart): { kind: "attachment" | "location" | "directory"; text: string } {
  if (source.origin === "attachment") return { kind: "attachment", text: t("chat.source_attachment") }
  const relative = shortRelativePath(source.path || "", sourceDirectory())
  const location = pathWithForwardSeparators(relative, source.path || sourceDirectory())
  const separator = location.lastIndexOf("/")
  const filename = location.slice(separator + 1)
  // Keep the actual filename visible when a publisher supplies a custom title.
  if (fileSourceLocation(filename, source.range) !== sourceLabel(source)) {
    return { kind: "location", text: sourceDetail(source) }
  }
  return { kind: "directory", text: location.slice(0, separator + 1) }
}

export function repeatsFileDirectory(source: ConversationSourcePart, previous: ConversationSourcePart | undefined): boolean {
  if (source.type !== "source-file" || previous?.type !== "source-file" || !source.path || source.path !== previous.path) {
    return false
  }
  const caption = sourceFileCaption(source)
  const previousCaption = sourceFileCaption(previous)
  return caption.kind === "directory" && previousCaption.kind === "directory" && caption.text === previousCaption.text
}

export function sourceIcon(source: ConversationSourcePart): IconName {
  if (source.type === "source-url") return "web-search"
  if (source.type === "source-file") return fileIconName(source.path || source.filename || source.title, source.mediaType)
  return "channel-link"
}

export function SourceSearchContext(props: { source: ConversationSourcePart }) {
  return (
    <span class="conversation-search-hit__source">
      <span class="conversation-search-hit__source-title">
        <Icon name={sourceIcon(props.source)} size="compact" />
        <strong>{sourceLabel(props.source)}</strong>
      </span>
      <Show when={sourceDetail(props.source) && sourceDetail(props.source) !== sourceLabel(props.source)}>
        <span class="conversation-search-hit__source-location">{sourceDetail(props.source)}</span>
      </Show>
    </span>
  )
}

export function createSourceFileAction(currentSource: () => ConversationSourcePart) {
  const [failure, setFailure] = createSignal<{ current: () => boolean; details: string }>()
  let revision = 0
  onCleanup(() => { revision++ })

  async function open() {
    const source = currentSource()
    const identity = conversationSourceIdentity(source)
    const request = ++revision
    const authority = captureApiAuthority()
    const epoch = boardStore.selectEpoch
    const directory = sourceDirectory()
    const current = () => request === revision && isApiAuthorityCurrent(authority) &&
      boardStore.selectEpoch === epoch && sourceDirectory() === directory &&
      conversationSourceIdentity(currentSource()) === identity
    setFailure(undefined)
    if (!directory || !source.path) {
      setFailure({ current, details: "" })
      return
    }
    try {
      const scope = { directory, authority }
      const opened = source.origin === "attachment"
        ? await openSourceFileEditor(source.path, scope, source.range, source.title)
        : await openFileReference(source.path, scope, source.range)
      if (!opened && current()) setFailure({ current, details: "" })
    } catch (error) {
      if (!current() || (error instanceof DOMException && error.name === "AbortError")) return
      setFailure({ current, details: formatErrorDetails(error) })
    }
  }

  return { open, failure: () => failure()?.current() ? failure() : undefined }
}

import { createEffect, createMemo, createResource, createSignal, onCleanup, Show } from "solid-js"
import { attachmentNameFromUrl, type ArtifactSpaceSort } from "@opencorvus-ai/transport-protocol"
import type { ArtifactSpaceItem } from "../services/artifact-space"
import {
  artifactSpaceCategoryIcon,
  artifactSpaceProjectDisplayName,
  artifactSpaceSubtitle,
  artifactSpaceCategoryLabelKey,
  artifactSpaceFormatBadge,
  artifactSpaceThumbnailUrl,
} from "../services/artifact-space"
import {
  captureApiAuthority,
  fetchResourceAsObjectUrl,
  isApiAuthorityCurrent,
} from "../services/api"
import { artifactByteCount } from "./ConversationArtifactInspector"
import { Button } from "./ui/Button"
import { Icon } from "./ui/Icon"
import { fullStampWithRelative, shortStamp } from "../utils/time"
import { useNowTick } from "../services/clock"
import { formatLocalizedSessionTitle } from "../utils/session-title"
import { t } from "../utils/i18n"

function SpaceCardCover(props: { item: ArtifactSpaceItem; compact?: boolean }) {
  let hostRef: HTMLDivElement | undefined
  let controller: AbortController | undefined
  let disposed = false
  onCleanup(() => {
    disposed = true
    controller?.abort()
  })

  const thumbUrl = createMemo(() => {
    const url = props.item.coverUrl
    return url && attachmentNameFromUrl(url)?.projectID === props.item.projectID ? artifactSpaceThumbnailUrl(url) : null
  })
  const [visible, setVisible] = createSignal(false)

  createEffect(() => {
    const url = thumbUrl()
    if (!url || visible() || !hostRef) return
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        if (!disposed) setVisible(true)
        observer.disconnect()
      },
      { rootMargin: "240px" },
    )
    observer.observe(hostRef)
    onCleanup(() => observer.disconnect())
  })

  const fetchSource = createMemo(() => {
    const url = thumbUrl()
    if (!url || !visible()) return null
    return { itemID: props.item.id, url, authority: captureApiAuthority() }
  })

  const [decodedCover] = createResource(fetchSource, async (source) => {
    controller?.abort()
    const next = new AbortController()
    controller = next
    try {
      const image = new Image()
      image.className = "artifact-space-card__cover-image"
      image.decoding = "async"
      image.src = await fetchResourceAsObjectUrl(source.url, { signal: next.signal, authority: source.authority })
      await image.decode()
      return { source, image }
    } finally {
      if (controller === next) controller = undefined
    }
  })

  const resolvedImage = createMemo(() => {
    const current = fetchSource()
    if (!current || decodedCover.loading || decodedCover.error) return null
    const loaded = decodedCover()
    return loaded?.source === current && isApiAuthorityCurrent(current.authority) ? loaded.image : null
  })
  createEffect(() => {
    const image = resolvedImage()
    if (image) image.alt = props.item.title
  })

  const formatBadge = () => artifactSpaceFormatBadge(props.item)

  return (
    <div
      ref={hostRef}
      class={props.compact ? "artifact-space-row__thumb" : "artifact-space-card__cover"}
      data-category={props.item.category}
      data-has-image={String(Boolean(resolvedImage()))}
    >
      <Show
        when={resolvedImage()}
        fallback={
          <div class="artifact-space-card__cover-fallback">
            <span class="artifact-space-card__cover-icon" aria-hidden="true">
              <Icon name={artifactSpaceCategoryIcon(props.item.category)} size={props.compact ? "medium" : "large"} />
            </span>
            <Show when={!props.compact}>
              <span class="artifact-space-card__format-pill">{formatBadge()}</span>
              <Show when={artifactSpaceSubtitle(props.item)}>
                {(subtitle) => <p class="artifact-space-card__cover-excerpt">{subtitle()}</p>}
              </Show>
            </Show>
          </div>
        }
      >
        {(image) => (
          <>
            {image()}
            <Show when={!props.compact}>
              <span class="artifact-space-card__format-pill artifact-space-card__format-pill--overlay">
                {formatBadge()}
              </span>
            </Show>
          </>
        )}
      </Show>
    </div>
  )
}

interface ArtifactSpaceCardProps {
  item: ArtifactSpaceItem
  layout: "grid" | "list"
  sort?: ArtifactSpaceSort
  selected: boolean
  pinBusy: boolean
  downloadBusy: boolean
  pinDisambiguator?: string
  onSelect: (item: ArtifactSpaceItem) => void
  onTogglePin: (item: ArtifactSpaceItem) => void
  onDownload: (item: ArtifactSpaceItem) => void
  onJumpToSource: (item: ArtifactSpaceItem) => void
}

export function ArtifactSpaceCard(props: ArtifactSpaceCardProps) {
  const now = useNowTick(15_000)
  const canDownload = () =>
    Boolean(props.item.sourceDownload || props.item.locator.kind === "session_file" || props.item.locator.kind === "task_resource")

  const displayTime = () => (props.sort === "updated" ? props.item.timeUpdated : props.item.timeCreated)
  const displayTimeTitle = () =>
    props.sort === "updated"
      ? t("memory.updated", { value: fullStampWithRelative(props.item.timeUpdated, now()) })
      : t("memory.created", { value: fullStampWithRelative(props.item.timeCreated, now()) })

  const ownerTitle = () => formatLocalizedSessionTitle(props.item.ownerTitle)
  const projectLabel = () => artifactSpaceProjectDisplayName(props.item.directory, props.item.projectName)

  const forkCopyLabel = () => {
    if (!props.item.isForkCopy) return null
    return props.item.sessionID && props.item.sessionID !== props.item.ownerID
      ? t("side_chat.title")
      : t("chat.git.branch")
  }

  const metaLine = () => {
    const parts = [projectLabel(), ownerTitle(), forkCopyLabel(), artifactSpaceSubtitle(props.item)]
    if (props.item.byteSize !== null && props.item.byteSize > 0) {
      parts.push(artifactByteCount(props.item.byteSize))
    }
    return parts.filter(Boolean).join(" · ")
  }

  const pinActionAriaLabel = createMemo(() => {
    const action = t(props.item.pinned ? "space.action.unpin" : "space.action.pin")
    const qualifiers = [
      ownerTitle(),
      forkCopyLabel(),
      props.item.archived !== null ? t("space.badge.archived") : null,
      props.pinDisambiguator ? artifactSpaceSubtitle(props.item) : null,
      props.pinDisambiguator ?? null,
    ].filter((value): value is string => Boolean(value && value !== props.item.title))
    return qualifiers.length > 0
      ? `${action}: ${props.item.title} (${qualifiers.join(" · ")})`
      : `${action}: ${props.item.title}`
  })

  return (
    <Show
      when={props.layout === "list"}
      fallback={
        <article
          class="artifact-space-card"
          data-ui="artifact-space-item"
          data-entry-id={props.item.id}
          data-category={props.item.category}
          data-selected={props.selected ? "true" : undefined}
          data-pinned={props.item.pinned ? "true" : undefined}
          data-fork-copy={props.item.isForkCopy ? "true" : undefined}
        >
          <div class="artifact-space-card__floating-actions">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              class="artifact-space-card__pin-btn"
              data-pinned={props.item.pinned ? "true" : undefined}
              aria-pressed={props.item.pinned}
              aria-disabled={props.pinBusy || undefined}
              title={t(props.item.pinned ? "space.action.unpin" : "space.action.pin")}
              aria-label={pinActionAriaLabel()}
              onClick={(event) => {
                event.stopPropagation()
                if (!props.pinBusy) props.onTogglePin(props.item)
              }}
            >
              <Icon name="pin" size="compact" />
            </Button>
          </div>
          <button
            type="button"
            class="artifact-space-card__trigger"
            aria-pressed={props.selected}
            onClick={() => props.onSelect(props.item)}
          >
            <SpaceCardCover item={props.item} />
            <div class="artifact-space-card__body">
              <div class="artifact-space-card__title-row">
                <strong
                  title={props.pinDisambiguator ? `${props.item.title} ${props.pinDisambiguator}` : props.item.title}
                >
                  <span class="artifact-space-card__title-base">{props.item.title}</span>
                  <Show when={props.pinDisambiguator}>
                    {(suffix) => (
                      <>
                        {" "}
                        <span class="artifact-space-card__title-suffix">{suffix()}</span>
                      </>
                    )}
                  </Show>
                </strong>
              </div>
              <div class="artifact-space-card__meta-row" title={metaLine()}>
                <span class="artifact-space-card__project">{projectLabel()}</span>
                <span aria-hidden="true">·</span>
                <span class="artifact-space-card__owner">{ownerTitle()}</span>
              </div>
              <div class="artifact-space-card__footer">
                <span class="artifact-space-badge">{t(artifactSpaceCategoryLabelKey(props.item.category))}</span>
                <Show when={forkCopyLabel()}>
                  {(label) => (
                    <span class="artifact-space-badge artifact-space-badge--muted" data-ui="space-fork-badge">
                      {label()}
                    </span>
                  )}
                </Show>
                <Show when={props.item.archived !== null}>
                  <span class="artifact-space-badge artifact-space-badge--muted">{t("space.badge.archived")}</span>
                </Show>
                <time
                  class="artifact-space-card__time"
                  datetime={new Date(displayTime()).toISOString()}
                  title={displayTimeTitle()}
                >
                  {shortStamp(displayTime())}
                </time>
              </div>
            </div>
          </button>
        </article>
      }
    >
      <article
        class="artifact-space-row"
        data-ui="artifact-space-item"
        data-entry-id={props.item.id}
        data-category={props.item.category}
        data-selected={props.selected ? "true" : undefined}
        data-pinned={props.item.pinned ? "true" : undefined}
      >
        <button
          type="button"
          class="artifact-space-row__main"
          aria-pressed={props.selected}
          onClick={() => props.onSelect(props.item)}
        >
          <SpaceCardCover item={props.item} compact />
          <div class="artifact-space-row__copy">
            <div class="artifact-space-row__title-line">
              <strong
                title={props.pinDisambiguator ? `${props.item.title} ${props.pinDisambiguator}` : props.item.title}
              >
                <span class="artifact-space-row__title-base">{props.item.title}</span>
                <Show when={props.pinDisambiguator}>
                  {(suffix) => (
                    <>
                      {" "}
                      <span class="artifact-space-row__title-suffix">{suffix()}</span>
                    </>
                  )}
                </Show>
              </strong>
              <span class="artifact-space-badge">{t(artifactSpaceCategoryLabelKey(props.item.category))}</span>
              <Show when={props.item.sourceKind === "work_office"}>
                <span class="artifact-space-badge artifact-space-badge--office">{artifactSpaceFormatBadge(props.item)}</span>
              </Show>
              <Show when={forkCopyLabel()}>
                {(label) => (
                  <span class="artifact-space-badge artifact-space-badge--muted" data-ui="space-fork-badge">
                    {label()}
                  </span>
                )}
              </Show>
              <Show when={props.item.archived !== null}>
                <span class="artifact-space-badge artifact-space-badge--muted">{t("space.badge.archived")}</span>
              </Show>
            </div>
            <div class="artifact-space-row__meta" title={metaLine()}>
              <span>{metaLine()}</span>
            </div>
          </div>
          <time
            class="artifact-space-row__time"
            datetime={new Date(displayTime()).toISOString()}
            title={displayTimeTitle()}
          >
            {shortStamp(displayTime())}
          </time>
        </button>
        <div class="artifact-space-row__actions">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            class="artifact-space-action-pin"
            data-pinned={props.item.pinned ? "true" : undefined}
            aria-pressed={props.item.pinned}
            aria-disabled={props.pinBusy || undefined}
            title={t(props.item.pinned ? "space.action.unpin" : "space.action.pin")}
            aria-label={pinActionAriaLabel()}
            onClick={() => {
              if (!props.pinBusy) props.onTogglePin(props.item)
            }}
          >
            <Icon name="pin" size="compact" />
          </Button>
          <Show when={canDownload()}>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              aria-disabled={props.downloadBusy || undefined}
              title={t("space.action.download")}
              aria-label={`${t("space.action.download")}: ${props.pinDisambiguator ? `${props.item.title} ${props.pinDisambiguator}` : props.item.title}`}
              onClick={() => {
                if (!props.downloadBusy) props.onDownload(props.item)
              }}
            >
              <Icon name={props.downloadBusy ? "loading" : "download"} size="compact" />
            </Button>
          </Show>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tone="neutral"
            title={t("space.action.jump_to_source")}
            aria-label={`${t("space.action.jump_to_source")}: ${props.pinDisambiguator ? `${props.item.title} ${props.pinDisambiguator} · ${ownerTitle()}` : ownerTitle()}`}
            onClick={() => props.onJumpToSource(props.item)}
          >
            <Icon name="arrow-up-right" size="compact" />
          </Button>
        </div>
      </article>
    </Show>
  )
}

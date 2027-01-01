import { createEffect, createMemo, createResource, createSignal, For, lazy, on, onCleanup, Show, Suspense, untrack } from "solid-js"
import { filterZipMembers } from "../services/zip-archive"
import { assertZipPreviewSize, readZipDirectory, readZipMember, zipMemberPreviewMime, ZIP_PREVIEW_LIMITS, ZipPreviewError, type ZipDirectory, type ZipMember } from "@opencorvus-ai/util/zip-archive"
import { formatErrorDetails } from "../utils/error-details"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Disclosure } from "./ui/Disclosure"
import { Feedback } from "./ui/Feedback"
import { SearchField } from "./ui/SearchField"
import { Dialog } from "./ui/Dialog"
import { createResourceTextRead, ResourceTextDownload, ResourceTextPreview } from "./ResourceTextPreview"
import { DownloadLink } from "./OriginalFileDownload"
import { PreviewableImage } from "./ImagePreview"
import { closeImagePreview, imagePreviewState } from "../services/image-preview"
import { randomUUID } from "../utils/random-id"

const PdfPreview = lazy(async () => ({ default: (await import("./PdfPreview")).PdfPreview }))

export interface ZipPreviewSource {
  size?: number
  read(signal: AbortSignal): Promise<Blob>
}

type AcceptedZip = { blob: Blob; directory: ZipDirectory; readingID: string }

export function ZipPreview(props: {
  name: string
  source: ZipPreviewSource
  defaultOpen?: boolean
  revealMember?: Pick<ZipMember, "index" | "path">
}) {
  const [open, setOpen] = createSignal(Boolean(props.defaultOpen))
  const [archive, setArchive] = createSignal<AcceptedZip>()
  const directory = () => archive()?.directory
  const [selected, setSelected] = createSignal<{ archive: AcceptedZip; member: ZipMember; trigger: HTMLElement; source: ZipPreviewSource }>()
  const [memberOpen, setMemberOpen] = createSignal(false)
  const [failure, setFailure] = createSignal<unknown>()
  const [loading, setLoading] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const filtered = createMemo(() => filterZipMembers(directory()?.entries ?? [], query()))
  const duplicates = createMemo(() => {
    const counts = new Map<string, number>()
    for (const entry of directory()?.entries ?? []) counts.set(entry.path, (counts.get(entry.path) ?? 0) + 1)
    return counts
  })
  let controller: AbortController | undefined
  let members: HTMLDivElement | undefined
  let trigger: HTMLElement | undefined
  const retire = () => { controller?.abort(); controller = undefined; setLoading(false); setMemberOpen(false); setSelected(undefined); setArchive(undefined) }
  createEffect(on([() => props.source, () => Boolean(props.defaultOpen), () => props.revealMember], ([source, auto, request], previous) => {
    if (!request && previous && previous[0] === source && previous[1] === auto) return
    retire()
    setFailure(undefined)
    const startOpen = auto || !!request
    setOpen(startOpen)
    setQuery("")
    if (startOpen) untrack(() => void read(undefined, request))
  }))
  onCleanup(retire)
  const bytes = (value: number) => new Intl.NumberFormat(localeTag(), { style: "unit", unit: "byte", unitDisplay: "long" }).format(value)
  const count = (value: number) => new Intl.NumberFormat(localeTag()).format(value)
  function selectMember(archive: AcceptedZip, member: ZipMember, origin: HTMLElement) {
    setSelected({ archive, member, trigger: origin, source: props.source })
    setMemberOpen(true)
  }
  async function read(retryOrigin?: HTMLButtonElement, request?: typeof props.revealMember) {
    if (loading()) return
    const source = props.source
    const action = new AbortController()
    controller = action
    const owns = () => controller === action && props.source === source && !action.signal.aborted
    setLoading(true)
    try {
      assertZipPreviewSize(source.size)
      const blob = await source.read(action.signal)
      const value = await readZipDirectory(blob, action.signal)
      if (owns()) {
        const restoreFocus = retryOrigin && document.activeElement === retryOrigin
        const accepted = { blob, directory: value, readingID: randomUUID() }
        setArchive(accepted)
        setFailure(undefined)
        if (request && props.revealMember === request && trigger?.isConnected) {
          const member = value.entries[request.index]
          if (!member || member.path !== request.path || !zipMemberPreviewMime(member)) {
            throw new ZipPreviewError("MEMBER_CHANGED")
          }
          selectMember(accepted, member, trigger)
          return
        }
        if (restoreFocus) queueMicrotask(() => {
          if (props.source === source && !action.signal.aborted &&
              (document.activeElement === retryOrigin || (!retryOrigin.isConnected && document.activeElement === document.body))) {
            (members?.isConnected ? members : trigger)?.focus({ preventScroll: true })
          }
        })
      }
    } catch (error) {
      if (owns()) setFailure(error)
    } finally {
      if (controller === action) { controller = undefined; setLoading(false) }
    }
  }
  const failureLabel = () => {
    const error = failure()
    if (error instanceof ZipPreviewError) {
      if (error.code === "ARCHIVE_BYTES_LIMIT") return t("zip_preview.bytes_limit", { size: bytes(ZIP_PREVIEW_LIMITS.bytes) })
      if (error.code === "ENTRY_COUNT_LIMIT") return t("zip_preview.entries_limit", { count: count(ZIP_PREVIEW_LIMITS.entries) })
    }
    return t("zip_preview.failed", { name: props.name })
  }
  return (
    <><Disclosure.Root class="zip-preview" open={open()} onOpenChange={(value) => {
      setOpen(value)
      if (value && !directory() && !failure()) void read()
      if (!value) retire()
    }}>
      <Disclosure.Trigger ref={trigger}>{t("zip_preview.open_named", { name: props.name })}</Disclosure.Trigger>
      <Disclosure.Content>
        <Show when={open()}>
          <p class="zip-preview__note">{t("zip_preview.metadata_hint")}</p>
          <Show when={loading()}><div role="status">{t("common.loading")}</div></Show>
          <Show when={failure()}>
            {(error) => <Feedback tone="error" details={formatErrorDetails(error())} actions={
              <Button type="button" variant="outline" size="sm" tone="neutral"
                aria-disabled={loading() || undefined} aria-busy={loading() || undefined}
                aria-label={`${t("file.retry_preview")}: ${props.name}`} onClick={(event) => void read(event.currentTarget, props.revealMember)}>
                {t(loading() ? "common.retrying" : "file.retry_preview")}
              </Button>
            }>{failureLabel()}</Feedback>}
          </Show>
          <Show when={directory()}>{(value) => <>
            <p>{value().logicalDirectories !== value().directories
              ? t("zip_preview.summary_with_paths", {
                  files: count(value().files),
                  folders: count(value().directories),
                  paths: count(value().logicalDirectories),
                  size: bytes(value().bytes),
                })
              : t("zip_preview.summary", {
                  files: count(value().files),
                  folders: count(value().directories),
                  size: bytes(value().bytes),
                })}</p>
            <Show when={value().entries.length} fallback={<p>{t("zip_preview.empty")}</p>}>
              <SearchField class="zip-preview__search" size="sm" clearable value={query()}
                placeholder={t("zip_preview.search_placeholder")}
                ariaLabel={t("zip_preview.search_named", { name: props.name })}
                onValueChange={setQuery} />
              <p role="status" aria-live="polite">{t("zip_preview.matches", { matches: count(filtered().length), total: count(value().entries.length) })}</p>
              <Show when={filtered().length} fallback={<p>{t("zip_preview.no_matches", { query: query().trim() })}</p>}>
              <div ref={members} class="zip-preview__members" tabIndex={0} role="region" aria-label={t("zip_preview.members_named", { name: props.name })}>
                <table>
                  <thead><tr><th scope="col">{t("zip_preview.path")}</th><th scope="col">{t("zip_preview.size")}</th></tr></thead>
                  <tbody><For each={filtered()}>{(entry) => <tr>
                    <td><Show when={zipMemberPreviewMime(entry)} fallback={<span class="zip-preview__path">{entry.path}</span>}>
                      <Button type="button" variant="ghost" size="sm" tone="neutral" class="zip-preview__member"
                        aria-label={t("zip_preview.read_named", { name: entry.path, position: count(entry.index + 1) })}
                        onClick={(event) => selectMember(archive()!, entry, event.currentTarget)}>
                        {entry.path}
                      </Button>
                    </Show>
                      <Show when={(duplicates().get(entry.path) ?? 0) > 1}><span class="zip-preview__flag">{t("zip_preview.position", { position: count(entry.index + 1) })}</span></Show>
                      <Show when={entry.directory}><span class="zip-preview__flag">{t("zip_preview.folder")}</span></Show>
                      <Show when={entry.encrypted}><span class="zip-preview__flag">{t("zip_preview.encrypted")}</span></Show>
                    </td><td>{bytes(entry.bytes)}</td>
                  </tr>}</For></tbody>
                </table>
              </div>
              </Show>
            </Show>
          </>}</Show>
        </Show>
      </Disclosure.Content>
    </Disclosure.Root>
    <Show when={selected()} keyed>{(selection) => <ZipMemberPreview open={memberOpen()} blob={selection.archive.blob} member={selection.member}
      readingKey={JSON.stringify(["zip-member", selection.archive.readingID, selection.member.index])}
      returnFocusTarget={() => props.source === selection.source && archive() === selection.archive ? selection.trigger : null}
      onClose={() => setMemberOpen(false)} />}</Show></>
  )
}

function ZipMemberPreview(props: { open: boolean; blob: Blob; member: ZipMember; readingKey: string; returnFocusTarget: () => HTMLElement | null; onClose: () => void }) {
  let controller: AbortController | undefined
  onCleanup(() => controller?.abort())
  const [member, { refetch, mutate }] = createResource(() => props.open ? props.member : undefined, async () => {
    controller?.abort()
    const active = new AbortController()
    controller = active
    try {
      return await readZipMember(props.blob, props.member, active.signal)
    } catch (error) {
      if (active.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return undefined
      throw error
    } finally {
      if (controller === active) controller = undefined
    }
  })
  createEffect(() => { if (!props.open) { controller?.abort(); mutate(undefined) } })
  const binaryPreview = createMemo(() => {
    const blob = props.open && member.state === "ready" ? member() : undefined
    if (!blob || (blob.type !== "application/pdf" && !blob.type.startsWith("image/"))) return undefined
    const href = URL.createObjectURL(blob)
    onCleanup(() => untrack(() => {
      if (imagePreviewState().src === href) closeImagePreview()
      URL.revokeObjectURL(href)
    }))
    return { href, mime: blob.type }
  })
  const textRead = createResourceTextRead(() => props.open && member.state === "ready" && member() && !binaryPreview()
    ? { blob: member()!, mime: member()!.type, readingKey: props.readingKey } : undefined)
  const filename = () => props.member.path.split("/").pop()!
  const label = () => t("zip_preview.read_named", { name: props.member.path, position: new Intl.NumberFormat(localeTag()).format(props.member.index + 1) })
  return <Dialog open={props.open} wide class="attachment-preview-dialog" formClass="attachment-preview-dialog__frame" title={label()}
    returnFocusTarget={props.returnFocusTarget} onClose={props.onClose}
    footer={<><Show when={binaryPreview()} fallback={<ResourceTextDownload read={textRead} filename={filename()} label={props.member.path} />}>
      {(source) => <DownloadLink href={source().href} blob={member()} name={filename()} displayLabel={props.member.path} />}
    </Show>
      <Button type="button" variant="outline" size="md" tone="neutral" onClick={props.onClose}>{t("common.close")}</Button></>}>
    <div class="attachment-preview-dialog__body">
      <Show when={!member.error} fallback={<Feedback tone="error" details={formatErrorDetails(member.error)} actions={
        <Button type="button" variant="outline" size="sm" tone="neutral" aria-disabled={member.loading || undefined}
          aria-busy={member.loading || undefined}
          aria-label={`${t("file.retry_preview")}: ${props.member.path}`} onClick={() => { if (!member.loading) void refetch() }}>{t(member.loading ? "common.retrying" : "file.retry_preview")}</Button>
      }>{member.error instanceof ZipPreviewError && member.error.code === "MEMBER_BYTES_LIMIT"
        ? t("zip_preview.member_bytes_limit", { size: new Intl.NumberFormat(localeTag(), { style: "unit", unit: "byte", unitDisplay: "long" }).format(ZIP_PREVIEW_LIMITS.memberBytes) })
        : t("file.load_failed", { name: props.member.path })}</Feedback>}>
        <Show when={member.state === "ready"} fallback={<div role="status">{t("artifact.file.loading_text")}</div>}>
          <Show when={binaryPreview()} fallback={<ResourceTextPreview read={textRead} filename={props.member.path} label={props.member.path} />}>
            {(source) => <Show when={source().mime === "application/pdf"} fallback={
              <PreviewableImage src={source().href} alt={props.member.path} filename={filename()} />
            }>
              <Suspense fallback={<div role="status">{t("common.loading")}</div>}>
                <PdfPreview url={source().href} label={props.member.path} filename={filename()} />
              </Suspense>
            </Show>}
          </Show>
        </Show>
      </Show>
    </div>
  </Dialog>
}

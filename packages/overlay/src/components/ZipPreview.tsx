import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { assertZipPreviewSize, filterZipMembers, readZipDirectory, ZIP_PREVIEW_LIMITS, ZipPreviewError, type ZipDirectory } from "../services/zip-archive"
import { formatErrorDetails } from "../utils/error-details"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Disclosure } from "./ui/Disclosure"
import { Feedback } from "./ui/Feedback"
import { SearchField } from "./ui/SearchField"

export interface ZipPreviewSource {
  size?: number
  read(signal: AbortSignal): Promise<Blob>
}

export function ZipPreview(props: { name: string; source: ZipPreviewSource }) {
  const [open, setOpen] = createSignal(false)
  const [directory, setDirectory] = createSignal<ZipDirectory>()
  const [failure, setFailure] = createSignal<unknown>()
  const [loading, setLoading] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const filtered = createMemo(() => filterZipMembers(directory()?.entries ?? [], query()))
  let controller: AbortController | undefined
  let members: HTMLDivElement | undefined
  let trigger: HTMLElement | undefined
  const retire = () => { controller?.abort(); controller = undefined; setLoading(false) }
  createEffect(() => {
    props.source
    retire()
    setDirectory(undefined)
    setFailure(undefined)
    setOpen(false)
    setQuery("")
  })
  onCleanup(retire)
  const bytes = (value: number) => new Intl.NumberFormat(localeTag(), { style: "unit", unit: "byte", unitDisplay: "long" }).format(value)
  const count = (value: number) => new Intl.NumberFormat(localeTag()).format(value)
  async function read(retryOrigin?: HTMLButtonElement) {
    if (loading()) return
    const source = props.source
    const action = new AbortController()
    controller = action
    const owns = () => controller === action && props.source === source && !action.signal.aborted
    setLoading(true)
    try {
      assertZipPreviewSize(source.size)
      const value = await readZipDirectory(await source.read(action.signal), action.signal)
      if (owns()) {
        const restoreFocus = retryOrigin && document.activeElement === retryOrigin
        setDirectory(value)
        setFailure(undefined)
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
    <Disclosure.Root class="zip-preview" open={open()} onOpenChange={(value) => {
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
                aria-label={`${t("file.retry_preview")}: ${props.name}`} onClick={(event) => void read(event.currentTarget)}>
                {t(loading() ? "common.retrying" : "file.retry_preview")}
              </Button>
            }>{failureLabel()}</Feedback>}
          </Show>
          <Show when={directory()}>{(value) => <>
            <p>{t("zip_preview.summary", { files: count(value().files), folders: count(value().directories), size: bytes(value().bytes) })}</p>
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
                    <td><span class="zip-preview__path">{entry.path}</span>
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
  )
}

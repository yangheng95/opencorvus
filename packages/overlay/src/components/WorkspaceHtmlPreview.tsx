import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { openFileReference, selectedFileTarget, type FileContent, type FileEditorTarget } from "../services/file-workbench"
import { openImagePreview } from "../services/image-preview"
import {
  PROJECT_PAGE_LINK,
  PROJECT_RESOURCE_PORT,
  UNAVAILABLE_IMAGE,
  ProjectAssetError,
  previewDocument,
  projectHtml,
  type ProjectMarkup,
} from "../services/project-html"
import { formatErrorDetails } from "../utils/error-details"
import type { ScriptImageKey } from "../utils/project-modules"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"

export function WorkspaceHtmlPreview(props: {
  title: string
  draft: string
  target: FileEditorTarget
  authority: ApiAuthority
  refresh: number
  paths: Set<string>
  read: (target: FileEditorTarget, authority: ApiAuthority, signal: AbortSignal) => Promise<FileContent | null>
}) {
  const [document, setDocument] = createSignal<string>()
  const [failure, setFailure] = createSignal<{ names: string[]; cause: unknown }>()
  const [retry, setRetry] = createSignal(0)
  let owner: FileEditorTarget | undefined
  let frame: HTMLIFrameElement | undefined
  let displayed: ProjectMarkup | undefined
  let revision = 0
  let channel: MessagePort | undefined
  let requestImage: ((index: ScriptImageKey) => void) | undefined
  let reportMissing: (() => void) | undefined
  const requested = new Map<ScriptImageKey, { value: string; error?: ProjectAssetError } | undefined>()

  function replaceDocument(page?: ProjectMarkup) {
    channel?.close()
    channel = undefined
    requested.clear()
    displayed = page
    revision++
    setDocument(page && previewDocument(page, revision))
  }

  function present(page: ProjectMarkup) {
    const previous = displayed
    // Script bodies and the module graph are part of the literals. Equal
    // literals imply the same sorted file and directory indices.
    if (previous && previous.literals.length === page.literals.length &&
        previous.literals.every((text, i) => text === page.literals[i])) {
      const changes = page.resources.flatMap(({ value }, i) => {
        const old = previous.resources[i]!.value
        return value === old ? [] : [[i, old, value]]
      })
      if (!changes.length) return
      if (channel) {
        channel.postMessage(changes)
        displayed = page
        return
      }
    }
    replaceDocument(page)
  }

  const connect = (event: MessageEvent) => {
    if (!frame?.isConnected || event.source !== frame.contentWindow || event.origin !== "null" ||
        event.data?.type !== PROJECT_RESOURCE_PORT || event.data.revision !== revision ||
        !(displayed?.resources.length || displayed?.images) || channel || event.ports.length !== 1) return
    const port = event.ports[0]!
    channel = port
    port.onmessage = ({ data }) => {
      if (channel !== port) return
      if (data === "retired") {
        port.close()
        channel = undefined
        requested.clear()
      } else if (requested.has(data?.release)) {
        const entry = requested.get(data.release)
        requested.delete(data.release)
        if (entry?.error) reportMissing?.()
      } else if (requested.has(data?.preview)) {
        const source = selectedFileTarget()
        const image = requested.get(data.preview)
        const file = displayed?.images?.resolve(data.preview)
        if (!image || image.error || !file || !frame?.isConnected || frame.ownerDocument.activeElement !== frame ||
            !isApiAuthorityCurrent(props.authority) || source?.directory !== owner?.directory || source?.path !== owner?.path) return
        const filename = file.path.split("/").at(-1)!
        openImagePreview({ src: image.value, alt: filename, filename, returnFocusTarget: () => channel === port ? frame ?? null : null })
      } else if ((typeof data === "string" || typeof data === "number") && !requested.has(data)) {
        // A template can match syntactically yet fail path validation after
        // decoding. Finish that image request without reading a project file.
        if (!displayed?.images?.resolve(data)) {
          port.postMessage({ image: data, value: UNAVAILABLE_IMAGE })
          return
        }
        requested.set(data, undefined)
        requestImage?.(data)
      }
    }
  }
  window.addEventListener("message", connect)
  onCleanup(() => {
    window.removeEventListener("message", connect)
    channel?.close()
    channel = undefined
  })

  createEffect(() => {
    const { target, authority, draft, paths } = props
    props.refresh
    retry()
    const controller = new AbortController()
    const { signal } = controller
    onCleanup(() => {
      requestImage = undefined
      reportMissing = undefined
      controller.abort()
      paths.clear()
    })
    if (target.directory !== owner?.directory || target.path !== owner.path) replaceDocument()
    owner = target
    setFailure(undefined)
    if (target.sourceAbsolutePath || target.attachment) {
      if (displayed) replaceDocument()
      setDocument(draft)
      return
    }
    const current = () => !signal.aborted && isApiAuthorityCurrent(authority)
    let pages: string[] = []
    const navigate = (event: MessageEvent) => {
      if (!current() || !frame?.isConnected || frame.ownerDocument.activeElement !== frame ||
          event.source !== frame.contentWindow || event.origin !== "null" ||
          event.data?.type !== PROJECT_PAGE_LINK || !Number.isSafeInteger(event.data.index)) return
      const path = pages[event.data.index]
      const source = selectedFileTarget()
      if (!path || !source || source.path !== target.path || source.directory !== target.directory) return
      void openFileReference(path, { directory: target.directory, authority }, undefined, { target: source })
        .catch(cause => { if (current()) setFailure({ names: [path], cause }) })
    }
    onCleanup(() => window.removeEventListener("message", navigate))
    void projectHtml({
      html: draft,
      directory: target.directory,
      path: target.path,
      read: async (path) => {
        signal.throwIfAborted()
        paths.add(path)
        const file = await props.read({ directory: target.directory, path }, authority, signal)
        if (!file) throw new Error(path)
        return file
      },
    }).then(result => {
      if (!current()) return
      pages = result.pages
      if (pages.length) window.addEventListener("message", navigate)
      present(result.markup)
      reportMissing = () => {
        const missing = new Map(result.missing)
        for (const image of requested.values()) {
          if (image?.error) missing.set(image.error.path, image.error)
        }
        if (!missing.size) return setFailure(undefined)
        const errors = [...missing.values()]
        setFailure({
          names: [...missing.keys()],
          cause: errors.length === 1 ? errors[0]!.cause : new AggregateError(errors),
        })
      }
      reportMissing()
      const load = result.loadImage
      if (load) {
        requestImage = index => {
          const port = channel
          const file = displayed?.images?.resolve(index)
          if (!port || !file || !current()) return
          void load(file).then(image => {
            if (!current() || port !== channel || !requested.has(index)) return
            const previous = requested.get(index)
            requested.set(index, image)
            if (previous?.value !== image.value) port.postMessage({ image: index, value: image.value })
            if (previous?.error || image.error) reportMissing?.()
          })
        }
        // A disk check or retry keeps the running page and its selection.
        for (const index of requested.keys()) requestImage(index)
      }
    }, cause => {
      if (!current()) return
      replaceDocument()
      setFailure(cause instanceof ProjectAssetError ? { names: [cause.path], cause: cause.cause } : { names: [target.path], cause })
    })
  })

  return (
    <>
      <Show when={failure()}>
        {(error) => (
          <Feedback class="file-editor-load-feedback" tone={document() === undefined ? "error" : "warning"}
            details={formatErrorDetails(error().cause)}
            actions={<Button variant="outline" tone="neutral" size="sm" onClick={() => setRetry(n => n + 1)}>{t("common.retry")}</Button>}
          >
            {error().names.length === 1
              ? t("file_editor.preview_resource_failed", { name: error().names[0] })
              : t("file_editor.preview_resources_failed", { count: error().names.length.toLocaleString(localeTag()) })}
          </Feedback>
        )}
      </Show>
      <Show when={document() !== undefined} fallback={
        <Show when={!failure()}><div class="file-editor-empty"><p>{t("common.loading")}</p></div></Show>
      }>
        <iframe ref={frame} class="file-editor-html-preview" title={props.title} sandbox="allow-scripts allow-forms"
          referrerPolicy="no-referrer" srcdoc={document()} />
      </Show>
    </>
  )
}

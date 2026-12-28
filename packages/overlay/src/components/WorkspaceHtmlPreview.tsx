import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js"
import { isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { currentFileDocumentEntry, openFileReference, selectedFileTarget, type FileContent, type FileEditorTarget } from "../services/file-workbench"
import { openImagePreview } from "../services/image-preview"
import type { createDocumentReads } from "../services/shared-resource-read"
import {
  PROJECT_RESOURCE_PORT,
  UNAVAILABLE_IMAGE,
  ProjectAssetError,
  previewDocument,
  projectHtml,
  readProjectImage,
  type ProjectMarkup,
} from "../services/project-html"
import { formatErrorDetails } from "../utils/error-details"
import type { ScriptImageKey } from "../utils/project-modules"
import { localeTag, t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"

export function WorkspaceHtmlPreview(props: {
  active: boolean
  title: string
  draft: string
  target: FileEditorTarget
  resourceID?: string
  authority: ApiAuthority
  claimReturnFocus: (frame: HTMLIFrameElement) => boolean
  revealRevision?: number
  refresh: number
  dependencies: ReturnType<typeof createDocumentReads<FileContent>>
  read: (target: FileEditorTarget, authority: ApiAuthority, signal: AbortSignal) => Promise<FileContent | null>
  download: (path: string, current: () => boolean) => Promise<void>
}) {
  const [document, setDocument] = createSignal<string>()
  const [ready, setReady] = createSignal(false)
  const [pendingPage, setPendingPage] = createSignal<ProjectMarkup | "checking">()
  const [failure, setFailure] = createSignal<{ names: string[]; cause: unknown }>()
  const [retry, setRetry] = createSignal(0)
  let owner: FileEditorTarget | undefined
  let resourceID: string | undefined
  let frame: HTMLIFrameElement | undefined
  let displayed: ProjectMarkup | undefined
  let textEdited = false
  let revision = 0
  let channel: MessagePort | undefined
  let savedScroll: { x: number; y: number } | undefined
  let returnEntry: FileEditorTarget | undefined
  let requestImage: ((index: ScriptImageKey) => void) | undefined
  let reportMissing: (() => void) | undefined
  const requested = new Map<ScriptImageKey, { value?: string; error?: ProjectAssetError }>()

  function mountFrame(element: HTMLIFrameElement) {
    frame = element
    // Removing the frame's layout can reset its scroll offset. Keep the last
    // visible viewport even when a linked file has a different toolbar height.
    const observer = new ResizeObserver(([entry]) => {
      if (!entry || element.inert) return
      const { width, height } = entry.contentRect
      if (!width || !height) return
      element.style.setProperty("--preview-width", width + "px")
      element.style.setProperty("--preview-height", height + "px")
    })
    observer.observe(element)
    onCleanup(() => observer.disconnect())
  }

  function releaseImage(index: ScriptImageKey) {
    const file = displayed?.images?.resolve(index)
    if (file) props.dependencies.release(file.path, index)
    requested.delete(index)
  }

  function replaceDocument(page?: ProjectMarkup) {
    setPendingPage(undefined)
    textEdited = false
    savedScroll = undefined
    returnEntry = undefined
    channel?.close()
    channel = undefined
    for (const index of requested.keys()) releaseImage(index)
    displayed = page
    revision++
    setDocument(page && previewDocument(page, revision))
  }

  function present(page: ProjectMarkup) {
    const previous = displayed
    // Script bodies and the module graph are part of the literals. Equal
    // literals imply the same sorted file and directory indices.
    if (previous && previous.links?.length === page.links?.length &&
        !previous.links?.some((link, i) => link.path !== page.links![i]!.path || link.download !== page.links![i]!.download) &&
        previous.literals.length === page.literals.length &&
        previous.literals.every((text, i) => text === page.literals[i])) {
      const changes = page.resources.flatMap(({ value }, i) => {
        const old = previous.resources[i]!.value
        return value === old ? [] : [[i, old, value]]
      })
      if (!changes.length || channel) {
        if (changes.length) channel?.postMessage(changes)
        displayed = page
        setPendingPage(undefined)
        return
      }
    }
    // Restarting the scripts destroys the live form. Keep its document
    // intact until the user chooses the newly built page, never copy values.
    if (textEdited && channel) setPendingPage(page)
    else replaceDocument(page)
  }

  function switchPreview() {
    const page = pendingPage()
    if (!page || page === "checking" || !props.active || !isApiAuthorityCurrent(props.authority)) return
    replaceDocument(page)
    reportMissing?.()
  }

  const connect = (event: MessageEvent) => {
    if (!frame?.isConnected || event.source !== frame.contentWindow || event.origin !== "null" ||
        event.data?.type !== PROJECT_RESOURCE_PORT || event.data.revision !== revision ||
        !displayed || channel || event.ports.length !== 1) return
    const port = event.ports[0]!
    channel = port
    port.onmessage = ({ data }) => {
      if (channel !== port) return
      if (data === "retired") {
        port.close()
        channel = undefined
        textEdited = false
        setPendingPage(undefined)
        returnEntry = undefined
        for (const index of requested.keys()) releaseImage(index)
      } else if (data?.textEdited === true) {
        textEdited = true
      } else if (data?.scroll && typeof data.scroll.x === "number" && typeof data.scroll.y === "number") {
        if (props.active && ready()) {
          savedScroll = { x: data.scroll.x, y: data.scroll.y }
        }
      } else if (Number.isSafeInteger(data?.link) || Number.isSafeInteger(data?.imageLink) || typeof data?.imageLink === "string") {
        const source = selectedFileTarget()
        const { authority, target } = props
        const current = () => channel === port && ready() && props.active && isApiAuthorityCurrent(authority) &&
          owner?.directory === target.directory && owner.path === target.path
        if (!current() || !frame?.isConnected || frame.ownerDocument.activeElement !== frame ||
            !source || source.path !== target.path || source.directory !== target.directory) return
        const link = Number.isSafeInteger(data.link) ? displayed?.links?.[data.link] : undefined
        const file = link ?? displayed?.images?.resolve(data.imageLink)
        if (!file) return
        const { path } = file
        if (link?.download) return void props.download(path, current)
        const image = link ? undefined : requested.get(data.imageLink)
        const src = link?.original ?? (image?.error ? undefined : image?.value)
        if (src) {
          const filename = path.split("/").at(-1)!
          openImagePreview({
            src, alt: path, filename,
            returnFocusTarget: () => current() ? frame ?? null : null,
            onFocusRestored: target => {
              if (target === frame && current()) port.postMessage("returnToLink")
            },
          })
        } else {
          void openFileReference(path, { directory: target.directory, authority }, undefined, { target: source })
            .then(opened => {
              if (!opened || channel !== port) return
              const entry = currentFileDocumentEntry(source)
              if (entry !== source) returnEntry = entry
            })
            .catch(cause => { if (current()) setFailure({ names: [path], cause }) })
        }
      } else if (requested.has(data?.release)) {
        const entry = requested.get(data.release)
        releaseImage(data.release)
        if (entry?.error) reportMissing?.()
      } else if ((typeof data === "string" || typeof data === "number") && !requested.has(data)) {
        // A template can match syntactically yet fail path validation after
        // decoding. Finish that image request without reading a project file.
        if (!displayed?.images?.resolve(data)) {
          port.postMessage({ image: data, value: UNAVAILABLE_IMAGE })
          return
        }
        requested.set(data, {})
        requestImage?.(data)
      }
    }
  }
  window.addEventListener("message", connect)
  onCleanup(() => {
    window.removeEventListener("message", connect)
    channel?.close()
    channel = undefined
    for (const index of [...requested.keys()]) releaseImage(index)
  })

  // Only a disk check on the same accepted draft may reuse its successful reads.
  const reader = createMemo(() => {
    if (!props.active) return
    const { target, authority, draft, dependencies, resourceID } = props
    retry()
    onCleanup(() => dependencies.invalidate())
    return { target, authority, draft, dependencies, resourceID }
  })
  createEffect(() => {
    const input = reader()
    if (!input) {
      // Preserve the frame, but cancel all project reads. On return, compare
      // the fresh dependency graph before revealing the running document.
      setReady(false)
      setFailure(undefined)
      return
    }
    const { target, authority, draft, dependencies } = input
    props.refresh
    const controller = new AbortController()
    const { signal } = controller
    let readyFrameRaf = 0
    onCleanup(() => {
      if (readyFrameRaf) cancelAnimationFrame(readyFrameRaf)
      // Retire the previous action immediately, without shifting the live
      // form on every disk notification in a multi-file update.
      setPendingPage(page => page ? "checking" : undefined)
      requestImage = undefined
      reportMissing = undefined
      controller.abort()
    })
    if (target.directory !== owner?.directory || target.path !== owner.path || resourceID !== input.resourceID) {
      replaceDocument()
      setReady(false)
    }
    owner = target
    resourceID = input.resourceID
    setFailure(undefined)
    const current = () => !signal.aborted && isApiAuthorityCurrent(authority)
    const restoreScrollIfNeeded = () => {
      if (!current() || !channel || !savedScroll) return
      if (savedScroll.x <= 0 && savedScroll.y <= 0) return
      channel.postMessage({ restoreScroll: savedScroll })
    }
    const focusFrameOnReady = (allowLinkReturn: boolean) => {
      if (!current() || !frame) return
      const run = () => {
        readyFrameRaf = 0
        if (!current() || !frame || !props.active || !ready()) return
        if (frame.inert || frame.clientWidth <= 0 || frame.clientHeight <= 0) {
          readyFrameRaf = requestAnimationFrame(run)
          return
        }
        restoreScrollIfNeeded()
        if (allowLinkReturn && returnEntry === target) {
          returnEntry = undefined
          // Only this visit may reclaim focus. The retained document owns
          // the actual link, including when several links open the same file.
          if (channel && props.claimReturnFocus(frame)) {
            frame.focus({ preventScroll: true })
            if (frame.ownerDocument.activeElement === frame) channel.postMessage("returnToLink")
          }
          return
        }
        if (props.claimReturnFocus(frame)) {
          frame.focus({ preventScroll: true })
        }
      }
      if (readyFrameRaf) cancelAnimationFrame(readyFrameRaf)
      // Defer past pointerdown->mousedown default button focus on direct tab clicks.
      readyFrameRaf = requestAnimationFrame(run)
    }
    if (target.sourceAbsolutePath || target.attachment) {
      if (displayed) replaceDocument()
      setDocument(draft)
      setReady(true)
      queueMicrotask(() => focusFrameOnReady(false))
      return
    }
    const pass = dependencies.begin(signal, async (path, requestSignal) => {
      const file = await props.read({ directory: target.directory, path }, authority, requestSignal)
      if (!file) throw new Error(path)
      return file
    })
    // Always resolve the selection against the displayed document. The
    // candidate may have different image indices or no images at all.
    requestImage = index => {
      const port = channel
      const file = displayed?.images?.resolve(index)
      const previous = requested.get(index)
      if (!port || !file || !previous || !current()) return
      void readProjectImage(pass.read, file, index).then(image => {
        if (!current() || port !== channel || requested.get(index) !== previous) return
        requested.set(index, image)
        if (previous.value !== image.value) port.postMessage({ image: index, value: image.value })
        if (previous.error || image.error) reportMissing?.()
      })
    }
    for (const index of requested.keys()) requestImage(index)
    void projectHtml({ html: draft, directory: target.directory, path: target.path, read: pass.read }).then(result => {
      if (!current()) return
      present(result.markup)
      setReady(true)
      focusFrameOnReady(true)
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
      pass.prune()
    }, cause => {
      if (!current()) return
      pass.prune()
      setPendingPage(undefined)
      if (textEdited && channel) setReady(true)
      else replaceDocument()
      setFailure(cause instanceof ProjectAssetError ? { names: [cause.path], cause: cause.cause } : { names: [target.path], cause })
    })
  })

  createEffect(() => {
    const rev = props.revealRevision
    if (rev === undefined || !props.active || !ready()) return
    const currentFrame = frame
    if (!currentFrame) return
    let raf = 0
    const run = () => {
      raf = 0
      if (!props.active || !ready() || frame !== currentFrame || !currentFrame.isConnected) return
      if (currentFrame.inert || currentFrame.clientWidth <= 0 || currentFrame.clientHeight <= 0) {
        raf = requestAnimationFrame(run)
        return
      }
      if (channel && savedScroll && (savedScroll.x > 0 || savedScroll.y > 0)) {
        channel.postMessage({ restoreScroll: savedScroll })
      }
      if (props.claimReturnFocus(currentFrame)) {
        currentFrame.focus({ preventScroll: true })
      }
    }
    raf = requestAnimationFrame(run)
    onCleanup(() => {
      if (raf) cancelAnimationFrame(raf)
    })
  })

  return (
    <>
      <Show when={props.active && ready() && pendingPage()}>
        <Feedback class="file-editor-load-feedback" tone="info"
          actions={
            <Button
              type="button"
              variant="outline"
              tone="neutral"
              size="sm"
              aria-disabled={pendingPage() === "checking" || undefined}
              aria-busy={pendingPage() === "checking" || undefined}
              onClick={switchPreview}
            >
              {t("file_editor.preview_switch")}
            </Button>
          }
        >
          {t("file_editor.preview_update_ready")}
        </Feedback>
      </Show>
      <Show when={props.active && failure()}>
        {(error) => (
          <Feedback class="file-editor-load-feedback" tone={document() === undefined ? "error" : "warning"}
            details={formatErrorDetails(error().cause)}
            actions={
              <Button
                type="button"
                variant="outline"
                tone="neutral"
                size="sm"
                aria-disabled={!ready() || undefined}
                aria-busy={!ready() || undefined}
                onClick={() => {
                  if (ready()) setRetry(n => n + 1)
                }}
              >
                {t(!ready() ? "common.retrying" : "common.retry")}
              </Button>
            }
          >
            {error().names.length === 1
              ? t("file_editor.preview_resource_failed", { name: error().names[0] })
              : t("file_editor.preview_resources_failed", { count: error().names.length.toLocaleString(localeTag()) })}
          </Feedback>
        )}
      </Show>
      <Show when={props.active && !failure() && (!ready() || document() === undefined)}>
        <div class="file-editor-empty"><p>{t("common.loading")}</p></div>
      </Show>
      <Show when={document() !== undefined}>
        <iframe ref={mountFrame} class="file-editor-html-preview" inert={!props.active || !ready()} title={props.title} sandbox="allow-scripts allow-forms"
          referrerPolicy="no-referrer" srcdoc={document()} />
      </Show>
    </>
  )
}

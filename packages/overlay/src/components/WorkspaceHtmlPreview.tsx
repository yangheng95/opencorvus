import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { openFileReference, selectedFileTarget, type FileContent, type FileEditorTarget } from "../services/file-workbench"
import { PROJECT_PAGE_LINK, ProjectAssetError, projectHtml } from "../services/project-html"
import { formatErrorDetails } from "../utils/error-details"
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

  createEffect(() => {
    const { target, authority, draft, paths } = props
    props.refresh
    retry()
    const controller = new AbortController()
    const { signal } = controller
    onCleanup(() => {
      controller.abort()
      paths.clear()
    })
    if (target !== owner) setDocument(undefined)
    owner = target
    setFailure(undefined)
    if (target.sourceAbsolutePath || target.attachment) {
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
      if (result.missing.size) {
        const errors = [...result.missing.values()]
        setFailure({
          names: [...result.missing.keys()],
          cause: errors.length === 1 ? errors[0]!.cause : new AggregateError(errors),
        })
      }
      setDocument(result.html)
    }, cause => {
      if (!current()) return
      setDocument(undefined)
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

import { createMemo, onCleanup, Show, untrack } from "solid-js"
import { captureApiAuthority } from "../../services/api"
import { appliedColorScheme, observeAppliedTheme } from "../../services/theme"
import { artifactHtmlPreviewState, setArtifactHtmlPreviewState } from "../../store/conversation-ui"
import {
  HTML_PREVIEW_RESTORE_MESSAGE,
  HTML_PREVIEW_THEME_MESSAGE,
  htmlPreviewSourceDigest,
  prepareHtmlPreviewDocument,
  previewEscapeRequested,
  previewStateSnapshot,
} from "../../utils/html-preview-theme"
import { hasBlockingModalLayer } from "../../utils/top-layer"

export function HtmlPreviewFrame(props: { title: string; html: string; stateKey?: string; hidden?: boolean }) {
  const revision = createMemo(() => ({ html: props.html, key: props.stateKey, authority: captureApiAuthority() }))
  return (
    <Show when={revision()} keyed>
      {(owner) => <PreviewDocument owner={owner} title={props.title} hidden={props.hidden} />}
    </Show>
  )
}

function PreviewDocument(props: {
  owner: { html: string; key?: string; authority: ReturnType<typeof captureApiAuthority> }
  title: string
  hidden?: boolean
}) {
  let iframeRef: HTMLIFrameElement | undefined
  const { html, key, authority } = props.owner
  const digest = htmlPreviewSourceDigest(html)
  const srcdoc = prepareHtmlPreviewDocument(html, untrack(appliedColorScheme))

  const postCurrentScheme = () => {
    const scheme = appliedColorScheme()
    iframeRef?.contentWindow?.postMessage({ type: HTML_PREVIEW_THEME_MESSAGE, scheme }, "*")
  }

  const postSavedState = () => {
    if (!key) return
    const saved = artifactHtmlPreviewState(key, digest, authority)
    if (!saved) return
    iframeRef?.contentWindow?.postMessage({ type: HTML_PREVIEW_RESTORE_MESSAGE, state: saved }, "*")
  }

  const handleFrameMessage = (event: MessageEvent) => {
    const frameWindow = iframeRef?.contentWindow
    if (!frameWindow || event.source !== frameWindow) return
    if (previewEscapeRequested(event, frameWindow)) {
      const expandedWorkspace = iframeRef?.closest<HTMLElement>("[data-artifact-workspace]:popover-open")
      if (expandedWorkspace && !hasBlockingModalLayer(expandedWorkspace.ownerDocument, expandedWorkspace)) {
        expandedWorkspace.hidePopover()
        return
      }
      if (iframeRef && !hasBlockingModalLayer(iframeRef.ownerDocument, iframeRef)) {
        iframeRef.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
      }
      return
    }
    if (!key) return
    const snapshot = previewStateSnapshot(event, frameWindow)
    if (snapshot) {
      setArtifactHtmlPreviewState(key, digest, snapshot, authority)
    }
  }

  window.addEventListener("message", handleFrameMessage)
  onCleanup(() => window.removeEventListener("message", handleFrameMessage))

  const stopThemeObserver = observeAppliedTheme(() => {
    postCurrentScheme()
  })
  onCleanup(stopThemeObserver)

  return (
    <iframe
      ref={iframeRef}
      class="conversation-artifact-inspector__html-frame"
      title={props.title}
      hidden={props.hidden}
      inert={props.hidden ? true : undefined}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcdoc={srcdoc}
      onLoad={() => {
        postCurrentScheme()
        postSavedState()
      }}
    />
  )
}

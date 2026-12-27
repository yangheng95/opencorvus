import { createMemo, onCleanup, untrack } from "solid-js"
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
  let iframeRef: HTMLIFrameElement | undefined
  const authority = captureApiAuthority()
  const digest = createMemo(() => htmlPreviewSourceDigest(props.html))

  // Read initial scheme untracked so live theme switches synchronize through
  // postMessage without updating srcdoc or resetting interactive iframe state.
  const srcdoc = createMemo(() => prepareHtmlPreviewDocument(props.html, untrack(appliedColorScheme)))

  const postCurrentScheme = () => {
    const scheme = appliedColorScheme()
    iframeRef?.contentWindow?.postMessage({ type: HTML_PREVIEW_THEME_MESSAGE, scheme }, "*")
  }

  const postSavedState = () => {
    const key = props.stateKey
    if (!key) return
    const saved = artifactHtmlPreviewState(key, digest(), authority)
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
      }
      return
    }
    const key = props.stateKey
    if (!key) return
    const snapshot = previewStateSnapshot(event, frameWindow)
    if (snapshot) {
      setArtifactHtmlPreviewState(key, digest(), snapshot, authority)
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
      srcdoc={srcdoc()}
      onLoad={() => {
        postCurrentScheme()
        postSavedState()
      }}
    />
  )
}

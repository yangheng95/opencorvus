import { createMemo, onCleanup, untrack } from "solid-js"
import { appliedColorScheme, observeAppliedTheme } from "../../services/theme"
import { HTML_PREVIEW_THEME_MESSAGE, prepareThemedHtmlSrcdoc } from "../../utils/html-preview-theme"

export function HtmlPreviewFrame(props: { title: string; html: string }) {
  let iframeRef: HTMLIFrameElement | undefined

  // Read initial scheme untracked so live theme switches synchronize through
  // postMessage without updating srcdoc or resetting interactive iframe state.
  const srcdoc = createMemo(() => prepareThemedHtmlSrcdoc(props.html, untrack(appliedColorScheme)))

  const postCurrentScheme = () => {
    const scheme = appliedColorScheme()
    iframeRef?.contentWindow?.postMessage({ type: HTML_PREVIEW_THEME_MESSAGE, scheme }, "*")
  }

  const stopThemeObserver = observeAppliedTheme(() => {
    postCurrentScheme()
  })
  onCleanup(stopThemeObserver)

  return (
    <iframe
      ref={iframeRef}
      class="conversation-artifact-inspector__html-frame"
      title={props.title}
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      srcdoc={srcdoc()}
      onLoad={postCurrentScheme}
    />
  )
}

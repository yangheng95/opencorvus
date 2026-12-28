import { EditorSelection } from "@codemirror/state"
import { EditorView } from "codemirror"
import type { SourceFileRange } from "@opencorvus-ai/sdk"
import { createAnimationFrameScheduler, hasRunningLayoutAnimation } from "../../utils/animation-frame"
import { resolveRevealTarget, revealHighlightLines, revealLinesEffect } from "./code-editor-theme"

export interface EditorRevealRequest {
  path: string
  lineRange?: SourceFileRange
  revealRevision?: number
  revealFocusOrigin?: Element | null
}

const MAX_CONSUMED_REVEALS = 64
const consumedExplicitReveals = new Set<string>()

function rememberConsumedExplicitReveal(identity: string): void {
  if (consumedExplicitReveals.has(identity)) return
  consumedExplicitReveals.add(identity)
  if (consumedExplicitReveals.size > MAX_CONSUMED_REVEALS) {
    const oldest = consumedExplicitReveals.values().next().value
    if (oldest !== undefined) consumedExplicitReveals.delete(oldest)
  }
}

export function createEditorReveal(
  local: EditorRevealRequest,
  currentView: () => EditorView | undefined,
  currentHost: () => HTMLDivElement | undefined,
) {
  let revealedIdentity = ""
  let revealObserver: ResizeObserver | undefined

  const revealIdentity = () => {
    const range = local.lineRange
    return [local.path, range?.startLine ?? "", range?.endLine ?? "", range?.startColumn ?? "", local.revealRevision ?? 0].join("\0")
  }

  const focusForReveal = (editor: EditorView) => {
    const active = document.activeElement
    if (active === local.revealFocusOrigin || active === document.body || active === editor.contentDOM) editor.focus()
  }

  /**
   * Reveal an explicitly opened file, locating and banding any cited range.
   *
   * A citation names a location, not a selection. Selecting
   * `startLine`..`endLine` turned the common whole-file citation (a plain
   * `read` cites lines 1..N) into "select the entire document", which is
   * indistinguishable from no jump at all, so the cursor lands on the start
   * line (and supplied column) and the range is banded instead.
   *
   * The file pane mounts this editor after content loading completes. An old
   * citation may exceed a file's current length; its clamped location still
   * completes this navigation, allowing subsequent input to keep its cursor.
   */
  const revealLineRange = () => {
    const editor = currentView()
    if (!editor) return
    const host = currentHost()
    const identity = revealIdentity()
    if (identity === revealedIdentity) return
    const range = local.lineRange
    const target = resolveRevealTarget(editor.state.doc.lines, range)
    // Explicit file opens share the same layout and keyboard handoff whether
    // or not they carry a citation. Unranged artifact mounts have no reveal revision.
    // Retained views keep the request unsettled until their Dock is visible.
    if (
      (range || local.revealRevision !== undefined) &&
      (!host?.clientWidth || !host.clientHeight || host.closest("[inert], [hidden]"))
    ) return
    if (!range || !target) {
      editor.dispatch({ effects: revealLinesEffect(null) })
      if (local.revealRevision !== undefined && !consumedExplicitReveals.has(identity)) {
        focusForReveal(editor)
        rememberConsumedExplicitReveal(identity)
      }
      revealedIdentity = range ? "" : identity
      return
    }
    const line = editor.state.doc.line(target.anchorLine)
    let column = Math.min((range.startColumn ?? 1) - 1, line.length)
    const unit = line.text.charCodeAt(column)
    const previous = line.text.charCodeAt(column - 1)
    if (unit >= 0xdc00 && unit <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff) column--
    const anchor = line.from + column
    editor.dispatch({
      selection: EditorSelection.cursor(anchor),
      effects: [
        revealLinesEffect(revealHighlightLines(editor.state.doc.lines, target)),
        EditorView.scrollIntoView(anchor, { y: "center" }),
      ],
    })
    // A view mounted in this same frame has not been measured yet, so the
    // scroll effect would otherwise resolve against a zero-height scroller.
    editor.requestMeasure()
    if (local.revealRevision === undefined || !consumedExplicitReveals.has(identity)) {
      focusForReveal(editor)
      if (local.revealRevision !== undefined) rememberConsumedExplicitReveal(identity)
    }
    revealedIdentity = identity
  }

  const revealAfterMeasure = createAnimationFrameScheduler(revealLineRange)
  const revealOnLayout = createAnimationFrameScheduler(() => {
    const editor = currentView()
    if (!editor) return
    if (!local.lineRange && local.revealRevision === undefined) {
      revealLineRange()
      return
    }
    if (revealIdentity() === revealedIdentity) return
    editor.requestMeasure({
      key: revealLineRange,
      read: () => {
        const host = currentHost()
        if (!host?.clientWidth || !host.clientHeight || host.closest("[inert], [hidden]")) {
          return { visible: false, moving: false }
        }
        if (hasRunningLayoutAnimation(host)) return { visible: true, moving: true }
        return { visible: true, moving: false }
      },
      write: ({ visible, moving }) => {
        if (currentView() !== editor || !visible) return
        // CodeMirror is still updating in this callback. Dispatch the reveal
        // in the next frame, after measured wrapping and Dock motion settle.
        if (moving) revealOnLayout.schedule()
        else revealAfterMeasure.schedule()
      },
    })
  })

  function observeReveal(host: HTMLDivElement) {
    revealObserver = new ResizeObserver(revealOnLayout.schedule)
    revealObserver.observe(host)
    revealOnLayout.schedule()
  }

  function disposeReveal() {
    revealOnLayout.cancel()
    revealAfterMeasure.cancel()
    revealObserver?.disconnect()
  }

  return { revealOnLayout, observeReveal, disposeReveal }
}

import { MergeView, uncollapseUnchanged } from "@codemirror/merge"
import { getSearchQuery, openSearchPanel, SearchQuery, setSearchQuery } from "@codemirror/search"
import { Compartment, type ChangeDesc } from "@codemirror/state"
import { EditorView, showPanel } from "@codemirror/view"
import { basicSetup } from "codemirror"
import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js"
import type { InteractiveArtifactPayload } from "../../services/interactive-artifact"
import { codeEditorSearchMemory } from "../../services/code-editor-search"
import { diffExpansionPositions, diffReadingChanges } from "../../services/diff-reading"
import { artifactDiffPosition, setArtifactDiffPosition, conversationArtifactDisplayState, setConversationArtifactDisplayState } from "../../store/conversation-ui"
import { captureApiAuthority } from "../../services/api"
import { createAnimationFrameScheduler } from "../../utils/animation-frame"
import { t } from "../../utils/i18n"
import { editorLanguage } from "../ui/code-editor-language"
import { overlayCodeEditorExtensions } from "../ui/code-editor-theme"
import { createCodeEditorLocale } from "../ui/code-editor-locale"
import { codeEditorContent } from "../ui/code-editor-content"
import { createCodeEditorSearchFeedback } from "../ui/code-editor-search-feedback"
import { CodeEditorWrappingButton, createCodeEditorWrapping } from "../ui/CodeEditorWrapping"
import { Button } from "../ui/Button"
import { DIFF_ARTIFACT_STACKED_MAX_WIDTH_PX, resolveDiffArtifactLayoutMode, type DiffArtifactLayoutMode } from "./diff-layout"
import { ArtifactFrame } from "./ArtifactFrame"
import { artifactCodeFilename } from "./CodeArtifact"
import { computeStackedDiffRevealDelta } from "./diff-reveal"

type DiffPayload = Extract<InteractiveArtifactPayload, { renderer: "diff@1" }>

export function DiffArtifact(props: { stateKey: string; payload: DiffPayload }) {
  const owner = { id: props.stateKey, authority: captureApiAuthority() }
  const initialPosition = artifactDiffPosition(owner.id, owner.authority)
  let viewport: HTMLDivElement | undefined
  let host: HTMLDivElement | undefined
  let merge: MergeView | undefined
  let changes: ChangeDesc | undefined
  let restoring = !!initialPosition
  let rootPosition = initialPosition?.scroll ?? { left: 0, top: 0 }
  let restore: ReturnType<typeof createAnimationFrameScheduler> | undefined
  let observer: ResizeObserver | undefined
  const expanded = {
    original: new Set(initialPosition?.expanded.original),
    modified: new Set(initialPosition?.expanded.modified),
  }
  const takeOver = () => {
    restoring = false
    observer?.disconnect()
    restore?.cancel()
  }
  const nativeWrapping = createCodeEditorWrapping(() => merge ? [merge.a, merge.b] : [], initialPosition?.lineWrapping)
  const wrapping = { ...nativeWrapping, toggle: () => { takeOver(); nativeWrapping.toggle() } }
  const localeExtension = createCodeEditorLocale(() => merge ? [merge.a, merge.b] : [])
  const languageCompartment = new Compartment()
  const originalContent = new Compartment()
  const modifiedContent = new Compartment()
  const originalSearch = createCodeEditorSearchFeedback()
  const modifiedSearch = createCodeEditorSearchFeedback()
  const retainSearch = (side: "original" | "modified") => codeEditorSearchMemory((query) => {
    setConversationArtifactDisplayState(props.stateKey, {
      diffSearch: {
        ...conversationArtifactDisplayState(props.stateKey)?.diffSearch,
        [side]: query,
      },
    })
  })
  const retainExpansion = (side: "original" | "modified") => EditorView.updateListener.of((update) => {
    for (const transaction of update.transactions)
      for (const effect of transaction.effects)
        if (effect.is(uncollapseUnchanged) && changes) {
          const positions = diffExpansionPositions(changes, side, effect.value)
          expanded.original.add(positions.original)
          expanded.modified.add(positions.modified)
        }
  })
  const editorLabel = (side: "original" | "modified") => {
    const kind = t(`artifact.diff.${side}`)
    const authored = side === "original" ? props.payload.originalLabel : props.payload.modifiedLabel
    return authored ? `${kind}: ${authored}` : kind
  }
  const revealSearchMatch = (editor: EditorView) => {
    const scrollContainer = viewport
    if (!scrollContainer || !scrollContainer.isConnected || !editor.dom.isConnected) return
    if (scrollContainer.scrollHeight <= scrollContainer.clientHeight) return
    const searchPanel = editor.dom.querySelector<HTMLElement>(".cm-search")
    if (!searchPanel) return
    const coords = editor.coordsAtPos(editor.state.selection.main.head)
    if (!coords) return
    const vpRect = scrollContainer.getBoundingClientRect()
    const headerRect = editor.dom.querySelector<HTMLElement>(".msg-artifact-diff__side")?.getBoundingClientRect()
    const searchRect = searchPanel.getBoundingClientRect()
    const viewportTop = headerRect ? Math.max(vpRect.top, headerRect.bottom) : vpRect.top
    const delta = computeStackedDiffRevealDelta({
      matchTop: coords.top,
      matchBottom: coords.bottom,
      viewportTop,
      viewportBottom: vpRect.bottom,
      obscuringBottomTop: searchRect.top,
    })
    if (delta !== 0) {
      scrollContainer.scrollTop += delta
    }
  }
  const scheduleRevealSearchMatch = (editor: EditorView) => {
    requestAnimationFrame(() => {
      if (merge && (merge.a === editor || merge.b === editor)) revealSearchMatch(editor)
    })
  }
  const retainSearchReveal = () =>
    EditorView.updateListener.of((update) => {
      const queryChanged = !getSearchQuery(update.startState).eq(getSearchQuery(update.state))
      if (!update.selectionSet && !queryChanged) return
      if (!update.view.dom.querySelector(".cm-search")) return
      scheduleRevealSearchMatch(update.view)
    })
  const find = (side: "original" | "modified") => {
    takeOver()
    const current = merge
    const scrollContainer = viewport
    const editor = side === "original" ? current?.a : current?.b
    if (!current || !scrollContainer || !editor) return
    openSearchPanel(editor)
    if (scrollContainer.scrollWidth > scrollContainer.clientWidth) {
      scrollContainer.scrollLeft = side === "modified" ? scrollContainer.scrollWidth - scrollContainer.clientWidth : 0
    }
    scheduleRevealSearchMatch(editor)
  }
  const language = () => editorLanguage(artifactCodeFilename(props.payload.language))
  const [languageFailed, setLanguageFailed] = createSignal(false)
  const [languageLoading, setLanguageLoading] = createSignal(false)
  const loadLanguage = () => {
    const current = merge
    const description = language()
    if (!current || !description || languageLoading()) return
    setLanguageFailed(false)
    setLanguageLoading(true)
    void description.load().then(
      (support) => {
        if (merge !== current) return
        for (const editor of [current.a, current.b])
          editor.dispatch({ effects: languageCompartment.reconfigure(support) })
      },
      () => {
        if (merge === current) setLanguageFailed(true)
      },
    ).finally(() => {
      if (merge === current) setLanguageLoading(false)
    })
  }

  const originalLabelSpan = document.createElement("span")
  const modifiedLabelSpan = document.createElement("span")
  const originalFindBtn = document.createElement("button")
  const modifiedFindBtn = document.createElement("button")
  const createSideHeaderPanel = (side: "original" | "modified") => {
    const labelSpan = side === "original" ? originalLabelSpan : modifiedLabelSpan
    const findBtn = side === "original" ? originalFindBtn : modifiedFindBtn
    findBtn.type = "button"
    findBtn.className = "oc-button"
    findBtn.dataset.variant = "ghost"
    findBtn.dataset.tone = "neutral"
    findBtn.dataset.size = "sm"
    findBtn.onclick = () => find(side)
    return showPanel.of(() => {
      const dom = document.createElement("div")
      dom.className = "msg-artifact-diff__side"
      dom.dataset.diffSide = side
      dom.append(labelSpan, findBtn)
      return { top: true, dom }
    })
  }
  const [layoutMode, setLayoutMode] = createSignal<DiffArtifactLayoutMode>("side-by-side")
  const syncSideHeaderLabels = () => {
    originalLabelSpan.textContent = props.payload.originalLabel ?? t("artifact.diff.original")
    modifiedLabelSpan.textContent = props.payload.modifiedLabel ?? t("artifact.diff.modified")
    const findText = t("code_editor.find")
    originalFindBtn.textContent = findText
    originalFindBtn.setAttribute("aria-label", `${findText}: ${editorLabel("original")}`)
    modifiedFindBtn.textContent = findText
    modifiedFindBtn.setAttribute("aria-label", `${findText}: ${editorLabel("modified")}`)
  }

  onMount(() => {
    if (!host) return
    syncSideHeaderLabels()
    const retained = conversationArtifactDisplayState(props.stateKey)?.diffSearch
    const extensions = [
      basicSetup,
      ...overlayCodeEditorExtensions(),
      localeExtension(),
      languageCompartment.of([]),
      wrapping.extension,
    ]
    merge = new MergeView({
      parent: host,
      a: {
        doc: props.payload.original,
        selection: initialPosition?.original.selection,
        extensions: [...extensions, createSideHeaderPanel("original"), originalSearch.extensions, retainSearch("original"), retainSearchReveal(), retainExpansion("original"), originalContent.of(codeEditorContent({ readOnly: true, ariaLabel: editorLabel("original") }))],
      },
      b: {
        doc: props.payload.modified,
        selection: initialPosition?.modified.selection,
        extensions: [...extensions, createSideHeaderPanel("modified"), modifiedSearch.extensions, retainSearch("modified"), retainSearchReveal(), retainExpansion("modified"), modifiedContent.of(codeEditorContent({ readOnly: true, ariaLabel: editorLabel("modified") }))],
      },
      highlightChanges: true,
      gutter: true,
      collapseUnchanged: { margin: 3, minSize: 6 },
    })
    changes = diffReadingChanges(merge.a.state.doc, merge.b.state.doc, merge.chunks)
    if (retained?.original) merge.a.dispatch({ effects: setSearchQuery.of(new SearchQuery(retained.original)) })
    if (retained?.modified) merge.b.dispatch({ effects: setSearchQuery.of(new SearchQuery(retained.modified)) })
    const current = merge
    if (initialPosition) {
      for (const side of ["original", "modified"] as const) {
        const editor = side === "original" ? current.a : current.b
        editor.dispatch({
          effects: [initialPosition[side].scroll, ...initialPosition.expanded[side].map((at) => uncollapseUnchanged.of(at))],
        })
      }
    }
    const lifetime = new AbortController()
    const scrollContainer = viewport ?? current.dom
    const saveRootPosition = () => {
      if (restoring || !scrollContainer.isConnected || !scrollContainer.clientWidth || !scrollContainer.clientHeight) return
      rootPosition = { left: scrollContainer.scrollLeft, top: scrollContainer.scrollTop }
    }
    restore = createAnimationFrameScheduler(() => {
      if (!restoring || !initialPosition || !scrollContainer.isConnected || !scrollContainer.clientWidth || !scrollContainer.clientHeight) return
      scrollContainer.scrollLeft = initialPosition.scroll.left
      scrollContainer.scrollTop = initialPosition.scroll.top
    })
    const syncLayoutMode = () => {
      if (!scrollContainer.isConnected) return
      const width = scrollContainer.clientWidth
      if (width <= 0) return
      const next = resolveDiffArtifactLayoutMode(width)
      if (next !== layoutMode()) {
        setLayoutMode(next)
        current.a.requestMeasure()
        current.b.requestMeasure()
      }
    }
    syncLayoutMode()
    observer = new ResizeObserver(() => {
      syncLayoutMode()
      restore?.schedule()
    })
    observer.observe(scrollContainer)
    if (initialPosition) {
      for (const element of [current.dom, current.a.dom, current.b.dom]) observer.observe(element)
      restore.schedule()
    }
    scrollContainer.addEventListener("scroll", saveRootPosition, { signal: lifetime.signal })
    for (const name of ["pointerdown", "wheel", "keydown"] as const)
      scrollContainer.addEventListener(name, takeOver, { capture: true, passive: true, signal: lifetime.signal })
    onCleanup(() => {
      // Keep the last live root position when removing the reader collapses its layout.
      saveRootPosition()
      setArtifactDiffPosition(owner.id, {
        original: { selection: current.a.state.selection, scroll: current.a.scrollSnapshot() },
        modified: { selection: current.b.state.selection, scroll: current.b.scrollSnapshot() },
        lineWrapping: wrapping.enabled(),
        scroll: rootPosition,
        expanded: { original: [...expanded.original], modified: [...expanded.modified] },
      }, owner.authority)
      lifetime.abort()
      observer?.disconnect()
      restore?.cancel()
      current.destroy()
      merge = undefined
    })
    loadLanguage()
  })

  createEffect(() => {
    const original = editorLabel("original")
    const modified = editorLabel("modified")
    syncSideHeaderLabels()
    if (!merge) return
    merge.a.dispatch({ effects: originalContent.reconfigure(codeEditorContent({ readOnly: true, ariaLabel: original })) })
    merge.b.dispatch({ effects: modifiedContent.reconfigure(codeEditorContent({ readOnly: true, ariaLabel: modified })) })
  })

  return (
    <ArtifactFrame payload={props.payload} title={props.payload.title} kind="Diff"
      headerActions={<CodeEditorWrappingButton wrapping={wrapping} />}>
      <div
        class="msg-artifact-diff__viewport"
        data-diff-layout={layoutMode()}
        data-diff-stack-threshold={DIFF_ARTIFACT_STACKED_MAX_WIDTH_PX}
        ref={(element) => {
          viewport = element
        }}
      >
        <div class="msg-artifact-diff__surface">
          <div
            class="msg-artifact-diff"
            ref={(element) => {
              host = element
            }}
          />
        </div>
      </div>
      <Show when={originalSearch.message() || modifiedSearch.message()}>
        <div class="msg-artifact-diff__search-feedback">
          <div>
            <Show when={originalSearch.message()}>
              {(message) => <span role="status" aria-live="polite" aria-label={editorLabel("original")}>
                {t("artifact.diff.original")}: {t(message())}
              </span>}
            </Show>
          </div>
          <div>
            <Show when={modifiedSearch.message()}>
              {(message) => <span role="status" aria-live="polite" aria-label={editorLabel("modified")}>
                {t("artifact.diff.modified")}: {t(message())}
              </span>}
            </Show>
          </div>
        </div>
      </Show>
      <Show when={languageFailed()}>
        <div class="file-editor-language" role="status">
          <span>{t("file_editor.highlight_failed", { language: language()?.name ?? "" })}</span>
          <Button
            type="button"
            variant="ghost"
            tone="neutral"
            size="sm"
            aria-disabled={languageLoading() || undefined}
            aria-busy={languageLoading() || undefined}
            onClick={loadLanguage}
          >
            {t(languageLoading() ? "common.retrying" : "common.retry")}
          </Button>
        </div>
      </Show>
    </ArtifactFrame>
  )
}

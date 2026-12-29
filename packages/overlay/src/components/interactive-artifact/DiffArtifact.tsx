import { MergeView, uncollapseUnchanged } from "@codemirror/merge"
import { getSearchQuery, openSearchPanel, searchPanelOpen, SearchQuery, setSearchQuery } from "@codemirror/search"
import { Compartment, Text, type ChangeDesc, type Extension } from "@codemirror/state"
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
import { computeStackedDiffHighlights, createStackedDiffExtension } from "./diff-stacked"
import { ArtifactFrame } from "./ArtifactFrame"
import { artifactCodeFilename } from "./CodeArtifact"
import { computeStackedDiffRevealDelta } from "./diff-reveal"

type DiffPayload = Extract<InteractiveArtifactPayload, { renderer: "diff@1" }>

type MountedDiffEditors = {
  mode: DiffArtifactLayoutMode
  a: EditorView
  b: EditorView
  dom: HTMLElement
  destroy: () => void
}

export function DiffArtifact(props: { stateKey: string; payload: DiffPayload }) {
  const owner = { id: props.stateKey, authority: captureApiAuthority() }
  const initialPosition = artifactDiffPosition(owner.id, owner.authority)
  let viewport: HTMLDivElement | undefined
  let host: HTMLDivElement | undefined
  let mounted: MountedDiffEditors | undefined
  let loadedLanguageSupport: Extension | undefined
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
    restore?.cancel()
  }
  const nativeWrapping = createCodeEditorWrapping(() => mounted ? [mounted.a, mounted.b] : [], initialPosition?.lineWrapping)
  const wrapping = { ...nativeWrapping, toggle: () => { takeOver(); nativeWrapping.toggle() } }
  const localeExtension = createCodeEditorLocale(() => mounted ? [mounted.a, mounted.b] : [])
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
    const searchPanel = editor.dom.querySelector<HTMLElement>(".cm-search")
    if (!searchPanel) return
    if (scrollContainer.scrollHeight > scrollContainer.clientHeight) {
      const coords = editor.coordsAtPos(editor.state.selection.main.head)
      if (coords) {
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
    }
    const activeInput = searchPanel.querySelector<HTMLElement>("input[name='search'], input") ?? searchPanel
    activeInput.scrollIntoView({ block: "nearest", inline: "nearest" })
  }
  const scheduleRevealSearchMatch = (editor: EditorView) => {
    requestAnimationFrame(() => {
      if (mounted && (mounted.a === editor || mounted.b === editor)) revealSearchMatch(editor)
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
    const current = mounted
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
    const description = language()
    if (!mounted || !description || languageLoading()) return
    setLanguageFailed(false)
    setLanguageLoading(true)
    void description.load().then(
      (support) => {
        loadedLanguageSupport = support
        if (!mounted) return
        for (const editor of [mounted.a, mounted.b])
          editor.dispatch({ effects: languageCompartment.reconfigure(support) })
      },
      () => {
        if (mounted) setLanguageFailed(true)
      },
    ).finally(() => {
      if (mounted) setLanguageLoading(false)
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
    const targetHost = host
    syncSideHeaderLabels()
    const stackedHighlights = computeStackedDiffHighlights(props.payload.original, props.payload.modified)
    const originalDoc = Text.of(props.payload.original.split("\n"))
    const modifiedDoc = Text.of(props.payload.modified.split("\n"))
    changes = diffReadingChanges(originalDoc, modifiedDoc, stackedHighlights.chunks)

    const mountEditors = (
      mode: DiffArtifactLayoutMode,
      carry?: {
        originalSelection?: EditorView["state"]["selection"]
        modifiedSelection?: EditorView["state"]["selection"]
        originalQuery?: SearchQuery
        modifiedQuery?: SearchQuery
        originalSearchOpen?: boolean
        modifiedSearchOpen?: boolean
        focusedSide?: "original" | "modified" | "external"
        externalFocus?: HTMLElement
      },
    ): MountedDiffEditors => {
      const retained = conversationArtifactDisplayState(props.stateKey)?.diffSearch
      const sharedExtensions: Extension[] = [
        basicSetup,
        ...overlayCodeEditorExtensions(),
        localeExtension(),
        languageCompartment.of(loadedLanguageSupport ?? []),
        wrapping.extension,
      ]
      const originalExtensions: Extension[] = [
        ...sharedExtensions,
        createSideHeaderPanel("original"),
        originalSearch.extensions,
        retainSearch("original"),
        retainSearchReveal(),
        retainExpansion("original"),
        originalContent.of(codeEditorContent({ readOnly: true, ariaLabel: editorLabel("original") })),
      ]
      const modifiedExtensions: Extension[] = [
        ...sharedExtensions,
        createSideHeaderPanel("modified"),
        modifiedSearch.extensions,
        retainSearch("modified"),
        retainSearchReveal(),
        retainExpansion("modified"),
        modifiedContent.of(codeEditorContent({ readOnly: true, ariaLabel: editorLabel("modified") })),
      ]

      let next: MountedDiffEditors
      if (mode === "side-by-side") {
        const merge = new MergeView({
          parent: targetHost,
          a: {
            doc: props.payload.original,
            selection: carry?.originalSelection ?? initialPosition?.original.selection,
            extensions: originalExtensions,
          },
          b: {
            doc: props.payload.modified,
            selection: carry?.modifiedSelection ?? initialPosition?.modified.selection,
            extensions: modifiedExtensions,
          },
          highlightChanges: true,
          gutter: true,
          collapseUnchanged: { margin: 3, minSize: 6 },
        })
        changes = diffReadingChanges(merge.a.state.doc, merge.b.state.doc, merge.chunks)
        next = {
          mode,
          a: merge.a,
          b: merge.b,
          dom: merge.dom,
          destroy: () => merge.destroy(),
        }
      } else {
        // Mount independent read-only editors in narrow stacked mode so
        // MergeView's horizontal spacer synchronization never runs or drifts.
        const stackedRoot = document.createElement("div")
        stackedRoot.className = "msg-artifact-diff__stacked"
        const originalPane = document.createElement("div")
        originalPane.className = "msg-artifact-diff__stacked-pane cm-merge-a"
        originalPane.dataset.diffSide = "original"
        const modifiedPane = document.createElement("div")
        modifiedPane.className = "msg-artifact-diff__stacked-pane cm-merge-b"
        modifiedPane.dataset.diffSide = "modified"
        stackedRoot.append(originalPane, modifiedPane)
        targetHost.append(stackedRoot)

        const originalView = new EditorView({
          parent: originalPane,
          doc: props.payload.original,
          selection: carry?.originalSelection ?? initialPosition?.original.selection,
          extensions: [
            ...originalExtensions,
            createStackedDiffExtension("original", originalDoc, stackedHighlights),
          ],
        })
        const modifiedView = new EditorView({
          parent: modifiedPane,
          doc: props.payload.modified,
          selection: carry?.modifiedSelection ?? initialPosition?.modified.selection,
          extensions: [
            ...modifiedExtensions,
            createStackedDiffExtension("modified", modifiedDoc, stackedHighlights),
          ],
        })
        next = {
          mode,
          a: originalView,
          b: modifiedView,
          dom: stackedRoot,
          destroy: () => {
            originalView.destroy()
            modifiedView.destroy()
            stackedRoot.remove()
          },
        }
      }

      const originalQuery = carry?.originalQuery ?? (retained?.original ? new SearchQuery(retained.original) : undefined)
      const modifiedQuery = carry?.modifiedQuery ?? (retained?.modified ? new SearchQuery(retained.modified) : undefined)
      if (originalQuery) next.a.dispatch({ effects: setSearchQuery.of(originalQuery) })
      if (modifiedQuery) next.b.dispatch({ effects: setSearchQuery.of(modifiedQuery) })
      if (carry?.originalSearchOpen) openSearchPanel(next.a)
      if (carry?.modifiedSearchOpen) openSearchPanel(next.b)
      if (carry?.focusedSide === "original") {
        const input = next.a.dom.querySelector<HTMLElement>(".cm-search input")
        if (carry.originalSearchOpen && input) input.focus({ preventScroll: true })
        else next.a.focus()
        if (carry.originalSearchOpen) requestAnimationFrame(() => revealSearchMatch(next.a))
      } else if (carry?.focusedSide === "modified") {
        const input = next.b.dom.querySelector<HTMLElement>(".cm-search input")
        if (carry.modifiedSearchOpen && input) input.focus({ preventScroll: true })
        else next.b.focus()
        if (carry.modifiedSearchOpen) requestAnimationFrame(() => revealSearchMatch(next.b))
      } else if (carry?.externalFocus?.isConnected) {
        carry.externalFocus.focus({ preventScroll: true })
        if (carry.originalSearchOpen) requestAnimationFrame(() => revealSearchMatch(next.a))
        else if (carry.modifiedSearchOpen) requestAnimationFrame(() => revealSearchMatch(next.b))
      }
      if (mode === "side-by-side") {
        for (const side of ["original", "modified"] as const) {
          const editor = side === "original" ? next.a : next.b
          const expandedPoints = [...expanded[side]]
          const effects = [
            ...(!carry && initialPosition ? [initialPosition[side].scroll] : []),
            ...expandedPoints.map((at) => uncollapseUnchanged.of(at)),
          ]
          if (effects.length) editor.dispatch({ effects })
        }
      } else if (!carry && initialPosition) {
        next.a.dispatch({ effects: [initialPosition.original.scroll] })
        next.b.dispatch({ effects: [initialPosition.modified.scroll] })
      }
      return next
    }

    const readUiScale = (el?: HTMLElement | null) => {
      const target = el ?? document.documentElement
      const raw = Number.parseFloat(getComputedStyle(target).getPropertyValue("--ui-scale"))
      return Number.isFinite(raw) && raw > 0 ? raw : 1
    }

    const initialMode = resolveDiffArtifactLayoutMode(viewport?.clientWidth ?? 0, readUiScale(viewport))
    setLayoutMode(initialMode)
    mounted = mountEditors(initialMode)

    const lifetime = new AbortController()
    const scrollContainer = viewport ?? mounted.dom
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
      if (!scrollContainer.isConnected || !mounted) return
      const width = scrollContainer.clientWidth
      if (width <= 0) return
      const nextMode = resolveDiffArtifactLayoutMode(width, readUiScale(scrollContainer))
      if (nextMode === mounted.mode) return
      const previous = mounted
      const activeEl = document.activeElement
      const focusedSide: "original" | "modified" | "external" =
        activeEl && previous.a.dom.contains(activeEl)
          ? "original"
          : activeEl && previous.b.dom.contains(activeEl)
            ? "modified"
            : "external"
      const externalFocus = focusedSide === "external" && activeEl instanceof HTMLElement ? activeEl : undefined
      const carry = {
        originalSelection: previous.a.state.selection,
        modifiedSelection: previous.b.state.selection,
        originalQuery: getSearchQuery(previous.a.state),
        modifiedQuery: getSearchQuery(previous.b.state),
        originalSearchOpen: searchPanelOpen(previous.a.state),
        modifiedSearchOpen: searchPanelOpen(previous.b.state),
        focusedSide,
        externalFocus,
      }
      previous.destroy()
      setLayoutMode(nextMode)
      mounted = mountEditors(nextMode, carry)
    }
    syncLayoutMode()
    observer = new ResizeObserver(() => {
      syncLayoutMode()
      restore?.schedule()
    })
    observer.observe(scrollContainer)
    const scaleObserver = new MutationObserver(() => syncLayoutMode())
    scaleObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "data-ui-scale"] })
    window.addEventListener("resize", syncLayoutMode, { signal: lifetime.signal })
    lifetime.signal.addEventListener("abort", () => scaleObserver.disconnect(), { once: true })
    if (initialPosition) {
      restore.schedule()
    }
    scrollContainer.addEventListener("scroll", saveRootPosition, { signal: lifetime.signal })
    for (const name of ["pointerdown", "wheel", "keydown"] as const)
      scrollContainer.addEventListener(name, takeOver, { capture: true, passive: true, signal: lifetime.signal })
    onCleanup(() => {
      // Keep the last live root position when removing the reader collapses its layout.
      saveRootPosition()
      const current = mounted
      if (current) {
        setArtifactDiffPosition(owner.id, {
          original: { selection: current.a.state.selection, scroll: current.a.scrollSnapshot() },
          modified: { selection: current.b.state.selection, scroll: current.b.scrollSnapshot() },
          lineWrapping: wrapping.enabled(),
          scroll: rootPosition,
          expanded: { original: [...expanded.original], modified: [...expanded.modified] },
        }, owner.authority)
        current.destroy()
      }
      lifetime.abort()
      observer?.disconnect()
      restore?.cancel()
      mounted = undefined
    })
    loadLanguage()
  })

  createEffect(() => {
    const original = editorLabel("original")
    const modified = editorLabel("modified")
    syncSideHeaderLabels()
    if (!mounted) return
    mounted.a.dispatch({ effects: originalContent.reconfigure(codeEditorContent({ readOnly: true, ariaLabel: original })) })
    mounted.b.dispatch({ effects: modifiedContent.reconfigure(codeEditorContent({ readOnly: true, ariaLabel: modified })) })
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

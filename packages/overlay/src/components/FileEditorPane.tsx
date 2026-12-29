import { createEffect, For, onCleanup, Show } from "solid-js"
import {
  fileEditorNavigationBlockedTabID,
  fileEditorReserved,
  requestFileExplorerFolder,
  resolveScrollSyncedMarkdownFragment,
  selectFileTab,
} from "../services/file-workbench"
import { DocumentSelectionActions } from "./DocumentSelectionActions"
import { DocumentOutputActions } from "./DocumentOutputActions"
import { MarkdownWritingToolbar } from "./MarkdownWritingToolbar"
import { markdownWritingMode } from "./FileEditorPane.draft-actions"
import { matchesPrimaryModifier } from "../solid/hotkey"
import { MarkdownPreviewFind } from "./MarkdownPreviewFind"
import { boardStore } from "../store/board"
import { localeTag, t } from "../utils/i18n"
import { localizedSymbolKindLabel } from "../utils/symbol-kind"
import { formatErrorDetails } from "../utils/error-details"
import { resolveMarkdownSplitOutlineTargetLine } from "../utils/markdown-preview-anchor"
import { isFormSubmitShortcut, isImeKeyboardEvent, isPlainEscapeKey, resolveClearableSearchEscape } from "../utils/keyboard"
import { hasBlockingModalLayer } from "../utils/top-layer"
import { MarkdownOutline } from "./MarkdownOutline"
import { createSearchResultNavigation, SearchField } from "./ui/SearchField"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { SegmentedControl } from "./ui/SegmentedControl"
import { createFileEditorPaneController } from "./FileEditorPane.controller"
import { setImageNotices, type FileEditorPaneProps } from "./FileEditorPane.review"
import { isUnconfirmedSave } from "./FileEditorPane.io"
import { renderFileEditorHeader } from "./FileEditorPane.header"
import { renderFileEditorBody } from "./FileEditorPane.body"
import { renderFileEditorLeave } from "./FileEditorPane.leave"
import { renderFileEditorComparison } from "./FileEditorPane.comparison"

export type { FileEditorTextShortcuts } from "./FileEditorPane.review"

export function FileEditorPane(props: FileEditorPaneProps) {
  const controller = createFileEditorPaneController(props)
  const {
    editor: {
      textView,
      pendingCell,
      contentTarget,
      content,
      loading,
      path,
      fileTitle,
      pathClipboard,
      fileIdentityLabel,
      textContent,
      dirty,
      resourceReady,
      isBusy,
      activeEditor,
      switchTextView,
    },
    navigation: {
      outlineOpen,
      setOutlineOpen,
      outlineQuery,
      setOutlineQuery,
      editorNavigation,
      toggleDocumentOutline,
      jumpToDocumentSymbol,
      findInFile,
      replaceInFile,
      handleGoToLineShortcut,
      documentSymbols,
      filteredDocumentSymbols,
      lineCopy,
      addSelectionOrFileToChat,
    },
    media: {
      downloading,
      tableFormat,
      originalDownloadFailure,
      expanded,
      syncExpanded,
      ownsWritableProject,
      writable,
      withDownload,
    },
    review: {
      comparison,
      markdownPreview,
      previewableFile,
      previewVisible,
      markdownPreviewVisible,
      ownsRenderedPreview,
      comparisonUnavailable,
      pendingDiskUpdate,
      needsDiskComparison,
      compareWithDisk,
    },
    writing: {
      markdownNavigation,
      markdownOutlineOpen,
      setMarkdownOutlineOpen,
      markdownOutlineID,
      markdownSplitVisible,
      selection,
      markdownOutput,
      syncScroll,
      setSyncScroll,
      stats,
      uploading,
      writingError,
      setWritingError,
      canWriteMarkdown,
      applyWriting,
      insertImages,
      projectNotices,
    },
    actions: {
      error,
      leaveDialogOpen,
      formatWarning,
      fileErrorDetails,
      saveDraftCopyAction,
      fileFeedbackAction,
      fileFeedbackMessage,
      save,
      reload,
    },
    refs,
  } = controller
  const {
    activeMarkdownFragment,
    setActiveMarkdownFragment,
    setFindMarkdownFragment,
    effectiveMarkdownFragment,
  } = lineCopy
  let explicitMarkdownFragment: string | undefined

  const syncFindMatchFragment = (range: Range | null) => {
    const preview = markdownPreview()
    const sections = markdownNavigation()?.sections
    if (!range || !preview || !sections?.length) {
      setFindMarkdownFragment(undefined)
      return
    }
    const headings = Array.from(preview.querySelectorAll<HTMLElement>("[data-markdown-heading]"))
    if (headings.length === 0) {
      setFindMarkdownFragment(undefined)
      return
    }
    const targetNode = range.startContainer
    let matchedIndex = -1
    for (let i = 0; i < headings.length && i < sections.length; i++) {
      const heading = headings[i]!
      if (heading.contains(targetNode)) {
        matchedIndex = i
        break
      }
      const relation = heading.compareDocumentPosition(targetNode)
      if ((relation & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) {
        matchedIndex = i
      } else {
        break
      }
    }
    setFindMarkdownFragment(matchedIndex >= 0 ? sections[matchedIndex]?.fragment : sections[0]?.fragment)
  }

  createEffect(() => {
    const paneActive = props.active()
    const visible = markdownPreviewVisible()
    const preview = markdownPreview()
    const nav = markdownNavigation()
    if (!visible || !preview || !nav || nav.sections.length === 0) {
      explicitMarkdownFragment = undefined
      setActiveMarkdownFragment(undefined)
      return
    }
    if (!paneActive) return
    const sections = nav.sections
    const availableFragments = sections.map((section) => section.fragment)
    if (explicitMarkdownFragment && !availableFragments.includes(explicitMarkdownFragment)) {
      explicitMarkdownFragment = undefined
    }
    const syncFromScroll = () => {
      if (!preview.isConnected || !props.active()) return
      const containerRect = preview.getBoundingClientRect()
      if (containerRect.height <= 0 || containerRect.width <= 0) return
      const headings = Array.from(preview.querySelectorAll<HTMLElement>("[data-markdown-heading]"))
      if (headings.length === 0) {
        setActiveMarkdownFragment((current) =>
          resolveScrollSyncedMarkdownFragment({
            explicitFragment: explicitMarkdownFragment,
            computedFragment:
              current && availableFragments.includes(current) ? current : sections[0]?.fragment,
            availableFragments,
          }),
        )
        return
      }
      const containerTop = containerRect.top
      let activeIdx = 0
      for (let i = 0; i < headings.length && i < sections.length; i++) {
        if (headings[i]!.getBoundingClientRect().top <= containerTop + 40) {
          activeIdx = i
        } else {
          break
        }
      }
      setActiveMarkdownFragment(
        resolveScrollSyncedMarkdownFragment({
          explicitFragment: explicitMarkdownFragment,
          computedFragment: sections[activeIdx]?.fragment,
          availableFragments,
        }),
      )
    }
    let frame = requestAnimationFrame(syncFromScroll)
    const clearExplicitTarget = () => {
      explicitMarkdownFragment = undefined
    }
    const onScroll = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(syncFromScroll)
    }
    const resizeObserver = new ResizeObserver(() => {
      onScroll()
    })
    resizeObserver.observe(preview)
    preview.addEventListener("scroll", onScroll, { passive: true })
    preview.addEventListener("wheel", clearExplicitTarget, { passive: true })
    preview.addEventListener("pointerdown", clearExplicitTarget, { passive: true })
    preview.addEventListener("touchstart", clearExplicitTarget, { passive: true })
    preview.addEventListener("keydown", clearExplicitTarget)
    const sourceRoot = refs.readerFrame?.querySelector<HTMLElement>(".cm-scroller, .file-editor-source")
    sourceRoot?.addEventListener("wheel", clearExplicitTarget, { passive: true })
    sourceRoot?.addEventListener("pointerdown", clearExplicitTarget, { passive: true })
    sourceRoot?.addEventListener("keydown", clearExplicitTarget)
    onCleanup(() => {
      cancelAnimationFrame(frame)
      resizeObserver.disconnect()
      preview.removeEventListener("scroll", onScroll)
      preview.removeEventListener("wheel", clearExplicitTarget)
      preview.removeEventListener("pointerdown", clearExplicitTarget)
      preview.removeEventListener("touchstart", clearExplicitTarget)
      preview.removeEventListener("keydown", clearExplicitTarget)
      sourceRoot?.removeEventListener("wheel", clearExplicitTarget)
      sourceRoot?.removeEventListener("pointerdown", clearExplicitTarget)
      sourceRoot?.removeEventListener("keydown", clearExplicitTarget)
    })
  })

  let outlineListEl: HTMLDivElement | undefined
  const outlineNavigation = createSearchResultNavigation(
    () =>
      Array.from(
        outlineListEl?.querySelectorAll<HTMLButtonElement>('[data-ui="file-editor-outline-item"]:enabled') ?? [],
      ),
    {
      returnToSearch: () => refs.outlineSearchInput,
      pageViewport: () => outlineListEl,
    },
  )
  return (
    <section
      class="file-editor-pane"
      data-loading={loading() ? "true" : undefined}
      ref={(frame) => {
        refs.readerFrame = frame
        frame.addEventListener("toggle", syncExpanded)
        onCleanup(() => frame.removeEventListener("toggle", syncExpanded))
      }}
      role={expanded() ? "dialog" : undefined}
      aria-label={expanded() ? fileTitle() : t("file_editor.title")}
      onPointerDown={() => {
        if (props.active()) selectFileTab(props.tabID)
      }}
      onFocusIn={() => {
        if (props.active()) selectFileTab(props.tabID)
      }}
      onKeyDown={(event) => {
        if (event.defaultPrevented || isImeKeyboardEvent(event) || !matchesPrimaryModifier(event)) return
        if (event.target instanceof Node && !event.currentTarget.contains(event.target)) return
        if (hasBlockingModalLayer()) return
        const key = event.key.toLowerCase()
        if (tableFormat() && previewVisible() && !event.altKey && (key === "z" || key === "y") &&
          !(event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) &&
          !pendingCell() && activeEditor() && ownsWritableProject() && !isBusy() && !fileEditorReserved() && !comparison()) {
          event.preventDefault()
          editorNavigation()?.history(key === "y" || event.shiftKey ? "redo" : "undo")
          return
        }
        if (event.shiftKey && !event.altKey && key === "l") {
          event.preventDefault()
          event.stopPropagation()
          addSelectionOrFileToChat()
          return
        }
        if (event.shiftKey && !event.altKey && key === "o" && textContent()) {
          event.preventDefault()
          event.stopPropagation()
          toggleDocumentOutline()
          return
        }
        if (event.shiftKey) return
        if (event.altKey) {
          if (handleGoToLineShortcut(event)) {
            event.preventDefault()
            event.stopPropagation()
          }
          return
        }
        if (key === "s") {
          event.preventDefault()
          void save()
        } else if (key === "f" && textContent()) {
          event.preventDefault()
          event.stopPropagation()
          findInFile()
        } else if (key === "h" && textContent()) {
          event.preventDefault()
          event.stopPropagation()
          replaceInFile()
        }
      }}
    >
      <Show
        when={path()}
        fallback={
          <div class="file-editor-empty">
            <Icon name="file-document" size="medium" />
            <p>{t("file_editor.empty")}</p>
          </div>
        }
      >
        {renderFileEditorHeader(controller)}
        <Show when={fileEditorNavigationBlockedTabID() === props.tabID && !error()}>
          <Feedback tone="info">
            {isBusy() || fileEditorReserved() ? t("file_editor.navigation_busy") : t("file_editor.navigation_ready_retry")}
          </Feedback>
        </Show>
        <Show when={pathClipboard.failure() ?? lineCopy.failure()}>
          {(failure) => <Feedback tone="error" title={t("clipboard.copy_failed")} details={failure().details}>{failure().message}</Feedback>}
        </Show>
        <Show when={textContent() && outlineOpen()}>
          <div class="file-editor-outline" data-ui="file-editor-outline-panel" role="region" aria-label={t("file_editor.outline")}>
            <div class="file-editor-outline__bar">
              <SearchField
                class="file-editor-outline__search"
                size="sm"
                clearable
                spellcheck={false}
                autocomplete="off"
                autocapitalize="off"
                inputRef={(el) => {
                  refs.outlineSearchInput = el
                }}
                inputDataUI="file-editor-outline-input"
                clearDataUI="file-editor-outline-clear"
                value={outlineQuery()}
                placeholder={t("file_editor.outline_placeholder")}
                resultFocusTarget={outlineNavigation.resultFocusTarget}
                onValueChange={setOutlineQuery}
                onKeyDown={(event) => {
                  if (isPlainEscapeKey(event)) {
                    if (resolveClearableSearchEscape(outlineQuery()) === "clear") return
                    event.preventDefault()
                    event.stopPropagation()
                    setOutlineOpen(false)
                    editorNavigation()?.focus()
                  } else if (isFormSubmitShortcut(event, false)) {
                    const first = filteredDocumentSymbols()[0]
                    if (first) {
                      event.preventDefault()
                      jumpToDocumentSymbol(first)
                    }
                  }
                }}
              />
              <span class="file-editor-outline__count">
                {filteredDocumentSymbols().length.toLocaleString(localeTag())}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                title={t("common.close")}
                aria-label={t("common.close")}
                onClick={() => setOutlineOpen(false)}
              >
                <Icon name="close" size="compact" />
              </Button>
            </div>
            <div
              ref={(el) => {
                outlineListEl = el
              }}
              class="file-editor-outline__list"
              role="group"
              aria-label={t("file_editor.outline")}
            >
              <Show
                when={filteredDocumentSymbols().length > 0}
                fallback={<div class="file-editor-outline__empty">{t("file_editor.outline_empty")}</div>}
              >
                <For each={filteredDocumentSymbols()}>
                  {(sym) => (
                    <button
                      type="button"
                      class="file-editor-outline__item"
                      data-ui="file-editor-outline-item"
                      data-symbol-kind={sym.kind}
                      aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Escape"
                      style={{ "--outline-depth": String(sym.depth) }}
                      onKeyDown={outlineNavigation.handleResultKeyDown}
                      onClick={() => jumpToDocumentSymbol(sym)}
                    >
                      <span class="file-editor-outline__kind">{localizedSymbolKindLabel(sym.kind, sym.detail)}</span>
                      <span class="file-editor-outline__name" title={sym.name}>
                        {sym.name}
                      </span>
                      <span class="file-editor-outline__line">L{sym.line}</span>
                    </button>
                  )}
                </For>
              </Show>
            </div>
          </div>
        </Show>
        <Show when={previewableFile()}>
          <div class="file-editor-text-toolbar">
            <Show
              when={previewableFile() === "markdown"}
              fallback={
                <SegmentedControl<"source" | "preview">
                  size="sm"
                  value={textView() === "preview" ? "preview" : "source"}
                  ariaLabel={t("file_editor.view")}
                  options={[
                    { value: "source", label: t("file_editor.view_source") },
                    { value: "preview", label: t(tableFormat() ? "file.table_view" : previewableFile() === "json" ? "file.tree_view" : "file_editor.view_preview") },
                  ]}
                  onChange={switchTextView}
                />
              }
            >
              <SegmentedControl<"source" | "split" | "preview">
                size="sm"
                value={textView() === "preview" ? "preview" : textView() === "split" ? "split" : "source"}
                ariaLabel={t("file_editor.view")}
                options={[
                  { value: "source", label: t("file_editor.view_source") },
                  { value: "split", label: t("file_editor.view_split") },
                  { value: "preview", label: t("file_editor.view_preview") },
                ]}
                onChange={switchTextView}
              />
            </Show>
            <Show when={markdownOutput()}>{source =>
              <DocumentOutputActions source={source()} disabled={downloading()} run={withDownload} />
            }</Show>
            <Show when={markdownSplitVisible()}>
              <Button type="button" size="sm" variant="ghost" tone="neutral"
                class="file-editor-toolbar-toggle"
                data-active={syncScroll() ? "true" : undefined}
                data-ui="markdown-scroll-sync-toggle" aria-pressed={syncScroll()} onClick={() => setSyncScroll(!syncScroll())}>
                {t("markdown.sync")}
              </Button>
            </Show>
            <Show when={markdownPreviewVisible()}>
              <Button ref={refs.markdownOutlineTrigger} type="button" variant="ghost" size="sm" tone="neutral"
                class="file-editor-toolbar-toggle"
                data-active={markdownOutlineOpen() ? "true" : undefined}
                disabled={!resourceReady() || fileEditorReserved() || !markdownNavigation()?.sections.length}
                aria-expanded={Boolean(markdownPreviewVisible() && markdownOutlineOpen() && markdownNavigation())}
                aria-controls={markdownPreviewVisible() && markdownOutlineOpen() && markdownNavigation() ? markdownOutlineID : undefined}
                onClick={() => {
                  const next = !markdownOutlineOpen()
                  if (next) setOutlineOpen(false)
                  setMarkdownOutlineOpen(next)
                }}>
                <Icon name="config-expert-squad-details" size="compact" />
                <span>{t("file_editor.contents")}</span>
              </Button>
            </Show>
          </div>
        </Show>
        <Show when={previewableFile() === "markdown" && writable() && markdownWritingMode(textView()) && contentTarget()} keyed>
          <MarkdownWritingToolbar apply={applyWriting} insertImages={insertImages} uploading={uploading()}
            disabled={!canWriteMarkdown()} />
        </Show>
        <Show when={markdownPreviewVisible()}>
          <MarkdownPreviewFind
            region={markdownPreview()}
            revision={markdownNavigation()}
            onReady={open => { refs.openPreviewFind = open }}
            onActiveMatchChange={syncFindMatchFragment}
          />
        </Show>
        <Show when={writingError()}>{failure =>
          <Feedback tone="warning" details={failure().cause ? formatErrorDetails(failure().cause) : undefined}
            actions={<Button type="button" size="sm" tone="neutral" variant="ghost"
              onClick={() => setWritingError(undefined)}>{t("common.close")}</Button>}>{t(failure().key)}</Feedback>}
        </Show>
        <For each={projectNotices()}>{item =>
          <Feedback tone="warning" actions={<>
            <Button type="button" size="sm" tone="neutral" variant="outline"
              onClick={event => requestFileExplorerFolder({
                origin: event.currentTarget, directory: item.directory, authority: item.authority,
                path: item.parent, selectionEpoch: boardStore.selectEpoch,
              })}>{t("markdown.reveal")}</Button>
            <Button type="button" size="sm" tone="neutral" variant="ghost"
              onClick={() => setImageNotices(items => items.filter(other => other !== item))}>{t("common.close")}</Button>
          </>}>
            {t(item.confirmed ? "markdown.published" : "markdown.unknown", { paths: item.paths.join(", ") })}
          </Feedback>}
        </For>
        <Show when={markdownPreviewVisible() && markdownOutlineOpen() && markdownNavigation()}>
          {(navigation) => <MarkdownOutline id={markdownOutlineID} name={fileIdentityLabel()} navigation={navigation()}
            activeFragment={effectiveMarkdownFragment() ?? activeMarkdownFragment()}
            onClose={() => {
              setMarkdownOutlineOpen(false)
              refs.markdownOutlineTrigger?.focus({ preventScroll: true })
            }}
            onSelect={(fragment) => {
              const preview = markdownPreview()
              const currentNavigation = navigation()
              if (preview && ownsRenderedPreview(preview) && markdownNavigation() === currentNavigation) {
                const decoded = (() => {
                  try {
                    return decodeURIComponent(fragment)
                  } catch {
                    return fragment
                  }
                })()
                explicitMarkdownFragment = decoded
                setActiveMarkdownFragment(decoded)
                const splitLine = resolveMarkdownSplitOutlineTargetLine({
                  splitVisible: markdownSplitVisible(),
                  fragment: decoded,
                  sections: currentNavigation.sections,
                  symbols: documentSymbols(),
                })
                const paneHeight = preview.closest<HTMLElement>(".file-editor-pane")?.clientHeight ?? 0
                if (paneHeight > 0 && paneHeight <= 460) {
                  setMarkdownOutlineOpen(false)
                  requestAnimationFrame(() => {
                    if (!preview.isConnected || !ownsRenderedPreview(preview) || markdownNavigation() !== currentNavigation) return
                    const found = currentNavigation.revealSection(fragment)
                    controller.editor.reportMarkdownSectionNavigation(found ? "found" : "missing")
                    if (splitLine !== undefined) {
                      editorNavigation()?.revealLine(splitLine)
                    }
                  })
                  return
                }
                const found = currentNavigation.revealSection(fragment)
                controller.editor.reportMarkdownSectionNavigation(found ? "found" : "missing")
                if (splitLine !== undefined) {
                  editorNavigation()?.revealLine(splitLine)
                }
              }
            }} />}
        </Show>
        <Show when={pendingDiskUpdate() && content() && resourceReady() && !needsDiskComparison()}>
          <Feedback
            class="file-editor-load-feedback file-editor-compare-feedback"
            tone="info"
            actions={<>
              <Show when={writable()}>
                <Button type="button" variant="outline" size="sm" tone="neutral"
                  disabled={fileEditorReserved()}
                  aria-disabled={comparisonUnavailable() || undefined}
                  onClick={() => {
                    if (!comparisonUnavailable()) void compareWithDisk()
                  }}>
                  {t("file_editor.compare")}
                </Button>
              </Show>
              {saveDraftCopyAction()}
              <Button type="button" variant="outline" size="sm" tone="accent"
                disabled={isBusy() || fileEditorReserved()} onClick={() => void reload()}>
                {t("file_editor.reload")}
              </Button>
            </>}
          >
            {t(dirty() ? "file_editor.disk_update_dirty" : "file_editor.disk_update")}
          </Feedback>
        </Show>
        <Show when={!leaveDialogOpen() && !originalDownloadFailure() && error()}>{(failure) =>
          <Feedback
            class="file-editor-error file-editor-compare-feedback"
            tone={isUnconfirmedSave(failure().messageKey) ? "warning" : "error"}
            details={fileErrorDetails(failure())}
            actions={fileFeedbackAction()}
          >
            {fileFeedbackMessage()}
          </Feedback>
        }
        </Show>
        {renderFileEditorBody(controller, props)}
        <DocumentSelectionActions controller={selection} />
        <Show when={formatWarning()}>
          {warning => <Feedback tone="warning" details={warning().diagnostic}>{t(warning().key)}</Feedback>}
        </Show>
        <Show when={previewableFile() === "markdown" && stats()}>
          <div class="markdown-stats" data-ui="markdown-reading-stats" title={t("markdown.estimate")}>{stats()}</div>
        </Show>
      </Show>
      {renderFileEditorLeave(controller)}
      {renderFileEditorComparison(controller)}
    </section>
  )
}

import { For, Match, Show, Suspense, Switch } from "solid-js"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { isApiAuthorityCurrent } from "../services/api"
import { getHostTransport } from "../services/host-transport-runtime"
import { settingsStore } from "../store/settings"
import { nativeOpen } from "../utils/native"
import {
  fileEditorRevealRevision, fileEditorAdmissionPhase, fileEditorNavigationBlocked, fileEditorReserved,
  requestFileExplorerFolder,
} from "../services/file-workbench"
import { DocumentSelectionActions } from "./DocumentSelectionActions"
import { DocumentOutputActions } from "./DocumentOutputActions"
import { MarkdownWritingToolbar } from "./MarkdownWritingToolbar"
import { MarkdownPreviewFind } from "./MarkdownPreviewFind"
import { OfficePreview } from "./OfficePreview"
import { openProjectPathInEditor } from "../services/workspace"
import { boardStore } from "../store/board"
import { localeTag, t } from "../utils/i18n"
import { formatErrorDetails } from "../utils/error-details"
import { fileIconName } from "../utils/file-icon"
import { closeArtifactWorkspace, openArtifactWorkspace, topLayerPortalMount } from "../utils/top-layer"
import { projectFileLocation } from "../utils/server-path"
import { StaticTextPart } from "./TextPart"
import { MarkdownOutline } from "./MarkdownOutline"
import { documentChatTarget } from "../services/right-dock-chat-bridge"
import { SearchField } from "./ui/SearchField"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { Badge } from "./ui/Badge"
import { Dialog } from "./ui/Dialog"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Feedback } from "./ui/Feedback"
import { PreviewableImage } from "./ImagePreview"
import { TextDiffView } from "./DiffView"
import { type ComparisonMode } from "../utils/document-review"
import { SegmentedControl } from "./ui/SegmentedControl"
import { ZipPreview } from "./ZipPreview"
import { createFileEditorPaneController, type FileEditorPaneController } from "./FileEditorPane.controller"
import { setImageNotices, type FileComparison, type FileEditorPaneProps } from "./FileEditorPane.review"
import {
  WorkspaceHtmlPreview, PdfPreview, CodeEditor, WorkspaceTablePreview, TreeArtifact,
} from "./FileEditorPane.previews"
import { readFileContent, isUnconfirmedSave, canEdit } from "./FileEditorPane.io"

export type { FileEditorTextShortcuts } from "./FileEditorPane.review"

export function FileEditorPane(props: FileEditorPaneProps) {
  const {
    editor: {
      detachedDraft, draft, saving, textView, draftRevision, pendingCell, setPendingCell, contentTarget, content,
      loading, target, path, displayName, fileTitle, fileTitleLabel, pathClipboard, fileIdentityLabel, textContent,
      dirty, identityOf, resourceReady, missingLinkedSection, isBusy, activeEditor, switchTextView, updateDraft,
    },
    navigation: {
      savedBaseline, outlineOpen, setOutlineOpen, outlineQuery, setOutlineQuery, editorNavigation,
      setEditorNavigation, setSelectionInfo, revealFocusOrigin, fileLocation, fullFileLocation, showFileLocation,
      folderTarget, revealRenderedDocument, toggleDocumentOutline, jumpToDocumentSymbol, textNavigationTarget,
      runTextNavigation, findInFile, replaceInFile, handleGoToLineShortcut, filteredDocumentSymbols,
      activeBreadcrumbSymbol, returnToPreviousDocument, showContainingFolder, currentLineRefBadge,
      currentLineReference, lineCopy, breadcrumbSegments, addSelectionOrFileToChat,
    },
    media: {
      htmlDependencies, downloading, setPdfNavigation, tableFormat, projectBinary, officeSource, zipSource,
      originalDownloadOnly, binarySizeLabel, originalDownloadFailure, downloadable, expanded, expandLabel,
      syncExpanded, ownsWritableProject, tableFile, tableOwner, editTable, htmlPage, mediaKind, mediaSource,
      mediaFailure, pdfSource, writable, withDownload, downloadCurrentFile,
    },
    review: {
      previewRevision, comparison, comparisonMode, comparisonView, setComparisonView, reviewError, adopting,
      markdownPreview, setMarkdownPreview, comparisonDialogID, setImagePreviewTrigger, previewableFile,
      previewVisible, markdownPreviewVisible, ownsRenderedPreview, claimPreviewFocus, comparisonReading,
      comparisonUnavailable, pendingDiskUpdate, previewImages, jsonPreviewPayload, svgPreviewUrl, storedHtmlPreview,
      needsDiskComparison, comparisonDiskContent, comparisonOutdated, comparisonPair, snapshot, reviewUnavailable,
      documentDiff, changeMode, retireComparison, comparedDiskForBase, adoptComparedDiskBase, compareWithDisk,
      previewActive,
    },
    writing: {
      markdownNavigation, setMarkdownNavigation, markdownOutlineOpen, setMarkdownOutlineOpen, markdownOutlineID,
      markdownSplitVisible, imageSource, selection, markdownOutput, syncScroll, setSyncScroll, markdownModel, stats,
      sourceActive, uploading, writingError, setWritingError, canWriteMarkdown, applyWriting, checkTask,
      insertImages, projectNotices, setSourceTarget, hasTextSelection,
    },
    actions: {
      rebindDraft, reloading, error, loadFailure, leaveDialogOpen, leaveSaving, leavePrompt, unsavedDialogID,
      formatWarning, saveStatus, fileErrorDetails, readFailureKind, saveDraftCopyAction, fileFeedbackAction, fileFeedbackMessage,
      save, finishLeaveDecision, reload, closeCurrentFile, revertDraft, saveAndLeave,
    },
    refs,
  }: FileEditorPaneController = createFileEditorPaneController(props)
  return (
    <section
      class="file-editor-pane"
      ref={(frame) => {
        refs.readerFrame = frame
        frame.addEventListener("toggle", syncExpanded)
      }}
      role={expanded() ? "dialog" : undefined}
      aria-label={expanded() ? fileTitle() : t("file_editor.title")}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.isComposing || !(event.ctrlKey || event.metaKey)) return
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
        <header class="file-editor-header" data-text-navigation={textContent() ? "" : undefined}>
          <Show when={detachedDraft() && !loading()}>
            <Feedback tone="warning" actions={<>
              <Button type="button" size="sm" tone="neutral" variant="outline"
                disabled={isBusy() || downloading() || fileEditorReserved()}
                onClick={() => void downloadCurrentFile()}>{t("file_editor.download_draft")}</Button>
              <Button type="button" size="sm" tone="accent" variant="outline"
                disabled={isBusy() || !!pendingCell() || fileEditorReserved()}
                onClick={() => void rebindDraft()}>{t("file_editor.rebind_draft")}</Button>
            </>}>{t("file_editor.connection_changed")}</Feedback>
          </Show>
          <div class="file-editor-header-top">
            <div class="file-editor-identity">
              <Show when={target()?.previousDocument}>
                <Button type="button" variant="ghost" size="icon" tone="neutral"
                  disabled={isBusy() || fileEditorReserved()}
                  title={t("file_editor.return_to_document")} aria-label={t("file_editor.return_to_document")}
                  onClick={() => void returnToPreviousDocument()}>
                  <Icon name="nav-back" />
                </Button>
              </Show>
              <div class="file-editor-title" title={[displayName(), filePathLabel(fullFileLocation())].filter(Boolean).join("\n")}>
                <span class="file-editor-title-name">{fileTitleLabel()}</span>
              </div>
              <Show when={!target()?.attachment}>
                <Button type="button" variant="ghost" size="icon" tone="neutral"
                  class="file-editor-copy-path"
                  title={pathClipboard.label()} aria-label={pathClipboard.label()}
                  aria-disabled={pathClipboard.pending() || undefined} aria-busy={pathClipboard.pending() || undefined}
                  onClick={() => void pathClipboard.copy()}>
                  <Icon name={pathClipboard.copied() ? "check" : "copy"} size="compact" />
                </Button>
              </Show>
            </div>
            <div class="file-editor-actions">
              <Show
                when={!loading() && content() && !writable() || target()?.sourceAbsolutePath}
                fallback={
                  <>
                    <Show when={writable() && dirty() && Boolean(savedBaseline())}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        tone="neutral"
                        class="file-editor-revert"
                        data-ui="file-editor-revert"
                        disabled={isBusy() || fileEditorReserved()}
                        title={t("file_editor.revert_hint")}
                        aria-label={t("file_editor.revert")}
                        onClick={(event) => void revertDraft(event.currentTarget)}
                      >
                        <Icon name="rewind" size="compact" />
                        <span>{t("file_editor.revert")}</span>
                      </Button>
                    </Show>
                    <Button
                      type="button"
                      variant={dirty() ? "solid" : "ghost"}
                      size="sm"
                      tone={dirty() ? "accent" : "neutral"}
                      data-ui="file-editor-save"
                      data-dirty={dirty() ? "true" : "false"}
                      title={`${t("common.save")} (Ctrl/Cmd+S)`}
                      aria-keyshortcuts="Control+s Meta+s"
                      disabled={detachedDraft() || !resourceReady() || fileEditorReserved()}
                      aria-disabled={!dirty() || isBusy() || fileEditorReserved() || undefined}
                      aria-busy={saving() || undefined}
                      onClick={() => void save()}
                    >
                      {t("common.save")}
                    </Button>
                  </>
                }
              >
                <Badge tone="neutral" size="sm">{t("file_editor.read_only")}</Badge>
              </Show>
              <Button
                type="button"
                variant={hasTextSelection() ? "outline" : "ghost"}
                size={hasTextSelection() ? "sm" : "icon"}
                tone={hasTextSelection() ? "accent" : "neutral"}
                class="file-editor-add-to-chat"
                data-ui="file-editor-add-to-chat"
                disabled={!path() || fileEditorReserved()}
                title={`${t(hasTextSelection() ? "file_editor.add_selection_to_chat" : "file_editor.reference_in_chat")} (Ctrl/Cmd+Shift+L)`}
                aria-label={t(hasTextSelection() ? "file_editor.add_selection_to_chat" : "file_editor.reference_in_chat")}
                onClick={addSelectionOrFileToChat}
              >
                <Icon name="quotation" size="compact" />
                <Show when={hasTextSelection()}>
                  <span>{t("file_editor.add_to_chat_short")}</span>
                </Show>
              </Button>
              <Show when={textContent()}>
                <Button type="button" variant="ghost" size="icon" tone="neutral"
                  disabled={!textNavigationTarget()}
                  title={`${t("file_editor.find")} (Ctrl/Cmd+F)`}
                  aria-label={t("file_editor.find")} aria-keyshortcuts="Control+f Meta+f"
                  onClick={findInFile}>
                  <Icon name="search" size="compact" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  data-ui="file-editor-outline-toggle"
                  aria-pressed={outlineOpen()}
                  disabled={!resourceReady() || fileEditorReserved()}
                  title={`${t("file_editor.outline")} (Ctrl/Cmd+Shift+O)`}
                  aria-label={t("file_editor.outline")}
                  aria-keyshortcuts="Control+Shift+O Meta+Shift+O"
                  onClick={toggleDocumentOutline}
                >
                  <Icon name="config-expert-squad-details" size="compact" />
                </Button>
              </Show>
              <Show when={officeSource() || pdfSource()}>
                <Button type="button" variant="ghost" size="icon" tone="neutral"
                  title={expandLabel()} aria-label={expandLabel()} aria-expanded={expanded()}
                  onClick={() => expanded() ? closeArtifactWorkspace(refs.readerFrame) : openArtifactWorkspace(refs.readerFrame)}>
                  <Icon name={expanded() ? "restore" : "maximize"} size="compact" />
                </Button>
              </Show>
              <DropdownMenu.Root placement="bottom-end" gutter={6} fitViewport>
                <DropdownMenu.Trigger
                  as={Button}
                  ref={refs.moreActionsTrigger}
                  type="button"
                  variant="ghost"
                  size="icon"
                  tone="neutral"
                  data-ui="file-editor-more"
                  disabled={!resourceReady() || fileEditorReserved()}
                  title={t("common.more")}
                  aria-label={t("common.more")}
                >
                  <Icon name="more-horizontal" size="compact" />
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal mount={topLayerPortalMount(refs.moreActionsTrigger)}>
                  <DropdownMenu.Content class="file-editor-more-menu" data-ui="file-editor-more-menu">
                    <Show when={writable()}>
                      <DropdownMenu.Item
                        data-ui="file-editor-compare"
                        disabled={!resourceReady() || fileEditorReserved() || comparisonUnavailable()}
                        onSelect={() => void compareWithDisk()}
                      >
                        <Icon name="git-compare" size="compact" />
                        <span>{t("file_editor.compare")}</span>
                      </DropdownMenu.Item>
                    </Show>
                    <Show when={textContent()}>
                      <DropdownMenu.Item
                        disabled={!textNavigationTarget()}
                        onSelect={() => runTextNavigation("goToLine")}
                      >
                        <Icon name="locate-current" size="compact" />
                        <span>{t("code_editor.go_to_line")}</span>
                      </DropdownMenu.Item>
                    </Show>
                    <Show when={folderTarget()}>
                      <DropdownMenu.Item
                        disabled={isBusy() || fileEditorReserved()}
                        onSelect={() => {
                          if (refs.moreActionsTrigger) showContainingFolder(refs.moreActionsTrigger)
                        }}
                      >
                        <Icon name="folder-open" size="compact" />
                        <span>{t("file_editor.show_containing_folder")}</span>
                      </DropdownMenu.Item>
                    </Show>
                    <Show when={!target()?.attachment && getHostTransport().capabilities.nativeCommands["workspace.openProjectEditor"]}>
                      <DropdownMenu.Item
                        data-ui="file-editor-open-external-editor"
                        disabled={!resourceReady() || fileEditorReserved()}
                        onSelect={() => void openProjectPathInEditor(settingsStore.projectEditor, fullFileLocation(), target()?.range)}
                      >
                        <Icon name="file-code" size="compact" />
                        <span>{t("file_editor.open_in_external_editor")}</span>
                      </DropdownMenu.Item>
                    </Show>
                    <Show when={!target()?.attachment && getHostTransport().capabilities.nativeCommands["open-path"]}>
                      <DropdownMenu.Item
                        data-ui="file-editor-open-system-app"
                        disabled={!resourceReady() || fileEditorReserved()}
                        onSelect={() => void nativeOpen(fullFileLocation())}
                      >
                        <Icon name="open-external" size="compact" />
                        <span>{t("file_editor.open_with_system_app")}</span>
                      </DropdownMenu.Item>
                    </Show>
                    <Show when={downloadable() && !originalDownloadOnly()}>
                      <DropdownMenu.Item
                        disabled={!resourceReady() || fileEditorReserved() || isBusy() || downloading()}
                        onSelect={() => void downloadCurrentFile()}
                      >
                        <Icon name={downloading() ? "loading" : "download"} size="compact" />
                        <span>{t(downloading() ? "file.downloading" : dirty() ? "file_editor.download_draft" : "file.download")}</span>
                      </DropdownMenu.Item>
                    </Show>
                    <DropdownMenu.Separator />
                    <DropdownMenu.Item
                      data-ui="file-editor-reload"
                      disabled={!resourceReady() || fileEditorReserved() || isBusy()}
                      onSelect={() => void reload()}
                    >
                      <Icon name={reloading() ? "loading" : "refresh"} size="compact" />
                      <span>{t("file_editor.reload")}</span>
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                tone="neutral"
                data-chrome="icon-action"
                data-ui="file-editor-close"
                disabled={!resourceReady() || fileEditorReserved()}
                aria-disabled={isBusy() || fileEditorReserved() || undefined}
                onClick={() => void closeCurrentFile()}
                title={t("file_editor.close", { path: fileIdentityLabel() })}
                aria-label={t("file_editor.close", { path: fileIdentityLabel() })}
              >
                <Icon name="close" size="compact" />
              </Button>
            </div>
          </div>
          <Show when={showFileLocation() || writable() || (textContent() && currentLineReference())}>
            <div class="file-editor-meta">
              <Show when={showFileLocation()}>
                <Show
                  when={(folderTarget() && breadcrumbSegments().length > 0) || activeBreadcrumbSymbol()}
                  fallback={
                    <span class="file-editor-title-path" title={filePathLabel(fullFileLocation())}>
                      {filePathLabel(fileLocation())}
                    </span>
                  }
                >
                  <nav
                    class="file-editor-breadcrumbs"
                    data-ui="file-editor-breadcrumbs"
                    aria-label={filePathLabel(fullFileLocation())}
                  >
                    <Show when={folderTarget()}>
                      <For each={breadcrumbSegments()}>
                        {(segment) => (
                          <>
                            <button
                              type="button"
                              class="file-editor-breadcrumb-btn"
                              title={t("file_editor.reveal_folder", { path: segment.path })}
                              onClick={(event) => showContainingFolder(event.currentTarget, segment.path)}
                            >
                              {segment.label}
                            </button>
                            <span class="file-editor-breadcrumb-sep" aria-hidden="true">/</span>
                          </>
                        )}
                      </For>
                    </Show>
                    <span class="file-editor-breadcrumb-leaf">{fileTitleLabel()}</span>
                    <Show when={activeBreadcrumbSymbol()}>
                      {(sym) => (
                        <>
                          <span class="file-editor-breadcrumb-sep" aria-hidden="true">›</span>
                          <button
                            type="button"
                            class="file-editor-breadcrumb-symbol"
                            data-ui="file-editor-breadcrumb-symbol"
                            data-symbol-kind={sym().kind}
                            title={`${sym().name} · ${t("file_editor.outline")} (Ctrl/Cmd+Shift+O)`}
                            onClick={toggleDocumentOutline}
                          >
                            <span class="file-editor-breadcrumb-symbol__kind">{sym().detail || sym().kind}</span>
                            <span class="file-editor-breadcrumb-symbol__name">{sym().name}</span>
                          </button>
                        </>
                      )}
                    </Show>
                  </nav>
                </Show>
              </Show>
              <div class="file-editor-meta-end">
                <Show when={textContent() && currentLineReference()}>
                  <button
                    type="button"
                    class="file-editor-copy-ref"
                    data-ui="file-editor-copy-ref"
                    data-copied={lineCopy.copied() ? "true" : undefined}
                    title={t(lineCopy.copied() ? "file_editor.ref_copied" : "file_editor.copy_ref_hint", {
                      ref: currentLineReference(),
                    })}
                    aria-label={t(lineCopy.copied() ? "file_editor.ref_copied" : "file_editor.copy_ref_hint", {
                      ref: currentLineReference(),
                    })}
                    onClick={() => void lineCopy.copy()}
                  >
                    <Icon name={lineCopy.copied() ? "check" : "copy"} size="compact" />
                    <span>{currentLineRefBadge()}</span>
                  </button>
                </Show>
                <Show when={writable()}>
                  <span class="file-editor-save-status" role="status" aria-atomic="true" data-dirty={dirty() && !saving() || undefined}>
                    {saveStatus()}
                  </span>
                </Show>
              </div>
            </div>
          </Show>
        </header>
        <Show when={fileEditorNavigationBlocked()}>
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
                inputRef={(el) => {
                  refs.outlineSearchInput = el
                }}
                inputDataUI="file-editor-outline-input"
                value={outlineQuery()}
                placeholder={t("file_editor.outline_placeholder")}
                onValueChange={setOutlineQuery}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault()
                    setOutlineOpen(false)
                  } else if (event.key === "Enter") {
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
            <div class="file-editor-outline__list" role="list">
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
                      style={{ "--outline-depth": String(sym.depth) }}
                      onClick={() => jumpToDocumentSymbol(sym)}
                    >
                      <span class="file-editor-outline__kind">{sym.detail || sym.kind}</span>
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
                aria-expanded={markdownOutlineOpen()} aria-controls={markdownOutlineID}
                onClick={() => setMarkdownOutlineOpen(!markdownOutlineOpen())}>
                <Icon name="config-expert-squad-details" size="compact" />
                <span>{t("file_editor.contents")}</span>
              </Button>
            </Show>
          </div>
        </Show>
        <Show when={previewableFile() === "markdown" && writable() && contentTarget()} keyed>
          <MarkdownWritingToolbar apply={applyWriting} insertImages={insertImages} uploading={uploading()}
            disabled={!canWriteMarkdown()} />
        </Show>
        <Show when={markdownPreviewVisible()}>
          <MarkdownPreviewFind region={markdownPreview()} revision={markdownNavigation()} onReady={open => { refs.openPreviewFind = open }} />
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
            onClose={() => {
              setMarkdownOutlineOpen(false)
              refs.markdownOutlineTrigger?.focus({ preventScroll: true })
            }}
            onSelect={(fragment) => {
              const preview = markdownPreview()
              if (preview && ownsRenderedPreview(preview) && markdownNavigation() === navigation())
                navigation().revealSection(fragment)
            }} />}
        </Show>
        <Show when={pendingDiskUpdate() && content() && resourceReady() && !needsDiskComparison()}>
          <Feedback
            class="file-editor-load-feedback file-editor-compare-feedback"
            tone="info"
            actions={<>
              <Show when={writable()}>
                <Button type="button" variant="outline" size="sm" tone="neutral"
                  disabled={isBusy() || fileEditorReserved()} aria-disabled={comparisonUnavailable() || undefined}
                  onClick={() => void compareWithDisk()}>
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
        <div class="file-editor-body" data-md-split={markdownSplitVisible() ? "true" : undefined}>
          <Show when={htmlPage()}>
            {(page) => (
              <WorkspaceHtmlPreview
                active={page().active}
                title={`${fileIdentityLabel()} · ${t("file_editor.view_preview")}`}
                draft={draft()}
                target={page().target}
                resourceID={page().resourceID}
                authority={page().authority}
                claimReturnFocus={(frame) => ownsRenderedPreview(frame) && claimPreviewFocus(frame, fileEditorRevealRevision())}
                refresh={previewRevision()}
                dependencies={htmlDependencies}
                read={readFileContent}
                download={(path, current) => downloadCurrentFile({ path, current })}
              />
            )}
          </Show>
          <Show
            when={!loading()}
            fallback={
              <div class="file-editor-empty">
                <p>{t("common.loading")}</p>
              </div>
            }
          >
            <Show
              when={!loadFailure()}
              fallback={
                <Feedback
                  class="file-editor-load-feedback"
                  data-ui="file-editor-load-error"
                  tone="error"
                  title={t(`file_editor.load_${readFailureKind()}`)}
                  details={loadFailure() ? formatErrorDetails(loadFailure()!.error) : undefined}
                  actions={
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      ref={refs.loadRetryButton}
                      disabled={!resourceReady() || fileEditorReserved()}
                      aria-disabled={isBusy() || fileEditorReserved() || undefined}
                      aria-busy={reloading() || undefined}
                      onClick={() => void reload()}
                    >
                      {reloading() ? t("common.loading") : t("common.retry")}
                    </Button>
                  }
                >
                  <div class="file-editor-failure-path">{target()?.sourceAbsolutePath || path()}</div>
                  <div>{t(`file_editor.load_${readFailureKind()}_hint`)}</div>
                </Feedback>
              }
            >
              <Switch fallback={
                <div class="file-editor-empty" classList={{ "file-editor-empty--archive": Boolean(zipSource()) }}>
                  <Show when={!zipSource()}><Icon name={fileIconName(fileTitle())} size="medium" /></Show>
                  <Show when={!zipSource()}><p>{t(projectBinary() ? "file_editor.binary_download_hint" : "file_editor.binary")}</p></Show>
                  <Show when={binarySizeLabel()}>{(size) => <p>{size()}</p>}</Show>
                  <Show when={zipSource()}>{(source) => <ZipPreview name={fileTitle()} source={source()} />}</Show>
                  <Show when={projectBinary()}>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      tone="neutral"
                      ref={refs.binaryDownloadButton}
                      disabled={!resourceReady() || fileEditorReserved()}
                      aria-disabled={isBusy() || fileEditorReserved() || downloading() || undefined}
                      aria-busy={downloading() || undefined}
                      onClick={() => void downloadCurrentFile()}
                    >
                      {t(downloading() ? "file.downloading" : originalDownloadFailure() ? "file_editor.retry_download" : "file.download")}
                    </Button>
                  </Show>
                  <Show when={originalDownloadFailure()}>
                    {(failure) => (
                      <Feedback class="file-editor-binary-download-feedback" ref={refs.binaryDownloadFeedback}
                        tone="error" details={fileErrorDetails(failure())}>
                        {t(failure().messageKey)}
                      </Feedback>
                    )}
                  </Show>
                </div>
              }>
                <Match when={imageSource()}>
                  {(src) => (
                    <div class="file-editor-image">
                      <PreviewableImage src={src()} alt={displayName() ?? path()} filename={path()} triggerRef={setImagePreviewTrigger} />
                    </div>
                  )}
                </Match>
                <Match when={mediaKind() && mediaFailure()}>
                  {(failure) => (
                    <Feedback tone="error" details={formatErrorDetails(failure().cause)}>
                      {t("file_editor.preview_resource_failed", { name: fileIdentityLabel() })}
                    </Feedback>
                  )}
                </Match>
                <Match when={mediaKind() && mediaSource()?.url}>
                  <div class="file-editor-media">
                    <Show
                      when={mediaKind() === "video"}
                      fallback={
                        <audio class="file-editor-media__audio" controls preload="metadata" src={mediaSource()!.url} aria-label={fileIdentityLabel()} />
                      }
                    >
                      <video class="file-editor-media__video" controls preload="metadata" src={mediaSource()!.url} aria-label={fileIdentityLabel()} />
                    </Show>
                  </div>
                </Match>
                <Match when={officeSource()} keyed>
                  {(source) => <OfficePreview selection={selection} source={source} name={fileTitle()} />}
                </Match>
                <Match when={pdfSource()}>
                  {(url) => (
                    <PdfPreview selection={selection} filename={fileTitle()} hideFilename url={url()} label={displayName() ?? path()} class="file-editor-pdf"
                      stateKey={identityOf(contentTarget())}
                      onNavigationReady={setPdfNavigation} />
                  )}
                </Match>
                <Match when={textContent()}>
                  <CodeEditor
                    directory={folderTarget()?.directory}
                    savedRevision={savedBaseline()?.revision}
                    onNavigateToLocation={location => { if (props.active()) props.onNavigateToLocation(location) }}
                    onOpenProblems={props.onOpenProblems}
                    hidden={
                      textView() === "preview" &&
                      Boolean(previewableFile()) &&
                      (previewableFile() !== "json" || Boolean(jsonPreviewPayload()))
                    }
                    value={draft()}
                    path={path()}
                    lineRange={target()?.range}
                    revealRevision={fileEditorRevealRevision()}
                    revealFocusOrigin={revealFocusOrigin()}
                    ariaLabel={fileIdentityLabel()}
                    onValueChange={updateDraft}
                    onNavigationReady={setEditorNavigation}
                    onSelectionInfoChange={info => { setSelectionInfo(info); setSourceTarget(documentChatTarget()) }}
                    onSourceActive={sourceActive} onWheel={sourceActive}
                    onImagePaste={writable() && previewableFile() === "markdown" ? insertImages : undefined}
                    onGoToLineShortcut={() => runTextNavigation("goToLine")}
                    readOnly={detachedDraft() || !writable() || fileEditorReserved()}
                  />
                  <Show when={storedHtmlPreview()}>
                    <iframe
                      class="file-editor-html-attachment-frame"
                      title={`${fileIdentityLabel()} · ${t("file_editor.view_preview")}`}
                      sandbox="allow-scripts allow-forms"
                      referrerPolicy="no-referrer"
                      srcdoc={draft()}
                    />
                  </Show>
                  <Show when={previewVisible() && previewableFile() !== "html"}>
                    <Switch
                      fallback={
                        <>
                          <Show when={missingLinkedSection()}>
                            <Feedback class="file-editor-section-feedback" tone="info">
                              {t("file_editor.linked_section_missing")}
                            </Feedback>
                          </Show>
                          <section
                            ref={setMarkdownPreview}
                            onPointerDown={previewActive} onFocusIn={previewActive} onWheel={previewActive}
                            class="file-editor-markdown-preview md-content"
                            tabIndex={0}
                            aria-label={`${fileIdentityLabel()} · ${t("file_editor.view_preview")}`}
                          >
                            <StaticTextPart model={markdownModel} onTask={writable() ? checkTask : undefined} text={draft()} images={previewImages()} onRendered={revealRenderedDocument()}
                              onNavigationReady={setMarkdownNavigation} />
                          </section>
                        </>
                      }
                    >
                      <Match when={tableFormat()}>{(format) => (
                        <Suspense fallback={<div class="file-editor-empty"><p>{t("common.loading")}</p></div>}>
                          <WorkspaceTablePreview
                            title={fileTitleLabel()}
                            draft={draft()}
                            format={format()}
                            stateKey={JSON.stringify(["workspace-table", tableFile(), refs.loadGeneration])}
                            owner={tableOwner()}
                            selection={selection}
                            canStart={activeEditor() && !isBusy() && !!editorNavigation() && !comparison() &&
                              !leaveDialogOpen() && fileEditorAdmissionPhase() === "idle"}
                            onEdit={ownsWritableProject() ? editTable : undefined}
                            onPending={commit => setPendingCell(() => commit)}
                          />
                        </Suspense>
                      )}</Match>
                      <Match when={jsonPreviewPayload()}>{(payload) => (
                        <Suspense fallback={<div class="file-editor-empty"><p>{t("common.loading")}</p></div>}>
                          <TreeArtifact
                            stateKey={JSON.stringify(["workspace-json", identityOf(contentTarget()), content()?.revision, draftRevision()])}
                            payload={payload()}
                          />
                        </Suspense>
                      )}</Match>
                      <Match when={svgPreviewUrl()}>{(src) => (
                        <div class="file-editor-image file-editor-svg">
                          <img class="file-editor-svg__image" src={src()} alt={fileIdentityLabel()} />
                        </div>
                      )}</Match>
                    </Switch>
                  </Show>
                </Match>
              </Switch>
            </Show>
          </Show>
        </div>
        <DocumentSelectionActions controller={selection} />
        <Show when={formatWarning()}>
          {warning => <Feedback tone="warning" details={warning().diagnostic}>{t(warning().key)}</Feedback>}
        </Show>
        <Show when={previewableFile() === "markdown" && stats()}>
          <div class="markdown-stats" data-ui="markdown-reading-stats" title={t("markdown.estimate")}>{stats()}</div>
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
      </Show>
      <Dialog
        id={unsavedDialogID}
        class="file-editor-unsaved-dialog"
        open={leaveDialogOpen()}
        title={t("file_editor.unsaved")}
        backdropClose={false}
        onOpenAutoFocus={(event) => {
          const origin = document.activeElement
          event.preventDefault()
          queueMicrotask(() => {
            if (!leaveDialogOpen() || !refs.keepEditingButton?.isConnected) return
            const { activeElement, body } = refs.keepEditingButton.ownerDocument
            if (activeElement === origin || activeElement === body) refs.keepEditingButton.focus({ preventScroll: true })
          })
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const intent = refs.leaveFocus
          refs.leaveFocus = undefined
          if (
            intent && intent.targetIdentity === refs.activeTargetIdentity && isApiAuthorityCurrent(intent.authority) &&
            intent.element.isConnected && intent.element.getClientRects().length > 0
          ) intent.element.focus({ preventScroll: true })
        }}
        onClose={() => {
          if (!leaveSaving()) finishLeaveDecision(false)
        }}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              size="md"
              tone="neutral"
              data-ui="file-editor-leave-cancel"
              ref={refs.keepEditingButton}
              aria-disabled={leaveSaving() || undefined}
              onClick={() => { if (!leaveSaving()) finishLeaveDecision(false) }}
            >
              {t("file_editor.keep_editing")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="md"
              tone="danger"
              aria-disabled={leaveSaving() || undefined}
              data-ui="file-editor-discard"
              onClick={() => { if (!leaveSaving()) finishLeaveDecision(true) }}
            >
              {t(leavePrompt().reason === "reload" ? "file_editor.discard_reload" : "file_editor.discard")}
            </Button>
            <Button
              type="button"
              variant="solid"
              size="md"
              tone="accent"
              aria-disabled={leaveSaving() || undefined}
              aria-busy={leaveSaving() || undefined}
              disabled={detachedDraft()}
              data-ui="file-editor-save-and-leave"
              onClick={() => void saveAndLeave()}
            >
              {leaveSaving() ? t("common.saving") : t(leavePrompt().reason === "reload" ? "file_editor.save_reload" : "file_editor.save_continue")}
            </Button>
          </>
        }
      >
        <p>
          {t(leavePrompt().reason === "reload" ? "file_editor.reload_unsaved_message" : "file_editor.unsaved_message")}
        </p>
        <p class="file-editor-dialog-path">
          <bdi>{leavePrompt().path}</bdi>
        </p>
        <Show when={error()}>{(failure) =>
            <Feedback class="file-editor-compare-feedback" tone={isUnconfirmedSave(failure().messageKey) ? "warning" : "error"}
              details={fileErrorDetails(failure())} actions={fileFeedbackAction()}>
            {fileFeedbackMessage()}
          </Feedback>
        }
        </Show>
      </Dialog>
      <Dialog
        id={comparisonDialogID}
        open={comparison() !== null}
        title={t("file_editor.compare_title", { path: fileTitleLabel() })}
        wide
        formClass="file-comparison-frame"
        onClose={retireComparison}
        onCloseAutoFocus={(event) => {
          const generation = refs.adoptedComparisonGeneration
          refs.adoptedComparisonGeneration = undefined
          if (generation !== refs.loadGeneration || error()) return
          const action = leaveDialogOpen()
            ? document.getElementById(unsavedDialogID)?.querySelector<HTMLButtonElement>('[data-ui="file-editor-leave-cancel"]')
            : (refs.readerFrame?.querySelector<HTMLButtonElement>('[data-ui="file-editor-compare"]')
              ?? refs.readerFrame?.querySelector<HTMLButtonElement>('[data-ui="file-editor-more"]'))
          if (
            !action?.isConnected || action.disabled || action.getAttribute("aria-disabled") === "true" ||
            !action.getClientRects().length
          ) return
          event.preventDefault()
          action.focus({ preventScroll: true })
        }}
        footer={
          <>
            <Button type="button" variant="outline" size="md" tone="neutral" class="file-comparison-refresh"
                aria-disabled={comparisonUnavailable() || undefined}
                aria-busy={comparisonReading() || undefined}
                onClick={() => void compareWithDisk(false)}>
              {t(comparisonReading() ? "common.loading" : "file_editor.compare_refresh")}
            </Button>
            <Show when={comparedDiskForBase()}>
              <Button type="button" variant="outline" size="md" tone="accent"
                disabled={reviewUnavailable()} aria-busy={adopting()} onClick={() => void adoptComparedDiskBase()}>
                {t("file_editor.compare_adopt_disk")}
              </Button>
            </Show>
            <Button type="button" variant="outline" size="md" tone="neutral" onClick={retireComparison}>
              {t("common.close")}
            </Button>
          </>
        }
      >
        <Show when={comparison()}>
          {(read) => (
            <div class="file-comparison-content">
              <div class="file-comparison-context">
                <p class="file-editor-dialog-path" title={projectFileLocation(read().target)}>
                  <bdi>{projectFileLocation(read().target)}</bdi>
                </p>
                <p class="file-comparison-hint">{t("file_editor.compare_hint")}</p>
                <Show when={comparisonDiskContent()?.content === savedBaseline()?.content && savedBaseline()?.content === draft()}>
                  <p class="file-comparison-hint">{t("review.current_only")}</p>
                </Show>
              </div>
              <Show when={comparisonOutdated()} fallback={
                <Show when={comparedDiskForBase()}>
                  <Feedback tone="warning">{t("file_editor.compare_adopt_hint")}</Feedback>
                </Show>
              }>
                <Feedback tone="warning">{t("file_editor.compare_disk_outdated")}</Feedback>
              </Show>
              <SegmentedControl<ComparisonMode>
                value={comparisonMode()} onChange={changeMode} ariaLabel={t("file_editor.compare_versions")}
                options={[
                  { value: "disk-draft", label: t("file_editor.compare_disk_draft") },
                  { value: "base-disk", label: t("file_editor.compare_base_disk") },
                  { value: "base-draft", label: t("file_editor.compare_base_draft") },
                ]}
              />
              <Switch>
                <Match when={read().status === "loading"}>
                  <div class="file-comparison-loading" role="status">
                    <Icon name="loading" size="compact" />
                    <span>{t("common.loading")}</span>
                  </div>
                </Match>
                <Match when={read().status === "failed"}>
                  <Feedback tone="error" details={read().status === "failed" ? formatErrorDetails((read() as Extract<FileComparison, { status: "failed" }>).cause) : undefined}>
                    {t("file_editor.compare_failed")}
                  </Feedback>
                </Match>
                <Match when={read().status === "loaded" && !canEdit(comparisonDiskContent())}>
                  <Feedback tone="warning">{t("file_editor.compare_non_text")}</Feedback>
                </Match>
              </Switch>
              <Show when={comparisonMode() === "base-disk"}>
                <div class="file-comparison-switch">
                  <span>{t("review.external")}</span>
                  <Button type="button" variant="outline" size="sm" tone="accent" data-ui="review-switch-disk-draft"
                    onClick={() => changeMode("disk-draft")}>{t("review.switch")}</Button>
                </div>
              </Show>
              <Show when={reviewError() || (comparisonPair() && !snapshot() && !comparisonOutdated())}>
                <Feedback tone="warning">{t(reviewError() || "review.stale")}</Feedback>
              </Show>
              <Show when={comparisonPair()}>
                {(pair) => (
                  <>
                    <Show when={previewableFile() === "markdown"}>
                      <SegmentedControl<"source" | "rendered"> size="sm" value={comparisonView()}
                        onChange={setComparisonView} ariaLabel={t("file_editor.view")}
                        itemAttributes={option => ({ "data-ui": "comparison-view-" + option.value })}
                        options={[
                          { value: "source", label: t("file_editor.view_source") },
                          { value: "rendered", label: t("review.rendered") },
                        ]} />
                    </Show>
                    <div class="file-comparison-labels">
                      <span>− {t(pair().left)}</span><span>+ {t(pair().right)}</span>
                    </div>
                    <div class="file-comparison-diff">
                      <TextDiffView before={pair().before} after={pair().after} path={path()} document={documentDiff}
                        beforeLabel={t(pair().left)} afterLabel={t(pair().right)}
                        showLineHeader={pair().before !== pair().after} />
                    </div>
                  </>
                )}
              </Show>
            </div>
          )}
        </Show>
      </Dialog>
    </section>
  )
}

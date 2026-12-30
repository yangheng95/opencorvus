import { createMemo, Show } from "solid-js"
import { fileEditorReserved } from "../services/file-workbench"
import { activeDocumentSymbolAtLine, type DocumentSymbol } from "../utils/document-symbols"
import { t } from "../utils/i18n"
import { Button } from "./ui/Button"
import { type FileEditorPaneProps } from "./FileEditorPane.review"
import { createFileDocumentPreview } from "./FileEditorPane.document-preview"
import { createFilePersistence } from "./FileEditorPane.persistence"
import { createFileDraftActions, createFileLeaveDecisions } from "./FileEditorPane.draft-actions"

export function createFileEditorPaneController(props: FileEditorPaneProps) {
  const preview = createFileDocumentPreview(props)
  const leave = createFileLeaveDecisions(preview)
  const persistence = createFilePersistence(props, preview, leave)
  const actions = createFileDraftActions(props, preview, persistence, leave)

  const {
    resourceReady, isBusy, detachedDraft, draft, saving, textView, draftRevision, pendingCell,
    setPendingCell, contentTarget, content, loading, target, path, displayName, fileTitle, fileTitleLabel,
    pathClipboard, fileIdentityLabel, textContent, identityOf, missingLinkedSection, reportMarkdownSectionNavigation, activeEditor,
    switchTextView, outlineOpen, setOutlineOpen, outlineQuery, setOutlineQuery, editorNavigation,
    setEditorNavigation, setSelectionInfo, tabRevealRevision, revealFocusOrigin, fileLocation, fullFileLocation,
    showFileLocation, folderTarget, revealRenderedDocument, toggleDocumentOutline, jumpToDocumentSymbol,
    textNavigationTarget, runTextNavigation, findInFile, replaceInFile, closePreviewFind, closeSourceFind, handleGoToLineShortcut,
    documentSymbols, filteredDocumentSymbols, htmlDependencies, downloading, setPdfNavigation,
    tableFormat, projectBinary, officeSource, zipSource, originalDownloadOnly, binarySizeLabel,
    originalDownloadFailure, decodeFailureEncoding, downloadable, expandablePreview, expanded, expandLabel, syncExpanded, htmlPage, mediaKind,
    mediaSource, mediaFailure, pdfSource, writable, withDownload, downloadCurrentFile, previewRevision,
    markdownPreview, setMarkdownPreview, setImagePreviewTrigger, setJsonTreeContainer, setOfficeStage, previewableFile, previewVisible,
    markdownPreviewVisible, ownsRenderedPreview, claimPreviewFocus, previewImages, jsonPreviewPayload,
    jsonPreviewError, notebookPreviewPayload, notebookPreviewError, svgPreviewUrl, storedHtmlPreview, markdownNavigation, setMarkdownNavigation, markdownOutlineOpen,
    setMarkdownOutlineOpen, markdownOutlineID, markdownSplitVisible, imageSource, reloading, error,
    loadFailure,
  } = preview
  const {
    needsDiskComparison, comparisonUnavailable, compareWithDisk, canSaveDraftCopy, saveDraftCopy,
    currentErrorMessage, savedDraftCopyPath, dirty, updateDraft, savedBaseline, ownsWritableProject,
    tableFile, tableOwner, editTable, comparison, comparisonMode, comparisonView, setComparisonView,
    reviewError, adopting, comparisonDialogID, comparisonReading, pendingDiskUpdate, comparisonDiskContent,
    comparisonOutdated, comparisonPair, snapshot, reviewUnavailable, documentDiff, changeMode,
    retireComparison, comparedDiskForBase, adoptComparedDiskBase, rebindDraft, saveStatus, fileErrorDetails,
    readFailureKind, save, reload, formatWarning,
  } = persistence
  const { leaveDialogOpen, leaveSaving, leavePrompt, unsavedDialogID, finishLeaveDecision } = leave
  const {
    returnToPreviousDocument, showContainingFolder, activeLineReference, currentLineRefBadge, currentLineReference, lineCopy,
    breadcrumbSegments, addSelectionOrFileToChat, previewActive, selection, markdownOutput, syncScroll,
    setSyncScroll, markdownModel, stats, sourceActive, uploading, writingError, setWritingError,
    canWriteMarkdown, applyWriting, checkTask, insertImages, projectNotices, setSourceTarget,
    hasTextSelection, closeCurrentFile, revertDraft, saveAndLeave,
  } = actions
  const activeBreadcrumbSymbol = createMemo<DocumentSymbol | null>(() => {
    if (!textContent()) return null
    const line = activeLineReference()?.line
    if (line === undefined) return null
    return activeDocumentSymbolAtLine(documentSymbols(), line)
  })

  const saveComparisonAction = () => needsDiskComparison() ? (
      <Button type="button" variant="outline" size="sm" tone="neutral"
        disabled={!resourceReady() || fileEditorReserved()}
        aria-disabled={comparisonUnavailable() || undefined}
        aria-busy={comparisonReading() || undefined}
        onClick={() => {
          if (!comparisonUnavailable()) void compareWithDisk()
        }}>
        {t("file_editor.compare")}
      </Button>
  ) : undefined

  const saveDraftCopyAction = () => canSaveDraftCopy() ? (
      <Button type="button" variant="outline" size="sm" tone="neutral"
        disabled={!resourceReady() || fileEditorReserved()}
        aria-disabled={isBusy() || undefined}
        aria-busy={isBusy() || undefined}
        onClick={(event) => {
          if (!isBusy()) void saveDraftCopy(event.currentTarget)
        }}>
        {t("file_editor.save_draft_copy")}
      </Button>
  ) : undefined

  const fileFeedbackAction = () => canSaveDraftCopy() || needsDiskComparison() ? (
    <>
      {saveDraftCopyAction()}
      {saveComparisonAction()}
    </>
  ) : undefined

  const fileFeedbackMessage = () => (
    <>
      {currentErrorMessage()}
      <Show when={canSaveDraftCopy() && savedDraftCopyPath()}>
        {(path) => <p>{t("file_editor.draft_copy_saved", { path: path() })}</p>}
      </Show>
    </>
  )

  return {
    editor: {
      detachedDraft, draft, saving, textView, draftRevision, pendingCell, setPendingCell, contentTarget, content,
      loading, target, path, displayName, fileTitle, fileTitleLabel, pathClipboard, fileIdentityLabel, textContent,
      dirty, identityOf, resourceReady, missingLinkedSection, reportMarkdownSectionNavigation, isBusy, activeEditor, switchTextView, updateDraft,
    },
    navigation: {
      savedBaseline, outlineOpen, setOutlineOpen, outlineQuery, setOutlineQuery, editorNavigation,
      setEditorNavigation, setSelectionInfo, tabRevealRevision, revealFocusOrigin, fileLocation, fullFileLocation, showFileLocation,
      folderTarget, revealRenderedDocument, toggleDocumentOutline, jumpToDocumentSymbol, textNavigationTarget,
      runTextNavigation, findInFile, replaceInFile, closePreviewFind, closeSourceFind, handleGoToLineShortcut, documentSymbols, filteredDocumentSymbols,
      activeBreadcrumbSymbol, returnToPreviousDocument, showContainingFolder, currentLineRefBadge,
      currentLineReference, lineCopy, breadcrumbSegments, addSelectionOrFileToChat,
    },
    media: {
      htmlDependencies, downloading, setPdfNavigation, setOfficeStage, tableFormat, projectBinary, officeSource, zipSource,
      originalDownloadOnly, binarySizeLabel, originalDownloadFailure, decodeFailureEncoding, downloadable, expandablePreview, expanded, expandLabel,
      syncExpanded, ownsWritableProject, tableFile, tableOwner, editTable, htmlPage, mediaKind, mediaSource,
      mediaFailure, pdfSource, writable, withDownload, downloadCurrentFile,
    },
    review: {
      previewRevision, comparison, comparisonMode, comparisonView, setComparisonView, reviewError, adopting,
      markdownPreview, setMarkdownPreview, comparisonDialogID, setImagePreviewTrigger, setJsonTreeContainer, previewableFile,
      previewVisible, markdownPreviewVisible, ownsRenderedPreview, claimPreviewFocus, comparisonReading,
      comparisonUnavailable, pendingDiskUpdate, previewImages, jsonPreviewPayload, jsonPreviewError, notebookPreviewPayload, notebookPreviewError, svgPreviewUrl, storedHtmlPreview,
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
      formatWarning,
      saveStatus, fileErrorDetails, readFailureKind, saveDraftCopyAction, fileFeedbackAction, fileFeedbackMessage,
      save, finishLeaveDecision, reload, closeCurrentFile, revertDraft, saveAndLeave,
    },
    refs: {
      get outlineSearchInput() { return preview.refs.outlineSearchInput },
      set outlineSearchInput(value: typeof preview.refs.outlineSearchInput) { preview.refs.outlineSearchInput = value },
      get leaveFocus() { return leave.refs.leaveFocus },
      set leaveFocus(value: typeof leave.refs.leaveFocus) { leave.refs.leaveFocus = value },
      get loadGeneration() { return preview.refs.loadGeneration },
      get adoptedComparisonGeneration() { return persistence.refs.adoptedComparisonGeneration },
      set adoptedComparisonGeneration(value: typeof persistence.refs.adoptedComparisonGeneration) { persistence.refs.adoptedComparisonGeneration = value },
      get activeTargetIdentity() { return preview.refs.activeTargetIdentity },
      get markdownOutlineTrigger() { return preview.refs.markdownOutlineTrigger },
      set markdownOutlineTrigger(value: typeof preview.refs.markdownOutlineTrigger) { preview.refs.markdownOutlineTrigger = value },
      get expandTrigger() { return preview.refs.expandTrigger },
      set expandTrigger(value: typeof preview.refs.expandTrigger) { preview.refs.expandTrigger = value },
      get moreActionsTrigger() { return preview.refs.moreActionsTrigger },
      set moreActionsTrigger(value: typeof preview.refs.moreActionsTrigger) { preview.refs.moreActionsTrigger = value },
      get loadRetryButton() { return preview.refs.loadRetryButton },
      set loadRetryButton(value: typeof preview.refs.loadRetryButton) { preview.refs.loadRetryButton = value },
      get keepEditingButton() { return leave.refs.keepEditingButton },
      set keepEditingButton(value: typeof leave.refs.keepEditingButton) { leave.refs.keepEditingButton = value },
      get binaryDownloadButton() { return preview.refs.binaryDownloadButton },
      set binaryDownloadButton(value: typeof preview.refs.binaryDownloadButton) { preview.refs.binaryDownloadButton = value },
      get binaryDownloadFeedback() { return preview.refs.binaryDownloadFeedback },
      set binaryDownloadFeedback(value: typeof preview.refs.binaryDownloadFeedback) { preview.refs.binaryDownloadFeedback = value },
      get readerFrame() { return preview.refs.readerFrame },
      set readerFrame(value: typeof preview.refs.readerFrame) { preview.refs.readerFrame = value },
      get previewFind() { return preview.refs.previewFind },
      set previewFind(value: typeof preview.refs.previewFind) { preview.refs.previewFind = value },
    }
  }
}

export type FileEditorPaneController = ReturnType<typeof createFileEditorPaneController>

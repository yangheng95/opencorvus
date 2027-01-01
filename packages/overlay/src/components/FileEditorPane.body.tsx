import { Match, Show, Suspense, Switch } from "solid-js"
import {
  fileEditorAdmissionPhase,
  fileEditorReveal,
  fileEditorReserved,
  workspaceJsonTreeStateKey,
} from "../services/file-workbench"
import { OfficePreview } from "./OfficePreview"
import { t } from "../utils/i18n"
import { formatErrorDetails } from "../utils/error-details"
import { fileIconName } from "../utils/file-icon"
import { StaticTextPart } from "./TextPart"
import { artifactFilename } from "../services/artifact-export"
import { documentChatTarget } from "../services/right-dock-chat-bridge"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { Feedback } from "./ui/Feedback"
import { PreviewableImage } from "./ImagePreview"
import { ZipPreview } from "./ZipPreview"
import {
  WorkspaceHtmlPreview,
  PdfPreview,
  CodeEditor,
  WorkspaceTablePreview,
  TreeArtifact,
  NotebookArtifact,
} from "./FileEditorPane.previews"
import { readFileContent } from "./FileEditorPane.io"
import type { FileEditorPaneController } from "./FileEditorPane.controller"
import type { FileEditorPaneProps } from "./FileEditorPane.review"

export function renderFileEditorBody(controller: FileEditorPaneController, props: FileEditorPaneProps) {
  const {
    editor: {
      detachedDraft,
      draft,
      textView,
      setPendingCell,
      contentTarget,
      loading,
      target,
      path,
      displayName,
      fileTitle,
      fileTitleLabel,
      fileIdentityLabel,
      textContent,
      identityOf,
      resourceReady,
      missingLinkedSection,
      reportMarkdownSectionNavigation,
      isBusy,
      activeEditor,
      updateDraft,
    },
    navigation: {
      savedBaseline,
      editorNavigation,
      setEditorNavigation,
      setSelectionInfo,
      addSelectionOrFileToChat,
      tabRevealRevision,
      revealFocusOrigin,
      folderTarget,
      revealRenderedDocument,
      runTextNavigation,
      closePreviewFind,
    },
    media: {
      htmlDependencies,
      downloading,
      setPdfNavigation,
      setOfficeStage,
      tableFormat,
      projectBinary,
      officeSource,
      zipSource,
      binarySizeLabel,
      decodeFailureEncoding,
      originalDownloadFailure,
      ownsWritableProject,
      tableFile,
      tableOwner,
      editTable,
      htmlPage,
      mediaKind,
      mediaSource,
      mediaFailure,
      pdfSource,
      writable,
      downloadCurrentFile,
    },
    review: {
      previewRevision,
      comparison,
      setMarkdownPreview,
      setImagePreviewTrigger,
      setJsonTreeContainer,
      previewableFile,
      previewVisible,
      ownsRenderedPreview,
      claimPreviewFocus,
      previewImages,
      jsonPreviewPayload,
      jsonPreviewError,
      notebookPreviewPayload,
      notebookPreviewError,
      svgPreviewUrl,
      storedHtmlPreview,
      previewActive,
    },
    writing: {
      setMarkdownNavigation,
      markdownSplitVisible,
      imageSource,
      selection,
      markdownModel,
      sourceActive,
      checkTask,
      insertImages,
      setSourceTarget,
    },
    actions: { reloading, loadFailure, leaveDialogOpen, fileErrorDetails, readFailureKind, reload },
    refs,
  } = controller
  const originalDownload = () => (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        tone="neutral"
        ref={refs.binaryDownloadButton}
        disabled={!resourceReady()}
        aria-disabled={isBusy() || fileEditorReserved() || downloading() || undefined}
        aria-busy={downloading() || undefined}
        onClick={() => {
          if (!isBusy() && !fileEditorReserved() && !downloading()) void downloadCurrentFile()
        }}
      >
        {t(downloading() ? "file.downloading" : originalDownloadFailure() ? "file_editor.retry_download" : "file.download")}
      </Button>
      <Show when={originalDownloadFailure()}>
        {(failure) => (
          <Feedback class="file-editor-binary-download-feedback" ref={refs.binaryDownloadFeedback}
            tone="error" details={fileErrorDetails(failure())}>
            {t(failure().messageKey)}
          </Feedback>
        )}
      </Show>
    </>
  )
  return (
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
            claimReturnFocus={(frame) => ownsRenderedPreview(frame) && claimPreviewFocus(frame, tabRevealRevision())}
            revealRevision={tabRevealRevision() || undefined}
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
          when={!loadFailure() || decodeFailureEncoding()}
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
                  disabled={!resourceReady()}
                  aria-disabled={isBusy() || fileEditorReserved() || undefined}
                  aria-busy={reloading() || undefined}
                  onClick={() => {
                    if (!isBusy() && !fileEditorReserved()) void reload()
                  }}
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
              <Show when={zipSource()}>{(source) => (
                <ZipPreview name={fileTitle()} source={source()}
                  revealMember={fileEditorReveal().tabID === props.tabID ? fileEditorReveal().zipMember : undefined} />
              )}</Show>
              <Show when={projectBinary()}>{originalDownload()}</Show>
            </div>
          }>
            <Match when={decodeFailureEncoding()}>
              {(encoding) => (
                <div class="file-editor-empty">
                  <p role="alert">{t("file.text_encoding_failed", { name: fileTitle(), encoding: encoding() })}</p>
                  {originalDownload()}
                </div>
              )}
            </Match>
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
              {(source) => <OfficePreview selection={selection} source={source} name={fileTitle()} onStageReady={setOfficeStage} />}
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
                  Boolean(previewableFile())
                }
                value={draft()}
                path={path()}
                lineRange={target()?.range}
                revealRevision={tabRevealRevision() || undefined}
                revealFocusOrigin={revealFocusOrigin()}
                ariaLabel={fileIdentityLabel()}
                onValueChange={updateDraft}
                onNavigationReady={setEditorNavigation}
                onSearchOpen={closePreviewFind}
                onSelectionInfoChange={info => { setSelectionInfo(info); setSourceTarget(documentChatTarget()) }}
                onSourceActive={sourceActive} onWheel={sourceActive}
                onImagePaste={writable() && previewableFile() === "markdown" ? insertImages : undefined}
                onGoToLineShortcut={() => runTextNavigation("goToLine")}
                onAddToChatShortcut={addSelectionOrFileToChat}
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
                        <StaticTextPart
                          model={markdownModel}
                          onTask={writable() ? checkTask : undefined}
                          text={draft()}
                          images={previewImages()}
                          onRendered={revealRenderedDocument()}
                          onSectionNavigate={(result) => reportMarkdownSectionNavigation(result)}
                          onNavigationReady={setMarkdownNavigation}
                        />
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
                  <Match when={previewableFile() === "json"}>
                    <Show
                      when={jsonPreviewPayload()}
                      fallback={
                        <Feedback
                          class="file-editor-load-feedback"
                          data-ui="file-editor-json-preview-error"
                          tone="error"
                          details={jsonPreviewError()}
                        >
                          {t("rsi.qualify.invalid")}
                        </Feedback>
                      }
                    >
                      {(payload) => (
                        <Suspense fallback={<div class="file-editor-empty"><p>{t("common.loading")}</p></div>}>
                          <TreeArtifact
                            stateKey={workspaceJsonTreeStateKey(identityOf(contentTarget()), refs.loadGeneration)}
                            payload={payload()}
                            treeRef={setJsonTreeContainer}
                            exportFiles={() => [{ filename: artifactFilename(fileTitleLabel()), mime: "application/json", text: draft() }]}
                          />
                        </Suspense>
                      )}
                    </Show>
                  </Match>
                  <Match when={previewableFile() === "notebook"}>
                    <Show
                      when={notebookPreviewPayload()}
                      fallback={
                        <Feedback
                          class="file-editor-load-feedback"
                          data-ui="file-editor-notebook-preview-error"
                          tone="error"
                          details={notebookPreviewError()}
                        >
                          {t("rsi.qualify.invalid")}
                        </Feedback>
                      }
                    >
                      {(payload) => (
                        <Suspense fallback={<div class="file-editor-empty"><p>{t("common.loading")}</p></div>}>
                          <NotebookArtifact
                            embedded
                            stateKey={JSON.stringify(["workspace-notebook", identityOf(contentTarget()), refs.loadGeneration])}
                            payload={payload()}
                          />
                        </Suspense>
                      )}
                    </Show>
                  </Match>
                  <Match when={previewableFile() === "svg"}>
                    <Show when={svgPreviewUrl()}>
                      {(src) => (
                        <div class="file-editor-image file-editor-svg">
                          <PreviewableImage
                            src={src()}
                            alt={fileIdentityLabel()}
                            filename={path()}
                            imageClass="file-editor-svg__image"
                            triggerRef={setImagePreviewTrigger}
                          />
                        </div>
                      )}
                    </Show>
                  </Match>
                </Switch>
              </Show>
            </Match>
          </Switch>
        </Show>
      </Show>
    </div>
  )
}

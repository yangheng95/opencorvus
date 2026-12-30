import { For, Show } from "solid-js"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { getHostTransport } from "../services/host-transport-runtime"
import { settingsStore } from "../store/settings"
import { nativeOpen } from "../utils/native"
import { fileEditorReserved } from "../services/file-workbench"
import { openProjectPathInEditor } from "../services/workspace"
import { t } from "../utils/i18n"
import { isPlainEscapeKey } from "../utils/keyboard"
import { localizedSymbolKindLabel } from "../utils/symbol-kind"
import { closeArtifactWorkspace, openArtifactWorkspace, topLayerPortalMount } from "../utils/top-layer"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { Badge } from "./ui/Badge"
import { DropdownMenu } from "./ui/DropdownMenu"
import { Feedback } from "./ui/Feedback"
import type { FileEditorPaneController } from "./FileEditorPane.controller"

export function renderFileEditorHeader(controller: FileEditorPaneController) {
  const {
    editor: {
      detachedDraft,
      saving,
      pendingCell,
      content,
      loading,
      target,
      path,
      displayName,
      fileTitleLabel,
      pathClipboard,
      fileIdentityLabel,
      textContent,
      dirty,
      resourceReady,
      isBusy,
    },
    navigation: {
      savedBaseline,
      outlineOpen,
      setOutlineOpen,
      fileLocation,
      fullFileLocation,
      showFileLocation,
      folderTarget,
      toggleDocumentOutline,
      textNavigationTarget,
      runTextNavigation,
      findInFile,
      activeBreadcrumbSymbol,
      returnToPreviousDocument,
      showContainingFolder,
      currentLineRefBadge,
      currentLineReference,
      lineCopy,
      breadcrumbSegments,
      addSelectionOrFileToChat,
    },
    media: {
      downloading,
      officeSource,
      originalDownloadOnly,
      downloadable,
      expandablePreview,
      expanded,
      expandLabel,
      pdfSource,
      writable,
      downloadCurrentFile,
    },
    review: { comparisonUnavailable, compareWithDisk },
    writing: { hasTextSelection, markdownOutlineOpen, setMarkdownOutlineOpen },
    actions: { rebindDraft, reloading, saveStatus, save, reload, closeCurrentFile, revertDraft },
    refs,
  } = controller
  let pendingShowFolderOrigin: HTMLElement | undefined
  let showFolderMenuItem: HTMLElement | undefined
  return (
    <header class="file-editor-header" data-text-navigation={textContent() ? "" : undefined}>
      <Show when={detachedDraft() && !loading()}>
        <Feedback tone="warning" actions={<>
          <Button type="button" size="sm" tone="neutral" variant="outline"
            disabled={fileEditorReserved()}
            aria-disabled={(isBusy() || downloading()) || undefined}
            aria-busy={downloading() || undefined}
            onClick={() => { if (!isBusy() && !downloading() && !fileEditorReserved()) void downloadCurrentFile() }}>
            {t("file_editor.download_draft")}
          </Button>
          <Button type="button" size="sm" tone="accent" variant="outline"
            disabled={fileEditorReserved() || !!pendingCell()}
            aria-disabled={isBusy() || undefined}
            aria-busy={isBusy() || undefined}
            onClick={() => { if (!isBusy() && !pendingCell() && !fileEditorReserved()) void rebindDraft() }}>
            {t("file_editor.rebind_draft")}
          </Button>
        </>}>{t("file_editor.connection_changed")}</Feedback>
      </Show>
      <div class="file-editor-header-top">
        <div class="file-editor-identity">
          <Show when={target()?.previousDocument}>
            <Button type="button" variant="ghost" size="icon" tone="neutral"
              disabled={fileEditorReserved()}
              aria-disabled={isBusy() || undefined}
              aria-busy={isBusy() || undefined}
              title={t("file_editor.return_to_document")} aria-label={t("file_editor.return_to_document")}
              onClick={() => { if (!isBusy() && !fileEditorReserved()) void returnToPreviousDocument() }}>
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
                    disabled={fileEditorReserved()}
                    aria-disabled={isBusy() || undefined}
                    aria-busy={isBusy() || undefined}
                    title={t("file_editor.revert_hint")}
                    aria-label={t("file_editor.revert")}
                    onClick={(event) => {
                      if (!isBusy() && !fileEditorReserved()) void revertDraft(event.currentTarget)
                    }}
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
              ref={refs.markdownOutlineTrigger}
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="file-editor-outline-toggle"
              aria-pressed={outlineOpen() || markdownOutlineOpen()}
              disabled={!resourceReady() || fileEditorReserved()}
              title={`${t("file_editor.outline")} (Ctrl/Cmd+Shift+O)`}
              aria-label={t("file_editor.outline")}
              aria-keyshortcuts="Control+Shift+O Meta+Shift+O"
              onKeyDown={(event) => {
                if ((!outlineOpen() && !markdownOutlineOpen()) || event.defaultPrevented || !isPlainEscapeKey(event)) return
                event.preventDefault()
                event.stopPropagation()
                setOutlineOpen(false)
                setMarkdownOutlineOpen(false)
              }}
              onClick={toggleDocumentOutline}
            >
              <Icon name="config-expert-squad-details" size="compact" />
            </Button>
          </Show>
          <Show when={expandablePreview()}>
            <Button
              ref={(element) => { refs.expandTrigger = element }}
              type="button"
              variant="ghost"
              size="icon"
              tone="neutral"
              data-ui="file-editor-expand"
              title={expandLabel()}
              aria-label={expandLabel()}
              aria-expanded={expanded()}
              onClick={() => expanded() ? closeArtifactWorkspace(refs.readerFrame) : openArtifactWorkspace(refs.readerFrame)}
            >
              <Icon name={expanded() ? "restore" : "maximize"} size="compact" />
            </Button>
          </Show>
          <DropdownMenu.Root
            placement="bottom-end"
            gutter={6}
            fitViewport
            onOpenChange={(open) => {
              if (open) pendingShowFolderOrigin = undefined
            }}
          >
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
              <DropdownMenu.Content
                class="file-editor-more-menu"
                data-ui="file-editor-more-menu"
                onCloseAutoFocus={(event) => {
                  const origin = pendingShowFolderOrigin
                  if (!origin) return
                  pendingShowFolderOrigin = undefined
                  event.preventDefault()
                  queueMicrotask(() => showContainingFolder(origin))
                }}
              >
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
                    ref={(el) => {
                      showFolderMenuItem = el instanceof HTMLElement ? el : undefined
                    }}
                    disabled={isBusy() || fileEditorReserved()}
                    onSelect={() => {
                      pendingShowFolderOrigin =
                        showFolderMenuItem ??
                        (document.activeElement instanceof HTMLElement &&
                        document.activeElement !== document.body
                          ? document.activeElement
                          : refs.moreActionsTrigger)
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
      <Show when={showFileLocation() || Boolean(activeBreadcrumbSymbol()) || writable() || (textContent() && currentLineReference())}>
        <div class="file-editor-meta">
          <Show when={showFileLocation() || Boolean(activeBreadcrumbSymbol())}>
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
                <span class="file-editor-breadcrumb-leaf" title={filePathLabel(fullFileLocation())}>{fileTitleLabel()}</span>
                <Show when={activeBreadcrumbSymbol()}>
                  {(sym) => (
                    <span class="file-editor-breadcrumb-symbol-group">
                      <span class="file-editor-breadcrumb-sep" aria-hidden="true">›</span>
                      <button
                        type="button"
                        class="file-editor-breadcrumb-symbol"
                        data-ui="file-editor-breadcrumb-symbol"
                        data-symbol-kind={sym().kind}
                        title={`${sym().name} · ${t("file_editor.outline")} (Ctrl/Cmd+Shift+O)`}
                        onClick={toggleDocumentOutline}
                      >
                        <span class="file-editor-breadcrumb-symbol__kind">{localizedSymbolKindLabel(sym().kind, sym().detail)}</span>
                        <span class="file-editor-breadcrumb-symbol__name">{sym().name}</span>
                      </button>
                    </span>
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
                aria-disabled={lineCopy.pending() || undefined}
                aria-busy={lineCopy.pending() || undefined}
                title={t(lineCopy.copied() ? "file_editor.ref_copied" : "file_editor.copy_ref_hint", {
                  ref: currentLineReference(),
                })}
                aria-label={t(lineCopy.copied() ? "file_editor.ref_copied" : "file_editor.copy_ref_hint", {
                  ref: currentLineReference(),
                })}
                onClick={() => {
                  if (!lineCopy.pending()) void lineCopy.copy()
                }}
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
  )
}

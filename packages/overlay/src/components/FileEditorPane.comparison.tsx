import { Match, Show, Switch } from "solid-js"
import { t } from "../utils/i18n"
import { formatErrorDetails } from "../utils/error-details"
import { projectFileLocation } from "../utils/server-path"
import { Icon } from "./ui/Icon"
import { Button } from "./ui/Button"
import { Dialog } from "./ui/Dialog"
import { Feedback } from "./ui/Feedback"
import { TextDiffView } from "./DiffView"
import type { ComparisonMode } from "../utils/document-review"
import { SegmentedControl } from "./ui/SegmentedControl"
import type { FileComparison } from "./FileEditorPane.review"
import { canEdit } from "./FileEditorPane.io"
import type { FileEditorPaneController } from "./FileEditorPane.controller"

export function renderFileEditorComparison(controller: FileEditorPaneController) {
  const {
    editor: { draft, path, fileTitleLabel },
    navigation: { savedBaseline },
    review: {
      comparison,
      comparisonMode,
      comparisonView,
      setComparisonView,
      reviewError,
      adopting,
      comparisonDialogID,
      previewableFile,
      comparisonReading,
      comparisonUnavailable,
      comparisonDiskContent,
      comparisonOutdated,
      comparisonPair,
      snapshot,
      reviewUnavailable,
      documentDiff,
      changeMode,
      retireComparison,
      comparedDiskForBase,
      adoptComparedDiskBase,
      compareWithDisk,
    },
    actions: { error, leaveDialogOpen, unsavedDialogID },
    refs,
  } = controller
  return (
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
            <Button type="button" variant="outline" size="md" tone="accent" data-ui="file-comparison-adopt-disk-base"
              disabled={reviewUnavailable()} aria-busy={adopting()} onClick={() => void adoptComparedDiskBase()}>
              {t("file_editor.compare_adopt_disk")}
            </Button>
          </Show>
          <Button type="button" variant="outline" size="md" tone="neutral" data-ui="file-comparison-close" onClick={retireComparison}>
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
  )
}

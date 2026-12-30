import { Match, Show, Switch } from "solid-js"
import { isApiAuthorityCurrent } from "../services/api"
import { t } from "../utils/i18n"
import { isImeKeyboardEvent } from "../utils/keyboard"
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
    editor: { draft, path, fileTitleLabel, target },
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
  let opening: FileComparison | undefined
  let triggerComparisonFind: (() => void) | undefined
  return (
    <Dialog
      id={comparisonDialogID}
      open={comparison() !== null}
      title={t("file_editor.compare_title", { path: fileTitleLabel() })}
      wide
      formClass="file-comparison-frame"
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          isImeKeyboardEvent(event) ||
          event.altKey ||
          event.shiftKey ||
          !(event.ctrlKey || event.metaKey) ||
          event.key.toLowerCase() !== "f" ||
          !triggerComparisonFind
        ) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        triggerComparisonFind()
      }}
      onClose={retireComparison}
      onOpenAutoFocus={() => { opening = comparison() ?? undefined }}
      onCloseAutoFocus={(event) => {
        const owner = opening
        opening = undefined
        const adopted = refs.adoptedComparisonGeneration
        refs.adoptedComparisonGeneration = undefined
        const active = document.activeElement
        const dialog = document.getElementById(comparisonDialogID)
        if (!owner || owner.target !== target() || owner.generation !== refs.loadGeneration ||
            (adopted !== undefined && adopted !== owner.generation) || !isApiAuthorityCurrent(owner.authority) ||
            (active && active !== document.body && active !== document.documentElement && !dialog?.contains(active))) {
          event.preventDefault()
          return
        }
        if (error()) return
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
            <div class="file-comparison-bar">
              <p class="file-editor-dialog-path" title={projectFileLocation(read().target)}>
                <bdi>{projectFileLocation(read().target)}</bdi>
              </p>
              <details class="file-comparison-guide" data-ui="file-comparison-guide">
                <summary>{t("file_editor.compare_guide_toggle")}</summary>
                <div class="file-comparison-guide__body">
                  <p class="file-comparison-hint">{t("file_editor.compare_hint")}</p>
                  <Show when={comparisonDiskContent()?.content === savedBaseline()?.content && savedBaseline()?.content === draft()}>
                    <p class="file-comparison-hint">{t("review.current_only")}</p>
                  </Show>
                  <Show when={!comparisonOutdated() && comparedDiskForBase()}>
                    <p class="file-comparison-hint">{t("file_editor.compare_adopt_hint")}</p>
                  </Show>
                </div>
              </details>
            </div>
            <Show when={comparisonOutdated()}>
              <Feedback tone="warning">{t("file_editor.compare_disk_outdated")}</Feedback>
            </Show>
            <div class="file-comparison-controls">
              <SegmentedControl<ComparisonMode>
                size="sm"
                value={comparisonMode()} onChange={changeMode} ariaLabel={t("file_editor.compare_versions")}
                options={[
                  { value: "disk-draft", label: t("file_editor.compare_disk_draft") },
                  { value: "base-disk", label: t("file_editor.compare_base_disk") },
                  { value: "base-draft", label: t("file_editor.compare_base_draft") },
                ]}
              />
              <Show when={comparisonPair() && previewableFile() === "markdown"}>
                <SegmentedControl<"source" | "rendered"> size="sm" value={comparisonView()}
                  onChange={setComparisonView} ariaLabel={t("file_editor.view")}
                  itemAttributes={option => ({ "data-ui": "comparison-view-" + option.value })}
                  options={[
                    { value: "source", label: t("file_editor.view_source") },
                    { value: "rendered", label: t("review.rendered") },
                  ]} />
              </Show>
            </div>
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
                  <Show when={comparisonView() === "rendered" || pair().before === pair().after}>
                    <div class="file-comparison-labels">
                      <span>− {t(pair().left)}</span><span>+ {t(pair().right)}</span>
                    </div>
                  </Show>
                  <div class="file-comparison-diff">
                    <TextDiffView before={pair().before} after={pair().after} path={path()} document={documentDiff}
                      beforeLabel={t(pair().left)} afterLabel={t(pair().right)}
                      showLineHeader={pair().before !== pair().after}
                      onRegisterFind={(trigger) => { triggerComparisonFind = trigger }} />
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

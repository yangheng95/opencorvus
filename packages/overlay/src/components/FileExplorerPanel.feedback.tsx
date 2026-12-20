import { For, Show } from "solid-js"
import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { ApiError } from "../services/api"
import { committedFileWarning, FileEditorAdmissionError, type FileRefreshReceipt } from "../services/file-workbench"
import { localeTag, t, tc } from "../utils/i18n"
import { formatErrorDetails } from "../utils/error-details"
import { Feedback } from "./ui/Feedback"
import {
  type ExplorerFailureOperation, type ExplorerFeedback, type ExplorerOutcome, type ExplorerFailure,
  type ExplorerValidation,
} from "./FileExplorerPanel.contract"

function operationFailureMessage(operation: ExplorerFailureOperation): string {
  const keys: Record<ExplorerFailureOperation, string> = {
    "create-file": "explorer.create_failed",
    "create-directory": "explorer.create_failed",
    rename: "explorer.rename_failed",
    copy: "explorer.copy_failed",
    move: "explorer.move_failed",
    delete: "explorer.delete_failed",
    refresh: "explorer.refresh_failed",
    open: "explorer.open_failed",
    upload: "explorer.upload_failed",
    load: "explorer.load_failed",
    search: "explorer.search_failed",
  }
  return t(keys[operation])
}

export function explorerDirectoryDisplayPath(path: string | undefined): string | undefined {
  return path === "" ? t("explorer.root_directory") : path === undefined ? undefined : filePathLabel(path)
}

export function fileErrorSummary(error: unknown, operation: ExplorerFailureOperation, fallback = operationFailureMessage(operation)): string {
  if (error instanceof ApiError && error.body && typeof error.body === "object" && !Array.isArray(error.body)) {
    const body = error.body as { name?: unknown; data?: unknown }
    const data =
      body.data && typeof body.data === "object" && !Array.isArray(body.data)
        ? (body.data as Record<string, unknown>)
        : undefined
    const summary = (key: string, field: string) => {
      const value = data?.[field]
      return typeof value === "string"
        ? t(key, { path: field === "targetDir" || (field === "path" && operation === "load") ? explorerDirectoryDisplayPath(value) : filePathLabel(value) })
        : fallback
    }
    switch (body.name) {
      case "FileEntryChangedError":
        return summary("explorer.error.entry_changed", "path")
      case "FileConflictError":
      case "FileUploadConflictError":
        return summary("explorer.error.destination_exists", "path")
      case "FileNotFoundError":
        return summary("explorer.error.not_found", "path")
      case "FileInvalidPathError":
        return summary("explorer.error.invalid_path", "path")
      case "FileUploadInvalidTargetError":
        return summary("explorer.error.invalid_upload_target", "targetDir")
      case "FileUploadInvalidNameError":
        return summary("explorer.error.invalid_upload_name", "name")
      case "FileUploadInvalidContentError":
        return summary("explorer.error.invalid_upload_content", "name")
    }
  }
  return fallback
}

function feedbackTone(feedback: ExplorerFeedback): "neutral" | "error" | "warning" | "success" {
  if (feedback.kind !== "outcome") return "error"
  if (
    feedback.failures.some((failure) => !isStoppedFailure(failure)) ||
    feedback.refresh.some((read) => read.state.status === "failed") ||
    (feedback.postOpen?.status === "failed" && !isStoppedFailure(feedback.postOpen))
  )
    return "error"
  if (
    feedback.completed.some(committedFileWarning) ||
    feedback.failures.some((failure) => !isCancelledFailure(failure)) ||
    feedback.refresh.some((read) => read.state.status === "retired") ||
    (feedback.postOpen && feedback.postOpen.status !== "opened")
  )
    return "warning"
  if (feedback.failures.some(isCancelledFailure) || isUnchangedMove(feedback)) return "neutral"
  return "success"
}

function isUnchangedMove(outcome: ExplorerOutcome): boolean {
  return Boolean(outcome.alreadyAtDestination && outcome.completed.length === 0 && outcome.failures.length === 0)
}

function alreadyAtDestinationMessage(outcome: ExplorerOutcome): string {
  const count = outcome.alreadyAtDestination ?? 0
  return tc("explorer.move_already_at_destination", count, {
    count: new Intl.NumberFormat(localeTag()).format(count),
    target: explorerDirectoryDisplayPath(outcome.target),
  })
}

function isCancelledFailure(failure: ExplorerFailure): boolean {
  return failure.error instanceof FileEditorAdmissionError && failure.error.reason === "cancelled"
}

function isStoppedFailure(failure: ExplorerFailure): boolean {
  return failure.error instanceof DOMException && failure.error.name === "AbortError"
}

function outcomeFailureMessage(outcome: ExplorerOutcome, failure: ExplorerOutcome["failures"][number]): string {
  const message = isStoppedFailure(failure)
    ? t("explorer.operation_stopped")
    : fileErrorSummary(failure.error, outcome.operation)
  return failure.path ? t("explorer.member_failure", { path: filePathLabel(failure.path), message }) : message
}

function postOpenMessage(result: NonNullable<ExplorerOutcome["postOpen"]>): string {
  const message =
    result.status === "failed" && !isStoppedFailure(result)
      ? fileErrorSummary(result.error, "open")
      : t("explorer.open_stopped")
  return t("explorer.member_failure", { path: filePathLabel(result.path), message })
}

function postOpenDetails(result: NonNullable<ExplorerOutcome["postOpen"]>): string | undefined {
  return result.status === "failed" ? formatErrorDetails(result.error) || undefined : undefined
}

function refreshFailure(read: FileRefreshReceipt): ExplorerFailure | undefined {
  return read.state.status === "failed"
    ? read.state
    : read.state.status === "retired"
      ? read.state.observedFailure
      : undefined
}

function refreshReceiptMessage(read: FileRefreshReceipt): string {
  const message =
    read.state.status === "failed"
      ? fileErrorSummary(read.state.error, read.target.kind === "directory" ? "load" : "search")
      : t("explorer.refresh_unconfirmed")
  return read.target.kind === "directory"
    ? t("explorer.directory_refresh_result", { path: explorerDirectoryDisplayPath(read.target.path), message })
    : t("explorer.search_refresh_result", { query: read.target.query, message })
}

function feedbackMessage(feedback: ExplorerFeedback): string {
  const count = (value: number) => new Intl.NumberFormat(localeTag()).format(value)
  switch (feedback.kind) {
    case "outcome": {
      const completed = feedback.completed.length
      if (feedback.operation === "refresh") {
        if (
          feedback.failures.some((failure) => !isStoppedFailure(failure)) ||
          feedback.refresh.some((read) => read.state.status === "failed")
        )
          return t("explorer.refresh_failed")
        if (feedback.failures.length > 0) return t("explorer.operation_stopped")
        if (feedback.refresh.some((read) => read.state.status === "retired")) return t("explorer.refresh_unconfirmed")
        return t("explorer.refresh_success")
      }
      if (completed === 0) {
        if (isUnchangedMove(feedback)) return alreadyAtDestinationMessage(feedback)
        if (feedback.failures.length > 0 && feedback.failures.every(isCancelledFailure) && feedback.refresh.length === 0)
          return t("explorer.operation_cancelled")
        return t("explorer.no_completed_items")
      }
      const path = filePathLabel(feedback.completed[0]!.path)
      switch (feedback.operation) {
        case "create-file":
        case "create-directory":
          return t("explorer.create_success", { path })
        case "rename":
          return t("explorer.rename_success", { path })
        case "copy":
          return completed === 1
            ? t("explorer.copy_success", { path })
            : t("explorer.copy_many_success", {
                count: count(completed),
                target: explorerDirectoryDisplayPath(feedback.target),
              })
        case "move":
          return completed === 1
            ? t("explorer.move_success", { path })
            : t("explorer.move_many_success", {
                count: count(completed),
                target: explorerDirectoryDisplayPath(feedback.target),
              })
        case "delete":
          return completed === 1
            ? t("explorer.delete_success", { path })
            : t("explorer.delete_many_success", { count: count(completed) })
        case "upload":
          return tc("explorer.upload_success", completed, {
            count: count(completed),
            target: explorerDirectoryDisplayPath(feedback.target),
          })
      }
    }
    case "failure":
      return fileErrorSummary(feedback.error, feedback.operation)
    case "validation": {
      const keys: Record<ExplorerValidation, string> = {
        selection: "explorer.select_required",
        directory: "explorer.directory_required",
        name: "explorer.name_required",
        "copy-target": "explorer.copy_invalid",
        "move-target": "explorer.drop_move_invalid",
      }
      return t(keys[feedback.reason])
    }
  }
}

export function ExplorerActionFeedback(props: { feedback: ExplorerFeedback; dataUI?: string }) {
  return (
    <div class="file-explorer-action-feedback" data-ui={props.dataUI}>
      <Feedback
        class="file-explorer-feedback"
        tone={feedbackTone(props.feedback)}
        details={props.feedback.kind === "failure" ? formatErrorDetails(props.feedback.error) || undefined : undefined}
      >
        {feedbackMessage(props.feedback)}
        <Show
          when={
            props.feedback.kind === "outcome" && props.feedback.alreadyAtDestination && !isUnchangedMove(props.feedback)
              ? props.feedback
              : undefined
          }
        >
          {(outcome) => <div>{alreadyAtDestinationMessage(outcome())}</div>}
        </Show>
        <Show
          when={
            props.feedback.kind === "outcome" &&
            props.feedback.completed.length > 0 &&
            feedbackTone(props.feedback) !== "success"
              ? props.feedback
              : undefined
          }
        >
          {(outcome) => (
            <div>
              {tc("explorer.confirmed_items", outcome().completed.length, {
                count: new Intl.NumberFormat(localeTag()).format(outcome().completed.length),
              })}
            </div>
          )}
        </Show>
      </Feedback>
      <Show when={props.feedback.kind === "outcome" ? props.feedback : undefined}>
        {(outcome) => (
          <>
            <For each={outcome().completed.map(committedFileWarning)}>
              {warning => warning && (
                <Feedback class="file-explorer-feedback" tone="warning" details={warning.diagnostic}>{t(warning.key)}</Feedback>
              )}
            </For>
            <Show when={outcome().completed.length > 0 && outcome().failures.some(isCancelledFailure)}>
              <Feedback class="file-explorer-feedback" tone="neutral">
                {t("explorer.remaining_operations_cancelled")}
              </Feedback>
            </Show>
            <For each={outcome().failures.filter((failure) => !isCancelledFailure(failure))}>
              {(failure) => (
                <Feedback
                  class="file-explorer-feedback"
                  tone={isStoppedFailure(failure) ? "warning" : "error"}
                  details={formatErrorDetails(failure.error) || undefined}
                >
                  {outcomeFailureMessage(outcome(), failure)}
                </Feedback>
              )}
            </For>
            <For each={outcome().refresh.filter((read) => read.state.status !== "loaded")}>
              {(read) => (
                <Feedback
                  class="file-explorer-feedback"
                  tone={read.state.status === "failed" ? "error" : "warning"}
                  details={
                    refreshFailure(read) ? formatErrorDetails(refreshFailure(read)!.error) || undefined : undefined
                  }
                >
                  {refreshReceiptMessage(read)}
                </Feedback>
              )}
            </For>
            <Show when={outcome().postOpen?.status !== "opened" ? outcome().postOpen : undefined}>
              {(result) => (
                <Feedback
                  class="file-explorer-feedback"
                  tone={result().status === "failed" ? "error" : "warning"}
                  details={postOpenDetails(result())}
                >
                  {postOpenMessage(result())}
                </Feedback>
              )}
            </Show>
          </>
        )}
      </Show>
    </div>
  )
}

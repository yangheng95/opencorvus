import { filePathLabel } from "@opencorvus-ai/util/file-path-label"
import { ApiError } from "../services/api"
import { FileMutationUnconfirmedError } from "../services/file-workbench"
import { t } from "../utils/i18n"
import type { ExplorerFailureOperation } from "./FileExplorerPanel.contract"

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

export function fileErrorSummary(
  error: unknown,
  operation: ExplorerFailureOperation,
  fallback = operationFailureMessage(operation),
): string {
  if (error instanceof FileMutationUnconfirmedError) {
    const observedPath = error.observedPath ? filePathLabel(error.observedPath) : undefined
    switch (operation) {
      case "create-file":
      case "create-directory":
        return observedPath
          ? t("explorer.error.create_unconfirmed_observed", { path: observedPath })
          : t("explorer.error.create_unconfirmed")
      case "rename":
        return t("explorer.error.rename_unconfirmed")
      case "move":
        return t("explorer.error.move_unconfirmed")
      case "copy":
        return observedPath
          ? t("explorer.error.copy_unconfirmed_observed", { path: observedPath })
          : t("explorer.error.copy_unconfirmed")
      case "delete":
        return t("explorer.error.delete_unconfirmed")
      case "upload":
        return t("explorer.error.upload_unconfirmed")
    }
  }
  if (error instanceof ApiError && error.body && typeof error.body === "object" && !Array.isArray(error.body)) {
    const body = error.body as { name?: unknown; data?: unknown }
    const data =
      body.data && typeof body.data === "object" && !Array.isArray(body.data)
        ? (body.data as Record<string, unknown>)
        : undefined
    const summary = (key: string, field: string) => {
      const value = data?.[field]
      return typeof value === "string"
        ? t(key, {
            path:
              field === "targetDir" || (field === "path" && operation === "load")
                ? explorerDirectoryDisplayPath(value)
                : filePathLabel(value),
          })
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

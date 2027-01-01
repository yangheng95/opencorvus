import { type JSX } from "solid-js"
import { formatNumber, t } from "../../utils/i18n"
import type { TaskBrowserPreviewRead } from "../../services/browser-preview-target-read"
import { type RightDockPanel } from "../RightDock"
import type { LocalEnvironmentConfig, VcsInfo as ProjectVcsInfo } from "@opencorvus-ai/sdk"

export const WORKTREE_PROJECTION_RETRY_MS = 3_000
export const RUNTIME_PANEL_IDLE_WARM_DELAY_MS = 220
export const RUNTIME_PROJECTION_FRESH_MS = 5_000

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export type ProjectVcsTone = "neutral" | "good" | "warn" | "bad"

export interface ProjectRuntimeToolShortcut {
  id: RightDockPanel
  label: string
  summary: string
  resource: boolean
}

export type ProjectRuntimeFileInformation =
  | { status: "loaded"; directory: string; count: number }
  | { status: "failed"; directory: string; error: string }

export interface ProjectRuntimeStatusPanelProps {
  anchorVisible: boolean
  onOpenRightDockPanel: (panel: RightDockPanel) => void
  taskBrowserPreview: TaskBrowserPreviewRead
  onOpenSubagentConversation: (sessionID: string) => void
  onOpenRightDockAddMenu: () => void
  trailingAction: JSX.Element
}

export interface LocalEnvironmentVariableDraft {
  id: number
  key: string
  value: string
}

export type LocalEnvironmentFeedback =
  | { kind: "nameRequired" | "keyRequired" | "verified" | "merged" }
  | { kind: "conflict"; fields: string[]; draft: LocalEnvironmentConfig; diagnostic?: string }
  | { kind: "duplicate"; key: string }
  | { kind: "rejected" | "committed"; diagnostic: string }
  | { kind: "unconfirmed" | "different" | "checkFailed"; patch: Record<string, unknown>; diagnostic?: string }

export function localEnvironmentFeedbackMessage(feedback: LocalEnvironmentFeedback): string {
  switch (feedback.kind) {
    case "nameRequired":
      return t("project_runtime.local_environment_name_required")
    case "keyRequired":
      return t("project_runtime.local_environment_key_required")
    case "duplicate":
      return t("project_runtime.local_environment_duplicate_key", { key: feedback.key })
    case "conflict":
      return feedback.diagnostic
        ? t("project_runtime.local_environment_saved_values_check_failed")
        : t("project_runtime.environment_conflict", { fields: feedback.fields.join(", ") })
    case "merged":
      return t("project_runtime.local_environment_merged")
    case "rejected":
      return t("project_runtime.local_environment_save_failed")
    case "committed":
      return t("project_runtime.local_environment_saved_apply_failed")
    case "unconfirmed":
      return t("project_runtime.local_environment_save_unconfirmed")
    case "different":
      return t("project_runtime.local_environment_saved_values_different")
    case "checkFailed":
      return t("project_runtime.local_environment_saved_values_check_failed")
    case "verified":
      return t("project_runtime.local_environment_saved_values_verified")
  }
}

export function localEnvironmentFeedbackTone(feedback: LocalEnvironmentFeedback): "success" | "warning" | "error" {
  if (feedback.kind === "verified") return "success"
  if (feedback.kind === "conflict" || feedback.kind === "merged") return "warning"
  return feedback.kind === "committed" || "patch" in feedback ? "warning" : "error"
}

export function vcsToneFor(value: ProjectVcsInfo | null): ProjectVcsTone {
  if (!value) return "neutral"
  if (!value.initialized) return "neutral"
  if ((value.conflicts ?? 0) > 0) return "bad"
  if (value.dirty) return "warn"
  return "good"
}

export function vcsArrowsFor(value: ProjectVcsInfo | null): string {
  if (!value?.initialized) return ""
  const ahead = value.ahead ?? 0
  const behind = value.behind ?? 0
  if (ahead === 0 && behind === 0) return ""
  return `${ahead > 0 ? `↑${formatNumber(ahead)}` : ""}${behind > 0 ? `↓${formatNumber(behind)}` : ""}`
}

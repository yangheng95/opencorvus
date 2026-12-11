import { t } from "./i18n"

export const TASK_ACTIVITY_STATUSES = ["running", "inactive"] as const
export type TaskActivityStatus = (typeof TASK_ACTIVITY_STATUSES)[number]

const taskActivityStatusSet = new Set<string>(TASK_ACTIVITY_STATUSES)

export class UnsupportedStatusLabelError extends Error {
  constructor(
    readonly domain: "task activity",
    readonly status: string,
  ) {
    super(`Unsupported ${domain} status label: ${status || "(empty)"}`)
    this.name = "UnsupportedStatusLabelError"
  }
}

export function isTaskActivityStatus(status: string): status is TaskActivityStatus {
  return taskActivityStatusSet.has(status)
}

function normalizedStatus(status: string): string {
  return String(status).trim()
}

export function taskActivityStatusLabel(status: TaskActivityStatus): string {
  return t(`task.status.${status}`)
}

export function taskActivityStatusLabelFromString(status: string): string {
  const normalized = normalizedStatus(status)
  if (normalized === "active") return t("task.status.running")
  if (normalized === "idle") return t("task.status.inactive")
  if (!isTaskActivityStatus(normalized)) {
    throw new UnsupportedStatusLabelError("task activity", normalized)
  }
  return taskActivityStatusLabel(normalized)
}

export function taskActivityStatusOrIdleLabel(status: string | null | undefined): string {
  const normalized = normalizedStatus(status ?? "")
  if (!normalized) return t("task.status.idle")
  return taskActivityStatusLabelFromString(normalized)
}

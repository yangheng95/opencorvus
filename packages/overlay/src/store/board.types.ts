import type { TaskGlobalListResponse, TaskConversationBoardResponse, SessionConversationResponse } from "@opencorvus-ai/sdk"
import { type ApiAuthority } from "../services/api"

export type TaskRow = TaskGlobalListResponse["tasks"][number]
export type PendingTask = { requestID: string; task: Pick<TaskRow["task"], "id" | "time"> & Partial<TaskRow["task"]> }
export type VisibleTask = TaskRow | PendingTask
export type SessionBoard = SessionConversationResponse["board"]
export type TaskBoard = TaskConversationBoardResponse & { rewindCursor?: number }
export type Board = (TaskBoard & Partial<Record<keyof SessionBoard, never>>) |
  (SessionBoard & Partial<Record<keyof TaskBoard, never>>)

export type ProjectMetadataFailure = { cause: unknown }

export interface LoadBoardOptions {
  authority?: ApiAuthority
  /** Wait for any older request, then issue this caller's own board reload and reject on failure. */
  requireFresh?: boolean
}

export interface LoadTasksOptions {
  authority?: ApiAuthority
  /** Require a request that starts after the caller's mutation boundary. */
  requireFresh?: boolean
}

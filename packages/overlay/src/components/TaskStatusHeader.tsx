import { t } from "../utils/i18n"
// ── TaskStatusHeader ──
// Replaces the previous imperative createEffects in main.tsx that toggled
// `#taskStatus[hidden]`, wrote `#statusIcon.innerHTML`, set `#statusLabel`'s
// textContent, and ticked `#taskElapsed` every second via getElementById.
// The whole block is now driven by Solid signals: a single reactive subtree
// that updates only the affected text/attribute when boardStore changes.

import { createEffect, createMemo, Show } from "solid-js"
import { formatDuration } from "../utils/time"
import { AppLog } from "../utils/log"
import { Icon } from "./ui/Icon"
import { selectedTaskSseActiveElapsedMs, taskRuntimeActivityKey } from "../services/task-runtime-activity"
import {
  workLedgerPresentationLabel,
  workLedgerPresentationStatus,
  type WorkLedgerItemRow,
  workLedgerStatusVisible,
} from "../services/work-ledger"

const ACTIVE_STATUS = "active"

export function TaskStatusHeader(props: { item: () => WorkLedgerItemRow | null }) {
  let loggedRuntimeTimeError = ""
  const execution = createMemo(props.item)
  const task = createMemo(() => {
    const current = execution()
    return current?.kind === "task" ? current : null
  })
  const status = createMemo(() => {
    const current = execution()
    return current ? workLedgerPresentationStatus(current) : ""
  })
  const startedTime = createMemo<number>(() => {
    return Number(task()?.started || 0)
  })
  const isActive = createMemo(() => status() === ACTIVE_STATUS)
  const timedTaskVisible = createMemo(() => execution()?.kind === "task")
  const elapsedKey = createMemo(() => {
    const taskID = String(task()?.id || "")
    if (!taskID || !startedTime()) return ""
    return taskRuntimeActivityKey({ taskID, startedAt: startedTime() })
  })
  const activeElapsedMs = createMemo(() => {
    if (!timedTaskVisible()) return 0
    return selectedTaskSseActiveElapsedMs(elapsedKey())
  })
  const settledElapsedVisible = createMemo(() => {
    const currentTask = task()
    if (!currentTask || isActive()) return false
    return currentTask.lastSettledAt !== undefined && activeElapsedMs() > 0
  })
  const visible = createMemo(() => {
    const current = execution()
    if (!current || !workLedgerStatusVisible(status())) return false
    return isActive() || settledElapsedVisible()
  })
  const missingStartedTime = createMemo(() => {
    const taskID = String(task()?.id || "")
    return Boolean(visible() && taskID && isActive() && !(startedTime() > 0))
  })
  const runtimeTimeError = createMemo(() => {
    if (missingStartedTime()) return t("log.time_unknown")
    return ""
  })

  const elapsedText = createMemo(() => {
    if (!timedTaskVisible()) return ""
    const timeError = runtimeTimeError()
    if (timeError) return timeError
    if (isActive() || settledElapsedVisible()) return formatDuration(activeElapsedMs())
    return ""
  })

  createEffect(() => {
    const timeError = runtimeTimeError()
    if (!timeError) {
      loggedRuntimeTimeError = ""
      return
    }
    const taskID = String(task()?.id || "")
    const key = `${taskID}:${status()}:${startedTime()}:missing-start-time`
    if (loggedRuntimeTimeError === key) return
    loggedRuntimeTimeError = key
    AppLog.error("ui", `Task status ${timeError}`, {
      taskID,
      status: status(),
      startedAt: startedTime() || undefined,
      diagnosticID: `task-status:missing-start-time:${taskID}`,
      diagnosticTitle: timeError,
      diagnosticMessage: `${taskID} · ${timeError}`,
      diagnosticDetails: `work-ledger task started is required while task activity is ${status()}.`,
    })
  })

  const labelText = createMemo(() => {
    if (!isActive()) return ""
    const current = execution()
    return current ? workLedgerPresentationLabel(current) : ""
  })
  const statusTitle = createMemo(() => [labelText(), elapsedText()].filter(Boolean).join(" · "))

  return (
    <Show when={visible()}>
      <div
        class="task-status chat-task-status"
        id="taskStatus"
        data-settled={!isActive() ? "true" : undefined}
        title={statusTitle()}
        aria-label={statusTitle()}
      >
        <Show when={isActive()}>
          <Icon name="loading" size="compact" class="task-status-spinner" />
        </Show>
        <span class="status-copy">
          <Show when={labelText()}>
            <span class="status-label" id="statusLabel">
              {labelText()}
            </span>
          </Show>
          <Show when={elapsedText()}>
            <span class="elapsed" id="taskElapsed">
              {elapsedText()}
            </span>
          </Show>
        </span>
      </div>
    </Show>
  )
}

import { createComputed, createRoot, createSignal } from "solid-js"
import type { TaskRewindResponse } from "@opencorvus-ai/sdk"
import { ApiError, apiJson, apiRequest, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import { showAppDialog } from "./app-dialog"
import { bumpFileWorkbenchRevision, requestOpenFileDiskCheck } from "./file-workbench"
import { isTurnForkEnabled } from "./session-fork"
import { directoryOwnedPath, directoryScopedPath } from "./task-path"
import { workspaceAdmissionSequence } from "./workspace/selection"
import { settingsStore } from "../store/settings"
import { boardStore } from "../store/board"
import type { CardNode } from "../store/card-tree"
import { formatNumber, t } from "../utils/i18n"

export interface SubmitTaskRewindInput {
  taskID: string
  directory?: string
  cursorTime: number
  anchorID: string
}

export interface SessionRewindFileOperation {
  path: string
  operation: "delete" | "restore" | "recreate"
}

export interface SessionRewindSkippedFile {
  path: string
  reason: "external_change" | "backup_incomplete"
}

export interface SessionRewindResult {
  previewToken: string
  completeness?: "complete" | "partial"
  coverageIncomplete?: boolean
  evictedCount?: number
  sessionID: string
  targetMessageID: string
  messagesAfterTarget: number
  patchCount: number
  checkpointCount?: number
  affectedFiles: string[]
  affectedFileOperations?: SessionRewindFileOperation[]
  skippedFiles?: string[]
  skippedFileDetails?: SessionRewindSkippedFile[]
  uncheckpointedFiles?: string[]
  filesReverted: boolean
  forkedSession?: {
    id: string
    title: string
    directory: string
  }
}

export interface SessionTurnRewindTarget {
  sessionID: string
  targetMessageID: string
  directory: string
}

interface RewindOrigin {
  admissionSequence: number
  selectEpoch: number
  workspaceEpoch: number
  experience: "work" | "chat"
  directory: string
}

export interface SessionRewindForkOpenRequest {
  origin: RewindOrigin
  parentSessionID: string
  forkedSession: NonNullable<SessionRewindResult["forkedSession"]>
}

interface SessionRewindForkOpenEventDetail extends SessionRewindForkOpenRequest {
  handle: (result: void | Promise<void>) => void
}

const SESSION_REWIND_FORK_OPEN_EVENT = "opencorvus:session-rewind-fork-open"

export function requestSessionRewindForkOpen(request: SessionRewindForkOpenRequest): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    let handled = false
    const detail: SessionRewindForkOpenEventDetail = {
      ...request,
      handle: (result) => {
        handled = true
        void Promise.resolve(result).then(resolve, reject)
      },
    }
    window.dispatchEvent(new CustomEvent(SESSION_REWIND_FORK_OPEN_EVENT, { detail }))
    if (!handled) resolve()
  })
}

export function listenSessionRewindForkOpen(
  handler: (request: SessionRewindForkOpenRequest) => void | Promise<void>,
): () => void {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<SessionRewindForkOpenEventDetail>).detail
    if (!detail?.parentSessionID || !detail?.forkedSession?.id || typeof detail.handle !== "function") return
    const { parentSessionID, forkedSession, origin } = detail
    detail.handle(handler({ parentSessionID, forkedSession, origin }))
  }
  window.addEventListener(SESSION_REWIND_FORK_OPEN_EVENT, listener)
  return () => window.removeEventListener(SESSION_REWIND_FORK_OPEN_EVENT, listener)
}

export class RewindRequestError extends Error {
  readonly status: number
  readonly path: string
  readonly body: unknown

  constructor(status: number, path: string, body: unknown) {
    const detail = typeof body === "string" ? body : body == null ? "" : JSON.stringify(body)
    super(`${t("card.rewind_failed_title")} (${status})${detail ? `: ${detail}` : ""}`)
    this.name = "RewindRequestError"
    this.status = status
    this.path = path
    this.body = body
  }
}

export async function submitTaskRewind(input: SubmitTaskRewindInput): Promise<TaskRewindResponse> {
  const { taskID, cursorTime, anchorID } = input
  const path = `task/${encodeURIComponent(taskID)}/rewind`
  const response = await apiRequest<TaskRewindResponse>(directoryOwnedPath(path, input), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      anchor: { kind: "cursorTime", cursorTime, anchorEventID: anchorID },
      reason: "user rewind card",
    }),
    responseKind: "json",
  })
  const receipt = response.body
  if (
    !response.ok || response.status !== 200 || receipt?.taskID !== taskID || receipt.anchorKind !== "cursorTime" ||
    receipt.cursorTime !== cursorTime || !Number.isSafeInteger(receipt.cursorTime) || receipt.cursorTime <= 0 ||
    !Number.isSafeInteger(receipt.rewindCount) || receipt.rewindCount <= 0
  ) throw new RewindRequestError(response.status, path, receipt)
  // Only task.rewound advances the visible timeline.
  return receipt
}

function previewSessionRewind(input: {
  sessionID: string
  targetMessageID: string
  directory: string
  authority?: ApiAuthority
}): Promise<SessionRewindResult> {
  return apiJson<SessionRewindResult>(
    directoryScopedPath(`session/${encodeURIComponent(input.sessionID)}/rewind`, input.directory, "session.rewind"),
    {
      method: "POST",
      authority: input.authority,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetMessageID: input.targetMessageID,
        applyFiles: false,
        forkConversation: false,
      }),
    },
  )
}

function applySessionRewind(input: {
  sessionID: string
  targetMessageID: string
  expectedPreviewToken: string
  applyFiles: boolean
  forkConversation: boolean
  directory: string
  authority?: ApiAuthority
}): Promise<SessionRewindResult> {
  return apiJson<SessionRewindResult>(
    directoryScopedPath(`session/${encodeURIComponent(input.sessionID)}/rewind`, input.directory, "session.rewind"),
    {
      method: "POST",
      authority: input.authority,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetMessageID: input.targetMessageID,
        expectedPreviewToken: input.expectedPreviewToken,
        applyFiles: input.applyFiles,
        forkConversation: input.forkConversation,
      }),
    },
  )
}

export function resolveSessionTurnRewindTarget(
  node: CardNode,
  isUser: boolean,
): SessionTurnRewindTarget | undefined {
  if (isUser || !isTurnForkEnabled()) return undefined
  const selected = boardStore.selectedSource
  if (!selected || selected.kind !== "session" || selected.sessionKind !== "conversation") return undefined
  if (node.parentSessionID) return undefined
  if (node.sessionID && node.sessionID !== selected.id) return undefined
  if (node.status === "running" || node.status === "pending") return undefined
  const directory = selected.directory?.trim() || ""
  if (!directory) return undefined

  let targetMessageID = ""
  if (Array.isArray(node.parts)) {
    for (let index = node.parts.length - 1; index >= 0; index -= 1) {
      const candidate = typeof node.parts[index]?.messageID === "string" ? node.parts[index].messageID.trim() : ""
      if (candidate) {
        targetMessageID = candidate
        break
      }
    }
  }
  if (!targetMessageID && typeof node.messageID === "string" && node.messageID.trim()) {
    targetMessageID = node.messageID.trim()
  }
  if (!targetMessageID) return undefined
  return {
    sessionID: selected.id,
    targetMessageID,
    directory,
  }
}

export function formatSessionRewindPreviewMessage(
  preview: Pick<
    SessionRewindResult,
    | "messagesAfterTarget"
    | "patchCount"
    | "checkpointCount"
    | "affectedFiles"
    | "affectedFileOperations"
    | "skippedFiles"
    | "skippedFileDetails"
    | "completeness"
    | "coverageIncomplete"
    | "evictedCount"
    | "uncheckpointedFiles"
  >,
  translate: typeof t = t,
): string {
  const checkpoints = preview.checkpointCount ?? preview.patchCount
  const skippedSet = new Set(preview.skippedFiles ?? [])
  const skippedList = preview.skippedFiles ?? []
  const skipReasonByPath = new Map(
    (preview.skippedFileDetails ?? []).map((entry) => [entry.path, entry.reason] as const),
  )
  const restorableFiles = preview.affectedFiles.filter((file) => !skippedSet.has(file))
  const hasExternalChangeSkip = skippedList.some((file) => skipReasonByPath.get(file) === "external_change")
  const hasBackupIncompleteSkip = skippedList.some((file) => skipReasonByPath.get(file) === "backup_incomplete")
  const hasEvicted = (preview.evictedCount ?? 0) > 0
  const uncheckpointed = preview.uncheckpointedFiles ?? []
  const hasCoverageGap =
    preview.coverageIncomplete !== undefined
      ? preview.coverageIncomplete || hasEvicted || uncheckpointed.length > 0 || hasBackupIncompleteSkip
      : preview.completeness === "partial" &&
        (!hasExternalChangeSkip || hasEvicted || uncheckpointed.length > 0 || hasBackupIncompleteSkip)
  const fixEnglishCountGrammar = (text: string) => {
    let result = text
    if (preview.messagesAfterTarget === 1) result = result.replace(/\b1 later messages\b/g, "1 later message")
    if (checkpoints === 1) result = result.replace(/\b1 checkpoints\b/g, "1 checkpoint")
    result = result.replace(/\b1 workspace file\(s\)/g, "1 workspace file")
    result = result.replace(/(\d[\d,]*) workspace file\(s\)/g, "$1 workspace files")
    return result
  }
  const skippedLabelFor = (file: string) => {
    const reason = skipReasonByPath.get(file)
    if (reason === "external_change") return translate("rewind.turn.skipped_external_change")
    if (reason === "backup_incomplete") return translate("rewind.turn.skipped_backup_incomplete")
    return translate("tool.skipped")
  }
  const partialWarningLines: string[] = []
  if (skippedList.length > 0) {
    const visibleSkipped = skippedList.slice(0, 10)
    const extraSkipped = skippedList.length - visibleSkipped.length
    partialWarningLines.push(...visibleSkipped.map((file) => `• ${file} (${skippedLabelFor(file)})`))
    if (extraSkipped > 0) {
      partialWarningLines.push(
        translate("rewind.turn.summary_more_files", { count: formatNumber(extraSkipped) }),
      )
    }
  }
  if (hasExternalChangeSkip) {
    partialWarningLines.push(
      translate(
        restorableFiles.length > 0
          ? "rewind.turn.external_change_warning_restore"
          : "rewind.turn.external_change_warning_fork_only",
      ),
    )
  }
  if (hasCoverageGap) {
    partialWarningLines.push(
      hasEvicted
        ? translate("rewind.turn.partial_warning_evicted", {
            count: formatNumber(preview.evictedCount ?? 0),
          })
        : restorableFiles.length === 0 && skippedList.length === 0
          ? translate("rewind.turn.partial_warning_untracked")
          : translate(
              restorableFiles.length > 0
                ? "rewind.turn.partial_warning"
                : "rewind.turn.partial_warning_fork_only",
            ),
    )
    if (uncheckpointed.length > 0) {
      const visibleUncheckpointed = uncheckpointed.slice(0, 10)
      const extraUncheckpointed = uncheckpointed.length - visibleUncheckpointed.length
      partialWarningLines.push(
        translate("rewind.turn.uncheckpointed_files"),
        ...visibleUncheckpointed.map((file) => `• ${file}`),
      )
      if (extraUncheckpointed > 0) {
        partialWarningLines.push(
          translate("rewind.turn.summary_more_files", { count: formatNumber(extraUncheckpointed) }),
        )
      }
    }
  }
  const partialWarning = partialWarningLines.join("\n")
  const appendWarning = (base: string) => (partialWarning ? `${base}\n\n${partialWarning}` : base)
  if (restorableFiles.length > 0) {
    const operationByPath = new Map(
      (preview.affectedFileOperations ?? []).map((entry) => [entry.path, entry.operation] as const),
    )
    const deleteCount = restorableFiles.filter((file) => operationByPath.get(file) === "delete").length
    const deleteLabel = translate("common.delete")
    const summaryBase = fixEnglishCountGrammar(
      translate("rewind.turn.summary_files", {
        messages: formatNumber(preview.messagesAfterTarget),
        checkpoints: formatNumber(checkpoints),
        files: formatNumber(restorableFiles.length),
      }),
    )
    const deleteClause = ` (${deleteLabel}: ${formatNumber(deleteCount)})`
    const summaryLine =
      deleteCount > 0
        ? /[:：]$/.test(summaryBase)
          ? summaryBase.replace(/([:：])$/, `${deleteClause}$1`)
          : `${summaryBase}${deleteClause}`
        : summaryBase
    const visible = restorableFiles.slice(0, 10)
    const remaining = restorableFiles.length - visible.length
    const lines = [
      summaryLine,
      ...visible.map((file) =>
        operationByPath.get(file) === "delete" ? `• ${file} (${deleteLabel})` : `• ${file}`,
      ),
    ]
    if (remaining > 0) {
      lines.push(translate("rewind.turn.summary_more_files", { count: formatNumber(remaining) }))
    }
    return appendWarning(lines.join("\n"))
  }
  if (preview.messagesAfterTarget > 0) {
    return appendWarning(
      fixEnglishCountGrammar(
        translate(
          hasExternalChangeSkip && !hasCoverageGap
            ? "rewind.turn.summary_no_restorable_external_change"
            : preview.completeness === "partial"
              ? "rewind.turn.summary_no_checkpointed_files"
              : "rewind.turn.summary_no_files",
          {
            messages: formatNumber(preview.messagesAfterTarget),
          },
        ),
      ),
    )
  }
  return appendWarning(translate("rewind.turn.no_changes"))
}

export function isRewindPreviewStaleError(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.status !== 409) return false
  const body = error.body
  return Boolean(body && typeof body === "object" && (body as { name?: unknown }).name === "RewindPreviewStaleError")
}

const [previewEpoch, setPreviewEpoch] = createSignal(0)

export function watchRewindOwnership(isCurrent: () => boolean, onLost: () => void): () => void {
  let active = true
  let triggered = false
  let disposeRoot: (() => void) | undefined
  createRoot((dispose) => {
    disposeRoot = dispose
    createComputed(() => {
      if (!active || triggered) return
      if (!isCurrent()) {
        triggered = true
        onLost()
        dispose()
      }
    })
  })
  return () => {
    active = false
    disposeRoot?.()
  }
}

function resolveRewindLostFocusTarget(): HTMLElement | null {
  if (typeof document === "undefined") return null
  const candidates = [
    document.querySelector<HTMLElement>('[data-ui="chat-composer-input"]:not(:disabled), textarea:not(:disabled)'),
    document.querySelector<HTMLElement>('#chatScroll[tabindex="0"]'),
    document.querySelector<HTMLElement>('[data-ui="work-ledger-row"][aria-current="true"] .work-row-main'),
    document.querySelector<HTMLElement>('[data-ui="work-ledger-row"] .work-row-main'),
  ]
  for (const el of candidates) {
    if (el?.isConnected && el.getClientRects().length > 0 && !el.closest('[hidden], [inert]')) {
      return el
    }
  }
  return null
}

export function refreshRewoundWorkspaceFiles(): void {
  requestOpenFileDiskCheck()
  bumpFileWorkbenchRevision()
}

export async function requestSessionTurnRewind(input: SessionTurnRewindTarget):
  Promise<(SessionRewindResult & { origin: RewindOrigin }) | undefined> {
  const target = { ...input }
  const authority = captureApiAuthority()
  const source = boardStore.selectedSource
  if (source?.kind !== "session") return
  const origin: RewindOrigin = {
    admissionSequence: workspaceAdmissionSequence, selectEpoch: boardStore.selectEpoch,
    workspaceEpoch: settingsStore.workspaceEpoch, experience: source.experience ?? "work", directory: target.directory,
  }
  const selected = () => {
    const source = boardStore.selectedSource
    return source?.kind === "session" && source.sessionKind === "conversation" &&
      source.id === target.sessionID && source.directory?.trim() === target.directory
  }
  if (!selected()) return
  const epoch = previewEpoch() + 1
  setPreviewEpoch(epoch)
  const current = () => epoch === previewEpoch() && origin.selectEpoch === boardStore.selectEpoch &&
    origin.admissionSequence === workspaceAdmissionSequence && origin.workspaceEpoch === settingsStore.workspaceEpoch &&
    isApiAuthorityCurrent(authority) && selected()
  const preview = await previewSessionRewind({ ...target, authority })
  if (!current()) return
  if (preview.sessionID !== target.sessionID || preview.targetMessageID !== target.targetMessageID) {
    throw new Error(t("rewind.turn.error_stale"))
  }
  if (preview.skippedFileDetails?.some((file) => file.reason === "external_change")) {
    refreshRewoundWorkspaceFiles()
  }

  const skippedSet = new Set(preview.skippedFiles ?? [])
  const hasFiles = preview.affectedFiles.some((file) => !skippedSet.has(file))
  const hasLaterMessages = preview.messagesAfterTarget > 0
  const openingTrigger =
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : null
  const dialogAbort = new AbortController()
  const stopWatchingOwnership = watchRewindOwnership(current, () => dialogAbort.abort())
  const returnFocusTarget = () =>
    current() && openingTrigger?.isConnected ? openingTrigger : resolveRewindLostFocusTarget()
  try {
    if (!hasFiles && !hasLaterMessages) {
      await showAppDialog({
        kind: "info",
        signal: dialogAbort.signal,
        openingGuard: current,
        returnFocusTarget,
        title: t("rewind.turn.title"),
        message: formatSessionRewindPreviewMessage(preview),
        okLabel: t("common.ok"),
      })
      return undefined
    }

    let applied: SessionRewindResult | undefined
    await showAppDialog({
      kind: "confirm",
      signal: dialogAbort.signal,
      openingGuard: current,
      returnFocusTarget,
      title: t("rewind.turn.title"),
      message: formatSessionRewindPreviewMessage(preview),
      ...(hasFiles
        ? {
            select: true,
            selectLabel: t("rewind.turn.mode_label"),
            selectValue: "restore_files",
            selectOptions: [
              { value: "restore_files", label: t("rewind.turn.mode_restore_files") },
              { value: "restore_and_fork", label: t("rewind.turn.mode_restore_and_fork") },
            ],
            okLabel: t("rewind.turn.apply"),
            okTone: "danger" as const,
          }
        : {
            okLabel: t("rewind.turn.fork_apply"),
            okTone: "accent" as const,
          }),
      cancel: true,
      confirmErrorSummary: (error) =>
        t(isRewindPreviewStaleError(error) ? "rewind.turn.error_stale" : "rewind.turn.error_failed"),
      onConfirm: async (selectedMode) => {
        if (!current()) return
        const forkConversation = hasFiles ? selectedMode === "restore_and_fork" : true
        try {
          applied = await applySessionRewind({
            ...target,
            expectedPreviewToken: preview.previewToken,
            applyFiles: hasFiles,
            forkConversation,
            authority,
          })
        } catch (error) {
          if (current() && isRewindPreviewStaleError(error)) refreshRewoundWorkspaceFiles()
          throw error
        }
        if (current() && applied.filesReverted && !applied.forkedSession) {
          refreshRewoundWorkspaceFiles()
        }
      },
    })
    if (applied && isApiAuthorityCurrent(authority) && (applied.forkedSession || current())) {
      return { ...applied, origin }
    }
  } finally {
    stopWatchingOwnership()
    if (dialogAbort.signal.aborted && typeof document !== "undefined") {
      const restore = () => {
        const active = document.activeElement
        const staleFocus =
          !active ||
          active === document.body ||
          active === document.documentElement ||
          Boolean(active.closest("#appDialog"))
        if (!staleFocus) return
        resolveRewindLostFocusTarget()?.focus({ preventScroll: true })
      }
      queueMicrotask(restore)
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => requestAnimationFrame(restore))
      }
      setTimeout(restore, 200)
    }
  }
}

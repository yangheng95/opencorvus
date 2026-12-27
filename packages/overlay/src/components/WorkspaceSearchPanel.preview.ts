import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js"
import { ApiError } from "../services/api"
import { formatErrorDetails } from "../utils/error-details"
import { excludedLinesForFile, searchMatchKey, searchPathKey } from "../utils/workspace-search-filter"
import {
  prepareWorkspaceReplacePlan,
  type WorkspaceSearchFileGroup,
  type WorkspaceReplacePlan,
} from "../services/workspace-search"
import { t } from "../utils/i18n"
import {
  SEARCH_DEBOUNCE_MS,
  type ReplaceSummaryFeedback,
  type AcceptedSearchQuery,
} from "./WorkspaceSearchPanel.model"

export type PreviewFailure =
  | { kind: "skipped_non_editable"; skippedPaths: readonly string[]; error: unknown }
  | { kind: "all_non_editable"; skippedPaths: readonly string[]; error: unknown }
  | { kind: "preview_failed"; error: unknown }

export function nonEditableReplaceTargetPath(error: unknown): string | undefined {
  if (!(error instanceof ApiError) || error.status !== 400) return undefined
  const body = error.body
  if (!body || typeof body !== "object") return undefined
  const record = body as { name?: unknown; data?: unknown }
  if (record.name !== "FileInvalidPathError" || !record.data || typeof record.data !== "object") return undefined
  const data = record.data as { path?: unknown; message?: unknown }
  if (typeof data.path !== "string" || !data.path.trim()) return undefined
  if (typeof data.message !== "string" || !/editable text file/i.test(data.message)) return undefined
  return data.path
}

export function replacementPreviewFeedback(issue: PreviewFailure, translate: typeof t): ReplaceSummaryFeedback {
  if (issue.kind === "skipped_non_editable") {
    return {
      tone: "warning",
      message: translate("workspace_search.replace_skipped_non_editable", {
        files: issue.skippedPaths.join(", "),
      }),
      details: formatErrorDetails(issue.error),
    }
  }
  if (issue.kind === "all_non_editable") {
    return {
      tone: "warning",
      message: translate("workspace_search.replace_all_non_editable", {
        files: issue.skippedPaths.join(", "),
      }),
      details: formatErrorDetails(issue.error),
    }
  }
  return {
    tone: "error",
    message: translate("workspace_search.replace_preview_failed"),
    details: formatErrorDetails(issue.error),
  }
}

export async function prepareReplacePreviewWithEditableFilter(
  input: Parameters<typeof prepareWorkspaceReplacePlan>[0],
  owns: Parameters<typeof prepareWorkspaceReplacePlan>[1],
  signal?: AbortSignal,
  planner: typeof prepareWorkspaceReplacePlan = prepareWorkspaceReplacePlan,
): Promise<{ plan?: WorkspaceReplacePlan; issue?: PreviewFailure }> {
  const skippedPaths: string[] = []
  let remainingTargets = [...input.targets]
  let lastSkippedError: unknown

  while (remainingTargets.length > 0) {
    try {
      const plan = await planner({ ...input, targets: remainingTargets }, owns, signal)
      if (!plan) return {}
      return {
        plan,
        ...(skippedPaths.length > 0
          ? { issue: { kind: "skipped_non_editable" as const, skippedPaths, error: lastSkippedError } }
          : {}),
      }
    } catch (error) {
      const blockedPath = nonEditableReplaceTargetPath(error)
      if (!blockedPath) {
        return { issue: { kind: "preview_failed", error } }
      }
      const blockedKey = searchPathKey(blockedPath, input.directory)
      const nextTargets = remainingTargets.filter(
        (target) => searchPathKey(target.path, input.directory) !== blockedKey,
      )
      if (nextTargets.length === remainingTargets.length) {
        return { issue: { kind: "preview_failed", error } }
      }
      skippedPaths.push(blockedPath)
      lastSkippedError = error
      remainingTargets = nextTargets
    }
  }

  return {
    issue: { kind: "all_non_editable", skippedPaths, error: lastSkippedError },
  }
}

export function createReplacementPreview(options: {
  current: Accessor<{ query: AcceptedSearchQuery } | undefined>
  visibleGroups: Accessor<WorkspaceSearchFileGroup[]>
  replaceOpen: Accessor<boolean>
  dismissedMatchKeys: Accessor<Set<string>>
  replaceText: Accessor<string>
  preserveCase: Accessor<boolean>
  disposed: () => boolean
}) {
  const { current, visibleGroups, replaceOpen, dismissedMatchKeys, replaceText, preserveCase } = options
  const [failure, setFailure] = createSignal<PreviewFailure>()
  const previewError = createMemo(() => {
    const issue = failure()
    return issue && replacementPreviewFeedback(issue, t)
  })
  const previewInput = createMemo(() => {
    const accepted = current()
    if (!replaceOpen() || !accepted || !visibleGroups().length) return
    const { directory } = accepted.query
    const dismissed = dismissedMatchKeys()
    return {
      ...accepted.query, replacement: replaceText(), preserveCase: preserveCase(),
      targets: visibleGroups().map(({ path, matches }) => ({ path, matches, excludedLines: excludedLinesForFile(path, dismissed, directory) })),
    }
  })
  const [prepared, setPrepared] = createSignal<{ input: ReturnType<typeof previewInput>; plan: WorkspaceReplacePlan }>()
  const [previewPending, setPreviewPending] = createSignal(false)
  const [previewAttempt, setPreviewAttempt] = createSignal(0)
  const retryPreview = () => setPreviewAttempt((n) => n + 1)
  const preview = createMemo(() => {
    const value = prepared()
    return value && value.input === previewInput() ? value.plan : undefined
  })
  const previewLines = createMemo(() => {
    type Change = WorkspaceReplacePlan["files"][number]["changes"][number]
    const rows = new Map<string, Change[]>()
    const plan = preview()
    if (plan) {
      for (const file of plan.files) {
        for (const change of file.changes) {
          const key = searchMatchKey(file.path, change.lineNumber, plan.directory)
          const row = rows.get(key)
          if (row) row.push(change)
          else rows.set(key, [change])
        }
      }
    }
    return rows
  })
  createEffect(() => {
    const input = previewInput()
    previewAttempt()
    setPrepared(undefined)
    setFailure(undefined)
    if (!input) {
      setPreviewPending(false)
      return
    }
    setPreviewPending(true)
    const controller = new AbortController()
    const owns = () => !options.disposed() && !controller.signal.aborted && input === previewInput()
    const timer = setTimeout(async () => {
      try {
        const outcome = await prepareReplacePreviewWithEditableFilter(input, owns, controller.signal)
        if (!owns()) return
        if (outcome.plan) setPrepared({ input, plan: outcome.plan })
        if (outcome.issue) setFailure(outcome.issue)
      } finally {
        if (owns()) setPreviewPending(false)
      }
    }, SEARCH_DEBOUNCE_MS)
    onCleanup(() => { clearTimeout(timer); controller.abort() })
  })

  return { preview, previewLines, previewError, previewPending, retryPreview }
}

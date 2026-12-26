import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js"
import { formatErrorDetails } from "../utils/error-details"
import { excludedLinesForFile, searchMatchKey } from "../utils/workspace-search-filter"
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

type PreviewFailure = { error: unknown }

export function replacementPreviewFeedback(issue: PreviewFailure, translate: typeof t): ReplaceSummaryFeedback {
  return { tone: "error", message: translate("workspace_search.failed"), details: formatErrorDetails(issue.error) }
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
    setPrepared(undefined)
    setFailure(undefined)
    if (!input) return
    const controller = new AbortController()
    const owns = () => !options.disposed() && !controller.signal.aborted && input === previewInput()
    const timer = setTimeout(async () => {
      try {
        const plan = await prepareWorkspaceReplacePlan(input, owns, controller.signal)
        if (plan && owns()) setPrepared({ input, plan })
      } catch (error) {
        if (owns()) setFailure({ error })
      }
    }, SEARCH_DEBOUNCE_MS)
    onCleanup(() => { clearTimeout(timer); controller.abort() })
  })

  return { preview, previewLines, previewError }
}

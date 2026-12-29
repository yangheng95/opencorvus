import { createEffect, createMemo, createSignal, createUniqueId, onCleanup, onMount } from "solid-js"
import { apiJson, captureApiAuthority } from "../services/api"
import {
  activeFileTab, fileTabDraftText, isFileTabDirty, openFileEditor, openFileTabs, recentFileTabIDs,
} from "../services/file-workbench"
import { normalizeProjectFilePath } from "../utils/server-path"
import { createQuickOpenFileSearch, type QuickOpenProjectScope } from "../services/quick-open-search"
import { closeConfigDialog } from "../services/config-dialog-control"
import { captureModalOpener, handoffClosingModalOpener } from "./ui/Dialog"
import { reportError } from "../services/diagnostics"
import { dialogStore } from "../store/dialog"
import { activeDirectory } from "../services/workspace"
import { workLedgerProject } from "../services/work-ledger"
import { t } from "../utils/i18n"
import { useDisclosure } from "../solid/disclosure"
import { QUICK_OPEN_SHORTCUT, useHotkey } from "../solid/hotkey"
import { hasBlockingModalLayer } from "../utils/top-layer"
import { extractDocumentSymbols, filterDocumentSymbols, type DocumentSymbol } from "../utils/document-symbols"
import { projectDirectoryKey, projectLedgerDisplayName } from "../utils/project-directory"
import { parseQuickOpenQuery, rankQuickOpenCandidates, type QuickOpenCandidate } from "../utils/quick-open-query"

const QUICK_OPEN_FILE_LIMIT = 80
const QUICK_OPEN_DEBOUNCE_MS = 90
const QUICK_OPEN_LISTBOX_ID = "quickOpenListbox"
const quickOpenOptionID = (index: number) => `quickOpenOption-${index}`

export function createQuickOpenController() {
  const disclosure = useDisclosure()
  const [rawQuery, setRawQuery] = createSignal("")
  const [selectedIndex, setSelectedIndex] = createSignal(0)
  let disposed = false
  let inputRef: HTMLInputElement | undefined
  let listRef: HTMLDivElement | undefined
  let priorFocus: HTMLElement | null = null
  onCleanup(() => {
    disposed = true
    priorFocus = null
  })

  const parsedQuery = createMemo(() => parseQuickOpenQuery(rawQuery()))
  const directory = createMemo(() => activeDirectory().trim())
  const scopeID = createUniqueId()
  const activeWorkspaceLabel = createMemo(() => {
    const dir = directory()
    if (!dir) return ""
    return projectLedgerDisplayName({
      directory: dir,
      customName: workLedgerProject(dir)?.title,
      unknownName: t("task.project.unknown"),
      implicitProjectName: t("work_ledger.implicit_project_row"),
    })
  })

  const { projectScope, workspacePaths, loading, errorDetails, retry } = createQuickOpenFileSearch({
    directory,
    authority: captureApiAuthority,
    open: disclosure.open,
    parsedQuery,
    debounceMs: QUICK_OPEN_DEBOUNCE_MS,
    onScopeReset: (scope) => {
      setSelectedIndex(0)
      if (!scope.open) setRawQuery("")
    },
    fetchPaths: ({ term, directory: dir, authority, signal }) => {
      const params = new URLSearchParams({
        query: term,
        type: "file",
        dirs: "false",
        limit: String(QUICK_OPEN_FILE_LIMIT),
        directory: dir,
      })
      return apiJson<string[]>(`find/file?${params.toString()}`, { authority, signal })
    },
  })
  const openTabsForProject = createMemo(() => {
    const dirKey = projectDirectoryKey(directory())
    if (!dirKey) return []
    return openFileTabs()
      .filter(
        (tab) =>
          !tab.target.attachment &&
          !tab.target.sourceAbsolutePath &&
          projectDirectoryKey(tab.target.directory) === dirKey,
      )
      .map((tab) => ({
        tabID: tab.id,
        path: tab.target.path,
        dirty: isFileTabDirty(tab.id),
      }))
  })

  const activeTextFile = createMemo(() => {
    const current = activeFileTab()
    const dirKey = projectDirectoryKey(directory())
    if (
      !current ||
      current.target.attachment ||
      !dirKey ||
      projectDirectoryKey(current.target.directory) !== dirKey
    ) {
      return null
    }
    const draft = fileTabDraftText(current.id)
    if (draft === undefined) return null
    return {
      tabID: current.id,
      path: current.target.path,
      directory: current.target.directory,
      fileName: current.target.path.replace(/\\/g, "/").split("/").at(-1) || current.target.path,
      draft,
      lineCount: Math.max(1, draft.split(/\r\n|\r|\n/).length),
    }
  })

  const targetLine = createMemo(() => {
    if (parsedQuery().mode !== "line") return
    const file = activeTextFile()
    const digits = /^:\s*(\d+)(?::\d*)?$/.exec(rawQuery().trim())?.[1]
    if (file && digits) return Math.max(1, Math.min(file.lineCount, Number(digits)))
  })

  const symbolCandidates = createMemo<DocumentSymbol[]>(() => {
    const parsed = parsedQuery()
    if (parsed.mode !== "symbol") return []
    const current = activeTextFile()
    if (!current || !current.draft) return []
    const all = extractDocumentSymbols(current.draft, current.path)
    return filterDocumentSymbols(all, parsed.symbolQuery ?? "")
  })

  const candidates = createMemo(() => {
    const scope = projectScope()
    if (parsedQuery().mode !== "file") return []
    return rankQuickOpenCandidates({
      query: parsedQuery().pathQuery,
      projectDirectory: scope.directory,
      openTabs: openTabsForProject(),
      workspacePaths: workspacePaths(),
      recentTabIDs: recentFileTabIDs(),
      limit: QUICK_OPEN_FILE_LIMIT,
    }).map(candidate => ({ ...candidate, scope }))
  })

  const visibleItemCount = createMemo(() => {
    const mode = parsedQuery().mode
    if (mode === "symbol") return symbolCandidates().length
    if (mode === "line") return targetLine() ? 1 : 0
    return candidates().length
  })
  const activeOptionID = createMemo(() =>
    visibleItemCount() > 0 ? quickOpenOptionID(Math.min(selectedIndex(), visibleItemCount() - 1)) : undefined,
  )

  createEffect(() => {
    const count = visibleItemCount()
    setSelectedIndex((current) => (count === 0 ? 0 : Math.max(0, Math.min(current, count - 1))))
  })

  let openingTarget = false
  let focusGeneration = 0
  let editorFocusFrame: number | undefined
  let stopFocusInterventionTracking: (() => void) | undefined

  function cancelEditorFocusHandoff() {
    focusGeneration++
    stopFocusInterventionTracking?.()
    stopFocusInterventionTracking = undefined
    if (editorFocusFrame !== undefined) {
      cancelAnimationFrame(editorFocusFrame)
      editorFocusFrame = undefined
    }
  }

  function isVisibleFocusable(element: HTMLElement): boolean {
    if (!element.isConnected || element.getClientRects().length === 0) return false
    if (element.hasAttribute("disabled") || element.hasAttribute("inert")) return false
    if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return false
    const style = getComputedStyle(element)
    return style.display !== "none" && style.visibility !== "hidden"
  }

  function findFileTabID(dir: string, filePath: string): string | undefined {
    const dirKey = projectDirectoryKey(dir)
    const normalizedPath = normalizeProjectFilePath(filePath, dir)
    const match = openFileTabs().find(
      (tab) =>
        !tab.target.attachment &&
        projectDirectoryKey(tab.target.directory) === dirKey &&
        normalizeProjectFilePath(tab.target.path, dir) === normalizedPath,
    )
    return match?.id
  }

  function focusTargetFileEditor(targetTabID: string | undefined, requireTextEditor: boolean): boolean {
    if (!targetTabID) return false
    const view = document.getElementById(`centerWorkbenchFile-${targetTabID}`)
    if (!view || view.dataset.active !== "true" || !isVisibleFocusable(view)) return false
    const editorCandidates = view.querySelectorAll<HTMLElement>('.cm-content[contenteditable="true"], textarea:not([disabled])')
    for (const candidate of editorCandidates) {
      if (!isVisibleFocusable(candidate)) continue
      candidate.focus({ preventScroll: true })
      if (document.activeElement === candidate || candidate.contains(document.activeElement)) {
        return true
      }
    }
    if (requireTextEditor) return false
    // Wait while the file content is still loading rather than focusing header controls prematurely.
    if (view.querySelector('[data-loading="true"], .file-editor-loading, [aria-busy="true"]')) return false
    if (view.querySelector('.file-editor-body > .file-editor-empty:not(:has(button, svg, [data-ui]))')) return false
    const fallbackSelectors = [
      '[tabindex="0"]',
      'iframe:not([inert])',
      'summary, button:not([disabled]), input:not([disabled]):not([type="hidden"])',
    ]
    for (const selector of fallbackSelectors) {
      for (const candidate of view.querySelectorAll<HTMLElement>(selector)) {
        if (!isVisibleFocusable(candidate)) continue
        candidate.focus({ preventScroll: true })
        if (document.activeElement === candidate || candidate.contains(document.activeElement)) {
          return true
        }
      }
    }
    if (!view.hasAttribute("tabindex")) view.setAttribute("tabindex", "-1")
    view.focus({ preventScroll: true })
    return document.activeElement === view || view.contains(document.activeElement)
  }

  function moveSelection(delta: number, options?: { wrap?: boolean; focusOption?: boolean }) {
    const count = visibleItemCount()
    if (count === 0) return
    const next = options?.wrap
      ? (selectedIndex() + delta + count) % count
      : Math.max(0, Math.min(count - 1, selectedIndex() + delta))
    setSelectedIndex(next)
    scrollActiveIntoView(next)
    if (options?.focusOption) {
      const option = document.getElementById(quickOpenOptionID(next))
      if (option instanceof HTMLElement && option.isConnected) {
        option.focus({ preventScroll: true })
      }
    }
  }

  function scheduleEditorFocusHandoff(
    savedPrior: HTMLElement | null,
    openPromise: Promise<boolean>,
    options: { resolveTabID: () => string | undefined; requireTextEditor?: boolean },
  ) {
    cancelEditorFocusHandoff()
    const generation = focusGeneration
    const ownsFocus = () => !disposed && generation === focusGeneration && !disclosure.open()
    let userIntervened = false
    const markUserIntervened = (event: Event) => {
      if (event.target instanceof Element && event.target.closest("#quickOpenDialog")) return
      userIntervened = true
    }
    const controller = new AbortController()
    window.addEventListener("pointerdown", markUserIntervened, { capture: true, signal: controller.signal })
    window.addEventListener("keydown", markUserIntervened, { capture: true, signal: controller.signal })
    const stopTracking = () => {
      controller.abort()
      if (stopFocusInterventionTracking === stopTracking) stopFocusInterventionTracking = undefined
    }
    stopFocusInterventionTracking = stopTracking

    void openPromise.then((opened) => {
      if (!ownsFocus()) {
        stopTracking()
        return
      }
      if (!opened) {
        stopTracking()
        if (savedPrior?.isConnected && savedPrior.getClientRects().length > 0 && document.activeElement === document.body) {
          savedPrior.focus({ preventScroll: true })
        }
        return
      }
      const requireTextEditor = Boolean(options.requireTextEditor)
      const deadline = performance.now() + 5000
      const attempt = () => {
        editorFocusFrame = undefined
        if (!ownsFocus()) {
          stopTracking()
          return
        }
        const current = document.activeElement
        if (
          userIntervened &&
          current &&
          current !== document.body &&
          current !== savedPrior &&
          !current.closest("#quickOpenDialog")
        ) {
          stopTracking()
          return
        }
        if (focusTargetFileEditor(options.resolveTabID(), requireTextEditor)) {
          stopTracking()
          return
        }
        if (performance.now() < deadline) {
          editorFocusFrame = requestAnimationFrame(attempt)
          return
        }
        stopTracking()
      }
      editorFocusFrame = requestAnimationFrame(attempt)
    })
  }

  onCleanup(cancelEditorFocusHandoff)

  function open(returnFocusTarget?: HTMLElement | null) {
    if (!directory() || disclosure.open() || hasBlockingModalLayer()) return
    cancelEditorFocusHandoff()
    openingTarget = false
    priorFocus = captureModalOpener(returnFocusTarget)
    disclosure.openIt()
  }

  function close() {
    if (!openingTarget) handoffClosingModalOpener(priorFocus)
    disclosure.close()
  }

  let activatingWorkspace = false

  async function activateWorkspaceForFileNavigation(): Promise<boolean> {
    if (!dialogStore.config.open) return true
    if (activatingWorkspace) return false
    activatingWorkspace = true
    try {
      await closeConfigDialog()
      if (dialogStore.config.open) return false
    } catch (error) {
      reportError({
        id: "quick-open-activate-workspace",
        title: t("common.error"),
        message: error instanceof Error ? error.message : String(error),
      })
      return false
    } finally {
      activatingWorkspace = false
    }
    if (dialogStore.config.open) return false
    // Wait one animation frame so Solid clears `inert` on `.workspace-primary-page`
    // before opening the editor tab and handing off focus / line reveal.
    await new Promise<void>((resolve) => {
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve())
      else queueMicrotask(resolve)
    })
    return !disposed && !dialogStore.config.open
  }

  function selectCandidate(candidate: (QuickOpenCandidate & { scope: QuickOpenProjectScope }) | undefined, openInSplit = false) {
    if (!candidate || candidate.scope !== projectScope() || !candidate.scope.directory) return
    const dir = candidate.scope.directory
    const { line, column } = parsedQuery()
    const savedPrior = priorFocus
    const runOpen = () => {
      openingTarget = true
      close()
      scheduleEditorFocusHandoff(
        savedPrior,
        openFileEditor(
          candidate.path,
          { directory: dir },
          line ? { startLine: line, endLine: line, ...(column ? { startColumn: column } : {}) } : undefined,
          openInSplit ? { split: true } : undefined,
        ),
        {
          resolveTabID: () => findFileTabID(dir, candidate.path),
          requireTextEditor: Boolean(line),
        },
      )
    }
    if (!dialogStore.config.open) {
      runOpen()
      return
    }
    void activateWorkspaceForFileNavigation().then((activated) => {
      if (activated && !disposed) runOpen()
    })
  }

  function jumpInActiveFile(line: number, column?: number) {
    const current = activeTextFile()
    if (!current) return
    const savedPrior = priorFocus
    const runJump = () => {
      openingTarget = true
      close()
      scheduleEditorFocusHandoff(
        savedPrior,
        openFileEditor(
          current.path,
          { directory: current.directory },
          { startLine: line, endLine: line, ...(column ? { startColumn: column } : {}) },
        ),
        {
          resolveTabID: () => current.tabID,
          requireTextEditor: true,
        },
      )
    }
    if (!dialogStore.config.open) {
      runJump()
      return
    }
    void activateWorkspaceForFileNavigation().then((activated) => {
      if (activated && !disposed) runJump()
    })
  }

  function selectActiveIndex(openInSplit = false) {
    const parsed = parsedQuery()
    if (parsed.mode === "line") {
      const line = targetLine()
      if (line) jumpInActiveFile(line, parsed.column)
      return
    }
    if (parsed.mode === "symbol") {
      const sym = symbolCandidates()[selectedIndex()]
      if (sym) jumpInActiveFile(sym.line)
      return
    }
    selectCandidate(candidates()[selectedIndex()], openInSplit)
  }

  function scrollActiveIntoView(index: number) {
    queueMicrotask(() => {
      if (disposed || !disclosure.open() || selectedIndex() !== index || !listRef?.isConnected) return
      const row = listRef.querySelector<HTMLElement>(`[data-quick-open-index="${index}"]`)
      row?.scrollIntoView({ block: "nearest" })
    })
  }

  onMount(() => {
    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ returnFocusTarget?: HTMLElement | null } | undefined>).detail
      open(detail?.returnFocusTarget)
    }
    window.addEventListener("oc:open-quick-open", onEvent)
    onCleanup(() => window.removeEventListener("oc:open-quick-open", onEvent))
  })

  useHotkey({
    ...QUICK_OPEN_SHORTCUT,
    target: "window",
    capture: true,
    when: () => Boolean(directory()) && (disclosure.open() || !hasBlockingModalLayer()),
    run: (event) => {
      event.preventDefault()
      event.stopPropagation()
      if (disclosure.open()) close()
      else open()
    },
  })

  function updateQuery(value: string) {
    const prevParsed = parsedQuery()
    const nextParsed = parseQuickOpenQuery(value)
    const preserveFileSelection =
      prevParsed.mode === "file" &&
      nextParsed.mode === "file" &&
      prevParsed.pathQuery === nextParsed.pathQuery
    setRawQuery(value)
    if (!preserveFileSelection) {
      setSelectedIndex(0)
      scrollActiveIntoView(0)
    }
  }

  return {
    disclosure, rawQuery, setRawQuery, updateQuery, selectedIndex, setSelectedIndex, parsedQuery, directory, scopeID,
    activeWorkspaceLabel, loading, errorDetails, retry, activeTextFile, targetLine, symbolCandidates,
    candidates, activeOptionID, moveSelection, close, selectCandidate, jumpInActiveFile,
    selectActiveIndex, scrollActiveIntoView, QUICK_OPEN_LISTBOX_ID, quickOpenOptionID,
    get inputRef() { return inputRef },
    set inputRef(value: typeof inputRef) { inputRef = value },
    get listRef() { return listRef },
    set listRef(value: typeof listRef) { listRef = value },
    get priorFocus() { return priorFocus },
    set priorFocus(value: typeof priorFocus) { priorFocus = value },
    get openingTarget() { return openingTarget },
    set openingTarget(value: typeof openingTarget) { openingTarget = value },
  }
}

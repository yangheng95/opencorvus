import { createEffect, createMemo, createSignal, on, onCleanup, type Accessor } from "solid-js"
import { ApiAuthorityChangedError, isApiAuthorityCurrent, type ApiAuthority } from "./api"
import { formatErrorDetails } from "./diagnostics"
import { isAbsoluteQuickOpenPath, mergeQuickOpenWorkspacePaths, type ParsedQuickOpenQuery } from "../utils/quick-open-query"

export interface QuickOpenProjectScope {
  directory: string
  authority: ApiAuthority
  open: boolean
}

export function createQuickOpenFileSearch(options: {
  directory: Accessor<string>
  authority: Accessor<ApiAuthority>
  open: Accessor<boolean>
  parsedQuery: Accessor<ParsedQuickOpenQuery>
  debounceMs?: number
  onScopeReset?: (scope: QuickOpenProjectScope) => void
  fetchPaths: (input: {
    term: string
    directory: string
    authority: ApiAuthority
    signal: AbortSignal
  }) => Promise<string[]>
}) {
  const debounceMs = options.debounceMs ?? 90
  const [loading, setLoading] = createSignal(false)
  const [errorDetails, setErrorDetails] = createSignal("")
  const [accepted, setAccepted] = createSignal<{
    scope: QuickOpenProjectScope
    term: string
    baseline: string[]
    paths: string[]
  }>()

  let activeController: AbortController | undefined
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let searchSequence = 0
  let lastScope: QuickOpenProjectScope | undefined
  let disposed = false

  const projectScope = createMemo<QuickOpenProjectScope>(() => ({
    directory: options.directory(),
    authority: options.authority(),
    open: options.open(),
  }))

  const searchState = createMemo(
    () => {
      const scope = projectScope()
      const parsed = options.parsedQuery()
      return {
        scope,
        active: Boolean(scope.open && scope.directory && parsed.mode === "file"),
        term: parsed.mode === "file" ? parsed.pathQuery : "",
      }
    },
    undefined,
    {
      equals: (prev, next) =>
        prev?.scope === next?.scope &&
        prev?.active === next?.active &&
        prev?.term === next?.term,
    },
  )

  function cancelPending() {
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = undefined
    }
    activeController?.abort()
    activeController = undefined
  }

  async function fetchFiles(term: string, scope: QuickOpenProjectScope, opts?: { preserveError?: boolean }) {
    const { directory, authority } = scope
    if (disposed || !directory || !options.open()) return
    cancelPending()
    const seq = ++searchSequence
    const controller = new AbortController()
    activeController = controller
    setLoading(true)
    if (!opts?.preserveError) setErrorDetails("")
    try {
      const result = await options.fetchPaths({
        term,
        directory,
        authority,
        signal: controller.signal,
      })
      if (disposed || seq !== searchSequence || !isApiAuthorityCurrent(authority) || controller.signal.aborted) return
      if (scope === projectScope()) {
        setErrorDetails("")
        setAccepted((previous) => {
          const sameScope = previous?.scope === scope ? previous : undefined
          const baseline = term === "" ? result : (sameScope?.baseline ?? [])
          return {
            scope,
            term,
            baseline,
            paths: result,
          }
        })
      }
    } catch (error) {
      if (
        disposed ||
        seq !== searchSequence ||
        controller.signal.aborted ||
        !isApiAuthorityCurrent(authority) ||
        scope !== projectScope() ||
        error instanceof ApiAuthorityChangedError ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return
      }
      setErrorDetails(formatErrorDetails(error))
      setAccepted(undefined)
    } finally {
      if (activeController === controller) activeController = undefined
      if (!disposed && seq === searchSequence && !controller.signal.aborted) {
        setLoading(false)
      }
    }
  }

  function retry() {
    const state = searchState()
    if (disposed || !state.active || loading()) return
    void fetchFiles(state.term, state.scope, { preserveError: true })
  }

  createEffect(
    on(searchState, ({ scope, active, term }) => {
      const scopeChanged = scope !== lastScope
      lastScope = scope
      cancelPending()
      searchSequence++
      setErrorDetails("")
      if (scopeChanged) {
        setAccepted(undefined)
        options.onScopeReset?.(scope)
      }
      if (!active) {
        setLoading(false)
        return
      }
      if (!term) {
        void fetchFiles("", scope)
        return
      }
      setLoading(true)
      debounceTimer = setTimeout(() => {
        debounceTimer = undefined
        void fetchFiles(term, scope)
      }, debounceMs)
    }),
  )

  onCleanup(() => {
    disposed = true
    searchSequence++
    cancelPending()
  })

  const workspacePaths = createMemo<readonly string[]>(() => {
    const { scope, term } = searchState()
    const result = accepted()
    if (result?.scope !== scope) return []
    if (isAbsoluteQuickOpenPath(term)) return result.term === term ? result.paths : []
    return mergeQuickOpenWorkspacePaths(result.paths, result.term ? result.baseline : [], scope.directory)
  })

  return {
    projectScope,
    workspacePaths,
    loading,
    errorDetails,
    retry,
  }
}

import { batch, createSignal, createMemo, createEffect, onCleanup, untrack } from "solid-js"
import type { PanelKnowledgeMemoryGetResponse, PanelKnowledgeMemoryListResponse, PanelKnowledgeMemorySearchResponse } from "@opencorvus-ai/sdk"
import { apiJson, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority } from "../services/api"
import { syncActiveDirectoryApiContext } from "../services/workspace"

export interface MemoryReadScope {
  directory?: string | (() => string | undefined)
  active?: boolean
}

export type MemoryFile = Pick<PanelKnowledgeMemoryListResponse[number], "id" | "title" | "scope" | "source"> & {
  score?: number
  excerpt?: string
  timeUpdated?: number
}

interface MemoryDetail {
  title: string
  scope: string
  source: string
  timeCreated: number
  timeUpdated: number
  content: string
}

type MemoryDetailState =
  | { status: "loading" }
  | { status: "error" | "retrying"; cause: unknown }
  | { status: "ready"; detail: MemoryDetail }

interface MemoryFilesSource {
  directory: string
  authority: ApiAuthority
  generation: number
}

export function createMemoryReads(
  props: MemoryReadScope,
  { cancelDeleteFocusFrame, restoreListFocus }: { cancelDeleteFocusFrame: () => void; restoreListFocus: () => void },
) {
  const [files, setFiles] = createSignal<MemoryFile[]>([])
  const [searchQuery, setSearchQuery] = createSignal("")
  const [submittedQuery, setSubmittedQuery] = createSignal("")
  const [loading, setLoading] = createSignal(false)
  const [failure, setFailure] = createSignal<{ operation: "list" | "search"; cause: unknown }>()
  const [expandedFileId, setExpandedFileId] = createSignal<string | null>(null)
  const [detailStates, setDetailStates] = createSignal<Record<string, MemoryDetailState>>({})
  const [filesSource, setFilesSource] = createSignal<MemoryFilesSource | null>(null)
  const [deletingKeys, setDeletingKeys] = createSignal<ReadonlySet<string>>(new Set())
  const isActive = () => props.active ?? true
  const currentDirectory = () => {
    if (props.directory !== undefined) {
      const value = typeof props.directory === "function" ? props.directory() : props.directory
      const directory = String(value || "").trim()
      return directory
    }
    return syncActiveDirectoryApiContext().trim()
  }
  let memoryLoadOwner: symbol | null = null
  let listController: AbortController | undefined
  const detailControllers = new Map<string, AbortController>()
  const detailRequestSeqs = new Map<string, number>()
  let sourceGeneration = 0

  const abortListRequest = () => {
    listController?.abort()
    listController = undefined
  }

  const abortDetailRequests = () => {
    for (const controller of detailControllers.values()) controller.abort()
    detailControllers.clear()
  }

  function captureSource(): MemoryFilesSource {
    return {
      directory: currentDirectory(),
      authority: captureApiAuthority(),
      generation: sourceGeneration,
    }
  }

  function sourceMatches(source: MemoryFilesSource): boolean {
    return (
      isActive() &&
      source.generation === sourceGeneration &&
      isApiAuthorityCurrent(source.authority) &&
      currentDirectory() === source.directory
    )
  }

  function deleteKey(fileID: string, source = filesSource()): string {
    return source
      ? `${source.authority.revision}\u0000${source.generation}\u0000${source.directory}\u0000${fileID}`
      : ""
  }

  function memoryPath(path: string, directory: string): string {
    const query = new URLSearchParams()
    if (directory) query.set("directory", directory)
    const suffix = query.toString()
    return suffix ? `${path}?${suffix}` : path
  }

  // ── Data loading ──

  const retireVisibleFiles = () => {
    abortDetailRequests()
    setFiles([])
    setFilesSource(null)
    setExpandedFileId(null)
    setDetailStates({})
  }

  const loadMemory = async (source = captureSource(), retryTrigger?: HTMLButtonElement) => {
    if (!sourceMatches(source)) return
    const { directory, authority } = source
    abortListRequest()
    const token = Symbol("memory-load")
    memoryLoadOwner = token
    if (!directory) {
      batch(() => {
        retireVisibleFiles()
        setSubmittedQuery("")
        setFailure(undefined)
        setLoading(false)
      })
      return
    }
    const controller = new AbortController()
    listController = controller
    const ownsLoad = () => memoryLoadOwner === token && !controller.signal.aborted && sourceMatches(source)
    batch(() => {
      if (!retryTrigger) setFailure(undefined)
      setLoading(true)
    })
    let restoreFocus = false
    try {
      const data = await apiJson<PanelKnowledgeMemoryListResponse>(memoryPath("panel/knowledge/memory", directory), {
        authority,
        signal: controller.signal,
      })
      if (!ownsLoad()) return
      restoreFocus = !!retryTrigger && retryTrigger.ownerDocument.activeElement === retryTrigger
      batch(() => {
        setFiles(Array.isArray(data) ? data : [])
        setFilesSource(source)
        setSubmittedQuery("")
        setExpandedFileId(null)
        setDetailStates({})
        setFailure(undefined)
      })
    } catch (err) {
      if (ownsLoad()) {
        batch(() => {
          retireVisibleFiles()
          setSubmittedQuery("")
          setFailure({ operation: "list", cause: err })
        })
      }
    } finally {
      if (listController === controller) listController = undefined
      if (ownsLoad()) {
        memoryLoadOwner = null
        setLoading(false)
        if (restoreFocus) restoreListFocus()
      }
    }
  }

  const returnToList = (source = captureSource()) => {
    if (!sourceMatches(source)) return
    return batch(() => {
      if (submittedQuery()) {
        retireVisibleFiles()
        setSubmittedQuery("")
      }
      return loadMemory(source)
    })
  }

  const doSearch = async (q: string) => {
    const source = captureSource()
    if (!sourceMatches(source)) return
    const query = q.trim()
    if (!query) {
      return returnToList(source)
    }
    const directory = currentDirectory()
    if (!directory) {
      return loadMemory(source)
    }
    abortListRequest()
    const controller = new AbortController()
    listController = controller
    const token = Symbol("memory-search")
    memoryLoadOwner = token
    const ownsSearch = () =>
      memoryLoadOwner === token && !controller.signal.aborted && sourceMatches(source) && submittedQuery() === query
    batch(() => {
      retireVisibleFiles()
      setSubmittedQuery(query)
      setFailure(undefined)
      setLoading(true)
    })
    try {
      const results = await apiJson<PanelKnowledgeMemorySearchResponse>(memoryPath("panel/knowledge/memory/search", directory), {
        authority: source.authority,
        signal: controller.signal,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query,
          limit: 20,
          resultUnit: "file",
        }),
      })
      if (!ownsSearch()) return
      batch(() => {
        setFiles(results.map((result) => ({
          id: result.fileId,
          title: result.fileTitle,
          scope: result.scope,
          source: result.source,
          score: result.score,
          excerpt: result.excerpt,
        })))
        setFilesSource(source)
      })
    } catch (err) {
      if (!ownsSearch()) return
      setFailure({ operation: "search", cause: err })
      console.error("[MemoryPanel] search failed", err)
    } finally {
      if (listController === controller) listController = undefined
      if (memoryLoadOwner === token && sourceMatches(source)) {
        memoryLoadOwner = null
        setLoading(false)
      }
    }
  }

  const handleSearchClear = () => {
    if (submittedQuery()) void returnToList()
  }

  function discardDetail(fileId: string) {
    setDetailStates((current) => {
      const next = { ...current }
      delete next[fileId]
      return next
    })
  }

  const filesSourceActive = createMemo(() => {
    const source = filesSource()
    return !!source && sourceMatches(source)
  })

  const loadMemoryDetail = async (
    fileId: string,
    retry?: { trigger: HTMLButtonElement; focusContent: () => void },
    options?: { revalidate?: boolean },
  ) => {
    if (!filesSourceActive() || expandedFileId() !== fileId) return
    const current = detailStates()[fileId]
    if (!options?.revalidate && current && current.status !== "error") return
    const source = captureSource()
    const { directory, authority } = source
    const hasReadySnapshot = current?.status === "ready"
    const pending: MemoryDetailState = retry && current?.status === "error"
      ? { status: "retrying", cause: current.cause }
      : { status: "loading" }
    detailControllers.get(fileId)?.abort()
    const controller = new AbortController()
    detailControllers.set(fileId, controller)
    const requestSeq = (detailRequestSeqs.get(fileId) ?? 0) + 1
    detailRequestSeqs.set(fileId, requestSeq)
    const ownsDetail = () =>
      !controller.signal.aborted && sourceMatches(source) && detailRequestSeqs.get(fileId) === requestSeq
    if (!hasReadySnapshot) {
      setDetailStates((state) => ({
        ...state,
        [fileId]: pending,
      }))
    }
    try {
      const data = await apiJson<PanelKnowledgeMemoryGetResponse>(
        memoryPath(`panel/knowledge/memory/${encodeURIComponent(fileId)}`, directory),
        { authority, signal: controller.signal },
      )
      if (!ownsDetail()) return
      const f = data.file
      const refreshedExcerpt = data.content
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0)
        ?.slice(0, 220)
      const restoreFocus = retry && expandedFileId() === fileId && retry.trigger.ownerDocument.activeElement === retry.trigger
      batch(() => {
        setDetailStates((state) => ({
          ...state,
          [fileId]: {
            status: "ready",
            detail: {
              title: f.title,
              scope: f.scope,
              source: f.source,
              timeCreated: f.timeCreated,
              timeUpdated: f.timeUpdated,
              content: data.content,
            },
          },
        }))
        setFiles((items) =>
          items.map((item) =>
            item.id === fileId
              ? {
                  ...item,
                  title: f.title,
                  scope: f.scope,
                  source: f.source,
                  timeUpdated: f.timeUpdated,
                  ...(item.excerpt !== undefined && refreshedExcerpt ? { excerpt: refreshedExcerpt } : {}),
                }
              : item,
          ),
        )
      })
      if (restoreFocus) retry.focusContent()
    } catch (cause) {
      if (!ownsDetail()) return
      if (!hasReadySnapshot) {
        setDetailStates((state) => ({
          ...state,
          [fileId]: { status: "error", cause },
        }))
      }
    } finally {
      if (detailControllers.get(fileId) === controller) detailControllers.delete(fileId)
    }
  }

  const toggleMemoryDetail = (fileId: string) => {
    if (!filesSourceActive()) return
    const next = expandedFileId() === fileId ? null : fileId
    setExpandedFileId(next)
    if (next) void loadMemoryDetail(next, undefined, { revalidate: true })
  }

  // The retained panel retires its source even while inactive.
  createEffect(() => {
    const active = isActive()
    currentDirectory()
    captureApiAuthority()
    sourceGeneration += 1
    memoryLoadOwner = null
    abortListRequest()
    retireVisibleFiles()
    setSubmittedQuery("")
    setSearchQuery("")
    setDeletingKeys(new Set<string>())
    setLoading(false)
    setFailure(undefined)
    if (active) untrack(() => void loadMemory())
    onCleanup(() => {
      sourceGeneration += 1
      memoryLoadOwner = null
      cancelDeleteFocusFrame()
      abortListRequest()
      abortDetailRequests()
    })
  })

  return {
    files, searchQuery, setSearchQuery, submittedQuery, loading, failure, expandedFileId, detailStates,
    filesSource, filesSourceActive, currentDirectory, captureSource, sourceMatches, deleteKey, memoryPath,
    deletingKeys, setDeletingKeys, loadMemory, doSearch, handleSearchClear, loadMemoryDetail, toggleMemoryDetail,
    discardDetail,
  }
}

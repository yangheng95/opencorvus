import { createEffect, createMemo, createResource, createSignal, on, onCleanup, untrack } from "solid-js"
import { feedbackText, type LocalizedFeedback, localeTag, t, tc } from "../../utils/i18n"
import { captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { onAuthChange } from "../../services/api-state"
import {
  expertSquadCatalogScopeIdentity,
  expertSquadCatalogRequestKeyForScope,
  expertSquadSettingsScope,
} from "../../services/expert-squad-scope"
import {
  importExpertSquadArchive, importExpertSquadFolder, installExpertSquadMarketPackage, loadExpertSquadMarket,
  loadExpertSquadMarketDetail, type ExpertSquadInstallationScope, type ExpertSquadMarketIndexItem,
  type ExpertSquadMarketItem,
} from "../../services/expert-squad"
import { resolveMarketFeedbackPlacement } from "../../services/expert-squad-selection"
import {
  clearExpertSquadInstallHandoff,
  downloadExpertSquadInstallArchive,
  expertSquadInstallHandoff,
  importExactExpertSquadHandoff,
} from "../../services/expert-squad-install-handoff"
import { getHostTransport } from "../../services/host-transport-runtime"
import { pickDirectory } from "../../services/workspace"
import { formatErrorSummary } from "../../utils/error-details"
import { ExpertSquadInvalidArchiveError, formatExpertSquadImportError } from "../../utils/expert-squad-import-error"
import { secureContextFailure } from "../../utils/secure-context"

type BusyAction = "import-folder" | "import-archive" | `handoff:${ExpertSquadInstallationScope}` | `market:${string}`

interface CapturedInstallScope {
  authority: ReturnType<typeof captureApiAuthority>
  targetScope: ExpertSquadInstallationScope
  directory: string
  project: ReturnType<typeof expertSquadSettingsScope>
}

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const value = typeof reader.result === "string" ? reader.result : ""
      const comma = value.indexOf(",")
      resolve(comma >= 0 ? value.slice(comma + 1) : value)
    }
    reader.onerror = () => reject(reader.error || new Error("Failed to read expert-squad archive"))
    reader.readAsDataURL(blob)
  })
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  // SubtleCrypto has no equivalent outside a secure context, so this check
  // cannot be performed at all there — say so rather than throwing on undefined.
  if (!crypto.subtle) throw new Error(secureContextFailure("secure_context.subject.package_digest"))
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("")
}

export interface MarketFeedbackPackageKey {
  namespace: string
  id: string
  scope: ExpertSquadInstallationScope
}

interface ScopedMarketNotice {
  feedback: LocalizedFeedback
  packageKey?: MarketFeedbackPackageKey
}

interface ScopedMarketFailure {
  feedback: LocalizedFeedback | { cause: unknown }
  packageKey?: MarketFeedbackPackageKey
}

export function matchesMarketFeedbackPackage(
  packageKey: MarketFeedbackPackageKey | undefined,
  entry: Pick<ExpertSquadMarketIndexItem, "namespace" | "id"> | null | undefined,
  scope?: ExpertSquadInstallationScope,
): boolean {
  if (!packageKey || !entry) return false
  if (packageKey.namespace !== entry.namespace || packageKey.id !== entry.id) return false
  if (scope !== undefined && packageKey.scope !== scope) return false
  return true
}

type MarketSessionSelection = {
  scope: ExpertSquadInstallationScope
  query: string
  pillar: "all" | "code" | "work"
}
const retainedMarketSessions = new Map<string, MarketSessionSelection>()
onAuthChange(() => {
  retainedMarketSessions.clear()
})

export function createMarketModel() {
  const currentSessionKey = () => {
    const scope = expertSquadSettingsScope()
    return JSON.stringify([
      captureApiAuthority().revision,
      scope.kind === "project" ? scope.directory : "",
    ])
  }
  const restoredSession = retainedMarketSessions.get(currentSessionKey())
  const [installationScope, setInstallationScope] = createSignal<ExpertSquadInstallationScope>(
    restoredSession?.scope ?? "global",
  )
  const [busyAction, setBusyAction] = createSignal<BusyAction | null>(null)
  const [failure, setError] = createSignal<ScopedMarketFailure>()
  const [message, setNotice] = createSignal<ScopedMarketNotice>()
  const [localImportResult, setLocalImportResult] = createSignal<
    { scope: ExpertSquadInstallationScope } & ({ id: string } | { cause: unknown })
  >()
  const formatFailureText = (value: LocalizedFeedback | { cause: unknown } | undefined) => {
    if (!value) return ""
    return "cause" in value ? formatErrorSummary(value.cause) : feedbackText(value)
  }
  const feedbackPlacement = (packageKey: MarketFeedbackPackageKey | undefined) => {
    if (!packageKey) return "panel" as const
    const scope = installationScope()
    const preview = previewEntry()
    const previewMatches = Boolean(preview && matchesMarketFeedbackPackage(packageKey, preview, scope))
    const cardMatches = marketEntries().some((entry) => matchesMarketFeedbackPackage(packageKey, entry, scope))
    return resolveMarketFeedbackPlacement({ hasPackageKey: true, previewMatches, cardMatches })
  }
  const panelFeedback = (key: MarketFeedbackPackageKey | undefined, text: string) => {
    if (!key) return text
    const target = t(key.scope === "project" ? "expert_squad.local_scope_project" : "expert_squad.local_scope_global")
    return `${target} · ${text}`
  }
  const notice = () => {
    const current = message()
    if (!current || feedbackPlacement(current.packageKey) !== "panel") return ""
    return panelFeedback(current.packageKey, feedbackText(current.feedback))
  }
  const error = () => {
    const current = failure()
    if (!current || feedbackPlacement(current.packageKey) !== "panel") return ""
    return panelFeedback(current.packageKey, formatFailureText(current.feedback))
  }
  const previewNotice = (entry: Pick<ExpertSquadMarketIndexItem, "namespace" | "id">) => {
    const current = message()
    if (!current || feedbackPlacement(current.packageKey) !== "preview") return ""
    if (!matchesMarketFeedbackPackage(current.packageKey, entry, installationScope())) return ""
    return feedbackText(current.feedback)
  }
  const previewError = (entry: Pick<ExpertSquadMarketIndexItem, "namespace" | "id">) => {
    const current = failure()
    if (!current || feedbackPlacement(current.packageKey) !== "preview") return ""
    if (!matchesMarketFeedbackPackage(current.packageKey, entry, installationScope())) return ""
    return formatFailureText(current.feedback)
  }
  const cardNotice = (entry: Pick<ExpertSquadMarketIndexItem, "namespace" | "id">) => {
    const current = message()
    if (!current || feedbackPlacement(current.packageKey) !== "card") return ""
    if (!matchesMarketFeedbackPackage(current.packageKey, entry, installationScope())) return ""
    return feedbackText(current.feedback)
  }
  const cardError = (entry: Pick<ExpertSquadMarketIndexItem, "namespace" | "id">) => {
    const current = failure()
    if (!current || feedbackPlacement(current.packageKey) !== "card") return ""
    if (!matchesMarketFeedbackPackage(current.packageKey, entry, installationScope())) return ""
    return formatFailureText(current.feedback)
  }
  const localImportNotice = () => {
    const result = localImportResult()
    return result?.scope === installationScope() && "id" in result
      ? t("expert_squad.local_installed", { id: result.id })
      : ""
  }
  const localImportError = () => {
    const result = localImportResult()
    return result?.scope === installationScope() && "cause" in result
      ? formatExpertSquadImportError(result.cause)
      : null
  }
  let pendingLocalFeedbackReveal = false
  const scrollLocalImportFeedbackIntoView = () => {
    if (refs.localImportFeedback?.isConnected) {
      refs.localImportFeedback.scrollIntoView({ block: "nearest", behavior: "auto" })
    }
  }
  const revealLocalImportFeedback = () => {
    pendingLocalFeedbackReveal = true
    queueMicrotask(() => {
      scrollLocalImportFeedbackIntoView()
      window.requestAnimationFrame(() => {
        if (!disposed) scrollLocalImportFeedbackIntoView()
      })
    })
  }
  const [galleryQuery, setGalleryQuery] = createSignal(restoredSession?.query ?? "")
  const [debouncedQuery, setDebouncedQuery] = createSignal(restoredSession?.query ?? "")
  const [galleryPillar, setGalleryPillar] = createSignal<"all" | "code" | "work">(restoredSession?.pillar ?? "all")
  createEffect(() => {
    retainedMarketSessions.set(currentSessionKey(), {
      scope: installationScope(),
      query: galleryQuery(),
      pillar: galleryPillar(),
    })
  })
  const [catalogTotalCount, setCatalogTotalCount] = createSignal<number | null>(null)
  const [appendedEntries, setAppendedEntries] = createSignal<ExpertSquadMarketIndexItem[]>([])
  const [appendedCursor, setAppendedCursor] = createSignal<string | null | undefined>(undefined)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [previewEntry, setPreviewEntry] = createSignal<ExpertSquadMarketIndexItem | null>(null)
  const refs: {
    previewReturnFocus: (() => HTMLElement | null) | null
    archiveInput?: HTMLInputElement
    galleryElement?: HTMLDivElement
    gallerySearchInput?: HTMLInputElement
    marketBrowseLink?: HTMLAnchorElement
    marketCountFeedback?: HTMLDivElement
    localImportFeedback?: HTMLDivElement
  } = { previewReturnFocus: null }
  let pendingArchiveScope: CapturedInstallScope | null = null
  let pendingArrowEdge: "first" | "last" | null = null
  let retainedFocusIdentity: PackageIdentity | null = null
  let disposed = false
  let activeInstall: CapturedInstallScope | undefined
  let inFlightInventoryKey: string | undefined

  onCleanup(() => {
    disposed = true
    activeInstall = undefined
    pendingArchiveScope = null
    pendingArrowEdge = null
    retainedFocusIdentity = null
    refs.previewReturnFocus = null
  })

  createEffect(() => {
    const next = galleryQuery().trim()
    pendingArrowEdge = null
    const timer = window.setTimeout(() => setDebouncedQuery(next), 180)
    onCleanup(() => window.clearTimeout(timer))
  })

  const settingsScope = createMemo(expertSquadSettingsScope, undefined, {
    equals: (a, b) => !!a && expertSquadCatalogScopeIdentity(a) === expertSquadCatalogScopeIdentity(b),
  })
  const marketDirectory = createMemo(() => {
    const scope = settingsScope()
    return scope.kind === "project" ? scope.directory : ""
  })
  const marketSource = createMemo(() => {
    const scope = settingsScope()
    if (scope.kind !== "project") return undefined
    const { directory } = scope
    const query = debouncedQuery()
    const pillar = galleryPillar()
    return {
      directory,
      authority: scope.authority,
      key: expertSquadCatalogRequestKeyForScope(scope),
      query,
      productPillar: pillar === "all" ? undefined : pillar,
    }
  })

  let lastMarketFilterKey = ""
  let preservedMarketLimit = 12

  createEffect(() => {
    const source = marketSource()
    const filterKey = source ? `${source.directory}\0${source.query}\0${source.productPillar ?? ""}` : ""
    const sameFilterRefresh = Boolean(filterKey && filterKey === lastMarketFilterKey)
    if (sameFilterRefresh) {
      preservedMarketLimit = Math.max(preservedMarketLimit, 12 + untrack(appendedEntries).length)
    } else {
      preservedMarketLimit = 12
    }
    lastMarketFilterKey = filterKey
    const active = document.activeElement
    if (
      active instanceof HTMLButtonElement &&
      refs.galleryElement?.contains(active) &&
      active.dataset.squadNamespace &&
      active.dataset.squadId
    ) {
      retainedFocusIdentity = {
        namespace: active.dataset.squadNamespace,
        id: active.dataset.squadId,
      }
    }
    setAppendedEntries([])
    setAppendedCursor(undefined)
    setLoadingMore(false)
  })

  createEffect(() => {
    marketDirectory()
    captureApiAuthority()
    inFlightInventoryKey = undefined
    setCatalogTotalCount(null)
    refs.previewReturnFocus = null
    setPreviewEntry(null)
  })

  const refreshBundledInventoryCount = (directory: string, authority: ReturnType<typeof captureApiAuthority>) => {
    const requestKey = `${authority.revision}\0${directory}`
    if (inFlightInventoryKey === requestKey) return
    inFlightInventoryKey = requestKey
    void loadExpertSquadMarket(directory, { authority, limit: 1 }).then(
      (page) => {
        if (inFlightInventoryKey === requestKey) inFlightInventoryKey = undefined
        if (!disposed && marketDirectory() === directory && isApiAuthorityCurrent(authority)) {
          setCatalogTotalCount(page.total_count)
        }
      },
      () => {
        if (inFlightInventoryKey === requestKey) inFlightInventoryKey = undefined
      },
    )
  }

  const [marketRead, { refetch: retryMarketRead }] = createResource(marketSource, async (source) => {
    try {
      const page = await loadExpertSquadMarket(source.directory, {
        authority: source.authority,
        query: source.query,
        productPillar: source.productPillar,
        limit: preservedMarketLimit,
      })
      if (
        !disposed &&
        marketDirectory() === source.directory &&
        isApiAuthorityCurrent(source.authority)
      ) {
        if (!source.query && !source.productPillar) {
          setCatalogTotalCount(page.total_count)
        } else if (catalogTotalCount() === null) {
          refreshBundledInventoryCount(source.directory, source.authority)
        }
      }
      if (
        !disposed &&
        marketSource() === source &&
        isApiAuthorityCurrent(source.authority) &&
        refs.marketCountFeedback?.isConnected &&
        refs.marketBrowseLink?.isConnected &&
        refs.marketCountFeedback.contains(refs.marketCountFeedback.ownerDocument.activeElement)
      ) {
        refs.marketBrowseLink.focus()
      }
      return {
        source,
        kind: "ready" as const,
        count: page.total_count,
        entries: page.entries,
        nextCursor: page.next_cursor ?? null,
      }
    } catch (cause) {
      return { source, kind: "failed" as const, cause }
    }
  })
  const currentMarketRead = createMemo(() => {
    const source = marketSource()
    if (!source || marketRead.state === "unresolved") return undefined
    const result = marketRead.latest
    if (!result || !isApiAuthorityCurrent(source.authority)) return undefined
    if (result.source === source) return result
    // Retain same-filter gallery rows while catalog invalidation refreshes after a
    // local install/uninstall so the gallery does not collapse and reset scrollTop.
    if (
      (marketRead.state === "pending" || marketRead.state === "refreshing") &&
      result.source.directory === source.directory &&
      result.source.query === source.query &&
      result.source.productPillar === source.productPillar
    ) {
      return result
    }
    return undefined
  })
  createEffect(() => {
    const result = currentMarketRead()
    if (!pendingLocalFeedbackReveal || !result || marketRead.state === "pending" || marketRead.state === "refreshing") return
    pendingLocalFeedbackReveal = false
    window.requestAnimationFrame(() => {
      if (!disposed) scrollLocalImportFeedbackIntoView()
    })
  })
  const marketEntries = createMemo<ExpertSquadMarketIndexItem[]>(() => {
    const result = currentMarketRead()
    if (result?.kind !== "ready") return []
    return [...result.entries, ...appendedEntries()]
  })
  const marketNextCursor = createMemo<string | null>(() => {
    const extra = appendedCursor()
    if (extra !== undefined) return extra
    const result = currentMarketRead()
    return result?.kind === "ready" ? result.nextCursor : null
  })
  const showGallerySection = createMemo(
    () =>
      Boolean(marketDirectory()) &&
      (catalogTotalCount() === null ||
        (catalogTotalCount() ?? 0) > 0 ||
        marketEntries().length > 0 ||
        Boolean(galleryQuery().trim()) ||
        galleryPillar() !== "all"),
  )
  const loadMoreMarketEntries = async () => {
    const source = marketSource()
    const cursor = marketNextCursor()
    if (!source || !cursor || loadingMore()) return
    const triggerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setLoadingMore(true)
    try {
      const page = await loadExpertSquadMarket(source.directory, {
        authority: source.authority,
        query: source.query,
        productPillar: source.productPillar,
        cursor,
        limit: 12,
      })
      if (disposed || marketSource() !== source || !isApiAuthorityCurrent(source.authority)) return
      const firstAdded = page.entries[0]
      setAppendedEntries((prev) => [...prev, ...page.entries])
      setAppendedCursor(page.next_cursor ?? null)
      if (firstAdded) {
        requestAnimationFrame(() => {
          if (disposed || marketSource() !== source) return
          const active = document.activeElement
          const stillOnTrigger =
            !active || active === document.body || active === document.documentElement || active === triggerEl
          if (!stillOnTrigger) return
          const target = galleryTarget(firstAdded)
          if (target?.isConnected) {
            target.scrollIntoView({ block: "nearest", inline: "nearest" })
            target.focus({ preventScroll: true })
          }
        })
      }
    } catch (caught) {
      if (!disposed && marketSource() === source && isApiAuthorityCurrent(source.authority)) {
        setError({ feedback: { cause: caught } })
      }
    } finally {
      if (!disposed && marketSource() === source && isApiAuthorityCurrent(source.authority)) setLoadingMore(false)
    }
  }
  const marketFailure = () => {
    const result = currentMarketRead()
    return result?.kind === "failed" ? result : undefined
  }
  type PackageIdentity = Pick<ExpertSquadMarketIndexItem, "namespace" | "id">
  const samePackage = (a: PackageIdentity, b: PackageIdentity) => a.namespace === b.namespace && a.id === b.id
  const marketAction = (entry: PackageIdentity) => `market:${entry.namespace}/${entry.id}` as const
  const installing = (entry: PackageIdentity) => busyAction() === marketAction(entry)
  const galleryButtons = () => Array.from(
    refs.galleryElement?.querySelectorAll<HTMLButtonElement>('[data-ui="expert-squad-market-preview"]:enabled') ?? [],
  )
  const galleryTarget = (entry: PackageIdentity) => {
    const matching = galleryButtons().find(button => button.isConnected &&
      button.dataset.squadNamespace === entry.namespace && button.dataset.squadId === entry.id)
    return matching ?? (refs.gallerySearchInput?.isConnected ? refs.gallerySearchInput : null)
  }
  const isSearchSettled = () =>
    galleryQuery().trim() === debouncedQuery() &&
    marketRead.state !== "unresolved" &&
    marketRead.state !== "pending" &&
    !marketRead.loading

  const deferGalleryArrowIfPending = (edge: "first" | "last"): boolean => {
    if (isSearchSettled()) return false
    pendingArrowEdge = edge
    const next = galleryQuery().trim()
    if (next !== debouncedQuery()) setDebouncedQuery(next)
    return true
  }

  createEffect(
    on([currentMarketRead, marketEntries], ([read, entries]) => {
      if (!read || !isSearchSettled()) return
      if (pendingArrowEdge) {
        const edge = pendingArrowEdge
        pendingArrowEdge = null
        if (refs.gallerySearchInput?.isConnected && document.activeElement === refs.gallerySearchInput && entries.length > 0) {
          queueMicrotask(() => {
            if (disposed || document.activeElement !== refs.gallerySearchInput) return
            const buttons = galleryButtons()
            const target = edge === "first" ? buttons[0] : buttons.at(-1)
            target?.scrollIntoView({ block: "nearest" })
            target?.focus({ preventScroll: true })
          })
        }
        retainedFocusIdentity = null
        return
      }
      if (retainedFocusIdentity) {
        const identity = retainedFocusIdentity
        retainedFocusIdentity = null
        queueMicrotask(() => {
          if (disposed) return
          const active = document.activeElement
          if (active && active !== document.body && active !== document.documentElement && active.isConnected) return
          const target = galleryTarget(identity)
          target?.scrollIntoView({ block: "nearest" })
          target?.focus({ preventScroll: true })
        })
      }
    }),
  )
  const previewDetailSource = createMemo(() => {
    const entry = previewEntry()
    const directory = marketDirectory()
    if (!entry || !directory) return undefined
    return { directory, id: entry.id, namespace: entry.namespace, authority: captureApiAuthority() }
  })
  const [previewDetailRead, { refetch: retryPreviewDetail }] = createResource(previewDetailSource, async (source) => {
    try {
      const detail = await loadExpertSquadMarketDetail(source.directory, source.id, source.authority)
      if (!samePackage(detail, source)) return { source, kind: "failed" as const, cause: undefined }
      return { source, kind: "ready" as const, detail }
    } catch (cause) {
      return { source, kind: "failed" as const, cause }
    }
  })
  const currentPreviewDetail = createMemo<
    | { kind: "loading" }
    | { kind: "ready"; detail: ExpertSquadMarketItem }
    | { kind: "failed"; cause: unknown }
    | undefined
  >(() => {
    const source = previewDetailSource()
    if (!source) return undefined
    const result = previewDetailRead.latest
    const matchesSamePackage =
      result &&
      result.kind === "ready" &&
      result.source.directory === source.directory &&
      samePackage(result.detail, source) &&
      isApiAuthorityCurrent(source.authority)
    if (previewDetailRead.state === "unresolved" || previewDetailRead.state === "pending") {
      return matchesSamePackage ? { kind: "ready", detail: result.detail } : { kind: "loading" }
    }
    if (!result || result.source !== source || !isApiAuthorityCurrent(source.authority)) {
      return matchesSamePackage ? { kind: "ready", detail: result.detail } : { kind: "loading" }
    }
    return result.kind === "ready"
      ? { kind: "ready", detail: result.detail }
      : { kind: "failed", cause: result.cause }
  })
  const previewDetailLoading = () => previewDetailRead.loading
  const openMarketPreview = (entry: ExpertSquadMarketIndexItem) => {
    refs.previewReturnFocus = () => galleryTarget(entry)
    setPreviewEntry(entry)
  }
  const closeMarketPreview = () => {
    setPreviewEntry(null)
  }
  const marketCountText = () => {
    const total = catalogTotalCount()
    if (total !== null) {
      return tc("expert_squad.market_count", total, { count: total.toLocaleString(localeTag()) })
    }
    const result = currentMarketRead()
    if (result?.kind === "ready" && !result.source.query && !result.source.productPillar) {
      return tc("expert_squad.market_count", result.count, { count: result.count.toLocaleString(localeTag()) })
    }
    return t(marketSource() ? "expert_squad.market_count_loading" : "expert_squad.market_count_scope_required")
  }

  const ownsInstall = (owner: CapturedInstallScope) =>
    !disposed && activeInstall === owner && settingsScope() === owner.project && isApiAuthorityCurrent(owner.authority)
  createEffect(() => {
    settingsScope()
    onCleanup(() => {
      activeInstall = undefined
      pendingArchiveScope = null
    })
    setBusyAction(null)
    setLocalImportResult(undefined)
    setNotice(undefined)
    setError(undefined)
  })
  const captureInstallScope = (targetScope = installationScope()): CapturedInstallScope | null => {
    const project = settingsScope()
    if (project.kind !== "project" || busyAction()) return null
    activeInstall = { project, authority: project.authority, directory: project.directory, targetScope }
    return activeInstall
  }

  const finishInstall = (owner: CapturedInstallScope) => {
    if (!ownsInstall(owner)) return
    activeInstall = undefined
    setBusyAction(null)
  }

  const beginInstall = (action: BusyAction) => {
    setBusyAction(action)
    setError(undefined)
    setNotice(undefined)
    setLocalImportResult(undefined)
  }

  const reportLocalImport = (owner: CapturedInstallScope, result: { id: string } | { cause: unknown }) => {
    if (!ownsInstall(owner)) return
    setLocalImportResult({ scope: owner.targetScope, ...result })
    if (owner.targetScope === installationScope()) revealLocalImportFeedback()
  }

  const importFolder = async () => {
    if (getHostTransport().kind !== "tauri") return
    const captured = captureInstallScope()
    if (!captured) return
    const { targetScope } = captured
    beginInstall("import-folder")
    try {
      const sourceDirectory = await pickDirectory(captured.directory)
      if (!sourceDirectory.trim() || !ownsInstall(captured)) return
      const result = await importExpertSquadFolder({
        directory: captured.directory,
        authority: captured.authority,
        sourceDirectory,
        installationScope: targetScope,
      })
      reportLocalImport(captured, { id: result.after.id })
    } catch (caught) {
      reportLocalImport(captured, { cause: caught })
    } finally {
      finishInstall(captured)
    }
  }

  const openArchivePicker = () => {
    const captured = captureInstallScope()
    if (!captured) return
    pendingArchiveScope = captured
    refs.archiveInput?.click()
  }

  const importArchive = async (file: File | undefined) => {
    const captured = pendingArchiveScope
    pendingArchiveScope = null
    if (!captured || !ownsInstall(captured)) return
    if (!file) {
      finishInstall(captured)
      return
    }
    const { targetScope } = captured
    beginInstall("import-archive")
    try {
      if (file.size === 0) {
        throw new ExpertSquadInvalidArchiveError(
          file.name ? `Archive "${file.name}" is empty (0 bytes)` : "Selected archive file is empty (0 bytes)",
        )
      }
      const archiveBase64 = await blobToBase64(file)
      if (!ownsInstall(captured)) return
      const result = await importExpertSquadArchive({
        directory: captured.directory,
        authority: captured.authority,
        archiveBase64,
        filename: file.name,
        installationScope: targetScope,
      })
      reportLocalImport(captured, { id: result.after.id })
    } catch (caught) {
      reportLocalImport(captured, { cause: caught })
    } finally {
      if (ownsInstall(captured) && refs.archiveInput) refs.archiveInput.value = ""
      finishInstall(captured)
    }
  }

  const installMarketEntry = async (entry: ExpertSquadMarketIndexItem) => {
    const captured = captureInstallScope()
    if (!captured) return
    const { targetScope } = captured
    const packageKey: MarketFeedbackPackageKey = {
      namespace: entry.namespace,
      id: entry.id,
      scope: targetScope,
    }
    const activeBefore = document.activeElement
    const initiatingButton =
      activeBefore instanceof HTMLButtonElement &&
      activeBefore.dataset.ui === "expert-squad-market-install" &&
      activeBefore.dataset.squadNamespace === entry.namespace && activeBefore.dataset.squadId === entry.id
        ? activeBefore
        : null
    const restorePreviewFocus = () => {
      if (disposed || settingsScope() !== captured.project || !isApiAuthorityCurrent(captured.authority)) return
      const currentPreview = previewEntry()
      if (!currentPreview || !samePackage(currentPreview, entry)) return
      const dialog = document.getElementById("expertSquadMarketPreviewDialog")
      if (!dialog) return
      const active = document.activeElement
      const lostOrDisabledInstall =
        !active ||
        active === document.body ||
        active === document.documentElement ||
        (active instanceof HTMLButtonElement &&
          active.dataset.ui === "expert-squad-market-preview-install" &&
          active.disabled)
      if (!lostOrDisabledInstall) return
      const closeButton = dialog.querySelector<HTMLButtonElement>(
        '[data-ui="expert-squad-market-preview-close"]:enabled',
      )
      const body = dialog.querySelector<HTMLElement>('[data-ui="expert-squad-market-preview-body"]')
      ;(closeButton ?? body)?.focus({ preventScroll: true })
    }
    beginInstall(marketAction(entry))
    try {
      const outcome = await installExpertSquadMarketPackage(captured.directory, entry, targetScope, captured.authority)
      if (!ownsInstall(captured)) return
      if (outcome.kind === "receipt") {
        setNotice({
          feedback: { key: "expert_squad.local_installed", vars: { id: outcome.receipt.after.id } },
          packageKey,
        })
      } else if (outcome.kind === "confirmed") {
        setNotice({
          feedback: { key: "expert_squad.market_install_confirmed_without_receipt", vars: { id: entry.id } },
          packageKey,
        })
      } else {
        setError({
          feedback: { key: "expert_squad.market_install_unconfirmed", vars: { id: entry.id } },
          packageKey,
        })
      }
      if (outcome.kind === "receipt" || outcome.kind === "confirmed") {
        const installed = (item: ExpertSquadMarketIndexItem): ExpertSquadMarketIndexItem =>
          samePackage(item, entry) && !item.installation_scopes.includes(targetScope)
            ? { ...item, installation_scopes: [...item.installation_scopes, targetScope] }
            : item
        setAppendedEntries(items => items.map(installed))
        // Refresh the exact detail source even when the gallery no longer contains this package.
        setPreviewEntry(current => current && samePackage(current, entry) ? { ...installed(current) } : current)
        queueMicrotask(restorePreviewFocus)
      }
      await Promise.resolve(retryMarketRead())
      if (ownsInstall(captured)) {
        queueMicrotask(restorePreviewFocus)
      }
      if (initiatingButton && ownsInstall(captured)) {
        const restoreFocus = () => {
          if (disposed || settingsScope() !== captured.project || !isApiAuthorityCurrent(captured.authority)) return
          const active = document.activeElement
          if (active && active !== document.body && active !== initiatingButton) return
          galleryTarget(entry)?.focus({ preventScroll: true })
        }
        queueMicrotask(restoreFocus)
      }
    } catch (caught) {
      if (ownsInstall(captured)) {
        setError({ feedback: { cause: caught }, packageKey })
      }
    } finally {
      finishInstall(captured)
    }
  }

  const installHostedHandoff = async (installationScope: ExpertSquadInstallationScope) => {
    const handoff = expertSquadInstallHandoff()
    if (!handoff) return
    const captured = captureInstallScope(installationScope)
    if (!captured) return
    const owns = () => ownsInstall(captured) && expertSquadInstallHandoff() === handoff

    beginInstall(`handoff:${installationScope}`)
    try {
      const bytes = await downloadExpertSquadInstallArchive(handoff)
      if (!owns()) return
      const archiveSha256 = await sha256Hex(bytes)
      if (!owns()) return
      if (archiveSha256 !== handoff.archiveSha256) {
        throw new Error(
          `Hosted Expert Squad archive digest mismatch: expected ${handoff.archiveSha256}, received ${archiveSha256}`,
        )
      }
      const archiveBase64 = await blobToBase64(new Blob([bytes], { type: "application/zip" }))
      if (!owns()) return
      const result = await importExactExpertSquadHandoff({
        handoff,
        directory: captured.directory,
        authority: captured.authority,
        archiveBase64,
        filename: `${handoff.id}-${handoff.version}.zip`,
        installationScope: captured.targetScope,
      })
      if (!owns()) return
      if (
        result.after.namespace !== handoff.namespace ||
        result.after.id !== handoff.id ||
        result.after.version !== handoff.version ||
        result.after.packageDigest !== handoff.packageDigest
      ) {
        throw new Error("Exact Expert Squad import receipt does not match the hosted handoff target")
      }
      clearExpertSquadInstallHandoff(handoff)
      setNotice({
        feedback: { key: "expert_squad.hosted_handoff_installed", vars: { id: result.after.id } },
        packageKey: { namespace: handoff.namespace, id: handoff.id, scope: captured.targetScope },
      })
    } catch (caught) {
      if (owns()) {
        setError({
          feedback: { cause: caught },
          packageKey: { namespace: handoff.namespace, id: handoff.id, scope: captured.targetScope },
        })
      }
    } finally {
      finishInstall(captured)
    }
  }

  const scopeAvailable = () => settingsScope().kind === "project"

  return {
    refs, installationScope, setInstallationScope, busyAction, error, notice, previewError, previewNotice, cardError, cardNotice, localImportNotice, localImportError,
    galleryQuery, setGalleryQuery, galleryButtons, deferGalleryArrowIfPending, installing,
    galleryPillar, setGalleryPillar, loadingMore, previewEntry, marketRead, retryMarketRead, marketEntries,
    marketNextCursor, showGallerySection, loadMoreMarketEntries, marketFailure, retryPreviewDetail,
    previewDetailLoading, currentPreviewDetail, openMarketPreview, closeMarketPreview, marketCountText, importFolder, openArchivePicker,
    importArchive, installMarketEntry, installHostedHandoff, scopeAvailable, marketDirectory,
  }
}

export function isMarketEntryInstalledInScope(
  entry: Pick<ExpertSquadMarketIndexItem, "installation_scopes">,
  scope: ExpertSquadInstallationScope,
): boolean {
  return entry.installation_scopes.includes(scope)
}

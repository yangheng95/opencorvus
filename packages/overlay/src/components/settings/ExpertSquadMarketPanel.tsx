import { Feedback } from "../ui/Feedback"
import { For, Show, createEffect, createMemo, createResource, createSignal, onCleanup } from "solid-js"
import { localeTag, t, tc } from "../../utils/i18n"
import { formatErrorDetails } from "../../utils/error-details"
import { captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import {
  expertSquadCatalogRequestKey,
  expertSquadCatalogRequestKeyForScope,
  expertSquadCatalogScope,
  expertSquadSettingsScope,
} from "../../services/expert-squad-scope"
import {
  importExpertSquadArchive,
  importExpertSquadFolder,
  installExpertSquadMarketPackage,
  loadExpertSquadMarket,
  loadExpertSquadMarketDetail,
  expertSquadPublicMarketURL,
  expertSquadPublicPageURL,
  type ExpertSquadInstallationScope,
  type ExpertSquadMarketIndexItem,
  type ExpertSquadMarketItem,
} from "../../services/expert-squad"
import {
  clearExpertSquadInstallHandoff,
  downloadExpertSquadInstallArchive,
  expertSquadInstallHandoff,
  importExactExpertSquadHandoff,
} from "../../services/expert-squad-install-handoff"
import { getHostTransport } from "../../services/host-transport-runtime"
import { pickDirectory } from "../../services/workspace"
import { Badge } from "../ui/Badge"
import { Button } from "../ui/Button"
import { Dialog } from "../ui/Dialog"
import { LinkButton } from "../ui/LinkButton"
import { Icon, type IconName } from "../ui/Icon"
import { avatarIconName } from "../Avatar"
import { normalizeAgentRole } from "../../utils/message"
import { stageAccent } from "../../utils/card-color"
import { SearchField } from "../ui/SearchField"
import { SelectField } from "../ui/SelectField"
import { SettingsEmpty, SettingsGroup, SettingsPanel, SettingsRow, SettingsSurface } from "./layout"
import { secureContextFailure } from "../../utils/secure-context"

type BusyAction = "import-folder" | "import-archive" | `handoff:${ExpertSquadInstallationScope}` | `market:${string}`

interface CapturedInstallScope {
  directory: string
  identity: string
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

const MARKET_MARK_STAGES = [
  "architect",
  "build",
  "visual-qa",
  "deep-research",
  "frontend-design",
  "planner",
] as const

const MONOGRAM_STOP_WORDS = new Set(["and", "of", "the", "for", "in", "on", "to", "a", "an"])

function squadMarkAccent(id: string): string {
  let hash = 0
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0
  }
  return `var(--card-stage-${MARKET_MARK_STAGES[hash % MARKET_MARK_STAGES.length]})`
}

function squadMonogram(label: string): string {
  const words = label
    .replace(/[^A-Za-z0-9\u4e00-\u9fff]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((word) => word && !MONOGRAM_STOP_WORDS.has(word.toLowerCase()))
  if (words.length >= 2) {
    const first = words[0]
    if (/^[A-Z0-9]{2}$/.test(first)) return first
    return `${first[0]}${words[1][0]}`.toUpperCase()
  }
  const single = words[0] || label.trim()
  return single.slice(0, 2).toUpperCase()
}

function previewAgentVisual(agent: { id: string; base_role?: string }): { icon: IconName; accent: string } {
  const normalized = normalizeAgentRole(agent.base_role || "")
  if (normalized !== "assistant" && normalized !== "user") {
    return {
      icon: avatarIconName(normalized),
      accent: stageAccent(normalized) ?? squadMarkAccent(agent.id),
    }
  }
  return {
    icon: "config-agent-models",
    accent: squadMarkAccent(agent.id),
  }
}

export default function ExpertSquadMarketPanel() {
  const [installationScope, setInstallationScope] = createSignal<ExpertSquadInstallationScope>("global")
  const [busyAction, setBusyAction] = createSignal<BusyAction | null>(null)
  const [error, setError] = createSignal("")
  const [notice, setNotice] = createSignal("")
  const [galleryQuery, setGalleryQuery] = createSignal("")
  const [debouncedQuery, setDebouncedQuery] = createSignal("")
  const [galleryPillar, setGalleryPillar] = createSignal<"all" | "code" | "work">("all")
  const [catalogTotalCount, setCatalogTotalCount] = createSignal<number | null>(null)
  const [appendedEntries, setAppendedEntries] = createSignal<ExpertSquadMarketIndexItem[]>([])
  const [appendedCursor, setAppendedCursor] = createSignal<string | null | undefined>(undefined)
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [previewEntry, setPreviewEntry] = createSignal<ExpertSquadMarketIndexItem | null>(null)
  let previewReturnFocus: HTMLElement | null = null
  let archiveInput: HTMLInputElement | undefined
  let pendingArchiveScope: CapturedInstallScope | null = null
  let marketBrowseLink: HTMLAnchorElement | undefined
  let marketCountFeedback: HTMLDivElement | undefined

  createEffect(() => {
    const next = galleryQuery().trim()
    const timer = window.setTimeout(() => setDebouncedQuery(next), 180)
    onCleanup(() => window.clearTimeout(timer))
  })

  const marketDirectory = createMemo(() => {
    const scope = expertSquadSettingsScope()
    return scope.kind === "project" ? scope.directory : ""
  })
  const marketSource = createMemo(() => {
    const directory = marketDirectory()
    if (!directory) return undefined
    const query = debouncedQuery()
    const pillar = galleryPillar()
    return {
      directory,
      authority: captureApiAuthority(),
      key: expertSquadCatalogRequestKeyForScope({ kind: "project", directory }),
      query,
      productPillar: pillar === "all" ? undefined : pillar,
    }
  })

  createEffect(() => {
    marketSource()
    setAppendedEntries([])
    setAppendedCursor(undefined)
    setLoadingMore(false)
  })

  createEffect(() => {
    if (!marketDirectory()) setCatalogTotalCount(null)
  })

  const [marketRead, { refetch: retryMarketRead }] = createResource(marketSource, async (source) => {
    try {
      const page = await loadExpertSquadMarket(source.directory, {
        authority: source.authority,
        query: source.query,
        productPillar: source.productPillar,
        limit: 12,
      })
      if (!source.query && !source.productPillar) {
        setCatalogTotalCount(page.total_count)
      }
      if (
        marketSource() === source &&
        isApiAuthorityCurrent(source.authority) &&
        marketCountFeedback?.isConnected &&
        marketBrowseLink?.isConnected &&
        marketCountFeedback.contains(marketCountFeedback.ownerDocument.activeElement)
      ) {
        marketBrowseLink.focus()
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
    if (!source || marketRead.state === "unresolved" || marketRead.state === "pending") return undefined
    const result = marketRead.latest
    return result?.source === source ? result : undefined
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
    () => (catalogTotalCount() ?? 0) > 0 || marketEntries().length > 0 || Boolean(galleryQuery().trim()) || galleryPillar() !== "all",
  )
  const loadMoreMarketEntries = async () => {
    const source = marketSource()
    const cursor = marketNextCursor()
    if (!source || !cursor || loadingMore()) return
    setLoadingMore(true)
    try {
      const page = await loadExpertSquadMarket(source.directory, {
        authority: source.authority,
        query: source.query,
        productPillar: source.productPillar,
        cursor,
        limit: 12,
      })
      if (marketSource() !== source || !isApiAuthorityCurrent(source.authority)) return
      setAppendedEntries((prev) => [...prev, ...page.entries])
      setAppendedCursor(page.next_cursor ?? null)
    } catch (caught) {
      if (marketSource() === source) {
        setError(caught instanceof Error ? caught.message : String(caught))
      }
    } finally {
      if (marketSource() === source) setLoadingMore(false)
    }
  }
  const marketFailure = () => {
    const result = currentMarketRead()
    return result?.kind === "failed" ? result : undefined
  }
  const previewDetailSource = createMemo(() => {
    const entry = previewEntry()
    const directory = marketDirectory()
    if (!entry || !directory) return undefined
    return { directory, id: entry.id, authority: captureApiAuthority() }
  })
  const [previewDetailRead, { refetch: retryPreviewDetail }] = createResource(previewDetailSource, async (source) => {
    try {
      const detail = await loadExpertSquadMarketDetail(source.directory, source.id, source.authority)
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
    if (previewDetailRead.state === "unresolved" || previewDetailRead.state === "pending") return { kind: "loading" }
    const result = previewDetailRead.latest
    if (!result || result.source !== source) return { kind: "loading" }
    return result.kind === "ready"
      ? { kind: "ready", detail: result.detail }
      : { kind: "failed", cause: result.cause }
  })
  const openMarketPreview = (entry: ExpertSquadMarketIndexItem, trigger?: HTMLElement | null) => {
    previewReturnFocus = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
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
    if (result?.kind === "ready") {
      return tc("expert_squad.market_count", result.count, { count: result.count.toLocaleString(localeTag()) })
    }
    return t(marketSource() ? "expert_squad.market_count_loading" : "expert_squad.market_count_scope_required")
  }

  const installScopeIdentity = (): string => {
    const scope = expertSquadCatalogScope()
    if (scope.kind === "project") return `project:${scope.directory}`
    if (scope.kind === "session") return `session:${scope.directory}:${scope.sessionID}`
    return ""
  }

  const captureInstallScope = (): CapturedInstallScope | null => {
    const scope = expertSquadCatalogScope()
    const identity = installScopeIdentity()
    if (!identity || (scope.kind !== "project" && scope.kind !== "session")) return null
    return { directory: scope.directory, identity }
  }

  const importFolder = async () => {
    const captured = captureInstallScope()
    if (!captured || getHostTransport().kind !== "tauri" || busyAction()) return
    const targetScope = installationScope()
    setBusyAction("import-folder")
    setError("")
    setNotice("")
    try {
      const sourceDirectory = await pickDirectory(captured.directory)
      if (!sourceDirectory.trim() || installScopeIdentity() !== captured.identity) return
      const result = await importExpertSquadFolder({
        directory: captured.directory,
        sourceDirectory,
        installationScope: targetScope,
      })
      if (installScopeIdentity() !== captured.identity) return
      setNotice(t("expert_squad.local_installed", { id: result.after.id }))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusyAction(null)
    }
  }

  const openArchivePicker = () => {
    const captured = captureInstallScope()
    if (!captured || busyAction()) return
    pendingArchiveScope = captured
    archiveInput?.click()
  }

  const importArchive = async (file: File | undefined) => {
    const captured = pendingArchiveScope
    pendingArchiveScope = null
    if (!captured || !file) {
      if (archiveInput) archiveInput.value = ""
      return
    }
    const targetScope = installationScope()
    setBusyAction("import-archive")
    setError("")
    setNotice("")
    try {
      const archiveBase64 = await blobToBase64(file)
      if (installScopeIdentity() !== captured.identity) return
      const result = await importExpertSquadArchive({
        directory: captured.directory,
        archiveBase64,
        filename: file.name,
        installationScope: targetScope,
      })
      if (installScopeIdentity() !== captured.identity) return
      setNotice(t("expert_squad.local_installed", { id: result.after.id }))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusyAction(null)
      if (archiveInput) archiveInput.value = ""
    }
  }

  const installMarketEntry = async (entry: ExpertSquadMarketIndexItem) => {
    const captured = captureInstallScope()
    if (!captured || busyAction()) return
    const targetScope = installationScope()
    setBusyAction(`market:${entry.id}`)
    setError("")
    setNotice("")
    try {
      const outcome = await installExpertSquadMarketPackage(captured.directory, entry, targetScope)
      if (installScopeIdentity() !== captured.identity) return
      if (outcome.kind === "receipt") {
        setNotice(t("expert_squad.local_installed", { id: outcome.receipt.after.id }))
      } else if (outcome.kind === "confirmed") {
        setNotice(t("expert_squad.market_install_confirmed_without_receipt", { id: entry.id }))
      } else {
        setError(t("expert_squad.market_install_unconfirmed", { id: entry.id }))
      }
      void retryMarketRead()
    } catch (caught) {
      if (installScopeIdentity() === captured.identity) {
        setError(caught instanceof Error ? caught.message : String(caught))
      }
    } finally {
      setBusyAction(null)
    }
  }

  const installHostedHandoff = async (installationScope: ExpertSquadInstallationScope) => {
    const handoff = expertSquadInstallHandoff()
    const scope = expertSquadCatalogScope()
    if (!handoff || (scope.kind !== "project" && scope.kind !== "session") || busyAction()) return
    const requestKey = expertSquadCatalogRequestKey()

    setBusyAction(`handoff:${installationScope}`)
    setError("")
    setNotice("")
    try {
      const bytes = await downloadExpertSquadInstallArchive(handoff)
      const archiveSha256 = await sha256Hex(bytes)
      if (archiveSha256 !== handoff.archiveSha256) {
        throw new Error(
          `Hosted Expert Squad archive digest mismatch: expected ${handoff.archiveSha256}, received ${archiveSha256}`,
        )
      }
      if (expertSquadCatalogRequestKey() !== requestKey) {
        throw new Error("The active Expert Squad installation scope changed while downloading the package")
      }
      const result = await importExactExpertSquadHandoff({
        handoff,
        directory: scope.directory,
        archiveBase64: await blobToBase64(new Blob([bytes], { type: "application/zip" })),
        filename: `${handoff.id}-${handoff.version}.zip`,
        installationScope,
      })
      if (
        result.after.namespace !== handoff.namespace ||
        result.after.id !== handoff.id ||
        result.after.version !== handoff.version ||
        result.after.packageDigest !== handoff.packageDigest
      ) {
        throw new Error("Exact Expert Squad import receipt does not match the hosted handoff target")
      }
      clearExpertSquadInstallHandoff(handoff)
      setNotice(t("expert_squad.hosted_handoff_installed", { id: result.after.id }))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusyAction(null)
    }
  }

  const scopeAvailable = () => {
    const scope = expertSquadCatalogScope()
    return scope.kind === "project" || scope.kind === "session"
  }

  return (
    <SettingsPanel class="expert-squad-market-entry-panel">
      <Show when={notice()}>
        <Feedback tone="success">{notice()}</Feedback>
      </Show>
      <Show when={error()}>
        <Feedback tone="error">{error()}</Feedback>
      </Show>

      <SettingsGroup>
        <SettingsSurface class="expert-squad-market-entry" data-ui="expert-squad-market-entry">
          <div class="expert-squad-market-entry-header">
            <div class="expert-squad-market-entry-mark" aria-hidden="true">
              <Icon name="expert-squad" size="large" />
            </div>
            <div class="expert-squad-market-entry-copy">
              <p>{t("expert_squad.market_intro")}</p>
              <div class="expert-squad-market-facts">
                <Show when={marketFailure()} fallback={<span role="status">{marketCountText()}</span>}>
                  {(failure) => (
                    <Feedback
                      ref={marketCountFeedback}
                      tone="error"
                      details={formatErrorDetails(failure().cause)}
                      actions={
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          tone="neutral"
                          aria-disabled={marketRead.loading || undefined}
                          aria-busy={marketRead.loading || undefined}
                          onClick={() => { if (!marketRead.loading) void retryMarketRead() }}
                        >
                          {t(marketRead.loading ? "common.retrying" : "common.retry")}
                        </Button>
                      }
                    >
                      {t("expert_squad.market_count_failed")}
                    </Feedback>
                  )}
                </Show>
              </div>
            </div>
          </div>
          <div class="expert-squad-market-entry-actions">
            <LinkButton
              ref={marketBrowseLink}
              class="expert-squad-market-web-action"
              variant="solid"
              size="md"
              tone="accent"
              data-ui="expert-squad-market-web"
              href={expertSquadPublicPageURL({ locale: localeTag(), page: "market" })}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="web-search" size="medium" />
              <span>{t("expert_squad.market_open_web")}</span>
            </LinkButton>
            <LinkButton
              class="expert-squad-market-publish-action"
              variant="outline"
              size="md"
              tone="neutral"
              data-ui="expert-squad-market-publish"
              href={expertSquadPublicPageURL({ locale: localeTag(), page: "publish" })}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="upload" size="medium" />
              <span>{t("expert_squad.market_publish")}</span>
            </LinkButton>
          </div>
        </SettingsSurface>
      </SettingsGroup>

      <Show when={showGallerySection()}>
        <SettingsGroup
          class="expert-squad-market-featured"
          title={t("expert_squad.market_gallery_title")}
          description={t("expert_squad.market_gallery_body")}
        >
          <div class="expert-squad-market-toolbar">
            <SearchField
              clearable
              class="expert-squad-market-search"
              dataUI="expert-squad-market-search"
              value={galleryQuery()}
              placeholder={t("expert_squad.market_search_placeholder")}
              onValueChange={setGalleryQuery}
            />
            <div class="expert-squad-market-filters" role="toolbar" aria-label={t("expert_squad.market_gallery_title")}>
              <For each={["all", "code", "work"] as const}>
                {(pillar) => (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    tone="neutral"
                    class="expert-squad-market-filter"
                    data-ui={`expert-squad-market-filter-${pillar}`}
                    data-selected={galleryPillar() === pillar ? "true" : undefined}
                    aria-pressed={galleryPillar() === pillar}
                    onClick={() => setGalleryPillar(pillar)}
                  >
                    {t(`expert_squad.market_filter_${pillar}`)}
                  </Button>
                )}
              </For>
            </div>
          </div>
          <Show
            when={marketEntries().length > 0}
            fallback={
              <Show when={!marketRead.loading}>
                <SettingsSurface class="expert-squad-market-empty">
                  <SettingsEmpty>{t("expert_squad.market_empty_results")}</SettingsEmpty>
                </SettingsSurface>
              </Show>
            }
          >
            <div class="expert-squad-market-gallery" data-ui="expert-squad-market-gallery">
              <For each={marketEntries()}>
              {(entry) => {
                const installed = () => entry.installation_scopes.length > 0
                const busy = () => busyAction() === `market:${entry.id}`
                return (
                  <article class="expert-squad-market-card" data-installed={installed() ? "true" : "false"}>
                    <div class="expert-squad-market-card__head">
                      <span
                        class="expert-squad-market-card__mark"
                        style={{ "--squad-mark-accent": squadMarkAccent(entry.id) }}
                        aria-hidden="true"
                      >
                        {squadMonogram(entry.name || entry.label || entry.id)}
                      </span>
                      <div class="expert-squad-market-card__identity">
                        <strong>{entry.name || entry.label}</strong>
                        <span>
                          {entry.namespace}/{entry.id} · v{entry.version}
                        </span>
                      </div>
                      <Show when={installed()}>
                        <Badge tone="ok">{t("expert_squad.market_installed")}</Badge>
                      </Show>
                    </div>
                    <Show when={entry.description}>
                      <p class="expert-squad-market-card__desc">{entry.description}</p>
                    </Show>
                    <div class="expert-squad-market-card__foot">
                      <div class="expert-squad-market-card__tags">
                        <For each={entry.product_pillars}>
                          {(pillar) => (
                            <Badge tone="neutral">{pillar === "code" ? "Code" : "Work"}</Badge>
                          )}
                        </For>
                      </div>
                      <div class="expert-squad-market-card__actions">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          tone="neutral"
                          data-ui="expert-squad-market-preview"
                          data-squad-id={entry.id}
                          onClick={(event) => openMarketPreview(entry, event.currentTarget)}
                        >
                          {t("expert_squad.market_details")}
                        </Button>
                        <Button
                          type="button"
                          variant={installed() ? "outline" : "solid"}
                          size="sm"
                          tone={installed() ? "neutral" : "accent"}
                          disabled={!scopeAvailable() || busyAction() !== null}
                          onClick={() => void installMarketEntry(entry)}
                        >
                          {busy()
                            ? t("expert_squad.installing")
                            : installed()
                              ? t("expert_squad.market_installed")
                              : t("expert_squad.market_install")}
                        </Button>
                      </div>
                    </div>
                  </article>
                )
              }}
              </For>
            </div>
            <Show when={marketNextCursor()}>
              <div class="expert-squad-market-more">
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  tone="neutral"
                  data-ui="expert-squad-market-load-more"
                  disabled={loadingMore()}
                  onClick={() => void loadMoreMarketEntries()}
                >
                  {loadingMore() ? t("common.loading") : t("expert_squad.market_load_more")}
                </Button>
              </div>
            </Show>
          </Show>
        </SettingsGroup>
      </Show>

      <SettingsGroup title={t("expert_squad.local_install_title")} description={t("expert_squad.local_install_body")}>
        <SettingsSurface class="expert-squad-local-install" data-ui="expert-squad-local-install">
          <SettingsRow
            title={t("expert_squad.local_install_scope")}
            desc={t("expert_squad.local_install_scope_note")}
            align="center"
            actions={
              <SelectField
                value={installationScope()}
                options={[
                  { value: "global", label: t("expert_squad.local_scope_global") },
                  { value: "project", label: t("expert_squad.local_scope_project") },
                ]}
                ariaLabel={t("expert_squad.local_install_scope")}
                onChange={(value) => setInstallationScope(value as ExpertSquadInstallationScope)}
                disabled={!scopeAvailable() || busyAction() !== null}
              />
            }
          />
          <SettingsRow
            title={t("expert_squad.local_folder_title")}
            desc={t(
              getHostTransport().kind === "tauri"
                ? "expert_squad.local_folder_body"
                : "expert_squad.local_folder_desktop_only",
            )}
            align="center"
            actions={
              <Button
                type="button"
                variant="outline"
                size="md"
                tone="neutral"
                data-ui="expert-squad-import-folder"
                onClick={() => void importFolder()}
                disabled={!scopeAvailable() || getHostTransport().kind !== "tauri" || busyAction() !== null}
              >
                {busyAction() === "import-folder"
                  ? t("expert_squad.local_installing")
                  : t("expert_squad.local_choose_folder")}
              </Button>
            }
          />
          <SettingsRow
            title={t("expert_squad.local_archive_title")}
            desc={t("expert_squad.local_archive_body")}
            align="center"
            actions={
              <Button
                type="button"
                variant="outline"
                size="md"
                tone="neutral"
                data-ui="expert-squad-import-archive"
                onClick={openArchivePicker}
                disabled={!scopeAvailable() || busyAction() !== null}
              >
                {busyAction() === "import-archive"
                  ? t("expert_squad.local_installing")
                  : t("expert_squad.local_choose_archive")}
              </Button>
            }
          />
          <input
            ref={(element) => {
              archiveInput = element
            }}
            class="expert-squad-file-input"
            type="file"
            accept=".zip,application/zip"
            onChange={(event) => void importArchive(event.currentTarget.files?.[0])}
          />
        </SettingsSurface>
      </SettingsGroup>

      <Show when={expertSquadInstallHandoff()} keyed>
        {(handoff) => (
          <SettingsGroup title={t("expert_squad.hosted_handoff_badge")}>
            <SettingsSurface class="expert-squad-hosted-handoff" data-ui="expert-squad-hosted-handoff">
              <div class="expert-squad-hosted-handoff-copy">
                <Badge tone="accent">{t("expert_squad.hosted_handoff_badge")}</Badge>
                <h2>{t("expert_squad.hosted_handoff_title", { id: handoff.id })}</h2>
                <p>{t("expert_squad.hosted_handoff_body")}</p>
                <code>
                  {handoff.namespace}/{handoff.id}@{handoff.version}
                </code>
                <code>sha256:{handoff.packageDigest}</code>
              </div>
              <div class="expert-squad-hosted-handoff-actions">
                <Button
                  type="button"
                  variant="solid"
                  size="md"
                  tone="accent"
                  onClick={() => void installHostedHandoff("project")}
                  disabled={!scopeAvailable() || busyAction() !== null}
                >
                  {busyAction() === "handoff:project"
                    ? t("expert_squad.installing")
                    : t("expert_squad.install_project")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  tone="neutral"
                  onClick={() => void installHostedHandoff("global")}
                  disabled={!scopeAvailable() || busyAction() !== null}
                >
                  {busyAction() === "handoff:global" ? t("expert_squad.installing") : t("expert_squad.install_global")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  tone="neutral"
                  onClick={() => clearExpertSquadInstallHandoff(handoff)}
                  disabled={busyAction() !== null}
                >
                  {t("common.cancel")}
                </Button>
              </div>
            </SettingsSurface>
          </SettingsGroup>
        )}
      </Show>

      <Show when={previewEntry()} keyed>
        {(entry) => {
          const installed = () => {
            const latest = marketEntries().find((item) => item.id === entry.id && item.namespace === entry.namespace)
            return (latest ?? entry).installation_scopes.length > 0
          }
          const busy = () => busyAction() === `market:${entry.id}`
          const detailState = () => currentPreviewDetail()
          return (
            <Dialog
              id="expertSquadMarketPreviewDialog"
              open={true}
              wide
              class="expert-squad-market-preview-dialog"
              returnFocusTarget={() => previewReturnFocus}
              onClose={closeMarketPreview}
              title={
                <div class="expert-squad-market-preview__head">
                  <span
                    class="expert-squad-market-card__mark"
                    style={{ "--squad-mark-accent": squadMarkAccent(entry.id) }}
                    aria-hidden="true"
                  >
                    {squadMonogram(entry.name || entry.label || entry.id)}
                  </span>
                  <div class="expert-squad-market-preview__identity">
                    <span>{entry.name || entry.label}</span>
                    <code>
                      {entry.namespace}/{entry.id} · v{entry.version}
                    </code>
                  </div>
                </div>
              }
              footer={
                <div class="expert-squad-market-preview__footer">
                  <LinkButton
                    variant="outline"
                    size="md"
                    tone="neutral"
                    href={expertSquadPublicMarketURL({
                      namespace: entry.namespace,
                      id: entry.id,
                      locale: localeTag(),
                    })}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <Icon name="web-search" size="compact" />
                    {t("expert_squad.market_preview_open_public")}
                  </LinkButton>
                  <div class="expert-squad-market-preview__footer-actions">
                    <Button type="button" variant="outline" size="md" tone="neutral" onClick={closeMarketPreview}>
                      {t("common.close")}
                    </Button>
                    <Button
                      type="button"
                      variant={installed() ? "outline" : "solid"}
                      size="md"
                      tone={installed() ? "neutral" : "accent"}
                      data-ui="expert-squad-market-preview-install"
                      disabled={!scopeAvailable() || busyAction() !== null}
                      onClick={() => void installMarketEntry(entry)}
                    >
                      {busy()
                        ? t("expert_squad.installing")
                        : installed()
                          ? t("expert_squad.market_installed")
                          : t("expert_squad.market_install")}
                    </Button>
                  </div>
                </div>
              }
            >
              <div class="expert-squad-market-preview__body" data-ui="expert-squad-market-preview-body">
                <div class="expert-squad-market-preview__badges">
                  <For each={entry.product_pillars}>
                    {(pillar) => (
                      <Badge tone="neutral">
                        {pillar === "code" ? t("expert_squad.market_filter_code") : t("expert_squad.market_filter_work")}
                      </Badge>
                    )}
                  </For>
                  <Show when={installed()}>
                    <Badge tone="ok">{t("expert_squad.market_installed")}</Badge>
                  </Show>
                </div>
                <Show when={entry.description}>
                  <p class="expert-squad-market-preview__desc">{entry.description}</p>
                </Show>

                <Show when={detailState()?.kind === "loading"}>
                  <div class="expert-squad-market-preview__loading" role="status">
                    <Icon name="loading" size="compact" />
                    <span>{t("expert_squad.loading")}</span>
                  </div>
                </Show>

                <Show when={detailState()?.kind === "failed"}>
                  <Feedback
                    tone="error"
                    details={formatErrorDetails(
                      detailState()?.kind === "failed" ? (detailState() as { kind: "failed"; cause: unknown }).cause : undefined,
                    )}
                    actions={
                      <Button type="button" variant="outline" size="sm" tone="neutral" onClick={() => void retryPreviewDetail()}>
                        {t("common.retry")}
                      </Button>
                    }
                  >
                    {t("expert_squad.market_preview_failed")}
                  </Feedback>
                </Show>

                <Show when={detailState()?.kind === "ready" ? (detailState() as { kind: "ready"; detail: ExpertSquadMarketItem }).detail : undefined} keyed>
                  {(detail) => (
                    <>
                      <div class="expert-squad-market-preview__kpis">
                        <div class="expert-squad-market-preview__kpi">
                          <span>{t("expert_squad.market_preview_agents")}</span>
                          <strong>{detail.agents.length}</strong>
                        </div>
                        <div class="expert-squad-market-preview__kpi">
                          <span>{t("expert_squad.market_preview_tools")}</span>
                          <strong>{detail.tool_count}</strong>
                        </div>
                        <div class="expert-squad-market-preview__kpi">
                          <span>{t("expert_squad.market_preview_skills")}</span>
                          <strong>{detail.skill_count}</strong>
                        </div>
                        <div class="expert-squad-market-preview__kpi">
                          <span>{t("expert_squad.market_preview_mcp")}</span>
                          <strong>{detail.mcp_count}</strong>
                        </div>
                      </div>

                      <Show when={detail.selector_summary?.trim()}>
                        <div class="expert-squad-market-preview__selector">
                          <strong>{t("expert_squad.market_preview_selector")}</strong>
                          <p>{detail.selector_summary}</p>
                        </div>
                      </Show>

                      <Show when={detail.agents.length > 0}>
                        <div class="expert-squad-market-preview__agents">
                          <h3>{t("expert_squad.market_preview_agents")}</h3>
                          <div class="expert-squad-market-preview__agent-list">
                            <For each={detail.agents}>
                              {(agent) => {
                                const visual = previewAgentVisual(agent)
                                return (
                                  <div class="expert-squad-market-preview__agent-row">
                                    <span
                                      class="expert-squad-agent-icon"
                                      style={{ "--agent-icon-accent": visual.accent }}
                                      aria-hidden="true"
                                    >
                                      <Icon name={visual.icon} size="compact" />
                                    </span>
                                    <div class="expert-squad-market-preview__agent-copy">
                                      <div class="expert-squad-market-preview__agent-title">
                                        <strong>{agent.label || agent.id}</strong>
                                        <Badge tone="neutral">{agent.base_role}</Badge>
                                      </div>
                                      <Show when={agent.description}>
                                        <p>{agent.description}</p>
                                      </Show>
                                    </div>
                                  </div>
                                )
                              }}
                            </For>
                          </div>
                        </div>
                      </Show>
                    </>
                  )}
                </Show>
              </div>
            </Dialog>
          )
        }}
      </Show>
    </SettingsPanel>
  )
}

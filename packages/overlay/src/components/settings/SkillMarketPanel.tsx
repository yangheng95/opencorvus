import { Disclosure } from "../ui/Disclosure"
import { Feedback } from "../ui/Feedback"
// ── Shared resource management ──
// Solid.js component for managing project Skills and MCP server definitions.
// Displays:
// • Installed custom skills with add/remove/open actions
// • Project MCP servers with add/remove and connection actions
// All CRUD operations are self-contained — no dependency on static HTML dialogs.

import { createEffect, createSignal, createMemo, createUniqueId, For, on, onCleanup, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Key } from "@solid-primitives/keyed"
import type { McpProjectStatusResponse, SkillInstalledResponse } from "@opencorvus-ai/sdk"
import { localeTag, t } from "../../utils/i18n"
import { ApiError, captureApiAuthority, isApiAuthorityCurrent, type ApiAuthority, configure as configureApi } from "../../services/api"
import {
  activeDirectory,
  pathRevealFailureText,
  pathRevealLabelKey,
  pathRevealNoticeKey,
  pickDirectory,
  revealPath,
} from "../../services/workspace"
import { appStore, type SkillInventoryScope } from "../../store/app"
import { getHostTransport } from "../../services/host-transport-runtime"
import { nativeConfirm, nativeOpen } from "../../utils/native"
import { formatErrorDetails, reportError } from "../../services/diagnostics"
import { createVisibilityInterval } from "../../utils/visibility-interval"
import {
  batchMountSkillToSquad,
  loadInstalledSkills,
  loadSkillIssues,
  loadSkillMountMatrix,
  loadProjectMcpStatus,
  deleteSkill,
  installSkill,
  searchSkillMarket,
  inspectSkillMarket,
  installSkillMarket,
  updateSkill,
  importSkillArchive,
  importSkillFile,
  importSkillPackage,
  type SkillImportPackageFile,
  type SkillLoadIssue,
  type SkillUpdateSource,
  type SkillMarketCandidate,
  type SkillMarketDetail,
} from "../../services/extensions"
import {
  currentExternalMcpDiscoveryReport,
  ecosystemDisplayLabel,
  importDiscoveredExternalMcp,
  isExternalMcpScanning,
  isExternalMcpTargetBusy,
  scanExternalMcp,
  type ExternalMcpDiscoveryItem,
  type ExternalMcpDiscoveryStatus,
} from "../../services/external-mcp-discovery"
import { displayMcpName } from "@opencorvus-ai/util/mcp-name"
import {
  addMcpServer,
  buildMcpAddRequest,
  connectMcp,
  disconnectMcp,
  deleteAllMcp,
  isMcpConfigurationProjectionError,
  isMcpConnectionConfigurationChanged,
  startMcpAuthorization,
  McpArgumentQuoteError,
  type RemoteMcpCredentialType,
  type RemoteMcpTransport,
} from "../../services/mcp"
import { isUncertainMutationReceipt } from "../../services/mutation-receipt"
import { showAppDialog } from "../../services/app-dialog"
import type { ConversationExperience } from "../../services/conversation-capability"
import { matchesSearchTerms } from "../../services/text-search"
import {
  isMcpConnectionStatus,
  mcpConnectionStatusLabel,
  mcpConnectionStatusOrDisabledLabel,
  mcpConnectionStatusOrDisabledTone,
} from "../../utils/settings-status-labels"
import { Badge } from "../ui/Badge"
import { Button } from "../ui/Button"
import { TextField } from "../ui/TextField"
import { Icon } from "../ui/Icon"
import { createSearchResultNavigation, SearchField } from "../ui/SearchField"
import { SelectField, type SelectFieldOption } from "../ui/SelectField"
import { SettingsDetailSection, SettingsEmpty, SettingsGroup, SettingsRow, SettingsSurface } from "./layout"
import { createSettingsProjectFolderPicker, SettingsProjectFolderButton } from "./SettingsProjectFolderButton"
import { SettingsProjectScope } from "./SettingsProjectScope"

// ── Types ──

type SkillItem = SkillInstalledResponse[number]
type ProjectMcpConnection = McpProjectStatusResponse[string]

interface WebkitFileSystemEntry {
  isFile: boolean
  isDirectory: boolean
  name: string
}

interface WebkitFileSystemFileEntry extends WebkitFileSystemEntry {
  isFile: true
  file(success: (file: File) => void, error?: (error: DOMException) => void): void
}

interface WebkitFileSystemDirectoryReader {
  readEntries(success: (entries: WebkitFileSystemEntry[]) => void, error?: (error: DOMException) => void): void
}

interface WebkitFileSystemDirectoryEntry extends WebkitFileSystemEntry {
  isDirectory: true
  createReader(): WebkitFileSystemDirectoryReader
}

interface SkillDropPayload {
  sourceName: string
  file?: File
  archive?: File
  files?: SkillImportPackageFile[]
}

// ── Helpers ──

function isExecutionOwnedMcpConnection(connection: ProjectMcpConnection | undefined): boolean {
  return !!connection && "scope" in connection && connection.scope === "execution"
}

function mcpConnectionAction(connection: ProjectMcpConnection | undefined): "mcp.connect" | "mcp.disconnect" | "mcp.authorize" | undefined {
  if (!connection || isExecutionOwnedMcpConnection(connection)) return
  switch (connection.status) {
    case "disabled":
    case "disconnected":
    case "failed":
      return "mcp.connect"
    case "connected":
      return "mcp.disconnect"
    case "needs_auth":
      return "mcp.authorize"
  }
}

function skillSourceBadge(item: SkillItem): { label: string; tone: "muted" | "neutral" | "accent" } {
  if (item.builtin) return { label: t("skill.builtin"), tone: "muted" }
  const eco = (item as SkillItem & { external_ecosystem?: string }).external_ecosystem
  if (eco === "claude") return { label: t("skill.source_badge.claude"), tone: "accent" }
  if (eco === "codex") return { label: t("skill.source_badge.codex"), tone: "accent" }
  if (eco === "dsh") return { label: t("skill.source_badge.dsh"), tone: "accent" }
  if (eco === "agents") return { label: t("skill.source_badge.agents"), tone: "accent" }
  if (String(item.source_type) === "genome") return { label: t("skill.source_badge.genome"), tone: "accent" }
  if (String(item.source_type) === "managed_market") return { label: t("skill.source_badge.market"), tone: "neutral" }
  if (item.source_type === "managed_git") return { label: t("skill.source_badge.git"), tone: "neutral" }
  if (item.source_type === "config_url") return { label: t("skill.source_badge.url"), tone: "neutral" }
  if (item.source_type === "config_path" || item.source_type === "external") {
    return { label: t("skill.source_badge.local"), tone: "muted" }
  }
  return { label: t("common.loaded"), tone: "muted" }
}

function externalMcpStatusBadgeTone(status: ExternalMcpDiscoveryStatus): "accent" | "warn" | "ok" | "muted" {
  switch (status) {
    case "importable":
      return "accent"
    case "name_conflict":
      return "warn"
    case "native_equivalent":
    case "already_configured":
      return "ok"
    case "unsupported":
      return "muted"
  }
}

function skillRemoveKind(item: SkillItem): string {
  if (String(item.source_type) === "managed_market") return "market"
  if (item.source_type === "managed_git") return "git"
  if (item.source_type === "config_url") return "url"
  if (item.source_type === "config_path") return "path"
  return ""
}

function skillRemovable(item: SkillItem): boolean {
  return !item.builtin && !!item.source && !!skillRemoveKind(item)
}

function dataTransferEntries(dataTransfer: DataTransfer | null): WebkitFileSystemEntry[] {
  if (!dataTransfer?.items?.length) return []
  const entries: WebkitFileSystemEntry[] = []
  for (const item of Array.from(dataTransfer.items)) {
    const entry = (
      item as DataTransferItem & {
        webkitGetAsEntry?: () => unknown
      }
    ).webkitGetAsEntry?.() as WebkitFileSystemEntry | null | undefined
    if (entry) entries.push(entry)
  }
  return entries
}

function readFileEntry(entry: WebkitFileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file(resolve, reject)
  })
}

async function readDirectoryEntries(entry: WebkitFileSystemDirectoryEntry, owns: () => boolean): Promise<WebkitFileSystemEntry[]> {
  const reader = entry.createReader()
  const entries: WebkitFileSystemEntry[] = []
  while (true) {
    const batch = await new Promise<WebkitFileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject)
    })
    if (!owns() || batch.length === 0) return entries
    entries.push(...batch)
  }
}

async function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const value = typeof reader.result === "string" ? reader.result : ""
      const comma = value.indexOf(",")
      resolve(comma >= 0 ? value.slice(comma + 1) : value)
    }
    reader.onerror = () => reject(reader.error || new Error("Failed to read dropped skill file"))
    reader.readAsDataURL(file)
  })
}

async function readEntryFiles(entry: WebkitFileSystemEntry, owns: () => boolean, prefix = ""): Promise<SkillImportPackageFile[]> {
  const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
  if (entry.isFile) {
    const file = await readFileEntry(entry as WebkitFileSystemFileEntry)
    if (!owns()) return []
    return [{ path: relativePath, contentBase64: await fileToBase64(file) }]
  }
  if (!entry.isDirectory) return []
  const children = await readDirectoryEntries(entry as WebkitFileSystemDirectoryEntry, owns)
  if (!owns()) return []
  const nested = await Promise.all(children.map((child) => readEntryFiles(child, owns, relativePath)))
  return nested.flat()
}

function fileListPayload(dataTransfer: DataTransfer | null): SkillDropPayload | undefined {
  const files = Array.from(dataTransfer?.files ?? [])
  if (files.length === 0) return undefined
  const first = files[0]!
  if (files.length === 1 && first.name.toLowerCase().endsWith(".zip")) {
    return { sourceName: first.name, archive: first }
  }
  if (files.length === 1 && !first.webkitRelativePath) {
    return { sourceName: first.name, file: first }
  }
  return {
    sourceName: first.webkitRelativePath.split("/")[0] || first.name,
    files: files.map((file) => ({
      path: file.webkitRelativePath || file.name,
      contentBase64: "",
    })),
  }
}

async function droppedSkillPayload(event: DragEvent, owns: () => boolean): Promise<SkillDropPayload | undefined> {
  const entries = dataTransferEntries(event.dataTransfer)
  if (entries.length > 0) {
    if (entries.length === 1 && entries[0]!.isFile) {
      const file = await readFileEntry(entries[0] as WebkitFileSystemFileEntry)
      return file.name.toLowerCase().endsWith(".zip")
        ? { sourceName: file.name, archive: file }
        : { sourceName: file.name, file }
    }
    const files = (await Promise.all(entries.map((entry) => readEntryFiles(entry, owns)))).flat()
    const sourceName = entries.length === 1 ? entries[0]!.name : "dropped-skills"
    return { sourceName, files }
  }

  const payload = fileListPayload(event.dataTransfer)
  if (!payload?.files) return payload
  const files = Array.from(event.dataTransfer?.files ?? [])
  return {
    ...payload,
    files: await Promise.all(
      files.map(async (file) => ({
        path: file.webkitRelativePath || file.name,
        contentBase64: await fileToBase64(file),
      })),
    ),
  }
}

function isRemoteUrl(value: string): boolean {
  return /^https?:\/\//i.test(value)
}

// ── Extension Settings Panels ──

type ExtensionPanelMode = "skill" | "mcp"
interface ResourceNotice {
  key: string
  vars?: () => Record<string, string>
  tone: "success" | "error" | "warning"
  details?: string
  origin: "panel" | "skill-install" | "mcp-add"
  directory?: string
}

interface McpReadScope {
  directory: string
  authority: ApiAuthority
}

type McpStatusRead = McpReadScope & ({ status: "ready" } | { status: "failed"; error: unknown })

interface SkillReadStatus {
  pending: boolean
  failure?: { error: unknown }
}

type SkillLibraryRead = SkillInventoryScope & {
  inventory: SkillReadStatus
  discovery: SkillReadStatus & { issues?: SkillLoadIssue[] }
}

const MCP_STATUS_REFRESH_INTERVAL_MS = 1_000

function mcpReplySummary(cause: unknown): string {
  if (cause instanceof ApiError) return t("mcp.reply_http_error", { status: cause.status })
  return t("mcp.reply_unconfirmed")
}

interface FormSelectOption extends SelectFieldOption {}

function runPanelAction(label: string, action: () => void | Promise<void>): void {
  try {
    void Promise.resolve(action()).catch((error) => {
      reportError({
        id: `skill-panel-action:${label}`,
        title: t("common.error"),
        message: error instanceof Error ? error.message : String(error),
        details: formatErrorDetails(error),
      })
    })
  } catch (error) {
    reportError({
      id: `skill-panel-action:${label}`,
      title: t("common.error"),
      message: error instanceof Error ? error.message : String(error),
      details: formatErrorDetails(error),
    })
  }
}

type DirectoryProp = string | (() => string | undefined)

function SharedResourceManagementPanel(props: {
  mode: ExtensionPanelMode
  active?: boolean
  directory?: DirectoryProp
  onResourcesChanged?: () => void
  onOpenMcpAssignment?: (experience: ConversationExperience) => void
}) {
  const nativeCommands = getHostTransport().capabilities.nativeCommands
  const canOpenRemoteUrl = createMemo(() => nativeCommands["open-url"])
  const canPickSkillDirectory = createMemo(() => nativeCommands["workspace.pickDir"])
  const skillSourceOptions = (): FormSelectOption[] => [
    { value: "path", label: t("skill.source.path") },
    { value: "url", label: t("skill.source.url") },
    { value: "git", label: t("skill.source.git") },
  ]
  const marketNumber = (value: number) => new Intl.NumberFormat(localeTag()).format(value)
  const marketRiskLabel = (level: SkillMarketDetail["risk"]["level"]) => t(`skill.market_risk.${level}`)
  const skillPolicyOptions = (): FormSelectOption[] => [
    { value: "allow", label: t("skill.policy.allow") },
    { value: "deny", label: t("skill.policy.deny") },
  ]
  const mcpTypeOptions = (): FormSelectOption[] => [
    { value: "remote", label: t("mcp.type.remote") },
    { value: "local", label: t("mcp.type.local") },
  ]

  const mcpTransportOptions = (): FormSelectOption[] => [
    { value: "streamable-http", label: t("mcp.transport.streamable_http") },
    { value: "sse", label: t("mcp.transport.sse") },
  ]
  const mcpCredentialOptions = (): FormSelectOption[] => [
    { value: "none", label: t("mcp.credential.none") },
    { value: "query", label: t("mcp.credential.query") },
    { value: "bearer", label: t("mcp.credential.bearer") },
    { value: "header", label: t("mcp.credential.header") },
  ]
  const [notice, setNotice] = createSignal<ResourceNotice>()
  const [loading, setLoading] = createSignal(false)
  const [mcpStatusRead, setMcpStatusRead] = createSignal<McpStatusRead>()
  let mcpReadRequest: McpReadScope | undefined
  let mcpActionRequest: McpReadScope | undefined
  let mcpReadFeedback: HTMLDivElement | undefined
  let mcpStatusHeading: HTMLSpanElement | undefined
  const [skillDragActive, setSkillDragActive] = createSignal(false)
  const [skillRead, setSkillRead] = createSignal<SkillLibraryRead>()
  let skillReadRequest: SkillInventoryScope | undefined
  let skillReloadButton: HTMLButtonElement | undefined
  let skillInventoryFeedback: HTMLDivElement | undefined
  let skillDiscoveryFeedback: HTMLDivElement | undefined

  function setPanelNotice(key: string, options: Partial<Omit<ResourceNotice, "key">> = {}) {
    setNotice({
      key,
      vars: options.vars,
      tone: options.tone ?? "error",
      details: options.details,
      origin: options.origin ?? "panel",
      directory: options.directory,
    })
  }

  function setPanelError(
    error: unknown,
    key = props.mode === "skill" ? "skill.action_failed" : "mcp.action_failed",
    source: Pick<ResourceNotice, "origin" | "directory"> = { origin: "panel" },
  ) {
    setPanelNotice(key, { ...source, details: formatErrorDetails(error) })
  }

  function selectedDirectory(): string {
    if (props.directory === undefined) return activeDirectory().trim()
    const value = typeof props.directory === "function" ? props.directory() : props.directory
    return String(value || "").trim()
  }

  function currentDirectory(): string {
    const directory = selectedDirectory()
    configureApi({ directory })
    return directory
  }

  function sourceMatchesDirectory(directory: string): boolean {
    return selectedDirectory() === directory
  }

  const panelActive = createMemo(() => props.active === true)
  const skillPanelActive = createMemo(() => props.mode === "skill" && panelActive())
  const mcpPanelActive = createMemo(() => props.mode === "mcp" && panelActive())
  function ownsSkillScope(scope: SkillInventoryScope): boolean {
    return skillPanelActive() && selectedDirectory() === scope.directory && isApiAuthorityCurrent(scope.authority)
  }

  const currentSkillRead = createMemo(() => {
    const read = skillRead()
    return read && ownsSkillScope(read) ? read : undefined
  })
  const skillReadPending = () => !!(currentSkillRead()?.inventory.pending || currentSkillRead()?.discovery.pending)
  const skillReloadLabel = () => t(skillReadPending() ? "skill.reloading" : "common.reload")
  const skillInventoryCurrent = () => {
    const scope = appStore.skillInventoryScope
    return scope !== null && ownsSkillScope(scope)
  }
  const poolSkills = createMemo(() => (skillInventoryCurrent() ? (appStore.skills as SkillItem[]) : []))
  const [installedSkillQuery, setInstalledSkillQuery] = createSignal("")
  const [mountingSkillNames, setMountingSkillNames] = createSignal<Set<string>>(new Set())
  const matchingInstalledSkills = createMemo(() => {
    const skills = poolSkills()
    const query = installedSkillQuery().trim()
    return query
      ? skills.filter((skill) =>
          matchesSearchTerms(query, [
            skill.name,
            skill.description,
            (skill as SkillItem & { external_ecosystem?: string }).external_ecosystem,
            skill.compatibility,
          ]),
        )
      : skills
  })
  let installedSkillList: HTMLDivElement | undefined
  let installedSkillSearchInput: HTMLInputElement | undefined
  const installedSkillSearchHintID = "installed-skill-search-keyboard-hint"
  const hasInstalledSkillResults = () => matchingInstalledSkills().length > 0
  const hasInstalledSkillQuery = () => Boolean(installedSkillQuery().trim())
  const installedSkillNavigation = createSearchResultNavigation(() => {
    if (!hasInstalledSkillResults() || !installedSkillList) return []
    return Array.from(installedSkillList.querySelectorAll<HTMLElement>(".skill-installed-item > summary"))
  }, {
    returnToSearch: () => hasInstalledSkillQuery() ? installedSkillSearchInput : undefined,
    pageViewport: (action) => action.closest<HTMLElement>(".config-content"),
  })
  const mcp = createMemo(
    (): McpProjectStatusResponse => (mcpPanelActive() ? { ...appStore.mcp.project?.servers } : {}),
  )

  function ownsMcpScope(owner: McpReadScope): boolean {
    return mcpPanelActive() && isApiAuthorityCurrent(owner.authority) && sourceMatchesDirectory(owner.directory)
  }

  const mcpStatusCurrent = () => {
    const owner = mcpStatusRead()
    const scope = appStore.mcp.project?.scope
    return owner?.status === "ready" && ownsMcpScope(owner) && scope?.kind === "project" &&
      scope.directory === owner.directory && isApiAuthorityCurrent(scope.authority)
  }
  const mcpEntries = createMemo(() => mcpStatusCurrent() ? Object.entries(mcp()) : [])
  let mcpList: HTMLDivElement | undefined
  const canBrowseMcpActions = createMemo(() => mcpEntries().filter(([, connection]) => mcpConnectionAction(connection)).length > 1)
  const mcpConnectionNavigation = createSearchResultNavigation(
    () => Array.from(mcpList?.querySelectorAll<HTMLButtonElement>('[data-ui="mcp-connection-action"]:enabled') ?? []),
    {
      pageViewport: (action) => action.closest<HTMLElement>(".config-content"),
      pageRow: (action) => action.closest<HTMLElement>(".extension-settings-row"),
    },
  )
  const mcpReadFailure = createMemo(() => {
    const read = mcpStatusRead()
    return read?.status === "failed" && ownsMcpScope(read) ? read : undefined
  })

  async function refreshMcpStatus(options: { directory?: string; authority?: ApiAuthority; background?: boolean } = {}): Promise<McpProjectStatusResponse | undefined> {
    const directory = options.directory ?? currentDirectory()
    const owner = { directory, authority: options.authority ?? captureApiAuthority() }
    if (!directory || !ownsMcpScope(owner)) return
    if (options.background && mcpReadRequest && ownsMcpScope(mcpReadRequest)) return
    mcpReadRequest = owner
    const current = () => mcpReadRequest === owner && ownsMcpScope(owner)
    try {
      const status = await loadProjectMcpStatus({
        ...owner,
        isCurrentDirectory: (candidate) => candidate === directory && current(),
      })
      if (!current()) return
      if (mcpReadFailure() && mcpReadFeedback?.contains(document.activeElement)) {
        mcpStatusHeading?.focus({ preventScroll: true })
      }
      setMcpStatusRead({ ...owner, status: "ready" })
      return status
    } catch (error) {
      if (current()) setMcpStatusRead({ ...owner, status: "failed", error })
    } finally {
      if (mcpReadRequest === owner) mcpReadRequest = undefined
    }
  }

  async function readMcpStatusAfterMutation(
    owner: McpReadScope,
    current: () => boolean,
    write: () => Promise<void>,
    onReceipt?: () => void,
  ) {
    let receiptFailure: { cause: unknown } | undefined
    try {
      await write()
    } catch (error) {
      if (!current()) return
      if (!isUncertainMutationReceipt(error)) throw error
      receiptFailure = { cause: error }
    }
    if (!current()) return
    if (!receiptFailure) onReceipt?.()
    const status = await refreshMcpStatus(owner)
    if (current()) return { status, receiptFailure }
  }

  function notifyResourceChange() {
    props.onResourcesChanged?.()
  }

  async function refreshSkillLibrary(directory: string) {
    const owner = { directory, authority: captureApiAuthority() }
    if (!directory || !ownsSkillScope(owner)) return
    const previous = currentSkillRead()
    skillReadRequest = owner
    setSkillRead({
      ...owner,
      inventory: { ...previous?.inventory, pending: true },
      discovery: { ...previous?.discovery, pending: true },
    })
    const current = () => skillReadRequest === owner && ownsSkillScope(owner)
    const options = { ...owner, isCurrentDirectory: (candidate: string) => candidate === directory && current() }
    const returnFocus = (feedback?: HTMLDivElement) => {
      if (feedback?.isConnected && feedback.contains(document.activeElement)) {
        skillReloadButton?.focus({ preventScroll: true })
      }
    }
    const inventory = async () => {
      try {
        await loadInstalledSkills(options)
        if (!current()) return
        returnFocus(skillInventoryFeedback)
        setSkillRead((read) => read && { ...read, inventory: { pending: false } })
      } catch (error) {
        if (!current()) return
        setSkillRead((read) => read && { ...read, inventory: { pending: false, failure: { error } } })
      }
    }
    const discovery = async () => {
      try {
        const issues = await loadSkillIssues(options)
        if (!current()) return
        returnFocus(skillDiscoveryFeedback)
        setSkillRead((read) => read && { ...read, discovery: { pending: false, issues } })
      } catch (error) {
        if (!current()) return
        setSkillRead((read) => read && {
          ...read,
          discovery: { ...read.discovery, pending: false, failure: { error } },
        })
      }
    }
    await Promise.all([
      inventory(),
      discovery(),
      loadSkillMountMatrix(options).catch(() => undefined),
    ])
    if (skillReadRequest === owner) skillReadRequest = undefined
  }

  const externalMcpReport = createMemo(() =>
    mcpPanelActive() ? currentExternalMcpDiscoveryReport(selectedDirectory()) : null,
  )
  const externalMcpItems = createMemo(() => externalMcpReport()?.items ?? [])
  const actionableExternalMcpItems = createMemo(() =>
    externalMcpItems().filter((item) => item.status === "importable" || item.status === "name_conflict"),
  )

  function isSkillMountedInActiveSquad(skillName: string): boolean {
    return Boolean(appStore.skillMounts?.projected_skill_names?.includes(skillName))
  }

  async function handleMountSkillToActiveSquad(item: SkillItem) {
    const owner = skillScope()
    if (!owner) return
    const { directory } = owner
    if (!directory || mountingSkillNames().has(item.name)) return
    setMountingSkillNames((prev) => new Set(prev).add(item.name))
    setNotice(undefined)
    try {
      const matrix = await batchMountSkillToSquad(
        { skillName: item.name, override: true },
        { ...owner, isCurrentDirectory: () => skillScope() === owner },
      )
      if (skillScope() === owner) {
        setPanelNotice("skill.mount_to_squad_success", {
          tone: "success",
          vars: () => ({ name: item.name, squad: matrix.active_profile }),
        })
        notifyResourceChange()
      }
    } catch (error) {
      if (skillScope() === owner) setPanelError(error)
    } finally {
      if (skillScope() === owner) setMountingSkillNames((prev) => {
        const next = new Set(prev)
        next.delete(item.name)
        return next
      })
    }
  }

  async function handleImportDiscoveredMcp(items: readonly ExternalMcpDiscoveryItem[]) {
    if (items.length === 0) return
    const directory = currentDirectory()
    const owner = { directory, authority: captureApiAuthority() }
    setNotice(undefined)
    const result = await importDiscoveredExternalMcp({
      ...owner,
      targetScope: directory ? "project" : "global",
      items: items.map((item) => ({
        targetID: item.id,
        ...(item.status === "name_conflict" ? { targetName: item.suggestedTargetName } : {}),
      })),
    })
    if (result && result.imported.length > 0 && ownsMcpScope(owner)) {
      setPanelNotice("mcp.discovery.import_success", {
        tone: "success",
        vars: () => ({
          count: String(result.imported.length),
          names: result.imported.map((entry) => entry.name).join(", "),
        }),
      })
      notifyResourceChange()
    }
  }

  async function reloadCurrentPanel(options: { directory?: string } = {}) {
    const directory = options.directory ?? currentDirectory()
    if (props.mode === "skill") {
      await refreshSkillLibrary(directory)
      return
    }
    if (!directory) {
      setLoading(false)
      setNotice(undefined)
      return
    }
    setLoading(true)
    setNotice(undefined)
    const owner = { directory, authority: captureApiAuthority() }
    void scanExternalMcp({ directory, authority: owner.authority })
    try {
      await refreshMcpStatus({ directory })
    } catch (e) {
      if (ownsMcpScope(owner)) setPanelError(e)
    } finally {
      if (ownsMcpScope(owner)) setLoading(false)
    }
  }

  let disposed = false
  onCleanup(() => { disposed = true })
  const skillOwner = createMemo(() => skillPanelActive()
    ? Object.freeze({ directory: selectedDirectory(), authority: captureApiAuthority() })
    : undefined)

  const skillScope = () => disposed ? undefined : skillOwner()

  async function handleRemoveSkill(source: string, kind: string, name: string) {
    const owner = skillScope()
    if (!owner) return
    const { directory } = owner
    if (!directory) {
      setPanelNotice("workspace.no_directory", { tone: "warning" })
      return
    }
    if (!(await nativeConfirm(t("skill.delete_confirm", { name }), { okTone: "danger" }))) return
    if (skillScope() !== owner) return
    try {
      await deleteSkill(source, kind, owner)
      if (skillScope() !== owner) return
      await reloadCurrentPanel({ directory })
      if (skillScope() === owner) notifyResourceChange()
    } catch (e) {
      if (skillScope() === owner) setPanelError(e)
    }
  }

  async function handleUpdateSkill(item: SkillItem, source: SkillUpdateSource) {
    const owner = skillScope()
    if (!owner) return
    const { directory } = owner
    if (!directory) {
      setPanelNotice("workspace.no_directory", { tone: "warning" })
      return
    }
    setLoading(true)
    setNotice(undefined)
    try {
      const result = await updateSkill(item.name, source, owner)
      if (skillScope() !== owner) return
      await reloadCurrentPanel({ directory })
      if (skillScope() === owner) {
        notifyResourceChange()
        setPanelNotice("skill.update_success", {
          vars: () => ({ name: result.name, version: result.version || t("skill.builtin") }),
          tone: "success",
        })
      }
    } catch (e) {
      if (skillScope() === owner) setPanelError(e)
    } finally {
      if (skillScope() === owner) setLoading(false)
    }
  }

  // A remote skill still opens as a link; a local one is revealed by whatever
  // this host supports, so the button has to say which of the two it will do.
  function skillOpenLabel(location: string): string {
    return isRemoteUrl(location) ? t("skill.open_button_title") : t(pathRevealLabelKey())
  }

  async function handleOpenSkill(location: string) {
    if (isRemoteUrl(location)) {
      if (!canOpenRemoteUrl()) return
      try {
        const opened = await nativeOpen(location)
        if (!opened) throw new Error("native open returned false")
      } catch (e) {
        setPanelError(e, "skill.open_failed")
      }
      return
    }
    try {
      const outcome = await revealPath(location)
      const notice = pathRevealNoticeKey(outcome)
      if (notice) setPanelNotice(notice, { vars: () => ({ path: location }), tone: "success" })
    } catch (e) {
      setPanelError(pathRevealFailureText(e))
    }
  }

  async function handleDeleteAllMcp(trigger: HTMLButtonElement) {
    if (loading() || mcpActionRequest) return
    const directory = currentDirectory()
    if (!directory) return
    const names = mcpEntries().map(([name]) => name)
    if (names.length === 0) return
    const owner = { directory, authority: captureApiAuthority() }
    mcpActionRequest = owner
    const current = () => mcpActionRequest === owner && ownsMcpScope(owner)
    const ownsConfirmation = () => current() && !loading() && trigger.isConnected
    const count = new Intl.NumberFormat(localeTag()).format(names.length)
    const message = [
      t("mcp.delete_all_confirm"),
      "",
      t("mcp.delete_all_project"),
      directory,
      "",
      t("mcp.delete_all_targets", { count }),
      ...names.map((name) => JSON.stringify(name)),
    ].join("\n")
    try {
      const decision = await showAppDialog({
        title: t("mcp.delete_all_title"),
        message,
        kind: "warning",
        cancel: true,
        okTone: "danger",
        okLabel: t("mcp.delete_all_title"),
        openingGuard: ownsConfirmation,
        returnFocusTarget: () => {
          if (!ownsMcpScope(owner) || !trigger.isConnected) return null
          return loading() || mcpEntries().length === 0 ? mcpStatusHeading ?? null : trigger
        },
      })
      if (!decision.confirmed || !ownsConfirmation()) return
      setLoading(true)
      setNotice(undefined)
      const observation = await readMcpStatusAfterMutation(owner, current, () => deleteAllMcp({ ...owner, names }))
      if (!observation || !current()) return
      const { status, receiptFailure } = observation
      if (receiptFailure) {
        if (status) {
          const remaining = names.filter((name) => Object.hasOwn(status, name))
          setPanelNotice(remaining.length ? "mcp.delete_targets_still_listed" : "mcp.delete_targets_absent", {
            tone: "warning",
            vars: () => ({
              reply: mcpReplySummary(receiptFailure.cause),
              directory,
              count: new Intl.NumberFormat(localeTag()).format(names.length),
              remaining: new Intl.ListFormat(localeTag()).format(remaining.map((name) => JSON.stringify(name))),
            }),
            details: formatErrorDetails(receiptFailure.cause),
          })
        } else {
          const reason = mcpReadFailure()?.error ?? new Error("Current project MCP status was unavailable.")
          setPanelNotice("mcp.delete_targets_unconfirmed", {
            tone: "warning",
            vars: () => ({ reply: mcpReplySummary(receiptFailure.cause), directory }),
            details: formatErrorDetails(new AggregateError(
              [receiptFailure.cause, reason],
              "The project MCP deletion reply and state could not be read",
            )),
          })
        }
      }
      if (status && Object.keys(status).length === 0 && document.activeElement === trigger) {
        mcpStatusHeading?.focus({ preventScroll: true })
      }
      if (!receiptFailure || status) notifyResourceChange()
    } catch (e) {
      if (current()) setPanelError(e)
    } finally {
      if (current()) {
        mcpActionRequest = undefined
        setLoading(false)
      }
    }
  }

  async function reportMcpConnectionError(error: unknown, name: string, owner: McpReadScope, current: () => boolean) {
    if (!current()) return
    const configurationChanged = isMcpConnectionConfigurationChanged(error, name)
    if (configurationChanged) {
      const status = await refreshMcpStatus(owner)
      if (!current()) return
      if (status) notifyResourceChange()
    }
    setPanelError(error, configurationChanged ? "mcp.connection_configuration_changed" : undefined)
  }

  async function handleMcpConnection(name: string, disconnect: boolean) {
    if (loading() || mcpActionRequest) return
    const directory = currentDirectory()
    if (!directory) return
    const owner = { directory, authority: captureApiAuthority() }
    mcpActionRequest = owner
    const current = () => mcpActionRequest === owner && ownsMcpScope(owner)
    setLoading(true)
    setNotice(undefined)
    try {
      const observation = await readMcpStatusAfterMutation(owner, current, async () => {
        await (disconnect ? disconnectMcp(name, owner) : connectMcp(name, owner))
      })
      if (!observation || !current()) return
      const { status, receiptFailure } = observation
      if (receiptFailure) {
        const observed = status && Object.hasOwn(status, name) ? status[name] : undefined
        if (observed && isMcpConnectionStatus(observed.status)) {
          setPanelNotice("mcp.connection_state_observed", {
            tone: observed.status === (disconnect ? "disabled" : "connected") ? "success" : "warning",
            vars: () => ({
              reply: mcpReplySummary(receiptFailure.cause),
              name,
              directory,
              status: mcpConnectionStatusLabel(observed.status, observed),
            }),
            details: formatErrorDetails(receiptFailure.cause),
          })
        } else {
          const reason = mcpReadFailure()?.error ?? new Error(`Current project MCP status did not identify ${name}.`)
          setPanelNotice("mcp.connection_state_unconfirmed", {
            tone: "warning",
            vars: () => ({ reply: mcpReplySummary(receiptFailure.cause), name, directory }),
            details: formatErrorDetails(new AggregateError([receiptFailure.cause, reason], "MCP connection state could not be read")),
          })
        }
      }
      if (status) notifyResourceChange()
    } catch (error) {
      await reportMcpConnectionError(error, name, owner, current)
    } finally {
      if (current()) {
        mcpActionRequest = undefined
        setLoading(false)
      }
    }
  }

  async function handleMcpAuthorization(name: string, displayName: string, trigger: HTMLButtonElement) {
    if (loading() || mcpActionRequest) return
    const directory = currentDirectory()
    if (!directory) return
    const owner = { directory, authority: captureApiAuthority() }
    mcpActionRequest = owner
    const current = () => mcpActionRequest === owner && ownsMcpScope(owner)
    setLoading(true)
    setNotice(undefined)
    try {
      const authorization = await startMcpAuthorization(name, owner)
      if (!current()) return
      if (authorization.kind === "connected") {
        if (await refreshMcpStatus(owner)) notifyResourceChange()
        return
      }
      setLoading(false)
      const canOpen = () => current() && mcpStatusCurrent() && mcp()[name]?.status === "needs_auth"
      await showAppDialog({
        title: t("mcp.authorize_server", { name: displayName }),
        message: t("mcp.authorization_body", { directory }),
        okLabel: t("llm.auth_open_page"),
        cancel: true,
        openingGuard: canOpen,
        returnFocusTarget: () => current() && trigger.isConnected ? trigger : null,
        onConfirm: async () => {
          if (!canOpen()) throw new Error(t("mcp.authorization_scope_changed"))
          if (!await nativeOpen(authorization.url)) throw new Error(t("llm.auth_open_failed"))
        },
        confirmErrorSummary: () => t(canOpen() ? "llm.auth_open_failed" : "mcp.authorization_scope_changed"),
      })
    } catch (error) {
      await reportMcpConnectionError(error, name, owner, current)
    } finally {
      if (current()) {
        mcpActionRequest = undefined
        setLoading(false)
      }
    }
  }

  // ── Add Skill inline form ──

  const [showAddSkill, setShowAddSkill] = createSignal(false)
  const [skillInstallRequest, setSkillInstallRequest] = createSignal<{ directory: string; authority: ApiAuthority }>()
  const skillInstallPending = () => skillInstallRequest() !== undefined
  let skillInstallTrigger: HTMLButtonElement | undefined
  let skillInstallForm: HTMLFormElement | undefined
  const [skillForm, setSkillForm] = createStore({
    type: "path" as "path" | "url" | "git",
    value: "",
    policy: "allow" as "allow" | "deny",
  })
  const [marketQuery, setMarketQuery] = createSignal("")
  const [marketSearchResult, setMarketSearchResult] = createSignal<{ query: string; items: SkillMarketCandidate[] }>()
  const [marketDetail, setMarketDetail] = createSignal<SkillMarketDetail>()
  const [marketPolicy, setMarketPolicy] = createSignal<"allow" | "deny">("deny")
  const [marketLoading, setMarketLoading] = createSignal(false)
  let searchSequence = 0
  let detailSequence = 0
  function resetMarket() {
    ++searchSequence
    ++detailSequence
    setMarketLoading(false)
    setMarketSearchResult(undefined)
    setMarketDetail(undefined)
  }

  function clearSkillInstallNotice() {
    setNotice((current) => current?.origin === "skill-install" ? undefined : current)
  }

  function closeSkillInstallForm(restoreFocus: boolean) {
    const hadFocus = restoreFocus && skillInstallForm?.contains(document.activeElement)
    clearSkillInstallNotice()
    setShowAddSkill(false)
    if (hadFocus) {
      queueMicrotask(() => {
        if (!showAddSkill() && skillInstallTrigger?.isConnected && document.activeElement === document.body) {
          skillInstallTrigger.focus({ preventScroll: true })
        }
      })
    }
  }

  createEffect(on(
    () => skillPanelActive() ? [selectedDirectory(), captureApiAuthority().revision] : undefined,
    () => {
      resetMarket()
      setMountingSkillNames(new Set<string>())
      setLoading(false)
      setSkillInstallRequest(undefined)
      closeSkillInstallForm(false)
      setSkillDragActive(false)
    },
    { defer: true },
  ))
  onCleanup(() => {
    ++searchSequence
    ++detailSequence
    setSkillInstallRequest(undefined)
  })

  async function handleMarketSearch() {
    const owner = skillScope()
    const query = marketQuery().trim()
    if (!owner || query.length < 2) return
    resetMarket()
    const sequence = searchSequence
    const owns = () => sequence === searchSequence && skillScope() === owner
    setMarketLoading(true)
    setNotice(undefined)
    try {
      const items = await searchSkillMarket(query, owner.authority)
      if (owns()) setMarketSearchResult({ query, items })
    } catch (error) {
      if (owns()) setPanelError(error)
    } finally {
      if (owns()) setMarketLoading(false)
    }
  }

  async function handleMarketInspect(candidate: SkillMarketCandidate) {
    const owner = skillScope()
    if (!owner) return
    const sequence = ++detailSequence
    const owns = () => sequence === detailSequence && skillScope() === owner
    setMarketLoading(true)
    setNotice(undefined)
    setMarketDetail(undefined)
    try {
      const detail = await inspectSkillMarket(candidate.id, owner.authority)
      if (!owns()) return
      setMarketDetail(detail)
      setMarketPolicy(detail.recommended_policy)
    } catch (error) {
      if (owns()) setPanelError(error)
    } finally {
      if (owns()) setMarketLoading(false)
    }
  }

  async function handleMarketInstall(detail: SkillMarketDetail) {
    const owner = skillScope()
    if (!owner || marketDetail() !== detail) return
    const { directory, authority } = owner
    const { id, hash } = detail
    const policy = marketPolicy()
    const sequence = ++detailSequence
    const owns = () => sequence === detailSequence && skillScope() === owner
    const approved = await nativeConfirm(
      t("skill.market_install_confirm", {
        name: detail.name,
        source: detail.repository,
        hash,
        risk: marketRiskLabel(detail.risk.level),
        policy: t(`skill.policy.${policy}`),
      }),
    )
    if (!approved || !owns() || marketDetail() !== detail) return
    setMarketLoading(true)
    setNotice(undefined)
    try {
      const installed = await installSkillMarket(id, hash, policy, authority)
      if (!owns()) return
      if (directory) await reloadCurrentPanel({ directory })
      if (!owns()) return
      setPanelNotice("skill.market_install_success", { vars: () => ({ name: installed.name }), tone: "success" })
      setMarketDetail({ ...detail, installed: true })
      setMarketSearchResult((result) => {
        if (!result) return
        return {
          ...result,
          items: result.items.map((item) => (item.id === detail.id ? { ...item, installed: true } : item)),
        }
      })
      notifyResourceChange()
    } catch (error) {
      if (owns()) setPanelError(error)
    } finally {
      if (owns()) setMarketLoading(false)
    }
  }

  async function handleAddSkill() {
    if (!showAddSkill() || skillInstallPending()) return
    const value = skillForm.value.trim()
    if (!value) return
    const directory = currentDirectory()
    if (!directory) {
      setPanelNotice("workspace.no_directory", { tone: "warning" })
      return
    }
    const request = { directory, authority: captureApiAuthority() }
    const owns = () => skillInstallRequest() === request && skillPanelActive() &&
      selectedDirectory() === directory && isApiAuthorityCurrent(request.authority)
    setSkillInstallRequest(request)
    clearSkillInstallNotice()
    try {
      await installSkill(skillForm.type, value, skillForm.policy, {
        ...request,
        isCurrentDirectory: (candidate) => candidate === directory && owns(),
      })
      if (!owns()) return
      setSkillForm({ type: "path", value: "", policy: "allow" })
      closeSkillInstallForm(true)
      await reloadCurrentPanel({ directory })
      if (owns()) notifyResourceChange()
    } catch (e) {
      if (owns()) setPanelError(e, undefined, { origin: "skill-install", directory })
    } finally {
      if (skillInstallRequest() === request) setSkillInstallRequest(undefined)
    }
  }

  async function handleDroppedSkillDrop(event: DragEvent) {
    const owner = skillScope()
    if (!owner) return
    const { directory } = owner
    const policy = skillForm.policy
    const owns = () => skillScope() === owner
    if (!directory) {
      setPanelNotice("workspace.no_directory", { tone: "warning" })
      return
    }
    try {
      const payload = await droppedSkillPayload(event, owns)
      if (!payload || !owns()) return
      const approved = await nativeConfirm(t("skill.drop_confirm", {
        name: payload.sourceName, policy: t(`skill.policy.${policy}`),
      }))
      if (!approved || !owns()) return
      setLoading(true)
      setNotice(undefined)
      const archive = payload.archive && await fileToBase64(payload.archive)
      if (!owns()) return
      const content = payload.file && await payload.file.text()
      if (!owns()) return
      const imported = payload.archive && archive !== undefined
        ? await importSkillArchive(payload.archive.name, archive, policy, owner)
        : payload.files
          ? await importSkillPackage(payload.sourceName, payload.files, policy, owner)
          : payload.file && content !== undefined
            ? await importSkillFile(payload.file.name, content, policy, owner)
            : undefined
      if (!imported || !owns()) return
      const installedNames = imported.names?.length ? imported.names.join(", ") : imported.name
      setPanelNotice("skill.drop_success", { vars: () => ({ name: installedNames }), tone: "success" })
      await reloadCurrentPanel({ directory })
      if (owns()) notifyResourceChange()
    } catch (e) {
      if (owns()) setPanelError(e)
    } finally {
      if (owns()) {
        setSkillDragActive(false)
        setLoading(false)
      }
    }
  }

  async function handleBrowseFolder() {
    if (!canPickSkillDirectory()) return
    try {
      const selected = await pickDirectory()
      if (selected) {
        setSkillForm("value", selected)
      }
    } catch (e) {
      setPanelError(e, "skill.pick_folder_failed")
    }
  }

  async function handleReloadSkills() {
    if (skillReadPending() || !selectedDirectory()) return
    await reloadCurrentPanel()
  }

  createEffect(on(
    () => skillPanelActive() ? [selectedDirectory(), captureApiAuthority().revision] as const : undefined,
    (scope) => {
      setInstalledSkillQuery("")
      if (!scope?.[0]) return
      void refreshSkillLibrary(currentDirectory())
      onCleanup(() => {
        skillReadRequest = undefined
        setSkillRead(undefined)
      })
    },
  ))

  createEffect(() => {
    if (props.mode !== "mcp" || props.active !== true) return
    const directory = currentDirectory()
    captureApiAuthority().revision
    if (!directory) {
      void reloadCurrentPanel({ directory })
      return
    }

    const refresh = () => void refreshMcpStatus({ directory, background: true })
    void reloadCurrentPanel({ directory })
    const interval = createVisibilityInterval(refresh, MCP_STATUS_REFRESH_INTERVAL_MS, {
      onVisible: refresh,
    })
    interval.start()

    onCleanup(() => {
      interval.dispose()
      mcpReadRequest = undefined
      mcpActionRequest = undefined
    })
  })

  let skillProjectScopeTrigger: HTMLElement | undefined
  const skillProjectPicker = createSettingsProjectFolderPicker({
    directory: selectedDirectory,
    projectScopeTrigger: () => skillProjectScopeTrigger,
    active: skillPanelActive,
  })

  // ── Add MCP inline form ──

  let mcpProjectScopeTrigger: HTMLElement | undefined
  const mcpProjectPicker = createSettingsProjectFolderPicker({
    directory: selectedDirectory,
    projectScopeTrigger: () => mcpProjectScopeTrigger,
    active: mcpPanelActive,
  })

  const [showAddMcp, setShowAddMcp] = createSignal(false)
  const mcpAddFormID = createUniqueId()
  let mcpAddTrigger: HTMLButtonElement | undefined
  let mcpAddNameInput: HTMLInputElement | undefined
  const initialMcpForm = {
    name: "",
    type: "remote" as "remote" | "local",
    transport: "streamable-http" as RemoteMcpTransport,
    url: "",
    credentialType: "none" as RemoteMcpCredentialType,
    credentialName: "",
    credentialSecret: "",
    command: "",
    args: "",
  }
  const [mcpForm, setMcpForm] = createStore({ ...initialMcpForm })
  const [mcpDraftError, setMcpDraftError] = createSignal<
    { field: "remote-url" } | { field: "args"; quote: McpArgumentQuoteError["quote"] }
  >()
  let mcpRemoteUrlInput: HTMLInputElement | undefined
  let mcpArgumentsInput: HTMLInputElement | undefined
  const mcpArgsError = () => {
    const error = mcpDraftError()
    return error?.field === "args" ? error : undefined
  }
  const mcpDraftValid = () => {
    if (!mcpForm.name.trim()) return false
    if (mcpForm.type === "local") return Boolean(mcpForm.command.trim())
    if (!mcpForm.url.trim()) return false
    if (mcpForm.credentialType === "none") return true
    return Boolean(mcpForm.credentialSecret.trim()) &&
      (mcpForm.credentialType === "bearer" || Boolean(mcpForm.credentialName.trim()))
  }

  function dismissMcpAddForm() {
    mcpAddTrigger?.focus()
    setShowAddMcp(false)
  }

  function toggleMcpAddForm() {
    if (loading()) return
    if (showAddMcp()) {
      dismissMcpAddForm()
      return
    }

    const directory = selectedDirectory()
    const authority = captureApiAuthority()
    const previousFocus = document.activeElement
    setShowAddMcp(true)
    queueMicrotask(() => {
      if (!mcpPanelActive() || !showAddMcp() || selectedDirectory() !== directory || !isApiAuthorityCurrent(authority)) return
      if (document.activeElement === previousFocus && mcpAddNameInput?.isConnected) mcpAddNameInput.focus()
    })
  }

  function closeAndClearMcpForm() {
    setShowAddMcp(false)
    setMcpForm(initialMcpForm)
    setMcpDraftError(undefined)
  }

  createEffect(on(
    () => mcpPanelActive() ? [selectedDirectory(), captureApiAuthority().revision] as const : undefined,
    closeAndClearMcpForm,
    { defer: true },
  ))

  async function handleAddMcp() {
    if (loading() || !mcpDraftValid()) return
    if (mcpForm.type === "remote" && mcpRemoteUrlInput?.validity.typeMismatch) {
      setMcpDraftError({ field: "remote-url" })
      mcpRemoteUrlInput.focus()
      return
    }
    const directory = currentDirectory()
    if (!directory) return
    const owner = { directory, authority: captureApiAuthority() }
    const submitted = { ...mcpForm }
    const noticeOwner = { origin: "mcp-add" as const, directory }
    mcpActionRequest = owner
    const current = () => mcpActionRequest === owner && ownsMcpScope(owner)
    setLoading(true)
    setNotice(undefined)
    try {
      const request = buildMcpAddRequest(
        submitted.type === "remote"
          ? {
              name: submitted.name,
              type: "remote",
              transport: submitted.transport,
              url: submitted.url,
              credentialType: submitted.credentialType,
              credentialName: submitted.credentialName,
              credentialSecret: submitted.credentialSecret,
            }
          : {
              name: submitted.name,
              type: "local",
              command: submitted.command,
              args: submitted.args,
            },
      )
      const { name } = request
      const shownName = displayMcpName(name)
      const observation = await readMcpStatusAfterMutation(owner, current, () => addMcpServer(request, owner), () => {
        const draftMatches = Object.entries(submitted).every(([key, value]) => mcpForm[key as keyof typeof submitted] === value)
        if (draftMatches) {
          closeAndClearMcpForm()
        } else {
          setPanelNotice("mcp.earlier_add_saved", {
            ...noticeOwner,
            tone: "success",
            vars: () => ({ name: shownName }),
          })
        }
      })
      if (!observation || !current()) return
      const { status, receiptFailure } = observation
      if (receiptFailure) {
        if (status) {
          const observed = Object.hasOwn(status, name) ? status[name] : undefined
          setPanelNotice(observed ? "mcp.connection_state_observed" : "mcp.add_state_absent", {
            ...noticeOwner,
            tone: "warning",
            vars: () => ({
              reply: mcpReplySummary(receiptFailure.cause),
              name: shownName,
              directory,
              status: observed
                ? mcpConnectionStatusLabel(observed.status, observed)
                : "",
            }),
            details: formatErrorDetails(receiptFailure.cause),
          })
        } else {
          const reason = mcpReadFailure()?.error ?? new Error("Current project MCP status was unavailable.")
          setPanelNotice("mcp.add_state_unconfirmed", {
            ...noticeOwner,
            tone: "warning",
            vars: () => ({ reply: mcpReplySummary(receiptFailure.cause), name: shownName, directory }),
            details: formatErrorDetails(new AggregateError(
              [receiptFailure.cause, reason],
              "The project MCP add reply and state could not be read",
            )),
          })
        }
      }
      if (!receiptFailure || status) notifyResourceChange()
    } catch (e) {
      if (!current()) return
      if (e instanceof McpArgumentQuoteError) {
        setMcpDraftError({ field: "args", quote: e.quote })
        mcpArgumentsInput?.focus()
      } else {
        const key = isMcpConfigurationProjectionError(e) ? "mcp.configuration_projection_changed" : undefined
        setPanelError(e, key, noticeOwner)
      }
    } finally {
      if (current()) {
        mcpActionRequest = undefined
        setLoading(false)
      }
    }
  }

  function noticeLocation(): ResourceNotice["origin"] {
    const origin = notice()?.origin
    if (origin === "skill-install") return origin
    if (origin === "mcp-add" && showAddMcp()) return origin
    return "panel"
  }

  function renderNotice(location: ResourceNotice["origin"]) {
    return (
      <Show when={noticeLocation() === location ? notice() : undefined}>
        {(current) => {
          let element: HTMLDivElement | undefined
          createEffect(() => {
            const value = current()
            const directory = value.directory
            if (location === "panel" || !panelActive() || directory === undefined) return
            if (location === "mcp-add" && value.tone !== "error") return
            queueMicrotask(() => {
              if (
                element?.isConnected &&
                notice() === value &&
                noticeLocation() === location &&
                panelActive() &&
                sourceMatchesDirectory(directory)
              ) {
                element.scrollIntoView({ block: "nearest" })
              }
            })
          })
          return (
            <Feedback
              ref={(value) => (element = value)}
              tone={current().tone}
              details={current().details}
              data-ui={`${props.mode}-capability-notice`}
              actions={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  title={t("common.dismiss")}
                  aria-label={t("common.dismiss")}
                  onClick={() => setNotice(undefined)}
                >
                  {t("common.dismiss")}
                </Button>
              }
            >
              {t(current().key, current().vars?.())}
            </Feedback>
          )
        }}
      </Show>
    )
  }

  return (
    <>
      <Show when={loading() && props.mode !== "mcp"}>
        <div class="loading-hint">{t("common.loading")}</div>
      </Show>

      {renderNotice("panel")}

      {/* ── Skill Market ── */}
      <Show when={skillPanelActive()}>
        <SettingsGroup
          class="extension-settings-group skill-market-group"
          title={t("skill.market_title")}
          description={t("skill.market_intro")}
          contentInset
          actions={<Badge tone="neutral">skills.sh</Badge>}
        >
          <div class="extension-settings-body">
            <form
              class="skill-market-search"
              onSubmit={(event) => {
                event.preventDefault()
                void handleMarketSearch()
              }}
            >
              <TextField.Root as="label">
                <TextField.Label>{t("skill.market_query")}</TextField.Label>
                <TextField.Input
                  type="search"
                  value={marketQuery()}
                  placeholder={t("skill.market_query_placeholder")}
                  onInput={(event) => { resetMarket(); setMarketQuery(event.currentTarget.value) }}
                />
              </TextField.Root>
              <div class="dialog-actions compact">
                <Button
                  type="submit"
                  variant="solid"
                  size="md"
                  tone="accent"
                  disabled={marketLoading() || marketQuery().trim().length < 2}
                >
                  {marketLoading() ? t("common.loading") : t("common.search")}
                </Button>
              </div>
            </form>

            <Show when={marketDetail()}>
              {(selected) => (
                <SettingsDetailSection
                  class="skill-market-detail"
                  title={selected().name}
                  description={selected().description}
                  actions={
                    <Badge
                      tone={
                        selected().risk.level === "high" ? "bad" : selected().risk.level === "medium" ? "warn" : "ok"
                      }
                    >
                      {t("skill.market_risk", { risk: marketRiskLabel(selected().risk.level) })}
                    </Badge>
                  }
                >
                  <SettingsRow
                    title={t("skill.market_source")}
                    desc={<code class="skill-market-code">{selected().repository}</code>}
                  />
                  <SettingsRow
                    title={t("skill.market_hash")}
                    desc={<code class="skill-market-code">{selected().hash}</code>}
                  />
                  <SettingsRow
                    title={t("skill.market_files")}
                    desc={
                      <div class="skill-market-file-list">
                        <For each={selected().files}>
                          {(file) => (
                            <span class="skill-market-file-chip">
                              <code>{file.path}</code>
                              <small>{marketNumber(file.size)} B</small>
                            </span>
                          )}
                        </For>
                      </div>
                    }
                  />
                  <SettingsRow
                    title={t("skill.policy")}
                    actions={
                      <SelectField<FormSelectOption>
                        value={marketPolicy()}
                        options={skillPolicyOptions()}
                        ariaLabel={t("skill.policy")}
                        onChange={(value) => setMarketPolicy(value as "allow" | "deny")}
                        optionData={(option) => ({ "data-value": option.value })}
                      />
                    }
                  />
                  <div class="dialog-actions compact skill-market-detail-actions">
                    <Button
                      type="button"
                      variant="outline"
                      size="md"
                      tone="neutral"
                      disabled={marketLoading()}
                      onClick={() => setMarketDetail(undefined)}
                    >
                      {t("common.close")}
                    </Button>
                    <Button
                      type="button"
                      variant="solid"
                      size="md"
                      tone="accent"
                      disabled={marketLoading() || selected().installed}
                      onClick={() => void handleMarketInstall(selected())}
                    >
                      {selected().installed ? t("common.loaded") : t("skill.market_install")}
                    </Button>
                  </div>
                </SettingsDetailSection>
              )}
            </Show>

            <Show when={marketSearchResult()}>
              {(result) => (
                <SettingsDetailSection
                  class="extension-list skill-market-results"
                  title={t("skill.market_results")}
                  actions={<Badge tone="neutral">{marketNumber(result().items.length)}</Badge>}
                >
                  <For
                    each={result().items}
                    fallback={<SettingsEmpty>{t("skill.market_no_results", { query: result().query })}</SettingsEmpty>}
                  >
                    {(candidate) => (
                      <SettingsRow
                        class="extension-settings-row skill-market-result-row"
                        align="center"
                        leading={
                          <span class="skill-market-mark" aria-hidden="true">
                            {candidate.name.slice(0, 1).toUpperCase()}
                          </span>
                        }
                        title={candidate.name}
                        desc={<code class="skill-market-code">{candidate.source}</code>}
                        meta={
                          <small>
                            {t("skill.market_installs", { count: marketNumber(candidate.installs) })}
                            <Show when={candidate.source_type === "well-known"}>
                              {" · "}{t("skill.market_review_unavailable")}
                            </Show>
                          </small>
                        }
                        interactive
                        actions={
                          <div class="extension-settings-actions">
                            <Show when={candidate.installed}>
                              <Badge tone="ok">{t("common.loaded")}</Badge>
                            </Show>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              tone="neutral"
                              disabled={marketLoading() || candidate.source_type === "well-known"}
                              title={candidate.source_type === "well-known" ? t("skill.market_review_unavailable") : undefined}
                              onClick={() => void handleMarketInspect(candidate)}
                            >
                              {t("skill.market_review")}
                            </Button>
                          </div>
                        }
                      />
                    )}
                  </For>
                </SettingsDetailSection>
              )}
            </Show>
          </div>
        </SettingsGroup>
      </Show>

      {/* ── Installed Skills ── */}
      <Show when={skillPanelActive() && selectedDirectory()} fallback={
        <Show when={skillPanelActive()}>
          <SettingsGroup
            class="extension-settings-group"
            title={t("skill.installed_title")}
            onDragOver={(event) => {
              event.preventDefault()
              if (event.dataTransfer) event.dataTransfer.dropEffect = "none"
            }}
            onDrop={(event) => event.preventDefault()}
          >
            <Feedback tone="info" actions={<SettingsProjectFolderButton picker={skillProjectPicker} primary />}>
              {t("skill.workspace_required")}
            </Feedback>
          </SettingsGroup>
        </Show>
      }>
        <SettingsGroup
          class="extension-settings-group"
          data-skill-drop-active={skillDragActive() ? "true" : "false"}
          title={t("skill.installed_title")}
          description={
            <Show when={selectedDirectory()} keyed>
              {(directory) => (
                <SettingsProjectScope
                  directory={directory}
                  triggerRef={(element) => (skillProjectScopeTrigger = element)}
                />
              )}
            </Show>
          }
          actions={
            <div class="extension-settings-actions">
              <Button
                type="button"
                variant="solid"
                size="sm"
                tone="accent"
                data-ui="tool-panel-action"
                title={t("skill.install")}
                aria-label={t("skill.install")}
                aria-expanded={showAddSkill()}
                aria-disabled={skillInstallPending() || undefined}
                ref={(element) => (skillInstallTrigger = element)}
                onClick={() => {
                  if (skillInstallPending()) return
                  if (showAddSkill()) closeSkillInstallForm(true)
                  else setShowAddSkill(true)
                }}
              >
                <Icon name="plus" />
                <span class="tool-panel-action-label">{t("skill.install")}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                data-ui="tool-panel-action"
                title={skillReloadLabel()}
                aria-label={skillReloadLabel()}
                aria-disabled={skillReadPending() || undefined}
                aria-busy={skillReadPending() || undefined}
                ref={skillReloadButton}
                onClick={() => runPanelAction(t("common.reload"), handleReloadSkills)}
              >
                <Icon name="refresh" />
                <span class="tool-panel-action-label">{skillReloadLabel()}</span>
              </Button>
            </div>
          }
          onDragEnter={(event) => {
            event.preventDefault()
            setSkillDragActive(true)
          }}
          onDragOver={(event) => {
            event.preventDefault()
            if (event.dataTransfer) event.dataTransfer.dropEffect = "copy"
            setSkillDragActive(true)
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
            setSkillDragActive(false)
          }}
          onDrop={(event) => {
            event.preventDefault()
            setSkillDragActive(false)
            void handleDroppedSkillDrop(event)
          }}
        >
          <div class="extension-settings-body">
            <div class="skill-drop-zone" data-active={skillDragActive() ? "true" : "false"}>
              <span class="skill-drop-zone__icon" aria-hidden="true">
                <Icon name="upload" />
              </span>
              <span class="skill-drop-zone__copy">
                <strong>{t("skill.drop_title")}</strong>
                <span>{t("skill.drop_hint")}</span>
              </span>
            </div>

            {/* Add Skill inline form */}
            <Show when={showAddSkill()}>
              <form
                class="config-inline-form"
                ref={(element) => (skillInstallForm = element)}
                onSubmit={(event) => {
                  event.preventDefault()
                  void handleAddSkill()
                }}
              >
                <TextField.Root>
                  <TextField.Label>{t("skill.source_type")}</TextField.Label>
                  <SelectField<FormSelectOption>
                    value={skillForm.type}
                    options={skillSourceOptions()}
                    disabled={skillInstallPending()}
                    ariaLabel={t("skill.source_type")}
                    onChange={(value) => setSkillForm("type", value as any)}
                    optionData={(option) => ({ "data-value": option.value })}
                  />
                </TextField.Root>
                <TextField.Root as="label">
                  <TextField.Label>{t(`skill.source_field.${skillForm.type}.label`)}</TextField.Label>
                  <TextField.Root variant="group">
                    <TextField.Input
                      class="mcp-mono-input"
                      type="text"
                      value={skillForm.value}
                      readOnly={skillInstallPending()}
                      placeholder={t(`skill.source_field.${skillForm.type}.placeholder`)}
                      onInput={(e) => setSkillForm("value", e.currentTarget.value)}
                    />
                    <Show when={skillForm.type === "path" && canPickSkillDirectory()}>
                      <Button
                        type="button"
                        variant="outline"
                        size="md"
                        tone="neutral"
                        disabled={skillInstallPending()}
                        title={t("skill.browse_folder")}
                        aria-label={t("skill.browse_folder")}
                        onClick={handleBrowseFolder}
                      >
                        {t("skill.browse_folder")}
                      </Button>
                    </Show>
                  </TextField.Root>
                </TextField.Root>
                <TextField.Root>
                  <TextField.Label>{t("skill.policy")}</TextField.Label>
                  <SelectField<FormSelectOption>
                    value={skillForm.policy}
                    options={skillPolicyOptions()}
                    disabled={skillInstallPending()}
                    ariaLabel={t("skill.policy")}
                    onChange={(value) => setSkillForm("policy", value as any)}
                    optionData={(option) => ({ "data-value": option.value })}
                  />
                </TextField.Root>
                {renderNotice("skill-install")}
                <div class="dialog-actions compact">
                  <Show when={skillInstallPending()}>
                    <Badge tone="accent" role="status">{t("skill.installing")}</Badge>
                  </Show>
                  <Button
                    type="button"
                    variant="outline"
                    size="md"
                    tone="neutral"
                    title={t("common.cancel")}
                    aria-label={t("common.cancel")}
                    aria-disabled={skillInstallPending() || undefined}
                    onClick={() => {
                      if (!skillInstallPending()) closeSkillInstallForm(true)
                    }}
                  >
                    {t("common.cancel")}
                  </Button>
                  <Button
                    type="submit"
                    variant="solid"
                    size="md"
                    tone="accent"
                    disabled={!skillForm.value.trim()}
                    aria-disabled={skillInstallPending() || undefined}
                    aria-busy={skillInstallPending() || undefined}
                  >
                    {t("skill.install")}
                  </Button>
                </div>
              </form>
            </Show>
            <div class="extension-list" id="skillList" ref={(element) => { installedSkillList = element }}>
              <Show when={currentSkillRead()?.inventory.failure}>
                {(failure) => (
                  <Feedback tone="error" ref={skillInventoryFeedback} details={formatErrorDetails(failure().error)}>
                    {t(skillInventoryCurrent() ? "skill.inventory_read_failed_previous" : "skill.inventory_read_failed")}
                  </Feedback>
                )}
              </Show>
              <Show when={currentSkillRead()?.discovery.failure}>
                {(failure) => (
                  <Feedback tone="error" ref={skillDiscoveryFeedback} details={formatErrorDetails(failure().error)}>
                    {t(currentSkillRead()?.discovery.issues?.length
                      ? "skill.discovery_read_failed_previous"
                      : "skill.discovery_read_failed")}
                  </Feedback>
                )}
              </Show>
              <Show when={currentSkillRead()?.inventory.pending && !skillInventoryCurrent() && !currentSkillRead()?.inventory.failure}>
                <div class="empty-hint" role="status">{t("skill.inventory_read_pending")}</div>
              </Show>
              <Show when={currentSkillRead()?.discovery.pending && !currentSkillRead()?.discovery.issues && !currentSkillRead()?.discovery.failure}>
                <div class="empty-hint" role="status">{t("skill.discovery_read_pending")}</div>
              </Show>
              <For each={currentSkillRead()?.discovery.issues}>
                {(issue) => (
                  <Feedback
                    tone="warning"
                    class="skill-load-issue"
                    data-ui="skill-load-issue"
                    title={
                      <span class="skill-load-issue__head">
                        <code class="skill-load-issue__kind">{issue.kind}</code>
                        <Show when={issue.path}>
                          <code class="skill-load-issue__path" title={issue.path}>{issue.path}</code>
                        </Show>
                      </span>
                    }
                  >
                    {t("skill.load_issue", {
                      owner: issue.kind,
                      error: issue.message,
                    })}
                  </Feedback>
                )}
              </For>
              <Show
                when={poolSkills().length > 0}
                fallback={
                  <Show when={skillInventoryCurrent()}>
                    <div class="empty-hint">{t("skill.none_custom")}</div>
                  </Show>
                }
              >
                <SearchField
                  value={installedSkillQuery()}
                  placeholder={t("skill.installed_search_placeholder")}
                  ariaLabel={t("skill.installed_search_label")}
                  ariaDescribedBy={hasInstalledSkillResults() && hasInstalledSkillQuery() ? installedSkillSearchHintID : undefined}
                  ariaKeyShortcuts={hasInstalledSkillResults() ? "ArrowUp ArrowDown" : undefined}
                  inputRef={(element) => { installedSkillSearchInput = element }}
                  onValueChange={setInstalledSkillQuery}
                  clearable
                  resultFocusTarget={installedSkillNavigation.resultFocusTarget}
                />
                <Show when={hasInstalledSkillResults() && hasInstalledSkillQuery()}>
                  <p id={installedSkillSearchHintID} class="settings-search-keyboard-hint">
                    {t("settings.search_paged_keyboard_hint")}
                  </p>
                </Show>
                <Show when={matchingInstalledSkills().length === 0}>
                  <div role="status">
                    <SettingsEmpty>{t("skill.installed_search_empty")}</SettingsEmpty>
                  </div>
                </Show>
                <Show when={matchingInstalledSkills().length > 0}>
                  <SettingsSurface class="skill-installed-list">
                    <For each={matchingInstalledSkills()}>
                  {(item) => {
                    const badge = () => skillSourceBadge(item)
                    const mergedLocations = () =>
                      ((item as SkillItem & { merged_locations?: string[] }).merged_locations ?? [])
                    const mounting = () => mountingSkillNames().has(item.name)
                    const mounted = () => isSkillMountedInActiveSquad(item.name)
                    return (
                    <Disclosure.Root
                      class="skill-installed-item"
                      data-ui="skill-installed-item"
                      data-skill-name={item.name}
                      data-skill-ecosystem={(item as SkillItem & { external_ecosystem?: string }).external_ecosystem || (item.builtin ? "builtin" : "custom")}
                    >
                      <Disclosure.Trigger
                        indicatorPosition="end"
                        aria-keyshortcuts={hasInstalledSkillQuery()
                          ? "ArrowUp ArrowDown PageUp PageDown Escape"
                          : "ArrowUp ArrowDown PageUp PageDown"}
                        on:keydown={installedSkillNavigation.handleResultKeyDown}
                      >
                        <span class="skill-installed-copy">
                          <strong>{item.name}</strong>
                          <span class="skill-installed-preview">{item.description}</span>
                        </span>
                        <Badge tone={badge().tone}>{badge().label}</Badge>
                      </Disclosure.Trigger>
                      <Disclosure.Content>
                        <SettingsRow
                          class="extension-settings-row"
                          desc={
                            <div class="skill-detail-desc-stack">
                              <span>{item.description || ""}</span>
                              <Show when={item.compatibility}>
                                {(note) => (
                                  <span class="skill-compatibility-note">
                                    {t("skill.compatibility_label", { note: note() })}
                                  </span>
                                )}
                              </Show>
                            </div>
                          }
                          meta={
                            <div class="skill-location-stack">
                              <small>{item.location || ""}</small>
                              <Show when={mergedLocations().length > 0}>
                                <span class="skill-merged-locations-caption">
                                  {t("skill.merged_locations_label", { count: String(mergedLocations().length) })}
                                </span>
                                <For each={mergedLocations()}>
                                  {(loc) => <small>{loc}</small>}
                                </For>
                              </Show>
                            </div>
                          }
                          actions={
                            <div class="extension-settings-actions">
                              <Show when={!item.builtin && selectedDirectory()}>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  tone={mounted() ? "neutral" : "accent"}
                                  data-ui="skill-mount-to-squad"
                                  disabled={loading() || mounting() || mounted()}
                                  onClick={() => void handleMountSkillToActiveSquad(item)}
                                >
                                  <Icon name={mounting() ? "loading" : mounted() ? "check" : "expert-squad"} size="compact" />
                                  {mounting()
                                    ? t("skill.mounting_to_squad")
                                    : mounted()
                                      ? t("skill.mounted_to_squad")
                                      : t("skill.mount_to_squad")}
                                </Button>
                              </Show>
                              <Show when={item.builtin}>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  tone="neutral"
                                  data-ui="skill-update-builtin"
                                  disabled={loading()}
                                  onClick={() => void handleUpdateSkill(item, "builtin")}
                                >
                                  {t("skill.update_builtin")}
                                </Button>
                              </Show>
                              <Show when={!item.builtin && item.writable}>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  tone="neutral"
                                  data-ui="skill-update-server"
                                  disabled={loading()}
                                  onClick={() => void handleUpdateSkill(item, "server")}
                                >
                                  {t("skill.update_server")}
                                </Button>
                              </Show>
                              <Show when={skillRemovable(item)}>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  tone="danger"
                                  title={t("skill.delete_button_title")}
                                  aria-label={t("skill.delete_button_title")}
                                  onClick={() => handleRemoveSkill(item.source || "", skillRemoveKind(item), item.name)}
                                >
                                  {t("common.delete")}
                                </Button>
                              </Show>
                              <Show
                                when={
                                  item.location &&
                                  item.location !== "builtin" &&
                                  (isRemoteUrl(item.location) ? canOpenRemoteUrl() : true)
                                }
                              >
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  tone="neutral"
                                  title={skillOpenLabel(item.location!)}
                                  aria-label={skillOpenLabel(item.location!)}
                                  onClick={() => handleOpenSkill(item.location!)}
                                >
                                  {skillOpenLabel(item.location!)}
                                </Button>
                              </Show>
                            </div>
                          }
                        />
                      </Disclosure.Content>
                    </Disclosure.Root>
                    )
                  }}
                </For>
                  </SettingsSurface>
                </Show>
              </Show>
            </div>
          </div>
        </SettingsGroup>
      </Show>

      {/* ── MCP Servers ── */}
      <Show
        when={mcpPanelActive() && selectedDirectory()}
        fallback={
          <Show when={mcpPanelActive()}>
            <Feedback
              tone="info"
              title={t("mcp.project_required_title")}
              actions={
                <SettingsProjectFolderButton picker={mcpProjectPicker} primary />
              }
            >
              {t("mcp.project_required_body")}
            </Feedback>
          </Show>
        }
      >
        <SettingsGroup
          class="extension-settings-group"
          title={t("mcp.resource_management_title")}
          description={
            <>
              <div>{t("mcp.resource_management_intro")}</div>
              <Show when={selectedDirectory()} keyed>
                {(directory) => (
                  <SettingsProjectScope
                    class="mcp-project-scope"
                    directory={directory}
                    triggerRef={(element) => (mcpProjectScopeTrigger = element)}
                  />
                )}
              </Show>
              <Show when={props.onOpenMcpAssignment}>
                {(openAssignment) => (
                  <div class="s-toolbar mcp-assignment-navigation">
                    <Button type="button" variant="outline" size="sm" tone="neutral" onClick={() => openAssignment()("chat")}>
                      {t("mcp.open_product_assignment", { product: t("settings.section.code") })}
                    </Button>
                    <Button type="button" variant="outline" size="sm" tone="neutral" onClick={() => openAssignment()("work")}>
                      {t("mcp.open_product_assignment", { product: t("settings.section.work") })}
                    </Button>
                  </div>
                )}
              </Show>
            </>
          }
          contentInset
          actions={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                data-ui="mcp-scan-external"
                title={t("mcp.discovery.scan_title")}
                aria-label={t("mcp.discovery.scan_title")}
                disabled={isExternalMcpScanning()}
                onClick={() => void scanExternalMcp({ refresh: true, directory: selectedDirectory() })}
              >
                <Icon name={isExternalMcpScanning() ? "loading" : "inspect"} />
                <span class="tool-panel-action-label">
                  {t(isExternalMcpScanning() ? "mcp.discovery.scanning" : "mcp.discovery.scan_button")}
                </span>
              </Button>
              <Button
                type="button"
                variant="solid"
                size="sm"
                tone="accent"
                data-ui="tool-panel-action"
                title={t("mcp.add_action")}
                aria-label={t("mcp.add_action")}
                aria-expanded={showAddMcp()}
                aria-controls={showAddMcp() ? mcpAddFormID : undefined}
                aria-disabled={loading() || undefined}
                aria-busy={loading() || undefined}
                ref={mcpAddTrigger}
                onClick={() => runPanelAction(t("mcp.add_action"), toggleMcpAddForm)}
              >
                <Icon name="plus" />
                <span class="tool-panel-action-label">{t("mcp.add_action")}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="danger"
                data-ui="tool-panel-action"
                title={t("mcp.delete_all")}
                aria-label={t("mcp.delete_all")}
                aria-disabled={loading() || mcpEntries().length === 0 || undefined}
                aria-busy={loading() || undefined}
                onClick={(event) => void handleDeleteAllMcp(event.currentTarget)}
              >
                <Icon name="cancel" />
                <span class="tool-panel-action-label">{t("mcp.delete_all")}</span>
              </Button>
            </>
          }
        >
          <div class="extension-settings-body">
            {/* Add MCP inline form */}
            <Show when={showAddMcp()}>
              <form
                id={mcpAddFormID}
                class="config-inline-form"
                spellcheck={false}
                noValidate
                onSubmit={(event) => {
                  event.preventDefault()
                  void handleAddMcp()
                }}
              >
                <TextField.Root as="label">
                  <TextField.Label>{t("mcp.name")}</TextField.Label>
                  {/* Fixed MCP server-name example. */}
                  <TextField.Input
                    ref={mcpAddNameInput}
                    type="text"
                    value={mcpForm.name}
                    placeholder="exa"
                    onInput={(e) => setMcpForm("name", e.currentTarget.value)}
                  />
                  <Show when={mcpForm.name.trim() && mcpForm.name !== mcpForm.name.trim()}>
                    <TextField.Description>{t("mcp.name_whitespace_hint")}</TextField.Description>
                  </Show>
                </TextField.Root>
                <TextField.Root>
                  <TextField.Label>{t("mcp.type")}</TextField.Label>
                  <SelectField<FormSelectOption>
                    value={mcpForm.type}
                    options={mcpTypeOptions()}
                    ariaLabel={t("mcp.type")}
                    onChange={(value) => {
                      setMcpDraftError(undefined)
                      setMcpForm("type", value as "remote" | "local")
                    }}
                    optionData={(option) => ({ "data-value": option.value })}
                  />
                </TextField.Root>
                <Show when={mcpForm.type === "remote"}>
                  <TextField.Root>
                    <TextField.Label>{t("mcp.transport")}</TextField.Label>
                    <SelectField<FormSelectOption>
                      value={mcpForm.transport}
                      options={mcpTransportOptions()}
                      ariaLabel={t("mcp.transport")}
                      onChange={(value) => setMcpForm("transport", value as RemoteMcpTransport)}
                      optionData={(option) => ({ "data-value": option.value })}
                    />
                  </TextField.Root>
                  <TextField.Root as="label" invalid={mcpDraftError()?.field === "remote-url"}>
                    <TextField.Label>{t("mcp.remote_url")}</TextField.Label>
                    {/* Fixed remote MCP URL example. */}
                    <TextField.Input
                      ref={mcpRemoteUrlInput}
                      class="mcp-mono-input"
                      type="url"
                      value={mcpForm.url}
                      placeholder="https://example.com/mcp"
                      onInput={(e) => {
                        setMcpDraftError(undefined)
                        setMcpForm("url", e.currentTarget.value)
                      }}
                    />
                    <Show when={mcpDraftError()?.field === "remote-url"}>
                      <TextField.ErrorMessage role="alert">{t("mcp.remote_url_invalid")}</TextField.ErrorMessage>
                    </Show>
                  </TextField.Root>
                  <TextField.Root>
                    <TextField.Label>{t("mcp.credential.type")}</TextField.Label>
                    <SelectField<FormSelectOption>
                      value={mcpForm.credentialType}
                      options={mcpCredentialOptions()}
                      ariaLabel={t("mcp.credential.type")}
                      onChange={(value) => setMcpForm("credentialType", value as RemoteMcpCredentialType)}
                      optionData={(option) => ({ "data-value": option.value })}
                    />
                  </TextField.Root>
                  <Show when={mcpForm.credentialType === "query" || mcpForm.credentialType === "header"}>
                    <TextField.Root as="label">
                      <TextField.Label>{t("mcp.credential.name")}</TextField.Label>
                      <TextField.Input
                        class="mcp-mono-input"
                        type="text"
                        value={mcpForm.credentialName}
                        placeholder={mcpForm.credentialType === "query" ? "token" : "X-API-Key"}
                        onInput={(event) => setMcpForm("credentialName", event.currentTarget.value)}
                      />
                    </TextField.Root>
                  </Show>
                  <Show when={mcpForm.credentialType !== "none"}>
                    <TextField.Root as="label">
                      <TextField.Label>{t("mcp.credential.secret")}</TextField.Label>
                      <TextField.Input
                        class="mcp-mono-input"
                        type="password"
                        value={mcpForm.credentialSecret}
                        autocomplete="off"
                        placeholder={t("mcp.credential.secret_placeholder")}
                        onInput={(event) => setMcpForm("credentialSecret", event.currentTarget.value)}
                      />
                    </TextField.Root>
                  </Show>
                </Show>
                <Show when={mcpForm.type === "local"}>
                  <TextField.Root as="label">
                    <TextField.Label>{t("mcp.command")}</TextField.Label>
                    {/* Fixed command example. */}
                    <TextField.Input
                      class="mcp-mono-input"
                      type="text"
                      value={mcpForm.command}
                      placeholder="npx"
                      onInput={(e) => setMcpForm("command", e.currentTarget.value)}
                    />
                  </TextField.Root>
                  <TextField.Root as="label" invalid={Boolean(mcpArgsError())}>
                    <TextField.Label>{t("mcp.arguments")}</TextField.Label>
                    {/* Fixed command-line argument example. */}
                    <TextField.Input
                      ref={mcpArgumentsInput}
                      class="mcp-mono-input"
                      type="text"
                      value={mcpForm.args}
                      placeholder="-y @modelcontextprotocol/server-filesystem C:\repo"
                      onInput={(e) => {
                        setMcpDraftError(undefined)
                        setMcpForm("args", e.currentTarget.value)
                      }}
                    />
                    <Show when={mcpArgsError()}>
                      {(error) => (
                        <TextField.ErrorMessage role="alert">
                          {t("mcp.arguments_unclosed_quote", { quote: error().quote })}
                        </TextField.ErrorMessage>
                      )}
                    </Show>
                  </TextField.Root>
                </Show>
                {renderNotice("mcp-add")}
                <div class="dialog-actions compact">
                  <Button type="button" variant="outline" size="md" tone="neutral" onClick={dismissMcpAddForm}>
                    {t("common.cancel")}
                  </Button>
                  <Button
                    type="submit"
                    variant="solid"
                    size="md"
                    tone="accent"
                    disabled={!mcpDraftValid()}
                    aria-disabled={loading() || undefined}
                    aria-busy={loading() || undefined}
                  >
                    {t("mcp.add_action")}
                  </Button>
                </div>
              </form>
            </Show>
            <Show when={externalMcpItems().length > 0}>
              <SettingsDetailSection
                class="extension-list mcp-external-discovery-section"
                data-ui="mcp-external-discovery-section"
                title={t("mcp.discovery.section_title")}
                description={t("mcp.discovery.section_description", { count: String(externalMcpItems().length) })}
                actions={
                  <Show
                    when={actionableExternalMcpItems().length > 1}
                    fallback={<Badge tone="neutral">{externalMcpItems().length}</Badge>}
                  >
                    <Button
                      type="button"
                      variant="solid"
                      size="sm"
                      tone="accent"
                      data-ui="mcp-discovery-import-all"
                      disabled={isExternalMcpTargetBusy()}
                      onClick={() => void handleImportDiscoveredMcp(actionableExternalMcpItems())}
                    >
                      <Icon name={isExternalMcpTargetBusy() ? "loading" : "plus"} size="compact" />
                      {isExternalMcpTargetBusy()
                        ? t("discovery.mcp.action_importing")
                        : t("mcp.discovery.import_all", { count: String(actionableExternalMcpItems().length) })}
                    </Button>
                  </Show>
                }
              >
                <div class="mcp-external-discovery-list" data-ui="mcp-external-discovery-list">
                  <For each={externalMcpItems()}>
                    {(item) => {
                      const busy = () => isExternalMcpTargetBusy(item.id)
                      const actionable = () => item.status === "importable" || item.status === "name_conflict"
                      return (
                        <SettingsRow
                          class="extension-settings-row mcp-external-discovery-row"
                          data-ui="mcp-external-discovery-row"
                          data-discovery-status={item.status}
                          data-ecosystem={item.ecosystem}
                          title={
                            <span class="mcp-discovery-title-line">
                              <span class="mcp-connection-name">{item.name}</span>
                              <Badge size="sm" tone="neutral">{ecosystemDisplayLabel(item.ecosystem)}</Badge>
                              <Badge size="sm" tone="muted">
                                {t(item.sourceScope === "project" ? "mcp.discovery.scope_project" : "mcp.discovery.scope_global")}
                              </Badge>
                            </span>
                          }
                          desc={
                            <div class="mcp-discovery-desc-stack">
                              <code class="skill-market-code">{item.summary}</code>
                              <Show when={item.status === "native_equivalent" && item.nativeEquivalent}>
                                <span class="mcp-discovery-native-note">
                                  {t("mcp.discovery.native_covered_by", { target: item.nativeEquivalent!.title })}
                                </span>
                              </Show>
                              <Show when={item.missingEnvVars.length > 0}>
                                <span class="mcp-discovery-env-note">
                                  {t("mcp.discovery.missing_env_vars", { vars: item.missingEnvVars.join(", ") })}
                                </span>
                              </Show>
                              <Show when={item.missingEnvVars.length === 0 && item.envVarNames.length > 0}>
                                <span class="mcp-discovery-env-note">
                                  {t("mcp.discovery.env_vars", { vars: item.envVarNames.join(", ") })}
                                </span>
                              </Show>
                            </div>
                          }
                          meta={<small>{item.sourceLabel}</small>}
                          actions={
                            <div class="extension-settings-actions">
                              <Badge tone={externalMcpStatusBadgeTone(item.status)}>
                                {t(`mcp.discovery.status.${item.status}`)}
                              </Badge>
                              <Show when={actionable()}>
                                <Button
                                  type="button"
                                  variant={item.status === "importable" ? "solid" : "outline"}
                                  size="sm"
                                  tone={item.status === "importable" ? "accent" : "neutral"}
                                  disabled={busy()}
                                  data-ui="mcp-discovery-import-item"
                                  onClick={() => void handleImportDiscoveredMcp([item])}
                                >
                                  <Icon name={busy() ? "loading" : "plus"} size="compact" />
                                  {busy()
                                    ? t("discovery.mcp.action_importing")
                                    : item.status === "name_conflict"
                                      ? t("mcp.discovery.import_as_alias", { name: item.suggestedTargetName })
                                      : t("mcp.discovery.import_one")}
                                </Button>
                              </Show>
                            </div>
                          }
                        />
                      )
                    }}
                  </For>
                </div>
              </SettingsDetailSection>
            </Show>
            <SettingsDetailSection
              class="extension-list"
              title={<span ref={mcpStatusHeading} tabIndex={-1}>{t("mcp.configured_status")}</span>}
              description={
                <>
                  {t("mcp.configured_status_help")}
                  <Show when={canBrowseMcpActions()}>
                    <p class="settings-search-keyboard-hint">{t("mcp.connection_keyboard_hint")}</p>
                  </Show>
                </>
              }
              actions={
                <Show when={loading()} fallback={<Show when={mcpStatusCurrent()}><Badge tone="neutral">{mcpEntries().length}</Badge></Show>}>
                  <Badge tone="neutral">{t("common.loading")}</Badge>
                </Show>
              }
            >
              <Show when={mcpReadFailure()}>
                {(failure) => (
                  <Feedback tone="error" ref={mcpReadFeedback} details={formatErrorDetails(failure().error)}>
                    {t("mcp.status_read_failed")}
                  </Feedback>
                )}
              </Show>
              <div id="mcpList" ref={mcpList}>
                <Show
                  when={mcpEntries().length > 0}
                  fallback={
                    <Show when={!loading() && mcpStatusCurrent()}>
                      <div class="empty-hint">{t("mcp.none")}</div>
                    </Show>
                  }
                >
                  <Key each={mcpEntries()} by={(entry) => entry[0]}>
                    {(entry) => {
                      const name = () => entry()[0]
                      const displayName = () => displayMcpName(name())
                      const connection = () => entry()[1]
                      const status = () => connection()?.status
                      const executionOwned = () => isExecutionOwnedMcpConnection(connection())
                      const label = () => mcpConnectionStatusOrDisabledLabel(status(), connection())
                      const detail = () => {
                        const value = connection()
                        if (executionOwned()) return t("mcp.status.execution_owned")
                        return value && "error" in value ? value.error : undefined
                      }
                      return (
                        <SettingsRow
                          class="extension-settings-row"
                          title={<span class="mcp-connection-name">{displayName()}</span>}
                          desc={detail() || undefined}
                          interactive={!executionOwned()}
                          actions={
                            <>
                              <Show when={!executionOwned() || status() === "disabled"}>
                                <Badge tone={mcpConnectionStatusOrDisabledTone(status())}>{label()}</Badge>
                              </Show>
                              <Show when={mcpConnectionAction(connection())}>
                                {(action) => (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    tone="neutral"
                                    data-ui="mcp-connection-action"
                                    aria-disabled={loading() || undefined}
                                    aria-busy={loading() || undefined}
                                    aria-label={t(`${action()}_server`, { name: displayName() })}
                                    aria-keyshortcuts={canBrowseMcpActions() ? "ArrowUp ArrowDown PageUp PageDown" : undefined}
                                    onKeyDown={mcpConnectionNavigation.handleResultKeyDown}
                                    onClick={(event) => {
                                      if (action() === "mcp.authorize") {
                                        void handleMcpAuthorization(name(), displayName(), event.currentTarget)
                                      } else {
                                        void handleMcpConnection(name(), action() === "mcp.disconnect")
                                      }
                                    }}
                                  >
                                    {t(action())}
                                  </Button>
                                )}
                              </Show>
                            </>
                          }
                        />
                      )
                    }}
                  </Key>
                </Show>
              </div>
            </SettingsDetailSection>
          </div>
        </SettingsGroup>
      </Show>
    </>
  )
}

export function SkillResourceManagementPanel(
  props: { active?: boolean; directory?: DirectoryProp; onResourcesChanged?: () => void } = {},
) {
  return (
    <SharedResourceManagementPanel
      mode="skill"
      active={props.active ?? true}
      directory={props.directory}
      onResourcesChanged={props.onResourcesChanged}
    />
  )
}

export function McpResourceManagementPanel(
  props: {
    active?: boolean
    directory?: DirectoryProp
    onResourcesChanged?: () => void
    onOpenMcpAssignment: (experience: ConversationExperience) => void
  },
) {
  return (
    <SharedResourceManagementPanel
      mode="mcp"
      active={props.active ?? true}
      directory={props.directory}
      onResourcesChanged={props.onResourcesChanged}
      onOpenMcpAssignment={props.onOpenMcpAssignment}
    />
  )
}

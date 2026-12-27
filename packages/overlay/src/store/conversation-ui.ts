import { batch } from "solid-js"
import { createStore, produce, unwrap } from "solid-js/store"
import { captureApiAuthority, getServerUrl, type ApiAuthority } from "../services/api-state"
import type { BoardSource } from "./board"
import type { ConversationReadingAnchor, TextReadingAnchor } from "../utils/conversation-reading-anchor"
import { executionDisclosureStorageKey } from "../utils/message-part"
import type { FileRevealLocation } from "../utils/file-reference"
import type { CodeEditorSearchQuery } from "../services/code-editor-search"
import type { CodeEditorReadingPosition } from "../services/code-editor-reading"
import type { PaddingOptions } from "maplibre-gl"
import type { Position } from "cytoscape"
import type { VegaReadingPosition } from "../services/artifact-vega-state"
import type { HtmlPreviewInteractiveState } from "../utils/html-preview-theme"

export type ConversationReadingPosition = {
  top: number
  following: boolean
  /** Geometric alignment before a resize. Focusing a form pauses follow even at the bottom. */
  atBottom?: boolean
  anchor?: ConversationReadingAnchor
}
export type ToolPayloadDisplayState = {
  raw?: boolean
  expanded?: boolean
  limit?: number
  heldInputEnd?: number
  readingPosition?: { top: number; anchor?: TextReadingAnchor }
  rawReadingPosition?: { top: number; anchor?: TextReadingAnchor }
}
export type MainConversationReadingPosition = ConversationReadingPosition & {
  viewportWidth: number
}
export type PresentationReadingPosition = {
  indices: { h: number; v: number; f?: number }
  notesVisible: boolean
  notesScrollTop: number
}
export type TimelineReadingPosition = {
  window: { start: number; end: number }
  selection: string[]
  fitted?: boolean
  fitScope?: "authored" | "all"
}
export type CandlestickReadingPosition = { from: number; to: number; fitted?: boolean }
export type DiagramReadingPosition = { naturalSize: boolean; left: number; top: number }
export type NotebookReadingPosition = { left: number; top: number }
export type OfficeFit = "auto" | "width" | "page"
export type OfficeReadingPosition = { index: number; offset?: { x: number; y: number }; zoom: OfficeFit | number }
export type TerminalReadingPosition = {
  columns: number
  rows: number
  line: number
  following: boolean
  searchQuery?: string
  searchMatchIndex?: number
}
export type DiffReadingPosition = {
  original: Pick<CodeEditorReadingPosition, "selection" | "scroll">
  modified: Pick<CodeEditorReadingPosition, "selection" | "scroll">
  lineWrapping: boolean
  scroll: { left: number; top: number }
  expanded: Record<"original" | "modified", number[]>
}
export type ArtifactPdfView = {
  mode?: "single" | "continuous"
  thumbnails?: boolean
  anchor?: { x: number; y: number }
  page: number
  zoomIntent: number | "page"
  rotation: number
  find?: { open: boolean; query: string; caseSensitive: boolean; entireWord: boolean; matchDiacritics: boolean }
}
export type Model3dReadingPosition = { cameraOrbit: string; cameraTarget: string; fieldOfView: string }
export type NetworkReadingPosition = {
  positions: Record<string, Position>
  selected: string[]
  pan: Position
  zoom: number
  fittingScope?: "all" | "search"
  viewport?: { width: number; height: number }
}
export type MapReadingPosition = {
  center: [number, number]
  zoom: number
  bearing: number
  pitch: number
  roll: number
  padding: PaddingOptions
  fitted?: boolean
}
export type ArtifactTableDisplayState = {
  query?: string
  tableSorting?: { id: string; desc: boolean }[]
  tablePageIndex?: number
}
export type ArtifactTreeDisplayState = {
  query?: string
  treeNodeID?: string
  expandedDisclosures?: Record<string, boolean>
}
export type ConversationArtifactDisplayState = {
  outputsExpanded?: boolean
  recordsExpanded?: boolean
  openOutputID?: string
  openArtifactID?: string
  query?: string
  treeNodeID?: string
  selectedResourceKey?: string
  selectedResourceReveal?: { location: FileRevealLocation; revision: number }
  dashboardFilters?: Record<string, string | number | boolean | null | undefined>
  diffSearch?: Partial<Record<"original" | "modified", CodeEditorSearchQuery>>
  codeSearch?: CodeEditorSearchQuery
}

type ArtifactCodeReader = { source?: string; position?: CodeEditorReadingPosition }

type ConversationUiState = {
  storageKey: string
  expandedCards: Record<string, boolean>
  expandedDisclosures: Record<string, boolean>
  sourceExcerptPositions: Record<string, { top: number; anchor?: TextReadingAnchor }>
  sideChatReadingPositions: Record<string, ConversationReadingPosition>
  toolPayloadDisplays: Record<string, ToolPayloadDisplayState>
  artifactDisplays: Record<string, ConversationArtifactDisplayState>
}

const [store, setStore] = createStore({
  activeKey: "",
  conversations: {} as Record<string, ConversationUiState | undefined>,
  mainReadingPositions: {} as Record<string, MainConversationReadingPosition>,
  artifactCodeReaders: {} as Record<string, ArtifactCodeReader>,
  artifactSpreadsheetDrafts: {} as Record<string, string>,
  artifactSpreadsheetActiveSheets: {} as Record<string, string>,
  artifactPresentationPositions: {} as Record<string, PresentationReadingPosition>,
  artifactTimelinePositions: {} as Record<string, TimelineReadingPosition>,
  artifactCandlestickPositions: {} as Record<string, CandlestickReadingPosition>,
  artifactDiagramPositions: {} as Record<string, DiagramReadingPosition>,
  artifactNotebookPositions: {} as Record<string, NotebookReadingPosition>,
  artifactTerminalPositions: {} as Record<string, TerminalReadingPosition>,
  artifactMediaPositions: {} as Record<string, number>,
  artifactDiffPositions: {} as Record<string, DiffReadingPosition>,
  artifactPdfViews: {} as Record<string, ArtifactPdfView>,
  officePositions: {} as Record<string, OfficeReadingPosition>,
  artifactMapPositions: {} as Record<string, MapReadingPosition>,
  artifactVegaPositions: {} as Record<string, VegaReadingPosition>,
  artifactModel3dPositions: {} as Record<string, Model3dReadingPosition>,
  artifactNetworkPositions: {} as Record<string, NetworkReadingPosition>,
  artifactTableDisplays: {} as Record<string, ArtifactTableDisplayState>,
  artifactTreeDisplays: {} as Record<string, ArtifactTreeDisplayState>,
  artifactHtmlPreviewStates: {} as Record<string, { digest: string; state: HtmlPreviewInteractiveState }>,
  standaloneArtifactDisplays: {} as Record<string, ConversationArtifactDisplayState>,
})

export { store as conversationUiStore }

// ── localStorage persistence ──
// Only card folding persists across reloads. Reading positions and other
// disclosures live in the one record owned by the current API/source identity.
// Both storage and memory retain a bounded set of recently visited conversations.
const STORAGE_PREFIX = "oc_card_expand:"
const STORAGE_INDEX_KEY = "oc_card_expand_index"
const MAX_CONVERSATIONS = 50
const MAX_UI_ENTRIES = 200
const MAX_MAIN_READERS = 50
let captureMainReader: (() => void) | undefined
let recentConversations: string[] = []

const currentState = () => store.conversations[store.activeKey]

function remember<T>(id: string, value: T, limit = MAX_UI_ENTRIES) {
  return produce((record: Record<string, T>) => {
    // Move the actual store key: reconciling a reordered copy preserves its old order.
    delete record[id]
    record[id] = value
    for (const retired of Object.keys(record).slice(0, -limit)) delete record[retired]
  })
}

/** Table controls belong to the accepted reader, including outside a conversation. */
export function artifactTableDisplayState(id: string, authority: ApiAuthority): ArtifactTableDisplayState | undefined {
  return store.artifactTableDisplays[JSON.stringify([authority.revision, id])]
}

export function setArtifactTableDisplayState(id: string, value: ArtifactTableDisplayState, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactTableDisplays", remember(key, { ...store.artifactTableDisplays[key], ...value }))
}

/** Tree controls belong to the accepted reader, including outside a conversation (`S-07`). */
export function artifactTreeDisplayState(id: string, authority: ApiAuthority): ArtifactTreeDisplayState | undefined {
  return store.artifactTreeDisplays[JSON.stringify([authority.revision, id])]
}

export function setArtifactTreeDisplayState(
  id: string,
  value: Pick<ArtifactTreeDisplayState, "query" | "treeNodeID">,
  authority: ApiAuthority,
): void {
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactTreeDisplays", remember(key, { ...store.artifactTreeDisplays[key], ...value }))
}

export function artifactTreeDisclosureExpanded(
  artifactID: string,
  disclosureKey: string,
  defaultVal: boolean,
  authority: ApiAuthority,
): boolean {
  const record = store.artifactTreeDisplays[JSON.stringify([authority.revision, artifactID])]
  return record?.expandedDisclosures?.[disclosureKey] ?? defaultVal
}

export function setArtifactTreeDisclosureExpanded(
  artifactID: string,
  disclosureKey: string,
  value: boolean,
  authority: ApiAuthority,
): void {
  const key = JSON.stringify([authority.revision, artifactID])
  const current = store.artifactTreeDisplays[key]
  const nextDisclosures = { ...(current?.expandedDisclosures ?? {}), [disclosureKey]: value }
  setStore("artifactTreeDisplays", remember(key, { ...current, expandedDisclosures: nextDisclosures }))
}

/** Code drafts and their native reading positions retire and expire together. */
export function artifactHtmlPreviewState(
  id: string,
  digest: string,
  authority: ApiAuthority,
): HtmlPreviewInteractiveState | undefined {
  const entry = store.artifactHtmlPreviewStates[JSON.stringify([authority.revision, id])]
  return entry?.digest === digest ? unwrap(entry.state) : undefined
}

export function setArtifactHtmlPreviewState(
  id: string,
  digest: string,
  state: HtmlPreviewInteractiveState,
  authority: ApiAuthority,
): void {
  if (!id) return
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactHtmlPreviewStates", remember(key, { digest, state }))
}

export function artifactCodeSource(id: string, original: string, authority: ApiAuthority): string {
  return store.artifactCodeReaders[JSON.stringify([authority.revision, id])]?.source ?? original
}

export function setArtifactCodeSource(id: string, original: string, value: string, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, id])
  if (value === original) {
    setStore("artifactCodeReaders", key, undefined)
    return
  }
  // A new document supersedes a retired selection and scroll snapshot.
  setStore("artifactCodeReaders", remember(key, { source: value }))
}

export function artifactCodeReadingPosition(id: string, authority: ApiAuthority): CodeEditorReadingPosition | undefined {
  return store.artifactCodeReaders[JSON.stringify([authority.revision, id])]?.position
}

export function setArtifactCodeReadingPosition(id: string, position: CodeEditorReadingPosition, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactCodeReaders", remember(key, { ...store.artifactCodeReaders[key], position }))
}

/** Merge's two native editors and their shared scroll owner retire together. */
export function artifactDiffPosition(id: string, authority: ApiAuthority): DiffReadingPosition | undefined {
  return store.artifactDiffPositions[JSON.stringify([authority.revision, id])]
}

export function setArtifactDiffPosition(id: string, position: DiffReadingPosition, authority: ApiAuthority): void {
  setStore("artifactDiffPositions", remember(JSON.stringify([authority.revision, id]), position))
}

/** A retired spreadsheet retains its complete workbook until its reader returns. */
export function artifactSpreadsheetSnapshot(id: string, authority: ApiAuthority): string | undefined {
  return store.artifactSpreadsheetDrafts[JSON.stringify([authority.revision, id])]
}

export function setArtifactSpreadsheetSnapshot(id: string, snapshot: string, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactSpreadsheetDrafts", remember(key, snapshot))
}

/** Active sheet selection transfers across inline, right-dock, and fullscreen views independently of editability. */
export function artifactSpreadsheetActiveSheet(id: string, authority: ApiAuthority): string | undefined {
  return store.artifactSpreadsheetActiveSheets[JSON.stringify([authority.revision, id])]
}

export function setArtifactSpreadsheetActiveSheet(id: string, sheetId: string, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactSpreadsheetActiveSheets", remember(key, sheetId))
}

/** Native Vega state retires with its View, scoped to the captured reader authority. */
export function artifactVegaPosition(id: string, authority: ApiAuthority): VegaReadingPosition | undefined {
  return unwrap(store.artifactVegaPositions[JSON.stringify([authority.revision, id])])
}

export function setArtifactVegaPosition(id: string, position: VegaReadingPosition, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactVegaPositions", remember(key, position))
}

/** Only retired decks are retained; the mounted Reveal instance owns navigation. */
export function artifactPresentationPosition(id: string, authority: ApiAuthority): PresentationReadingPosition | undefined {
  return store.artifactPresentationPositions[JSON.stringify([authority.revision, id])]
}

export function setArtifactPresentationPosition(id: string, position: PresentationReadingPosition, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactPresentationPositions", remember(key, position))
}

/** Retired timelines retain their native time window and selected item identities. */
export function artifactTimelinePosition(id: string, authority: ApiAuthority): TimelineReadingPosition | undefined {
  return store.artifactTimelinePositions[JSON.stringify([authority.revision, id])]
}

export function setArtifactTimelinePosition(id: string, position: TimelineReadingPosition, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactTimelinePositions", remember(key, position))
}

/** Retired interval charts retain their native logical time window. */
export function artifactCandlestickPosition(id: string, authority: ApiAuthority): CandlestickReadingPosition | undefined {
  return store.artifactCandlestickPositions[JSON.stringify([authority.revision, id])]
}

export function setArtifactCandlestickPosition(id: string, position: CandlestickReadingPosition, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactCandlestickPositions", remember(key, position))
}

/** Retired diagrams retain their size mode and native scroll; mounted hosts own navigation. */
export function artifactDiagramPosition(id: string, authority: ApiAuthority): DiagramReadingPosition | undefined {
  return store.artifactDiagramPositions[JSON.stringify([authority.revision, id])]
}

export function setArtifactDiagramPosition(id: string, position: DiagramReadingPosition, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactDiagramPositions", remember(key, position))
}

/** Visible notebook scroll seeds the next reader; mounted hosts own navigation. */
export function artifactNotebookPosition(id: string, authority: ApiAuthority): NotebookReadingPosition | undefined {
  return store.artifactNotebookPositions[JSON.stringify([authority.revision, id])]
}

export function setArtifactNotebookPosition(id: string, position: NotebookReadingPosition, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactNotebookPositions", remember(key, position))
}

/** Retired canonical audio and video readers retain native playback seconds. */
export function artifactMediaPosition(id: string, authority: ApiAuthority): number | undefined {
  return store.artifactMediaPositions[JSON.stringify([authority.revision, id])]
}

export function setArtifactMediaPosition(id: string, seconds: number, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactMediaPositions", remember(key, seconds))
}

/** Retired transcripts retain native geometry and a logical-line reading anchor. */
export function artifactTerminalPosition(id: string, authority: ApiAuthority): TerminalReadingPosition | undefined {
  return store.artifactTerminalPositions[JSON.stringify([authority.revision, id])]
}

export function setArtifactTerminalPosition(id: string, position: TerminalReadingPosition, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactTerminalPositions", remember(key, position))
}

export function officeReadingPosition(id: string, authority: ApiAuthority) {
  return store.officePositions[JSON.stringify([authority.revision, id])]
}

export function setOfficeReadingPosition(id: string, position: OfficeReadingPosition, authority: ApiAuthority) {
  setStore("officePositions", remember(JSON.stringify([authority.revision, id]), position))
}

/** The latest explicit PDF reading intent seeds the next canonical artifact reader. */
export function artifactPdfView(id: string, authority: ApiAuthority): ArtifactPdfView | undefined {
  return store.artifactPdfViews[JSON.stringify([authority.revision, id])]
}

export function setArtifactPdfView(id: string, view: ArtifactPdfView, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactPdfViews", remember(key, view))
}

/** Retired maps retain their native camera; mounted maps own all navigation. */
export function artifactMapPosition(id: string, authority: ApiAuthority): MapReadingPosition | undefined {
  return store.artifactMapPositions[JSON.stringify([authority.revision, id])]
}

export function setArtifactMapPosition(id: string, position: MapReadingPosition, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactMapPositions", remember(key, position))
}

/** Retired models retain their native camera; mounted viewers own all navigation. */
export function artifactModel3dPosition(id: string, authority: ApiAuthority): Model3dReadingPosition | undefined {
  return store.artifactModel3dPositions[JSON.stringify([authority.revision, id])]
}

export function setArtifactModel3dPosition(id: string, position: Model3dReadingPosition, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactModel3dPositions", remember(key, position))
}

/** Retired networks retain native exploration; mounted graphs own all navigation. */
export function artifactNetworkPosition(id: string, authority: ApiAuthority): NetworkReadingPosition | undefined {
  return store.artifactNetworkPositions[JSON.stringify([authority.revision, id])]
}

export function setArtifactNetworkPosition(id: string, position: NetworkReadingPosition, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, id])
  setStore("artifactNetworkPositions", remember(key, position))
}

function isStorageAvailable(): boolean {
  try {
    return typeof window !== "undefined" && !!window.localStorage
  } catch {
    return false
  }
}

function readIndex(): string[] {
  if (!isStorageAvailable()) return []
  try {
    const raw = window.localStorage.getItem(STORAGE_INDEX_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
  } catch {
    return []
  }
}

function writeIndex(ids: string[]): void {
  if (!isStorageAvailable()) return
  try {
    window.localStorage.setItem(STORAGE_INDEX_KEY, JSON.stringify(ids))
  } catch {
    // storage full / quota — give up silently; persistence is best-effort
  }
}

function bumpIndex(key: string): void {
  const idx = readIndex().filter((id) => id !== key)
  idx.unshift(key)
  while (idx.length > MAX_CONVERSATIONS) {
    const evict = idx.pop()!
    try {
      window.localStorage.removeItem(STORAGE_PREFIX + evict)
    } catch {
      // ignore
    }
  }
  writeIndex(idx)
}

function loadFromStorage(key: string): Record<string, boolean> {
  if (!isStorageAvailable() || !key) return {}
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + key)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object") return {}
    const out: Record<string, boolean> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>).slice(-MAX_UI_ENTRIES)) {
      if (typeof v !== "boolean") continue
      // Upgrade v1 execution choices in recency order. The next ordinary
      // save persists only the current keys, including the last choice for a Part.
      const id = k.startsWith("execution:v1:") ? executionDisclosureStorageKey(k.slice("execution:".length)) : k
      out[id] = v
    }
    return out
  } catch {
    return {}
  }
}

// Fold changes are explicit, bounded presentation choices. Commit the active
// source's record before the page can close or change its selection.
function saveActiveConversation(): void {
  const current = currentState()
  if (!current || !isStorageAvailable()) return
  try {
    window.localStorage.setItem(STORAGE_PREFIX + current.storageKey, JSON.stringify(current.expandedCards))
    bumpIndex(current.storageKey)
  } catch {
    // ignore quota errors
  }
}

/** All conversation kinds select one presentation record at the same boundary. */
export function loadConversationUiStateForSource(source: Pick<BoardSource, "kind" | "id">, authority: ApiAuthority): void {
  const key = JSON.stringify([authority.revision, source.kind, source.id])
  if (store.activeKey === key) return
  const storageKey = JSON.stringify([getServerUrl(), source.kind, source.id])
  const next = [...recentConversations.filter((item) => item !== key), key].slice(-MAX_CONVERSATIONS)
  batch(() => {
    if (!store.conversations[key]) {
      setStore("conversations", key, {
        storageKey,
        expandedCards: loadFromStorage(storageKey),
        expandedDisclosures: {},
        sourceExcerptPositions: {},
        sideChatReadingPositions: {},
        toolPayloadDisplays: {},
        artifactDisplays: {},
      })
    }
    for (const retired of recentConversations) {
      if (!next.includes(retired)) setStore("conversations", retired, undefined)
    }
    recentConversations = next
    setStore("activeKey", key)
  })
}

/** Deselect the current view; its bounded record remains available on return. */
export function clearConversationUiState(): void {
  setStore("activeKey", "")
}

/** Read the effective expanded state for a card. */
export function cardExpanded(id: string, defaultVal = true): boolean {
  if (!id) return defaultVal
  return currentState()?.expandedCards[id] ?? defaultVal
}

/** Directly set a card's expanded state (used by bulk operations). */
export function setCardExpanded(id: string, value: boolean): void {
  const current = currentState()
  if (!id || !current) return
  setStore("conversations", store.activeKey, "expandedCards", remember(id, value))
  saveActiveConversation()
}

/** Read conversation-scoped execution/reasoning presentation state. Unlike card
 * folding, disclosures are intentionally independent of runtime status: a
 * data refresh must not rewrite the operator's current page arrangement. */
export function conversationDisclosureExpanded(id: string, defaultVal = false): boolean {
  if (!id) return defaultVal
  return currentState()?.expandedDisclosures[id] ?? defaultVal
}

export function setConversationDisclosureExpanded(id: string, value: boolean): void {
  const current = currentState()
  if (!id || !current) return
  setStore("conversations", store.activeKey, "expandedDisclosures", remember(id, value))
}

/** Source reading intent belongs to the same retained conversation record. */
export function sourceExcerptReadingPosition(id: string): { top: number; anchor?: TextReadingAnchor } | undefined {
  return currentState()?.sourceExcerptPositions[id]
}

export function setSourceExcerptReadingPosition(id: string, position: { top: number; anchor?: TextReadingAnchor }): void {
  const current = currentState()
  if (!id || !current || !Number.isFinite(position.top)) return
  setStore("conversations", store.activeKey, "sourceExcerptPositions", remember(id, { ...position, top: Math.max(0, position.top) }))
}

export function sideChatReadingPosition(id: string): ConversationReadingPosition | undefined {
  return currentState()?.sideChatReadingPositions[id]
}

export function toolPayloadDisplayState(id: string): ToolPayloadDisplayState | undefined {
  return currentState()?.toolPayloadDisplays[id]
}

export function setToolPayloadDisplayState(id: string, value: ToolPayloadDisplayState): void {
  const current = currentState()
  if (!id || !current) return
  const next = { ...current.toolPayloadDisplays[id], ...value }
  setStore("conversations", store.activeKey, "toolPayloadDisplays", remember(id, next))
}

function standaloneArtifactDisplayKey(id: string): string {
  return JSON.stringify([captureApiAuthority().revision, id])
}

/** Delivery browsing follows the same API/source lifetime as other disclosures.
 * Only presentation keys live here; resources and content remain reader-owned.
 * When rendered outside an active conversation (e.g. direct Artifact Space entry),
 * presentation state falls back to the authority-scoped standalone bucket so
 * dashboard filters, network search, and code/diff search remain interactive. */
export function conversationArtifactDisplayState(id: string): ConversationArtifactDisplayState | undefined {
  if (!id) return undefined
  const current = currentState()
  if (current) return current.artifactDisplays[id]
  return store.standaloneArtifactDisplays[standaloneArtifactDisplayKey(id)]
}

export function setConversationArtifactDisplayState(id: string, value: ConversationArtifactDisplayState): void {
  if (!id) return
  const current = currentState()
  if (current) {
    const next = { ...current.artifactDisplays[id], ...value }
    setStore("conversations", store.activeKey, "artifactDisplays", remember(id, next))
    return
  }
  const key = standaloneArtifactDisplayKey(id)
  const next = { ...store.standaloneArtifactDisplays[key], ...value }
  setStore("standaloneArtifactDisplays", remember(key, next))
}

export function setSideChatReadingPosition(id: string, position: ConversationReadingPosition): void {
  const current = currentState()
  if (!id || !current || !Number.isFinite(position.top)) return
  setStore("conversations", store.activeKey, "sideChatReadingPositions", remember(id, { ...position, top: Math.max(0, position.top) }))
}

/** One visible main reader supplies its actual intent before projection retirement. */
export function registerMainReadingCapture(capture: () => void): () => void {
  captureMainReader = capture
  return () => {
    if (captureMainReader === capture) captureMainReader = undefined
  }
}

export function captureMainReadingPosition(): void {
  captureMainReader?.()
}

export function mainReadingPosition(key: string): MainConversationReadingPosition | undefined {
  return store.mainReadingPositions[key]
}

/** Main view memory crosses primary selection, but not its captured API authority. */
export function setMainReadingPosition(key: string, position: MainConversationReadingPosition): void {
  if (!key || !Number.isFinite(position.top)) return
  setStore("mainReadingPositions", remember(key, { ...position, top: Math.max(0, position.top) }, MAX_MAIN_READERS))
}

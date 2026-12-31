import { createStore, produce, unwrap } from "solid-js/store"
import { type ApiAuthority } from "../services/api-state"
import type { ConversationReadingAnchor, TextReadingAnchor } from "../utils/conversation-reading-anchor"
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
  find?: {
    open: boolean
    query: string
    caseSensitive: boolean
    entireWord: boolean
    matchDiacritics: boolean
    current?: number
  }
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
  receiptExpanded?: boolean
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

type ArtifactCodeReader = { source?: string; language?: string; position?: CodeEditorReadingPosition }

type ConversationUiState = {
  storageKey: string
  expandedCards: Record<string, boolean>
  expandedDisclosures: Record<string, boolean>
  sourceExcerptPositions: Record<string, { top: number; anchor?: TextReadingAnchor }>
  sideChatReadingPositions: Record<string, ConversationReadingPosition>
  toolPayloadDisplays: Record<string, ToolPayloadDisplayState>
  artifactDisplays: Record<string, ConversationArtifactDisplayState>
}

export interface SpreadsheetDraftRecord {
  readonly snapshot: string
  readonly revision: number
  readonly publisherID: string
}

const [store, setStore] = createStore({
  activeKey: "",
  conversations: {} as Record<string, ConversationUiState | undefined>,
  mainReadingPositions: {} as Record<string, MainConversationReadingPosition>,
  artifactCodeReaders: {} as Record<string, ArtifactCodeReader>,
  artifactSpreadsheetDrafts: {} as Record<string, SpreadsheetDraftRecord>,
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

export { store, setStore, store as conversationUiStore }

export const MAX_UI_ENTRIES = 200

export function remember<T>(id: string, value: T, limit = MAX_UI_ENTRIES) {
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

export function artifactCodeLocalDraft(
  id: string,
  authority: ApiAuthority,
): { source: string; language?: string } | undefined {
  const entry = store.artifactCodeReaders[JSON.stringify([authority.revision, id])]
  return entry?.source !== undefined ? { source: entry.source, language: entry.language } : undefined
}

export function setArtifactCodeSource(
  id: string,
  original: string,
  value: string,
  authority: ApiAuthority,
  language?: string,
): void {
  const key = JSON.stringify([authority.revision, id])
  if (value === original) {
    setStore("artifactCodeReaders", key, undefined)
    return
  }
  // A new document supersedes a retired selection and scroll snapshot.
  setStore("artifactCodeReaders", remember(key, { source: value, ...(language ? { language } : {}) }))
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

/** Single reactive authority for an editable workbook shared across Space and Chat views. */
export function artifactSpreadsheetDraftRecord(
  id: string,
  authority: ApiAuthority,
): SpreadsheetDraftRecord | undefined {
  return store.artifactSpreadsheetDrafts[JSON.stringify([authority.revision, id])]
}

export function artifactSpreadsheetSnapshot(id: string, authority: ApiAuthority): string | undefined {
  return artifactSpreadsheetDraftRecord(id, authority)?.snapshot
}

export function setArtifactSpreadsheetSnapshot(
  id: string,
  snapshot: string,
  authority: ApiAuthority,
  publisherID = "retired",
): number {
  const key = JSON.stringify([authority.revision, id])
  const existing = store.artifactSpreadsheetDrafts[key]
  if (existing && existing.snapshot === snapshot) return existing.revision
  const revision = (existing?.revision ?? 0) + 1
  setStore("artifactSpreadsheetDrafts", remember(key, { snapshot, revision, publisherID }))
  return revision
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

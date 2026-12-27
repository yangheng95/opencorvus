import { createSignal } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { parseQuotation, quotedPrompt, type Quotation } from "./quotation"
import { randomUUID } from "../utils/random-id"
import { projectDirectoryKey } from "../utils/project-directory"
import { isWindowsPath } from "../utils/server-path"
import { composerMentionDirectiveRanges, setComposerMentionDirectiveSelected } from "./composer-mention"
import { openBrowserRecord, type BrowserRecord, type BrowserRecordMutation } from "./browser-record-storage"

export interface ComposerDraftAttachment {
  url: string
  mime: string
  filename: string
  kind: "file" | "folder"
  size?: number
  directory?: string
  sha?: string
  attachmentRevision?: string
}

export interface ComposerDraftEntry {
  text: string
  draftEpoch?: string
  quotationEpoch?: string
  quotation?: Quotation
  attachments?: ComposerDraftAttachment[]
  submission?: { messageID: string; text: string }
  updated: number
}

export type ComposerDraftRecords = Record<string, ComposerDraftEntry>
type DraftMutationResult<T> = BrowserRecordMutation<ComposerDraftRecords, T>
type DraftMutation<T> = (records: ComposerDraftRecords) => DraftMutationResult<T>

const DRAFT_CHANNEL_NAME = "opencorvus-composer-drafts"
const MAX_COMPOSER_DRAFTS = 120

export function normalizeComposerDraftKey(key: string | null | undefined): string {
  return typeof key === "string" ? key.trim() : ""
}

export function composerDraftKey(...parts: string[]): string {
  return parts.map((part) => encodeURIComponent(part)).join(":")
}

let launcherPageID = randomUUID()

function identifyLauncherPage(): void {
  // A newly opened tab can inherit a copy of its opener's sessionStorage.
  // Only an actual refresh resumes the previous page's launcher.
  const [navigation] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[]
  const key = "opencorvus-launcher-page"
  try {
    const saved = navigation?.type === "reload" && sessionStorage.getItem(key)
    if (saved) launcherPageID = saved
    else sessionStorage.setItem(key, launcherPageID)
  } catch (error) {
    console.warn("[composer-draft] cannot remember this page across reloads", error)
  }
}

export function workspaceComposerDraftKey(taskID: string, sessionID: string, directory: string, pageID = launcherPageID): string {
  if (taskID) return composerDraftKey("task", taskID)
  if (sessionID) return composerDraftKey("session", sessionID)
  const project = isWindowsPath(directory) ? projectDirectoryKey(directory) : directory
  return composerDraftKey("launcher", "new", project, pageID)
}

function migratedProjectDraftKey(key: string): string {
  const prefix = "launcher:new:"
  if (!key.startsWith(prefix)) return key
  try {
    const directory = decodeURIComponent(key.slice(prefix.length))
    return isWindowsPath(directory) ? composerDraftKey("launcher", "new", projectDirectoryKey(directory)) : key
  } catch {
    return key
  }
}

export function migrateProjectComposerDrafts(records: ComposerDraftRecords): ComposerDraftRecords {
  const groups = new Map<string, ComposerDraftEntry[]>()
  for (const [key, entry] of Object.entries(records)) {
    const projectKey = migratedProjectDraftKey(key)
    const group = groups.get(projectKey)
    if (group) group.push(entry)
    else groups.set(projectKey, [entry])
  }
  return Object.fromEntries([...groups].map(([key, entries]) => {
    if (entries.length === 1) return [key, entries[0]!]
    entries.sort((left, right) => left.updated - right.updated)
    const latest = entries.at(-1)!
    const texts = [...new Set(entries.map((entry) => quotedPrompt(entry.text, entry.quotation)))]
    return [key, texts.length === 1 ? latest : { text: texts.join("\n\n"), updated: latest.updated }]
  }))
}

/** Version 3 assigns each existing launcher to the page performing the upgrade. */
export function migrateLauncherDrafts(records: ComposerDraftRecords, pageID: string): ComposerDraftRecords {
  const launcher = composerDraftKey("launcher", "new")
  return Object.fromEntries(Object.entries(migrateProjectComposerDrafts(records)).map(([key, entry]) => {
    if (key === launcher) return [workspaceComposerDraftKey("", "", "", pageID), entry]
    if (key.startsWith(launcher + ":")) return [key + ":" + encodeURIComponent(pageID), entry]
    return [key, entry]
  }))
}

function connectionIndependentText(text: string): string {
  let result = text
  for (const directive of composerMentionDirectiveRanges(text)) {
    result = setComposerMentionDirectiveSelected(result, directive.kind, directive.value, false)
  }
  return result
}

/** Capture once, before a workspace or connection save can yield to a different author. */
export function prepareComposerDraftDeparture(key: string) {
  const source = captureComposerDraftRevision(key)
  const launcher = workspaceComposerDraftKey("", "", "")
  const entry = source?.entry
  const text = entry ? connectionIndependentText(entry.text) : ""
  const bound = Boolean(entry && (entry.attachments?.length || entry.quotation || entry.submission || text !== entry.text))
  const updated = Date.now()
  const depart = (records: ComposerDraftRecords) => {
    const current = records[key]
    if (!source || !current || !sameComposerDraftRevision(source, { key, entry: current })) return { records, value: false }
    // Leave connection-bound drafts under their author. The new launcher gets
    // portable prose only, and an independently authored launcher always wins.
    if (key !== launcher && (records[launcher] || !text || (bound && Object.keys(records).length >= MAX_COMPOSER_DRAFTS))) {
      return { records, value: bound }
    }
    if (key === launcher && !bound) return { records, value: false }
    const next = { ...records }
    if (!bound || key === launcher) delete next[key]
    if (text) next[launcher] = { text, updated, draftEpoch: source.entry.draftEpoch }
    return { records: next, value: bound }
  }
  let pending = true
  const release = () => { pending = false }
  return {
    release,
    commit: () => {
      if (!pending) return false
      release()
      const preview = depart(composerDraftStore.drafts)
      if (preview.records !== composerDraftStore.drafts) {
        void mutateComposerDrafts(key, depart, preview).catch(reportDraftFailure)
      }
      return preview.value
    },
  }
}

function parseDraftAttachments(raw: unknown): ComposerDraftAttachment[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const parsed: ComposerDraftAttachment[] = []
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue
    const candidate = item as Record<string, unknown>
    if (
      typeof candidate.url !== "string" ||
      !candidate.url.trim() ||
      typeof candidate.mime !== "string" ||
      typeof candidate.filename !== "string" ||
      (candidate.kind !== "file" && candidate.kind !== "folder")
    ) {
      continue
    }
    parsed.push({
      ...(typeof candidate.sha === "string" ? { sha: candidate.sha } : {}),
      ...(typeof candidate.attachmentRevision === "string" ? { attachmentRevision: candidate.attachmentRevision } : {}),
      url: candidate.url,
      mime: candidate.mime,
      filename: candidate.filename,
      kind: candidate.kind,
      ...(typeof candidate.size === "number" && Number.isFinite(candidate.size) ? { size: candidate.size } : {}),
      ...(typeof candidate.directory === "string" && candidate.directory.trim()
        ? { directory: candidate.directory }
        : {}),
    })
  }
  return parsed.length > 0 ? parsed : undefined
}

export function parseComposerDraftRecords(raw: string | null | undefined): ComposerDraftRecords {
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
  const records: ComposerDraftRecords = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (!key || !value || typeof value !== "object" || Array.isArray(value)) continue
    const text = (value as { text?: unknown }).text
    const updated = (value as { updated?: unknown }).updated
    if (typeof text !== "string") continue
    if (typeof updated !== "number" || !Number.isFinite(updated) || updated <= 0) continue
    const quotation = parseQuotation((value as { quotation?: unknown }).quotation)
    const attachments = parseDraftAttachments((value as { attachments?: unknown }).attachments)
    const submitted = (value as { submission?: ComposerDraftEntry["submission"] }).submission
    const submission =
      submitted &&
      typeof submitted.messageID === "string" &&
      submitted.messageID.startsWith("msg_") &&
      typeof submitted.text === "string"
        ? { messageID: submitted.messageID, text: submitted.text }
        : undefined
    const { draftEpoch, quotationEpoch } = value as ComposerDraftEntry
    records[key] = {
      ...(typeof draftEpoch === "string" ? { draftEpoch } : {}),
      ...(typeof quotationEpoch === "string" ? { quotationEpoch } : {}),
      text,
      updated,
      ...(quotation ? { quotation } : {}),
      ...(attachments ? { attachments } : {}),
      ...(submission ? { submission } : {}),
    }
  }
  return records
}

export function pruneComposerDraftRecords(
  records: ComposerDraftRecords,
  maxEntries = MAX_COMPOSER_DRAFTS,
): ComposerDraftRecords {
  const entries = Object.entries(records)
    .filter(
      ([, entry]) =>
        entry.text.length > 0 || entry.quotation || entry.submission || (entry.attachments?.length ?? 0) > 0,
    )
    .sort((left, right) => right[1].updated - left[1].updated)
    .slice(0, Math.max(0, maxEntries))
  return Object.fromEntries(entries)
}

export function nextComposerDraftRecords(input: {
  records: ComposerDraftRecords
  key: string | null | undefined
  text: string
  updated: number
  draftEpoch?: string
  maxEntries?: number
}): ComposerDraftRecords {
  const key = normalizeComposerDraftKey(input.key)
  if (!key) return input.records
  const next: ComposerDraftRecords = { ...input.records }
  const existing = next[key]
  if (input.text.length === 0 && !existing?.quotation && !existing?.submission && !(existing?.attachments?.length)) {
    delete next[key]
  } else {
    next[key] = {
      ...existing, text: input.text, updated: input.updated,
      ...(input.draftEpoch ? { draftEpoch: input.draftEpoch } : {}),
    }
  }
  return pruneComposerDraftRecords(next, input.maxEntries ?? MAX_COMPOSER_DRAFTS)
}

export const [composerDraftStore, setComposerDraftStore] = createStore<{ drafts: ComposerDraftRecords }>({
  drafts: {},
})

const [composerDraftsReady, setComposerDraftsReady] = createSignal(false)
export { composerDraftsReady }

type OpenDraftRecord = () => Promise<BrowserRecord<ComposerDraftRecords>>

export class DraftPersistenceError extends Error {
  override readonly name = "DraftPersistenceError"
  constructor(readonly key: string, readonly editID: number, cause: unknown) {
    super("Composer draft transaction failed", { cause })
  }
}

const [draftPersistenceError, setDraftPersistenceError] = createSignal<DraftPersistenceError>()
export { draftPersistenceError }
interface DraftStorageOwner {
  open: OpenDraftRecord
  database?: Promise<BrowserRecord<ComposerDraftRecords>>
  channel: BroadcastChannel
  tail: Promise<void>
}

let draftStorage: DraftStorageOwner | undefined
let editSequence = 0
const pendingDraftPreviews = new Map<number, DraftMutation<unknown>>()

function publishDrafts(records: ComposerDraftRecords): void {
  setComposerDraftStore("drafts", reconcile(records))
}

function publishCommittedDrafts(records: ComposerDraftRecords): void {
  for (const preview of pendingDraftPreviews.values()) records = preview(records).records
  publishDrafts(records)
}

function closeDraftRecord(owner: DraftStorageOwner) {
  const opening = owner.database
  owner.database = undefined
  if (opening) void opening.then(db => db.close(), cause => console.warn("[composer-draft] open failed", cause))
}

/** Version 4 preserves page-owned launcher keys and assigns each authored part an identity. */
export function migrateComposerDraftRevisions(records: ComposerDraftRecords, pageID: string): ComposerDraftRecords {
  const legacy = Object.entries(records).filter(([key]) =>
    key === "launcher:new" || (key.startsWith("launcher:new:") && key.split(":").length === 3))
  const migrated = { ...records }
  for (const [key] of legacy) delete migrated[key]
  Object.assign(migrated, migrateLauncherDrafts(Object.fromEntries(legacy), pageID))
  return Object.fromEntries(Object.entries(migrated).map(([key, entry]) => [key, {
    ...entry,
    draftEpoch: entry.draftEpoch ?? randomUUID(),
    ...(entry.quotation ? { quotationEpoch: entry.quotationEpoch ?? randomUUID() } : {}),
    ...(entry.attachments ? { attachments: entry.attachments.map(item => ({
      ...item, attachmentRevision: item.attachmentRevision ?? randomUUID(),
    })) } : {}),
  }]))
}

function openDraftRecord() {
  return openBrowserRecord<ComposerDraftRecords>({
    name: "opencorvus-composer-drafts",
    store: "drafts",
    key: "records",
    initialValue: () => ({}),
    upgrade: { version: 4, migrate: records => migrateComposerDraftRevisions(records, launcherPageID) },
  })
}

export function startComposerDraftStorage(open: OpenDraftRecord = openDraftRecord): () => void {
  if (typeof window !== "undefined") identifyLauncherPage()
  const owner: DraftStorageOwner = { open, channel: new BroadcastChannel(DRAFT_CHANNEL_NAME), tail: Promise.resolve() }
  draftStorage = owner
  const refresh = () => {
    owner.tail = owner.tail.then(async () => {
      if (draftStorage !== owner) return
      try {
        const db = await (owner.database ??= owner.open())
        const records = await db.read()
        if (draftStorage !== owner) return
        publishCommittedDrafts(records)
        setComposerDraftsReady(true)
      } catch (cause) {
        if (draftStorage !== owner) return
        closeDraftRecord(owner)
        setComposerDraftsReady(false)
        setDraftPersistenceError(new DraftPersistenceError("", ++editSequence, cause))
      }
    })
  }
  owner.channel.onmessage = refresh
  refresh()
  return () => {
    if (draftStorage !== owner) return
    draftStorage = undefined
    setComposerDraftsReady(false)
    owner.channel.close()
    closeDraftRecord(owner)
  }
}

// Only authored edits are optimistic. Retry identities and acknowledgements
// settle exclusively from the read/write transaction's completion receipt.
function mutateComposerDrafts<T>(
  key: string,
  mutate: DraftMutation<T>,
  preview?: true | DraftMutationResult<T>,
): Promise<T> {
  const owner = draftStorage
  const editID = ++editSequence
  if (preview) {
    const local = preview === true ? mutate(composerDraftStore.drafts) : preview
    pendingDraftPreviews.set(editID, mutate)
    publishDrafts(local.records)
  }
  if (!owner) {
    const error = new DraftPersistenceError(key, editID, new Error("Draft storage is not open"))
    setDraftPersistenceError(error)
    return Promise.reject(error)
  }
  const transaction = owner.tail.then(async () => {
    if (draftStorage !== owner) throw new DOMException("Draft owner retired", "AbortError")
    const db = await (owner.database ??= owner.open())
    if (draftStorage !== owner) throw new DOMException("Draft owner retired", "AbortError")
    const result = await db.write(records => {
      for (const [id, edit] of pendingDraftPreviews) {
        if (id >= editID) break
        records = edit(records).records
      }
      return mutate(records)
    })
    for (const id of pendingDraftPreviews.keys()) if (id <= editID) pendingDraftPreviews.delete(id)
    if (draftStorage !== owner) throw new DOMException("Draft owner retired", "AbortError")
    publishCommittedDrafts(result.records)
    setComposerDraftsReady(true)
    setDraftPersistenceError(undefined)
    owner.channel.postMessage(null)
    return result.value
  }).catch(cause => {
    if (draftStorage !== owner) throw cause
    closeDraftRecord(owner)
    setComposerDraftsReady(false)
    throw new DraftPersistenceError(key, editID, cause)
  })
  // Later writes retry earlier pending edits in order, in the same transaction.
  owner.tail = transaction.then(() => undefined, reportDraftFailure)
  return transaction
}

export function reportDraftFailure(error: unknown) {
  if (error instanceof DraftPersistenceError) {
    setDraftPersistenceError(error)
    return
  }
  console.error("[composer-draft] persistence failed", error)
}

export function retryDraftPersistence() {
  return mutateComposerDrafts(draftPersistenceError()?.key ?? "", records => ({ records, value: undefined }))
}

export function composerDraftText(key: string | null | undefined): string {
  const normalized = normalizeComposerDraftKey(key)
  return normalized ? (composerDraftStore.drafts[normalized]?.text ?? "") : ""
}

export function composerDraftAttachments(key: string | null | undefined): ComposerDraftAttachment[] {
  const normalized = normalizeComposerDraftKey(key)
  const list = normalized ? composerDraftStore.drafts[normalized]?.attachments : undefined
  return list ? list.map(({ attachmentRevision, ...item }) => item) : []
}

export function setComposerDraftAttachments(
  key: string | null | undefined,
  attachments: readonly ComposerDraftAttachment[],
  edit?: { removedIndex?: number; previousCount: number },
): void {
  const normalized = normalizeComposerDraftKey(key)
  if (!normalized) return
  const updated = Date.now()
  const previous = composerDraftStore.drafts[normalized]?.attachments ?? []
  const unmatched = previous.filter((_, index) => index !== edit?.removedIndex && index < (edit?.previousCount ?? previous.length))
  // Allocate once, outside the replayable mutation. Equal files may be staged more than once.
  const staged = attachments.map(item => {
    const index = unmatched.findIndex(candidate => sameDraftAttachments([candidate], [item]))
    const existing = index < 0 ? undefined : unmatched.splice(index, 1)[0]
    return {
      url: item.url, mime: item.mime, filename: item.filename, kind: item.kind,
      ...(item.sha ? { sha: item.sha } : {}),
      ...(typeof item.size === "number" && Number.isFinite(item.size) ? { size: item.size } : {}),
      ...(item.directory ? { directory: item.directory } : {}),
      attachmentRevision: existing?.attachmentRevision ?? randomUUID(),
    }
  })
  const priorIDs = new Set(previous.map(item => item.attachmentRevision))
  void mutateComposerDrafts(normalized, records => {
    const entry = records[normalized]
    // An earlier acceptance may have consumed some of the chips since the editor's last read.
    const live = new Set(entry?.attachments?.map(item => item.attachmentRevision))
    const remaining = staged.filter(item => !priorIDs.has(item.attachmentRevision) || live.has(item.attachmentRevision))
    const next: ComposerDraftEntry = { ...entry, text: entry?.text ?? "", updated }
    if (remaining.length) next.attachments = remaining
    else delete next.attachments
    return { records: pruneComposerDraftRecords({ ...records, [normalized]: next }), value: undefined }
  }, true).catch(reportDraftFailure)
}

/** Accept into a still-empty draft under the same transaction that observes other tabs' writes. */
export function acceptComposerPrediction(key: string, text: string, current: () => boolean): Promise<boolean> {
  const normalized = normalizeComposerDraftKey(key)
  const updated = Date.now()
  const draftEpoch = randomUUID()
  return mutateComposerDrafts(normalized, (records) => {
    if (!normalized || records[normalized] || !current()) return { records, value: false }
    return { records: nextComposerDraftRecords({ records, key: normalized, text, updated, draftEpoch }), value: true }
  })
}

export function setComposerDraft(key: string | null | undefined, text: string): void {
  const normalized = normalizeComposerDraftKey(key)
  if (!normalized) return
  const updated = Date.now()
  const draftEpoch = randomUUID()
  void mutateComposerDrafts(normalized, (records) => ({
    records: nextComposerDraftRecords({ records, key: normalized, text, updated, draftEpoch }),
    value: undefined,
  }), true).catch(reportDraftFailure)
}

/** Transfer input to its admitted workspace scope while preserving independently authored drafts. */
export function moveComposerDraft(sourceKey: string, targetKey: string): void {
  const source = normalizeComposerDraftKey(sourceKey)
  const target = normalizeComposerDraftKey(targetKey)
  if (!source || !target || source === target) return
  const updated = Date.now()
  void mutateComposerDrafts(source, (records) => {
    const entry = records[source]
    const destination = records[target]
    // Cross-page moves require an explicit choice and its captured revision.
    if (launcherPrefix(source) && launcherPrefix(target) && source.split(":").at(-1) !== target.split(":").at(-1))
      return { records, value: undefined }
    if (!entry || destination) return { records, value: undefined }
    const next = {
      ...records,
      [target]: {
        text: entry.text,
        draftEpoch: entry.draftEpoch,
        quotationEpoch: entry.quotationEpoch,
        ...(entry.quotation ? { quotation: entry.quotation } : {}),
        ...(entry.attachments?.length ? { attachments: entry.attachments.map((item) => ({ ...item })) } : {}),
        updated,
      },
    }
    delete next[source]
    return { records: pruneComposerDraftRecords(next), value: undefined }
  }, true).catch(reportDraftFailure)
}

export interface ComposerDraftRevision {
  key: string
  entry: ComposerDraftEntry
}

/** Capture the actual record owned by a request, without another persisted draft. */
export function captureComposerDraftRevision(key: string | null | undefined): ComposerDraftRevision | undefined {
  const normalized = normalizeComposerDraftKey(key)
  const entry = composerDraftStore.drafts[normalized]
  return entry ? {
    key: normalized,
    entry: {
      ...entry,
      ...(entry.quotation ? { quotation: { ...entry.quotation } } : {}),
      ...(entry.attachments ? { attachments: entry.attachments.map((item) => ({ ...item })) } : {}),
      ...(entry.submission ? { submission: { ...entry.submission } } : {}),
    },
  } : undefined
}

export function sameDraftAttachments(
  a: readonly ComposerDraftAttachment[] | undefined,
  b: readonly ComposerDraftAttachment[] | undefined,
): boolean {
  const left = a ?? []
  const right = b ?? []
  if (left.length !== right.length) return false
  return left.every((item, index) => {
    const other = right[index]
    return Boolean(
      other &&
        item.sha === other.sha &&
        item.url === other.url &&
        item.mime === other.mime &&
        item.filename === other.filename &&
        item.kind === other.kind &&
        item.size === other.size &&
        item.directory === other.directory,
    )
  })
}

/** Match complete author revisions, including their scope and retained request identity. */
export function sameComposerDraftRevision(a: ComposerDraftRevision, b: ComposerDraftRevision): boolean {
  return a.entry.draftEpoch === b.entry.draftEpoch && a.entry.quotationEpoch === b.entry.quotationEpoch &&
    (a.entry.attachments ?? []).every((item, i) => item.attachmentRevision === b.entry.attachments?.[i]?.attachmentRevision) &&
    a.key === b.key && a.entry.updated === b.entry.updated && a.entry.text === b.entry.text &&
    a.entry.quotation?.text === b.entry.quotation?.text &&
    a.entry.quotation?.sessionID === b.entry.quotation?.sessionID &&
    a.entry.quotation?.messageID === b.entry.quotation?.messageID &&
    sameDraftAttachments(a.entry.attachments, b.entry.attachments) &&
    a.entry.submission?.messageID === b.entry.submission?.messageID &&
    a.entry.submission?.text === b.entry.submission?.text
}

function launcherPrefix(key: string): string | undefined {
  return key.startsWith("launcher:new:") ? key.slice(0, key.lastIndexOf(":") + 1) : undefined
}

/** Only unchanged, complete payloads keep their retry identity. A split
 * leaves local attachments with their author and moves just prose and quote. */
export function launcherDraftTransfer(entry: ComposerDraftEntry) {
  const attachmentCount = entry.attachments?.length ?? 0
  const preview = entry.text.trim() || entry.quotation?.text
  const movable = preview
    ? attachmentCount
      ? { text: entry.text, draftEpoch: entry.draftEpoch, quotationEpoch: entry.quotationEpoch, ...(entry.quotation ? { quotation: entry.quotation } : {}), updated: entry.updated }
      : entry
    : undefined
  const retained = attachmentCount
    ? { text: "", attachments: entry.attachments, updated: entry.updated }
    : undefined
  return { preview, movable, retained, attachmentCount }
}

/** Other pages' unsent drafts are available by explicit choice within this launcher only. */
export function otherLauncherDrafts(target: string): ComposerDraftRevision[] {
  const prefix = launcherPrefix(target)
  if (!prefix || composerDraftStore.drafts[target]) return []
  return Object.keys(composerDraftStore.drafts)
    .filter((key) => key !== target && launcherPrefix(key) === prefix)
    .map((key) => captureComposerDraftRevision(key)!)
    .filter(({ entry }) => {
      const { movable, retained } = launcherDraftTransfer(entry)
      return movable || retained
    })
    .sort((a, b) => b.entry.updated - a.entry.updated)
}

export function takeLauncherDraft(source: ComposerDraftRevision, target: string): Promise<boolean> {
  const prefix = launcherPrefix(target)
  if (!prefix || launcherPrefix(source.key) !== prefix) return Promise.resolve(false)
  return mutateComposerDrafts(source.key, (records) => {
    const current = records[source.key]
    if (records[target] || !current || !sameComposerDraftRevision(source, { key: source.key, entry: current })) {
      return { records, value: false }
    }
    const { movable, retained } = launcherDraftTransfer(current)
    if (!movable) return { records, value: false }
    const next: ComposerDraftRecords = { ...records, [target]: movable }
    if (retained) next[source.key] = retained
    else delete next[source.key]
    return { records: next, value: true }
  })
}

/** Reconcile a receipt inside the same serialized transaction that sees all intervening edits. */
export function settleAcceptedComposerDraft(revision: ComposerDraftRevision): Promise<boolean> {
  const { key, entry: sent } = revision
  const sentIDs = new Set(sent.attachments?.map(item => item.attachmentRevision))
  return mutateComposerDrafts(key, records => {
    const current = records[key]
    if (!current) return { records, value: false }
    const next = { ...current }
    const consumeText = current.draftEpoch === sent.draftEpoch && current.text === sent.text
    if (consumeText) {
      next.text = ""
      delete next.draftEpoch
    }
    if (sent.quotation && current.quotationEpoch === sent.quotationEpoch &&
        current.quotation?.text === sent.quotation.text && current.quotation.messageID === sent.quotation.messageID &&
        current.quotation.sessionID === sent.quotation.sessionID) {
      delete next.quotation
      delete next.quotationEpoch
    }
    if (current.attachments) {
      next.attachments = current.attachments.filter(item =>
        !item.attachmentRevision || !sentIDs.has(item.attachmentRevision))
      if (!next.attachments.length) delete next.attachments
    }
    if (current.submission?.messageID === sent.submission?.messageID) delete next.submission
    return { records: pruneComposerDraftRecords({ ...records, [key]: next }), value: consumeText }
  })
}

/** Consume only the unchanged author's record after its real acceptance receipt. */
export function clearComposerDraftRevision(revision: ComposerDraftRevision): Promise<boolean> {
  return mutateComposerDrafts(revision.key, (records) => {
    const current = records[revision.key]
    if (!current || !sameComposerDraftRevision(revision, { key: revision.key, entry: current })) {
      return { records, value: false }
    }
    const next = { ...records }
    delete next[revision.key]
    return { records: next, value: true }
  })
}

/** A confirmed operator cancellation retires its retry identity, preserving prose. */
export function forgetComposerSubmission(key: string, messageID: string): void {
  const updated = Date.now()
  void mutateComposerDrafts(key, (records) => {
    const current = records[key]
    if (current?.submission?.messageID !== messageID) return { records, value: undefined }
    const { submission, ...entry } = current
    return {
      records: pruneComposerDraftRecords({ ...records, [key]: { ...entry, updated } }),
      value: undefined,
    }
  }, true).catch(reportDraftFailure)
}

/** Retain one identity for exact serialized request content across transport retries. */
export function composerSubmission(key: string, text: string): Promise<{ messageID: string; text: string }> {
  const submission = { messageID: `msg_${randomUUID()}`, text }
  const updated = Date.now()
  return mutateComposerDrafts(key, (records) => {
    const current = records[key]
    if (current?.submission?.text === text) return { records, value: { ...current.submission } }
    return {
      records: { ...records, [key]: { ...current, text: current?.text ?? "", updated, submission } },
      value: { ...submission },
    }
  })
}

export function composerQuotation(key: string | null | undefined): Quotation | undefined {
  return composerDraftStore.drafts[normalizeComposerDraftKey(key)]?.quotation
}

export function setComposerQuotation(key: string | null | undefined, quotation: Quotation | undefined): void {
  const normalized = normalizeComposerDraftKey(key)
  if (!normalized) return
  const updated = Date.now()
  const source = quotation ? { ...quotation } : undefined
  const quotationEpoch = randomUUID()
  void mutateComposerDrafts(normalized, (records) => {
    const existing = records[normalized]
    const nextEntry: ComposerDraftEntry = {
      text: existing?.text ?? "",
      updated,
      draftEpoch: existing?.draftEpoch,
      ...(source ? { quotation: source, quotationEpoch } : {}),
      ...(existing?.attachments?.length ? { attachments: existing.attachments } : {}),
      ...(existing?.submission ? { submission: existing.submission } : {}),
    }
    return {
      records: pruneComposerDraftRecords({
        ...records,
        [normalized]: nextEntry,
      }),
      value: undefined,
    }
  }, true).catch(reportDraftFailure)
}

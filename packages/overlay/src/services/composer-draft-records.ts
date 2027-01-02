import { createSignal, untrack } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { ComposerIntentSchema, type ComposerIntent } from "@opencorvus-ai/transport-protocol"
import { parseQuotation, quotedPrompt, type Quotation } from "./quotation"
import { randomUUID } from "../utils/random-id"
import { projectDirectoryKey } from "../utils/project-directory"
import { isWindowsPath } from "../utils/server-path"
import { openBrowserRecord, type BrowserRecord, type BrowserRecordMutation } from "./browser-record-storage"
import { setUnsavedExitGuardState } from "./unsaved-exit-guard"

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
  /** New requests only. Older drafts have no recorded choice. */
  intent?: ComposerIntent
  draftEpoch?: string
  quotationEpoch?: string
  quotation?: Quotation
  attachments?: ComposerDraftAttachment[]
  submission?: { messageID: string; text: string }
  model?: string
  variant?: string
  updated: number
}

export type ComposerDraftRecords = Record<string, ComposerDraftEntry>
type DraftMutationResult<T> = BrowserRecordMutation<ComposerDraftRecords, T>
type DraftMutation<T> = (records: ComposerDraftRecords) => DraftMutationResult<T>

const DRAFT_CHANNEL_NAME = "opencorvus-composer-drafts"
export const MAX_COMPOSER_DRAFTS = 120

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
    const { draftEpoch, quotationEpoch, model, variant, intent } = value as ComposerDraftEntry
    const choice = ComposerIntentSchema.safeParse(intent)
    records[key] = {
      ...(choice.success && launcherPrefix(key) ? { intent: choice.data } : {}),
      ...(typeof draftEpoch === "string" ? { draftEpoch } : {}),
      ...(typeof quotationEpoch === "string" ? { quotationEpoch } : {}),
      text,
      updated,
      ...(quotation ? { quotation } : {}),
      ...(attachments ? { attachments } : {}),
      ...(submission ? { submission } : {}),
      ...(typeof model === "string" && model.trim() ? { model: model.trim() } : {}),
      ...(typeof variant === "string" ? { variant } : {}),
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

type OpenDraftRecord = (onVersionChange: () => Promise<void>) => Promise<BrowserRecord<ComposerDraftRecords>>

export class DraftPersistenceError extends Error {
  override readonly name = "DraftPersistenceError"
  constructor(readonly key: string, readonly editID: number, cause: unknown) {
    super("Composer draft transaction failed", { cause })
  }
}

const [draftPersistenceError, setDraftPersistenceError] = createSignal<DraftPersistenceError>()
const [draftStorageUpgrade, setDraftStorageUpgrade] = createSignal<"saving" | "reload" | "unsaved">()
export { draftPersistenceError, draftStorageUpgrade }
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

function openDraftRecord(onVersionChange: () => Promise<void>) {
  return openBrowserRecord<ComposerDraftRecords>({
    onVersionChange,
    name: "opencorvus-composer-drafts",
    store: "drafts",
    key: "records",
    initialValue: () => ({}),
    // V5 adds an optional launch intent. The idempotent revision upgrade
    // preserves existing IDs. Never infer a past choice from today's default.
    upgrade: { version: 5, migrate: records => migrateComposerDraftRevisions(records, launcherPageID) },
  })
}

function draftRecord(owner: DraftStorageOwner) {
  if (owner.database) return owner.database
  if (draftStorageUpgrade()) throw new DOMException("Draft storage version changed", "VersionError")
  const retire = async () => {
    if (draftStorage !== owner) return
    setDraftStorageUpgrade("saving")
    setComposerDraftsReady(false)
    await owner.tail
    if (draftStorage !== owner) return
    setDraftStorageUpgrade(pendingDraftPreviews.size ? "unsaved" : "reload")
  }
  owner.database = owner.open(retire).catch(cause => {
    // A newly opened stale bundle can miss the live connection's versionchange.
    if (cause instanceof DOMException && cause.name === "VersionError") void retire()
    throw cause
  })
  return owner.database
}

export function startComposerDraftStorage(open: OpenDraftRecord = openDraftRecord): () => void {
  if (typeof window !== "undefined") identifyLauncherPage()
  const owner: DraftStorageOwner = { open, channel: new BroadcastChannel(DRAFT_CHANNEL_NAME), tail: Promise.resolve() }
  draftStorage = owner
  setDraftStorageUpgrade(undefined)
  const refresh = () => {
    if (draftStorageUpgrade()) return
    owner.tail = owner.tail.then(async () => {
      if (draftStorage !== owner) return
      try {
        const db = await draftRecord(owner)
        const records = await db.read()
        if (draftStorage !== owner) return
        publishCommittedDrafts(records)
        setComposerDraftsReady(!draftStorageUpgrade())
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
    setDraftStorageUpgrade(undefined)
    setComposerDraftsReady(false)
    owner.channel.close()
    closeDraftRecord(owner)
  }
}

// Only authored edits are optimistic. Retry identities and acknowledgements
// settle exclusively from the read/write transaction's completion receipt.
export function mutateComposerDrafts<T>(
  key: string,
  mutate: DraftMutation<T>,
  preview?: true | DraftMutationResult<T>,
): Promise<T> {
  const owner = draftStorage
  const editID = ++editSequence
  if (untrack(draftStorageUpgrade)) {
    return Promise.reject(new DraftPersistenceError(key, editID, new DOMException("Draft storage version changed", "VersionError")))
  }
  if (preview) {
    const local = preview === true ? mutate(composerDraftStore.drafts) : preview
    pendingDraftPreviews.set(editID, mutate)
    setUnsavedExitGuardState("composer:draft", true)
    publishDrafts(local.records)
  }
  if (!owner) {
    const error = new DraftPersistenceError(key, editID, new Error("Draft storage is not open"))
    setDraftPersistenceError(error)
    return Promise.reject(error)
  }
  const transaction = owner.tail.then(async () => {
    let result: { records: ComposerDraftRecords; value: T }
    try {
      if (draftStorage !== owner) throw new DOMException("Draft owner retired", "AbortError")
      const db = await draftRecord(owner)
      if (draftStorage !== owner) throw new DOMException("Draft owner retired", "AbortError")
      result = await db.write(records => {
        for (const [id, edit] of pendingDraftPreviews) {
          if (id >= editID) break
          records = edit(records).records
        }
        return mutate(records)
      })
    } catch (cause) {
      if (draftStorage !== owner) throw cause
      closeDraftRecord(owner)
      setComposerDraftsReady(false)
      throw new DraftPersistenceError(key, editID, cause)
    }
    for (const id of pendingDraftPreviews.keys()) if (id <= editID) pendingDraftPreviews.delete(id)
    setUnsavedExitGuardState("composer:draft", pendingDraftPreviews.size > 0)
    if (draftStorage !== owner) throw new DOMException("Draft owner retired", "AbortError")
    setComposerDraftsReady(!draftStorageUpgrade())
    setDraftPersistenceError(undefined)
    owner.channel.postMessage(null)
    // Reactive subscriber exceptions must never close a healthy IndexedDB handle
    // or misreport a committed write as a draft-storage failure.
    try {
      publishCommittedDrafts(result.records)
    } catch (publicationError) {
      console.error("[composer-draft] subscriber publication failed after commit", publicationError)
    }
    return result.value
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

export interface ComposerDraftRevision {
  key: string
  entry: ComposerDraftEntry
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
  return a.entry.intent?.productPillar === b.entry.intent?.productPillar &&
    a.entry.intent?.conversationTarget === b.entry.intent?.conversationTarget &&
    a.entry.draftEpoch === b.entry.draftEpoch && a.entry.quotationEpoch === b.entry.quotationEpoch &&
    (a.entry.attachments ?? []).every((item, i) => item.attachmentRevision === b.entry.attachments?.[i]?.attachmentRevision) &&
    a.key === b.key && a.entry.updated === b.entry.updated && a.entry.text === b.entry.text &&
    a.entry.quotation?.text === b.entry.quotation?.text &&
    a.entry.quotation?.sessionID === b.entry.quotation?.sessionID &&
    a.entry.quotation?.messageID === b.entry.quotation?.messageID &&
    sameDraftAttachments(a.entry.attachments, b.entry.attachments) &&
    a.entry.submission?.messageID === b.entry.submission?.messageID &&
    a.entry.submission?.text === b.entry.submission?.text &&
    a.entry.model === b.entry.model &&
    a.entry.variant === b.entry.variant
}

export function launcherPrefix(key: string): string | undefined {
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
    ? { text: "", attachments: entry.attachments, updated: entry.updated, ...(entry.intent ? { intent: entry.intent } : {}) }
    : undefined
  return { preview, movable, retained, attachmentCount }
}

/** A fork receipt can publish and consume prose and verified attachments as one committed write. */
export function transferForkDraft(
  source: ComposerDraftRevision | undefined,
  target: string,
  initialDraft: string,
  initialAttachments?: readonly ComposerDraftAttachment[],
  quotation?: Quotation,
) {
  const text = initialDraft.trim()
  const attachments = (initialAttachments ?? [])
    .filter((item) => Boolean(item && typeof item.url === "string" && item.url.trim()))
    .map((item) => ({
      ...item,
      attachmentRevision: randomUUID(),
    }))
  return mutateComposerDrafts(source?.key ?? target, records => {
    if (!target || target === source?.key || records[target]) return { records, value: false }
    if (source) {
      const current = records[source.key]
      if (!current || !sameComposerDraftRevision(source, { key: source.key, entry: current })) {
        return { records, value: false }
      }
    }
    const next = { ...records }
    if (source) delete next[source.key]
    if (text || attachments.length > 0 || quotation) {
      next[target] = {
        text,
        ...(quotation ? { quotation, quotationEpoch: randomUUID() } : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
        draftEpoch: randomUUID(),
        updated: Date.now(),
      }
    }
    return { records: pruneComposerDraftRecords(next), value: true }
  })
}

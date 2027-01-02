import { type Quotation } from "./quotation"
import type { ComposerIntent } from "@opencorvus-ai/transport-protocol"
import { ApiError } from "./api-request"
import { randomUUID } from "../utils/random-id"
import { composerMentionDirectiveRanges, setComposerMentionDirectiveSelected } from "./composer-mention"
import {
  type ComposerDraftAttachment, type ComposerDraftEntry, type ComposerDraftRecords,
  normalizeComposerDraftKey, workspaceComposerDraftKey, pruneComposerDraftRecords, nextComposerDraftRecords,
  reportDraftFailure, type ComposerDraftRevision, sameDraftAttachments, sameComposerDraftRevision,
  launcherDraftTransfer, composerDraftStore, mutateComposerDrafts, MAX_COMPOSER_DRAFTS, launcherPrefix,
} from "./composer-draft-records"

export {
  type ComposerDraftAttachment, type ComposerDraftEntry, type ComposerDraftRecords,
  normalizeComposerDraftKey, composerDraftKey, workspaceComposerDraftKey, migrateProjectComposerDrafts,
  migrateLauncherDrafts, parseComposerDraftRecords, pruneComposerDraftRecords, nextComposerDraftRecords,
  DraftPersistenceError, migrateComposerDraftRevisions, startComposerDraftStorage, reportDraftFailure,
  retryDraftPersistence, type ComposerDraftRevision, sameDraftAttachments, sameComposerDraftRevision,
  launcherDraftTransfer, composerDraftStore, setComposerDraftStore, composerDraftsReady,
  draftPersistenceError, draftStorageUpgrade,
} from "./composer-draft-records"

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

export function composerDraftText(key: string | null | undefined): string {
  const normalized = normalizeComposerDraftKey(key)
  return normalized ? (composerDraftStore.drafts[normalized]?.text ?? "") : ""
}

type DraftModel = Pick<ComposerDraftEntry, "model" | "variant">
let stagedModel: { key: string; selection: DraftModel; current: () => boolean } | undefined

export function retireStagedDraftModel(keepKey?: string) {
  if (stagedModel?.key !== keepKey || !stagedModel?.current()) stagedModel = undefined
}

/** Capture model metadata once, outside replayable optimistic edits and storage retries. */
function mutateDraftContent(
  key: string,
  change: (records: ComposerDraftRecords) => ComposerDraftRecords,
  intent?: ComposerIntent,
  optimistic = true,
): Promise<boolean> {
  const choice = intent && launcherPrefix(key) ? { ...intent } : undefined
  const stage = stagedModel?.key === key && stagedModel.current() ? stagedModel : undefined
  const transaction = mutateComposerDrafts(key, records => {
    const next = change(records)
    if (next === records) return { records, value: false }
    const entry = next[key]
    if (stage && entry && !records[key]) next[key] = { ...entry, ...stage.selection }
    if (choice && entry) next[key] = { ...next[key]!, intent: choice }
    return { records: next, value: !!entry }
  }, optimistic ? true : undefined)
  const consume = (authored: boolean) => {
    if (authored && stage === stagedModel) stagedModel = undefined
    return authored
  }
  if (optimistic) consume(!!composerDraftStore.drafts[key])
  return transaction.then(consume)
}

export function composerDraftModel(
  key: string | null | undefined,
): { model?: string; variant?: string } | undefined {
  const normalized = normalizeComposerDraftKey(key)
  if (!normalized) return undefined
  const entry = composerDraftStore.drafts[normalized]
  if (entry) {
    const hasContent =
      entry.text.length > 0 || Boolean(entry.quotation) || Boolean(entry.submission) || (entry.attachments?.length ?? 0) > 0
    if (hasContent && (entry.model !== undefined || entry.variant !== undefined)) {
      return {
        ...(entry.model !== undefined ? { model: entry.model } : {}),
        ...(entry.variant !== undefined ? { variant: entry.variant } : {}),
      }
    }
  }
  return undefined
}

export function setComposerDraftModel(
  key: string | null | undefined,
  selection: { model?: string; variant?: string },
  current: () => boolean = () => true,
): void {
  const normalized = normalizeComposerDraftKey(key)
  if (!normalized) return
  const prev = stagedModel?.key === normalized && stagedModel.current() ? stagedModel.selection : undefined
  const merged = {
    ...(prev?.model !== undefined ? { model: prev.model } : {}),
    ...(prev?.variant !== undefined ? { variant: prev.variant } : {}),
    ...(selection.model !== undefined ? { model: selection.model } : {}),
    ...(selection.variant !== undefined ? { variant: selection.variant } : {}),
  }
  stagedModel = composerDraftStore.drafts[normalized] ? undefined : { key: normalized, selection: merged, current }
  const updated = Date.now()
  void mutateComposerDrafts(
    normalized,
    (records) => {
      const existing = records[normalized]
      if (!existing) return { records, value: undefined }
      const next: ComposerDraftEntry = {
        ...existing,
        updated,
        ...(merged.model !== undefined ? { model: merged.model } : {}),
        ...(merged.variant !== undefined ? { variant: merged.variant } : {}),
      }
      return { records: pruneComposerDraftRecords({ ...records, [normalized]: next }), value: undefined }
    },
    true,
  ).catch(reportDraftFailure)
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
  intent?: ComposerIntent,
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
  void mutateDraftContent(normalized, records => {
    const entry = records[normalized]
    // An earlier acceptance may have consumed some of the chips since the editor's last read.
    const live = new Set(entry?.attachments?.map(item => item.attachmentRevision))
    const remaining = staged.filter(item => !priorIDs.has(item.attachmentRevision) || live.has(item.attachmentRevision))
    const next: ComposerDraftEntry = { ...entry, text: entry?.text ?? "", updated }
    if (remaining.length) next.attachments = remaining
    else delete next.attachments
    return pruneComposerDraftRecords({ ...records, [normalized]: next })
  }, intent).catch(reportDraftFailure)
}

/** Accept into a still-empty draft under the same transaction that observes other tabs' writes. */
export function acceptComposerPrediction(key: string, text: string, current: () => boolean, intent?: ComposerIntent): Promise<boolean> {
  const normalized = normalizeComposerDraftKey(key)
  const updated = Date.now()
  const draftEpoch = randomUUID()
  return mutateDraftContent(normalized, records => {
    if (!normalized || records[normalized] || !current()) return records
    return nextComposerDraftRecords({ records, key: normalized, text, updated, draftEpoch })
  }, intent, false)
}

/** Apply an explicitly reviewed edit only to the still-current, unsent draft. */
export function replaceReviewedDraftText(source: ComposerDraftRevision, text: string, current: () => boolean) {
  const { key } = source
  const updated = Date.now()
  const draftEpoch = randomUUID()
  return mutateDraftContent(key, records => {
    const entry = records[key]
    if (!entry || entry.submission || !current() || !sameComposerDraftRevision(source, { key, entry })) return records
    return nextComposerDraftRecords({ records, key, text, updated, draftEpoch })
  }, undefined, false)
}

export function setComposerDraft(key: string | null | undefined, text: string, intent?: ComposerIntent): void {
  const normalized = normalizeComposerDraftKey(key)
  if (!normalized) return
  const updated = Date.now()
  const draftEpoch = randomUUID()
  void mutateDraftContent(normalized, records =>
    nextComposerDraftRecords({ records, key: normalized, text, updated, draftEpoch }),
    intent,
  ).catch(reportDraftFailure)
}

export function setComposerDraftIntent(key: string, intent: ComposerIntent): void {
  if (!launcherPrefix(key) || !composerDraftStore.drafts[key]) return
  const updated = Date.now()
  void mutateDraftContent(key, records => {
    const entry = records[key]
    if (!entry) return records
    return { ...records, [key]: { ...entry, updated } }
  }, intent).catch(reportDraftFailure)
}

/** A conversion changes the project's directory, not the authors or their requests. */
export function relocateProjectLauncherDrafts(sourceDirectory: string, directory: string): Promise<void> {
  const source = workspaceComposerDraftKey("", "", sourceDirectory, "")
  const target = workspaceComposerDraftKey("", "", directory, "")
  if (!sourceDirectory.trim() || !directory.trim() || source === target) return Promise.resolve()
  // The optimistic preview and any storage retry must allocate the same keys.
  const displaced = new Map<string, string>()
  return mutateComposerDrafts(source, records => {
    const next = { ...records }
    for (const [key, entry] of Object.entries(records)) {
      if (launcherPrefix(key) !== source) continue
      const destination = target + key.slice(source.length)
      // A directory name can be reused. Keep an independent prior draft in the
      // project's other-page list rather than replacing or merging its input.
      if (next[destination]) {
        const alternate = displaced.get(destination) ?? target + randomUUID()
        displaced.set(destination, alternate)
        next[alternate] = next[destination]
      }
      next[destination] = entry
      delete next[key]
    }
    return { records: next, value: undefined }
  }, true)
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
        ...(entry.intent && launcherPrefix(target) ? { intent: entry.intent } : {}),
        ...(entry.quotation ? { quotation: entry.quotation } : {}),
        ...(entry.attachments?.length ? { attachments: entry.attachments.map((item) => ({ ...item })) } : {}),
        ...(entry.model !== undefined ? { model: entry.model } : {}),
        ...(entry.variant !== undefined ? { variant: entry.variant } : {}),
        updated,
      },
    }
    delete next[source]
    return { records: pruneComposerDraftRecords(next), value: undefined }
  }, true).catch(reportDraftFailure)
}

/** Capture the actual record owned by a request, without another persisted draft. */
export function captureComposerDraftRevision(key: string | null | undefined): ComposerDraftRevision | undefined {
  const normalized = normalizeComposerDraftKey(key)
  const entry = composerDraftStore.drafts[normalized]
  return entry ? {
    key: normalized,
    entry: {
      ...entry,
      ...(entry.intent ? { intent: { ...entry.intent } } : {}),
      ...(entry.quotation ? { quotation: { ...entry.quotation } } : {}),
      ...(entry.attachments ? { attachments: entry.attachments.map((item) => ({ ...item })) } : {}),
      ...(entry.submission ? { submission: { ...entry.submission } } : {}),
    },
  } : undefined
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

export function takeLauncherDraft(source: ComposerDraftRevision, target: string, intent?: ComposerIntent): Promise<boolean> {
  const prefix = launcherPrefix(target)
  if (!prefix || launcherPrefix(source.key) !== prefix) return Promise.resolve(false)
  const choice = intent && launcherPrefix(target) ? { ...intent } : undefined
  return mutateComposerDrafts(source.key, (records) => {
    const current = records[source.key]
    if (records[target] || !current || !sameComposerDraftRevision(source, { key: source.key, entry: current })) {
      return { records, value: false }
    }
    const { movable, retained } = launcherDraftTransfer(current)
    if (!movable) return { records, value: false }
    const next: ComposerDraftRecords = {
      ...records,
      [target]: choice && !movable.submission ? { ...movable, intent: choice } : movable,
    }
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
    const stillHasContent =
      next.text.length > 0 || Boolean(next.quotation) || Boolean(next.submission) || (next.attachments?.length ?? 0) > 0
    if (!stillHasContent) {
      delete next.model
      delete next.variant
    }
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

/** Client-rejected 4xx submissions cannot succeed by replaying the same messageID. */
export function shouldForgetComposerSubmission(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500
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

export function setComposerQuotation(key: string | null | undefined, quotation: Quotation | undefined, intent?: ComposerIntent): void {
  const normalized = normalizeComposerDraftKey(key)
  if (!normalized) return
  const updated = Date.now()
  const source = quotation ? { ...quotation } : undefined
  const quotationEpoch = randomUUID()
  void mutateDraftContent(normalized, records => {
    const existing = records[normalized]
    const next: ComposerDraftEntry = { ...existing, text: existing?.text ?? "", updated }
    if (source) {
      next.quotation = source
      next.quotationEpoch = quotationEpoch
    } else {
      delete next.quotation
      delete next.quotationEpoch
    }
    return pruneComposerDraftRecords({ ...records, [normalized]: next })
  }, intent).catch(reportDraftFailure)
}

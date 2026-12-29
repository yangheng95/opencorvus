import { rolloutResources } from "@/application/execution"
import type { AttachmentStore as Store } from "@/storage/attachment-store"
import path from "node:path"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { attachmentNameFromUrl, conversationAttachmentWriteChange, recordedAttachmentEndpoint } from "@opencorvus-ai/transport-protocol"
import { InteractiveArtifactPayload } from "@/interactive-artifact/schema"
import { and, eq, type Database } from "@/storage/db"
import { InteractiveArtifactTable, MessageTable, SessionTable } from "./session.sql"
import type { RolloutHydrationMessage } from "./event-log"
import { localReadDownload } from "./read-receipt"

export const RolloutImportError = NamedError.create(
  "SessionRolloutImportError",
  z.object({ code: z.enum(["invalid_bundle", "target_not_empty"]), message: z.string() }),
)

export function invalidRollout(message: string): never {
  throw new RolloutImportError({ code: "invalid_bundle", message })
}

const Snapshot = z.object({
  id: z.string().min(1),
  message_id: z.string().min(1),
  mcp_tool_call_id: z.string().min(1).nullish(),
  time_created: z.number().int(),
  time_updated: z.number().int(),
  payload: InteractiveArtifactPayload,
})
type Snapshot = z.infer<typeof Snapshot>

export const RolloutResources = z.object({
  artifacts: z.array(Snapshot),
  files: z.array(z.object({
    url: z.string(),
    mime: z.string().min(1),
    filename: z.string().optional(),
    base64: z.string(),
  })),
})
type Resources = z.infer<typeof RolloutResources>

function artifactOwners(messages: readonly RolloutHydrationMessage[]) {
  const owners = new Map<string, string>()
  for (const msg of messages) {
    for (const { data } of msg.parts) {
      if (data.type !== "interactive-artifact") continue
      const owner = owners.get(data.artifactID)
      if (owner && owner !== msg.id) invalidRollout(`Artifact ${data.artifactID} has multiple owners`)
      owners.set(data.artifactID, msg.id)
    }
  }
  return owners
}

/** Called inside the same read snapshot as messages and events. */
export function readRolloutArtifacts(
  db: Database.TxOrDb,
  sessionID: string,
  projectID: string,
  messages: readonly RolloutHydrationMessage[],
) {
  const owners = artifactOwners(messages)
  if (!owners.size) return []
  const rows = db.select({ artifact: InteractiveArtifactTable })
    .from(InteractiveArtifactTable)
    .innerJoin(MessageTable, eq(MessageTable.id, InteractiveArtifactTable.message_id))
    .innerJoin(SessionTable, eq(SessionTable.id, MessageTable.session_id))
    .where(and(eq(SessionTable.id, sessionID), eq(SessionTable.project_id, projectID)))
    .orderBy(InteractiveArtifactTable.id)
    .all()
  const artifacts = rows.flatMap(({ artifact }) =>
    owners.get(artifact.id) === artifact.message_id ? [Snapshot.parse(artifact)] : [],
  )
  if (artifacts.length !== owners.size) invalidRollout("Missing owned artifact snapshot. Re-export from the original project.")
  return artifacts
}

type FileRef = { url: string; mime: string; sha?: string; size?: number }

// Only the structured observations owned by these tools identify originals.
// A crop may be the only delivered media and a replacement may have none.
export function recordedFiles(tool: string, metadata: Record<string, unknown>) {
  const refs: FileRef[] = []
  function add(value: unknown) {
    if (recordedAttachmentEndpoint(value)) refs.push(value as FileRef)
  }
  function snapshot(row: unknown) {
    if (!row || typeof row !== "object" || !("source" in row) || !recordedAttachmentEndpoint(row.source)) return
    add(row.source)
    const region = "imageRegion" in row && row.imageRegion
    if (region && typeof region === "object" && "detail" in region) add(region.detail)
  }
  function write(row: unknown) {
    if (!conversationAttachmentWriteChange(row)) return
    const change = row as Record<string, unknown>
    add(change.previousSource)
    add(change.source)
  }
  if (tool === "read" || tool === "vision_inspect" || tool === "run_script") {
    if (Array.isArray(metadata.snapshots)) metadata.snapshots.forEach(snapshot)
    else if (tool === "read") snapshot(metadata)
  }
  if (tool === "write") write(metadata)
  if (tool === "run_script" && Array.isArray(metadata.files)) metadata.files.forEach(write)
  return refs
}

/** Keep the source metadata intact for checkpoint coverage verification. */
export function rebindRolloutMetadata<T extends Record<string, unknown> | null | undefined>(
  tool: string, metadata: T, urls: ReadonlyMap<string, string>,
): T {
  if (!metadata || !urls.size || !recordedFiles(tool, metadata).some(ref => urls.has(ref.url) && urls.get(ref.url) !== ref.url)) {
    return metadata
  }
  const local = structuredClone(metadata)
  for (const ref of recordedFiles(tool, local)) {
    const url = urls.get(ref.url)
    if (url) ref.url = url
  }
  if (tool === "read") {
    const downloadUrl = localReadDownload(local)
    if (downloadUrl) local.downloadUrl = downloadUrl
  }
  return local
}

async function fileReferences(messages: readonly RolloutHydrationMessage[], artifacts: Snapshot[], legacyFiles?: Set<string>) {
  const refs = new Map<string, FileRef[]>()
  const sources = new Set<string>()
  function add(ref: FileRef) {
    const group = refs.get(ref.url)
    if (group) group.push(ref)
    else refs.set(ref.url, [ref])
  }
  for (const msg of messages) {
    for (const { data } of msg.parts) {
      if (data.type === "file") add(data)
      if (data.type === "source-file" && data.origin === "attachment") sources.add(data.path)
    }
    for (const { data, outcome, progress } of msg.tool_requests) {
      if (outcome?.data.outcome === "completed") outcome.data.attachments?.forEach(add)
      const collect = (metadata?: Record<string, unknown> | null) => {
        if (!metadata) return
        for (const ref of recordedFiles(data.tool, metadata)) {
          if (!legacyFiles || legacyFiles.has(ref.url)) add(ref)
        }
      }
      collect(outcome?.data.metadata)
      for (const row of progress ?? []) collect(row.metadata)
    }
  }
  if (artifacts.length) {
    const { interactiveArtifactAttachments } = await rolloutResources.get().artifacts()
    for (const { payload } of artifacts) interactiveArtifactAttachments(payload).forEach(add)
  }
  return { refs, sources }
}

/** A citation is an observation at an absolute path. Only a verified project blob is portable. */
async function addSourceFiles(projectID: string, paths: Set<string>, refs: Map<string, FileRef[]>) {
  if (!paths.size) return
  const { Project } = await import("@/project/project")
  const { PromotionJournal } = await import("@/project/promotion-journal")
  const AttachmentStore = await rolloutResources.get().attachments()
  const owner = Project.occurrence(projectID)
  if (!owner) invalidRollout("Missing attachment source project")
  for (const file of paths) {
    if (!path.isAbsolute(file)) invalidRollout("Expected an absolute attachment citation")
    const current = await PromotionJournal.resolveSourcePath({
      projectID, projectGeneration: owner.generation, worktree: owner.project.worktree, file,
    })
    const located = AttachmentStore.nameFromAbsolutePath(projectID, current)
    if (!located) invalidRollout("Attachment citation is outside its project store")
    const url = `${AttachmentStore.ROUTE_PREFIX}/${projectID}/${located.name}`
    if (!refs.has(url)) refs.set(url, [])
  }
}

function verifyFileReferences(group: FileRef[], file: { mime: string; sha: string; size: number }) {
  for (const ref of group) {
    if (ref.mime !== file.mime || (ref.sha !== undefined && ref.sha !== file.sha) ||
      (ref.size !== undefined && ref.size !== file.size)) invalidRollout(`Conflicting attachment reference ${ref.url}`)
  }
}

export async function packRolloutResources(
  projectID: string,
  messages: readonly RolloutHydrationMessage[],
  artifacts: Snapshot[],
  legacy = false,
): Promise<Resources> {
  const { refs, sources } = await fileReferences(messages, artifacts, legacy ? new Set() : undefined)
  await addSourceFiles(projectID, sources, refs)
  const files: Resources["files"] = []
  if (refs.size) {
    const AttachmentStore = await rolloutResources.get().attachments()
    for (const [url, group] of refs) {
      if (attachmentNameFromUrl(url)?.projectID !== projectID) invalidRollout("Attachment is outside its project")
      const { reference, bytes } = await AttachmentStore.readVerifiedReference({ projectID, url })
      verifyFileReferences(group, reference)
      files.push({ url, mime: reference.mime, filename: reference.filename, base64: bytes.toString("base64") })
    }
  }
  return { artifacts, files }
}

/** Decode only the bytes carried by this archive. An imported locator is never read from the source project. */
export async function prepareRolloutResources(
  projectID: string,
  messages: readonly RolloutHydrationMessage[],
  resources: Resources,
  version: number,
) {
  const owners = artifactOwners(messages)
  const artifacts = new Map<string, Snapshot>()
  const calls = new Set<string>()
  for (const item of resources.artifacts) {
    if (artifacts.has(item.id) || owners.get(item.id) !== item.message_id) invalidRollout(`Invalid artifact owner for ${item.id}`)
    if (item.mcp_tool_call_id != null) {
      const key = JSON.stringify([item.message_id, item.mcp_tool_call_id])
      if (item.payload.renderer !== "mcp-app@1" || calls.has(key)) invalidRollout(`Invalid MCP App call binding for ${item.id}`)
      calls.add(key)
    }
    artifacts.set(item.id, item)
  }
  if (artifacts.size !== owners.size) invalidRollout("Missing artifact snapshot")

  // Earlier archives did not promise original snapshots. Only bind those
  // already carried by their inventory, without consulting a source project.
  const legacyFiles = version < 4 ? new Set(resources.files.map(file => file.url)) : undefined
  const { refs, sources } = await fileReferences(messages, resources.artifacts, legacyFiles)
  const verified = new Map<string, { reference: Store.Reference; content: Awaited<ReturnType<typeof Store.prepareContent>> }>()
  const urls = new Map<string, string>()
  const sourcePaths = new Map<string, string>()
  if (refs.size || sources.size || resources.files.length) {
    const AttachmentStore = await rolloutResources.get().attachments()
    // Windows basename also recognizes POSIX separators. Never open an archived source path.
    const names = new Map<string, string>()
    for (const file of resources.files) {
      const located = attachmentNameFromUrl(file.url)
      if (!located || names.has(located.name)) invalidRollout("Invalid or duplicate attachment address")
      names.set(located.name, file.url)
    }
    for (const file of sources) {
      const name = path.win32.basename(file).toLowerCase()
      const url = names.get(name)
      if (!url) invalidRollout("Missing original bytes for an attachment citation")
      const absolute = AttachmentStore.resolveAbsolute(projectID, name)
      if (!absolute) invalidRollout("Missing destination attachment store")
      sourcePaths.set(file, absolute)
      if (!refs.has(url)) refs.set(url, [])
    }
    if (refs.size !== resources.files.length) invalidRollout("Invalid attachment inventory")
    for (const file of resources.files) {
      const group = refs.get(file.url)
      if (!group) invalidRollout("Unreferenced attachment")
      const bytes = Buffer.from(file.base64, "base64")
      const content = await AttachmentStore.prepareContent(bytes)
      const { name, reference } = AttachmentStore.describe(projectID, content, file.mime, file.filename)
      verifyFileReferences(group, reference)
      if (names.get(name) !== file.url || bytes.toString("base64") !== file.base64) invalidRollout("Corrupt attachment bytes")
      verified.set(file.url, { reference, content })
      urls.set(file.url, reference.url)
    }
  }

  if (artifacts.size) {
    const { interactiveArtifactAttachments, validateInteractiveArtifact } = await rolloutResources.get().artifacts()
    for (const { payload } of artifacts.values()) {
      await validateInteractiveArtifact(payload, async ({ url }) => {
        const { reference, content } = verified.get(url)!
        return { reference, bytes: content.bytes }
      })
      for (const ref of interactiveArtifactAttachments(payload)) ref.url = urls.get(ref.url)!
    }
  }
  async function commitAttachments(commit: (publishAttachments: () => void) => void) {
    if (!verified.size) {
      commit(() => {})
      return
    }
    const AttachmentStore = await rolloutResources.get().attachments()
    const snapshotResources = [...verified.values()].map(({ reference, content }) => ({
      name: attachmentNameFromUrl(reference.url)!.name,
      reference,
      data: content.bytes,
    }))
    await AttachmentStore.restoreSnapshot(projectID, snapshotResources, commit)
    verified.clear()
  }
  return { artifacts, urls, sourcePaths, commitAttachments }
}

import type { AttachmentStore as Store } from "@/storage/attachment-store"
import path from "node:path"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import { InteractiveArtifactPayload } from "@/interactive-artifact/schema"
import { and, eq, type Database } from "@/storage/db"
import { InteractiveArtifactTable, MessageTable, SessionTable } from "./session.sql"
import type { RolloutHydrationMessage } from "./event-log"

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

async function fileReferences(messages: readonly RolloutHydrationMessage[], artifacts: Snapshot[]) {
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
    for (const { outcome } of msg.tool_requests) {
      if (outcome?.data.outcome === "completed") outcome.data.attachments?.forEach(add)
    }
  }
  if (artifacts.length) {
    const { interactiveArtifactAttachments } = await import("@/interactive-artifact/persist")
    for (const { payload } of artifacts) interactiveArtifactAttachments(payload).forEach(add)
  }
  return { refs, sources }
}

/** A citation is an observation at an absolute path. Only a verified project blob is portable. */
async function addSourceFiles(projectID: string, paths: Set<string>, refs: Map<string, FileRef[]>) {
  if (!paths.size) return
  const { Project } = await import("@/project/project")
  const { PromotionJournal } = await import("@/project/promotion-journal")
  const { AttachmentStore } = await import("@/storage/attachment-store")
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
): Promise<Resources> {
  const { refs, sources } = await fileReferences(messages, artifacts)
  await addSourceFiles(projectID, sources, refs)
  const files: Resources["files"] = []
  if (refs.size) {
    const { AttachmentStore } = await import("@/storage/attachment-store")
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
) {
  const owners = artifactOwners(messages)
  const artifacts = new Map<string, Snapshot>()
  for (const item of resources.artifacts) {
    if (artifacts.has(item.id) || owners.get(item.id) !== item.message_id) invalidRollout(`Invalid artifact owner for ${item.id}`)
    artifacts.set(item.id, item)
  }
  if (artifacts.size !== owners.size) invalidRollout("Missing artifact snapshot")

  const { refs, sources } = await fileReferences(messages, resources.artifacts)
  const verified = new Map<string, { reference: Store.Reference; bytes: Buffer }>()
  const urls = new Map<string, string>()
  const sourcePaths = new Map<string, string>()
  if (refs.size || sources.size || resources.files.length) {
    const { AttachmentStore } = await import("@/storage/attachment-store")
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
      const { name, reference } = AttachmentStore.describe(projectID, bytes, file.mime, file.filename)
      verifyFileReferences(group, reference)
      if (names.get(name) !== file.url || bytes.toString("base64") !== file.base64) invalidRollout("Corrupt attachment bytes")
      verified.set(file.url, { reference, bytes })
      urls.set(file.url, reference.url)
    }
  }

  if (artifacts.size) {
    const { interactiveArtifactAttachments, validateInteractiveArtifact } = await import("@/interactive-artifact/persist")
    for (const { payload } of artifacts.values()) {
      await validateInteractiveArtifact(payload, async ({ url }) => verified.get(url)!)
      for (const ref of interactiveArtifactAttachments(payload)) ref.url = urls.get(ref.url)!
    }
  }
  async function publish() {
    if (!verified.size) return
    const { AttachmentStore } = await import("@/storage/attachment-store")
    for (const { reference, bytes } of verified.values()) {
      await AttachmentStore.write(projectID, bytes, reference.mime, reference.filename)
    }
    verified.clear()
  }
  return { artifacts, urls, sourcePaths, publish }
}

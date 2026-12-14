import { createHash } from "node:crypto"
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
  function add(ref: FileRef) {
    const group = refs.get(ref.url)
    if (group) group.push(ref)
    else refs.set(ref.url, [ref])
  }
  for (const msg of messages) {
    for (const { data } of msg.parts) if (data.type === "file") add(data)
    for (const { outcome } of msg.tool_requests) {
      if (outcome?.data.outcome === "completed") outcome.data.attachments?.forEach(add)
    }
  }
  if (artifacts.length) {
    const { interactiveArtifactAttachments } = await import("@/interactive-artifact/persist")
    for (const { payload } of artifacts) interactiveArtifactAttachments(payload).forEach(add)
  }
  return refs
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
  const refs = await fileReferences(messages, artifacts)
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
export async function materializeRolloutResources(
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

  const refs = await fileReferences(messages, resources.artifacts)
  const urls = new Map<string, string>()
  if (refs.size !== resources.files.length) invalidRollout("Invalid attachment inventory")
  if (refs.size) {
    const { AttachmentStore } = await import("@/storage/attachment-store")
    for (const file of resources.files) {
      const group = refs.get(file.url)
      if (!group || urls.has(file.url)) invalidRollout("Unreferenced or duplicate attachment")
      const located = attachmentNameFromUrl(file.url)
      const bytes = Buffer.from(file.base64, "base64")
      const sha = createHash("sha256").update(bytes).digest("hex")
      verifyFileReferences(group, { mime: file.mime, sha, size: bytes.byteLength })
      const name = `${sha}.${AttachmentStore.extensionFor(file.mime, file.filename)}`
      if (located?.name !== name || bytes.toString("base64") !== file.base64) invalidRollout("Corrupt attachment bytes")
      const written = await AttachmentStore.write(projectID, bytes, file.mime, file.filename)
      urls.set(file.url, written.url)
    }
  }

  if (artifacts.size) {
    const { interactiveArtifactAttachments, validateInteractiveArtifact } = await import("@/interactive-artifact/persist")
    for (const { payload } of artifacts.values()) {
      for (const ref of interactiveArtifactAttachments(payload)) ref.url = urls.get(ref.url)!
      await validateInteractiveArtifact(payload, projectID)
    }
  }
  return { artifacts, urls }
}

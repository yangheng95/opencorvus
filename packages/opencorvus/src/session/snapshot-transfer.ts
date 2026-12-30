import crypto from "node:crypto"
import path from "node:path"
import { recordedFiles } from "./rollout-resources"
import { interactiveArtifactAttachments, validateInteractiveArtifact } from "@/interactive-artifact/persist"
import type { InteractiveArtifactRecord } from "@/interactive-artifact/schema"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { AttachmentStore } from "@/storage/attachment-store"
import { sameMimeIdentity } from "@/storage/attachment-names"
import type { Message } from "./message"
import { acceptedInputMessageIDs } from "./message-schema"

export const SESSION_SNAPSHOT_SCHEMA_VERSION = 1 as const

export const SessionSnapshotAttachment = z.object({
  url: z.string().min(1),
  mime: z.string().min(1),
  size: z.number().int().nonnegative(),
  sha: z.string().regex(/^[a-f0-9]{64}$/),
  filename: z.string().optional(),
  base64: z.string(),
})

export type SessionSnapshotAttachment = z.infer<typeof SessionSnapshotAttachment>

export const SessionSnapshotArtifactPin = z
  .object({
    entryID: z.string().min(1),
    pinnedAt: z.number().int().nonnegative(),
  })
  .strict()

export type SessionSnapshotArtifactPin = z.infer<typeof SessionSnapshotArtifactPin>

export type SnapshotAttachmentReference = {
  url: string
  projectID: string
  name: string
  mime?: string
  size?: number
  sha?: string
  filename?: string
}

export const SessionSnapshotVersionError = NamedError.create(
  "SessionSnapshotVersionError",
  z.object({
    receivedVersion: z.unknown(),
    supportedVersion: z.literal(SESSION_SNAPSHOT_SCHEMA_VERSION),
    message: z.string(),
  }),
)

export const SessionSnapshotAttachmentError = NamedError.create(
  "SessionSnapshotAttachmentError",
  z.object({
    missingUrls: z.array(z.string()),
    invalidUrls: z.array(z.string()),
    message: z.string(),
  }),
)

export const SessionSnapshotIncompleteToolError = NamedError.create(
  "SessionSnapshotIncompleteToolError",
  z.object({
    sessionID: z.string(),
    messageID: z.string(),
    partID: z.string(),
    tool: z.string(),
    status: z.enum(["pending", "running"]),
    message: z.string(),
  }),
)

/**
 * Single transferable-history rule shared by JSON snapshot export and import:
 * local tool requests must settle before an importable snapshot is emitted or
 * committed, while explicitly copied historical states (`info.copySources !== undefined`)
 * retain their fork provenance contract.
 */
export function assertTransferableSnapshotMessages(messages: readonly Message.WithParts[]): void {
  for (const { info, parts } of messages) {
    for (const part of parts) {
      if (part.type !== "tool") continue
      if (part.state.status === "pending") {
        throw new SessionSnapshotIncompleteToolError({
          sessionID: info.sessionID,
          messageID: info.id,
          partID: part.id,
          tool: part.tool,
          status: "pending",
          message: `Message ${info.id} contains an unsettled tool draft (${part.tool}, part ${part.id}, status pending). Wait for completion or abort the turn before exporting or importing a snapshot.`,
        })
      }
      if (part.state.status === "running" && info.copySources === undefined) {
        throw new SessionSnapshotIncompleteToolError({
          sessionID: info.sessionID,
          messageID: info.id,
          partID: part.id,
          tool: part.tool,
          status: "running",
          message: `Message ${info.id} contains an unsettled local tool invocation (${part.tool}, part ${part.id}, status running). Wait for completion, resolve any pending request, or abort the turn before exporting or importing a snapshot.`,
        })
      }
    }
  }
}

export function assertSupportedSnapshotSchemaVersion(schemaVersion: unknown): void {
  if (schemaVersion === undefined || schemaVersion === SESSION_SNAPSHOT_SCHEMA_VERSION) return
  throw new SessionSnapshotVersionError({
    receivedVersion: schemaVersion,
    supportedVersion: SESSION_SNAPSHOT_SCHEMA_VERSION,
    message: `Unsupported session snapshot schemaVersion: ${String(schemaVersion)} (supported: ${SESSION_SNAPSHOT_SCHEMA_VERSION})`,
  })
}

function invalid(url: string, reason: string): never {
  throw new SessionSnapshotAttachmentError({ missingUrls: [], invalidUrls: [url], message: `${reason}: ${url}` })
}

export function collectSnapshotAttachmentReferences(
  messages: readonly Message.WithParts[], projectID: string, artifacts: readonly InteractiveArtifactRecord[] = [],
) {
  const byUrl = new Map<string, SnapshotAttachmentReference>()
  const ownedArtifacts = new Map<string, InteractiveArtifactRecord>()
  for (const item of artifacts) {
    if (ownedArtifacts.has(item.id)) invalid("artifacts", "Duplicate or unreferenced artifact")
    ownedArtifacts.set(item.id, item)
  }
  const referencedArtifacts = new Set<string>()
  const add = (candidate: { url: string; mime?: string; filename?: string; sha?: string; size?: number }) => {
    const located = AttachmentStore.nameFromUrl(candidate.url)
    if (!located) return
    if (located.projectID !== projectID) invalid(candidate.url, "Attachment belongs to another project")
    const existing = byUrl.get(candidate.url)
    if (
      existing?.mime !== undefined &&
      candidate.mime !== undefined &&
      !sameMimeIdentity(existing.mime, candidate.mime)
    ) {
      invalid(candidate.url, "Conflicting attachment mime")
    }
    for (const key of ["sha", "size"] as const) {
      if (existing?.[key] !== undefined && candidate[key] !== undefined && existing[key] !== candidate[key])
        invalid(candidate.url, `Conflicting attachment ${key}`)
    }
    byUrl.set(candidate.url, {
      ...located, url: candidate.url, mime: candidate.mime ?? existing?.mime, size: candidate.size ?? existing?.size,
      sha: candidate.sha ?? existing?.sha, filename: existing?.filename ?? candidate.filename,
    })
  }
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "file") add(part)
      if (part.type === "tool") {
        if (part.state.status === "completed") part.state.attachments?.forEach(add)
        if ("metadata" in part.state && part.state.metadata) recordedFiles(part.tool, part.state.metadata).forEach(add)
        if (part.metadata) recordedFiles(part.tool, part.metadata).forEach(add)
      }
      if (part.type === "source-file" && part.origin === "attachment") {
        if (!path.win32.isAbsolute(part.path)) invalid(part.path, "Expected absolute attachment citation")
        const name = path.win32.basename(part.path)
        const url = `${AttachmentStore.ROUTE_PREFIX}/${projectID}/${name}`
        if (!AttachmentStore.nameFromUrl(url)) invalid(part.path, "Invalid attachment citation")
        add({ url })
      }
      if (part.type === "interactive-artifact") {
        const artifact = ownedArtifacts.get(part.artifactID)
        if (!artifact || artifact.messageID !== message.info.id || artifact.sessionID !== message.info.sessionID)
          invalid(part.artifactID, "Missing or mismatched artifact owner")
        if (!referencedArtifacts.has(artifact.id)) {
          interactiveArtifactAttachments(artifact.payload).forEach(add)
          referencedArtifacts.add(artifact.id)
        }
      }
    }
  }
  if (referencedArtifacts.size !== ownedArtifacts.size)
    invalid("artifacts", "Duplicate or unreferenced artifact")
  return Array.from(byUrl.values())
}

export function assertSnapshotReference(ref: SnapshotAttachmentReference, file: { mime: string; sha: string; size: number }) {
  if ((ref.mime !== undefined && !sameMimeIdentity(ref.mime, file.mime)) || (ref.size !== undefined && ref.size !== file.size) ||
      (ref.sha !== undefined && ref.sha !== file.sha) || !ref.name.startsWith(file.sha + "."))
    invalid(ref.url, "Attachment media type, size or content identity mismatch")
}

function decodeSnapshotBase64(encoded: string): Buffer | undefined {
  const trimmed = encoded.trim()
  if (encoded === "") return Buffer.alloc(0)
  if (trimmed.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return undefined
  const decoded = Buffer.from(trimmed, "base64")
  return decoded.toString("base64") === encoded ? decoded : undefined
}

function prepareSnapshotMessages(messages: Message.WithParts[]) {
  assertTransferableSnapshotMessages(messages)
  const byID = new Map(messages.map(message => [message.info.id, message]))
  const ordered = new Set<Message.WithParts>()
  for (const message of messages) {
    const { info } = message
    if (info.role === "assistant") {
      if (info.time.completed !== undefined && info.time.completed < info.time.created) {
        invalid(info.id, "Assistant time.completed precedes time.created")
      }
      for (const id of acceptedInputMessageIDs(info)) {
        const input = byID.get(id)
        // Partial histories can reference earlier inputs. The writer checks stored rows.
        if (!input) continue
        if (input.info.role !== "user" || input.info.sessionID !== info.sessionID) {
          const field = id === info.parentID ? "parentID" : "acceptedInputMessageIDs"
          invalid(id, `Assistant ${info.id} ${field} must reference a user message in the same session`)
        }
        // Acceptance freezes the user's parts, so a forward input must be written first.
        ordered.add(input)
      }
    }
    ordered.add(message)
  }
  // The import transaction iterates this same parsed array.
  let index = 0
  for (const message of ordered) messages[index++] = message
}

export async function materializeSnapshotAttachments(input: {
  projectID: string
  messages: Message.WithParts[]
  attachments?: readonly SessionSnapshotAttachment[]
  artifacts?: readonly InteractiveArtifactRecord[]
}, commit: (publish: () => void, attachmentSizes: ReadonlyMap<string, number>) => void): Promise<void> {
  prepareSnapshotMessages(input.messages)
  const references = collectSnapshotAttachmentReferences(input.messages, input.projectID, input.artifacts)
  const inventory = new Set(references.map(ref => ref.url))
  // Rebind portable citations to the verified destination store. Never read
  // from the archived absolute path supplied by an importer.
  for (const message of input.messages) for (const part of message.parts) {
    if (part.type !== "source-file" || part.origin !== "attachment") continue
    const absolute = AttachmentStore.resolveAbsolute(input.projectID, path.win32.basename(part.path))
    if (!absolute) invalid(part.path, "Cannot resolve attachment citation")
    part.path = absolute
  }

  const bundledByUrl = new Map<string, SessionSnapshotAttachment>()
  const invalidUrls: string[] = []
  for (const item of input.attachments ?? []) {
    if (!inventory.has(item.url)) invalid(item.url, "Unreferenced attachment")
    const existing = bundledByUrl.get(item.url)
    if (existing) {
      if (
        existing.sha !== item.sha ||
        existing.size !== item.size ||
        !sameMimeIdentity(existing.mime, item.mime) ||
        existing.base64 !== item.base64
      ) {
        invalidUrls.push(item.url)
      }
      continue
    }
    bundledByUrl.set(item.url, item)
  }

  const missingUrls: string[] = []
  const resources = new Map<string, { name: string; reference: AttachmentStore.Reference; data: Buffer }>()

  for (const ref of references) {
    if (ref.projectID !== input.projectID) {
      invalidUrls.push(ref.url)
      continue
    }
    const bundled = bundledByUrl.get(ref.url)
    if (bundled) {
      const bytes = decodeSnapshotBase64(bundled.base64)
      if (!bytes || bytes.byteLength !== bundled.size) {
        invalidUrls.push(ref.url)
        continue
      }
      const actualSha = crypto.createHash("sha256").update(bytes).digest("hex")
      if (actualSha !== bundled.sha || !ref.name.startsWith(`${actualSha}.`)) {
        invalidUrls.push(ref.url)
        continue
      }
      assertSnapshotReference(ref, bundled)
      const { base64: _encoded, ...reference } = bundled
      resources.set(ref.url, { name: ref.name, reference, data: bytes })
      continue
    }
    const existing = await AttachmentStore.readVerifiedReference({
      projectID: input.projectID,
      url: ref.url,
    }).catch(() => undefined)
    if (!existing) missingUrls.push(ref.url)
    else {
      assertSnapshotReference(ref, existing.reference)
      resources.set(ref.url, { name: ref.name, reference: existing.reference, data: existing.bytes })
    }
  }

  if (missingUrls.length > 0 || invalidUrls.length > 0) {
    const details: string[] = []
    if (missingUrls.length > 0) details.push(`missing attachments: ${missingUrls.join(", ")}`)
    if (invalidUrls.length > 0) details.push(`invalid attachments: ${invalidUrls.join(", ")}`)
    throw new SessionSnapshotAttachmentError({
      missingUrls,
      invalidUrls,
      message: `Session snapshot cannot be imported with incomplete or invalid attachments (${details.join("; ")})`,
    })
  }

  for (const artifact of input.artifacts ?? []) {
    await validateInteractiveArtifact(artifact.payload, async ({ url }) => {
      const item = resources.get(url)
      if (!item) invalid(url, "Missing artifact resource")
      return { reference: item.reference, bytes: item.data }
    })
  }
  const attachmentSizes = new Map<string, number>()
  for (const [url, item] of resources) attachmentSizes.set(url, item.reference.size)
  if (resources.size === 0) return commit(() => {}, attachmentSizes)
  await AttachmentStore.restoreSnapshot(input.projectID, [...resources.values()], (publish) =>
    commit(publish, attachmentSizes),
  )
}

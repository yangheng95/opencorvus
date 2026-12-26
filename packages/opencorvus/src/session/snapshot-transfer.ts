import crypto from "node:crypto"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { AttachmentStore } from "@/storage/attachment-store"
import type { Message } from "./message"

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

export type SnapshotAttachmentReference = {
  url: string
  projectID: string
  name: string
  mime: string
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

export function assertSupportedSnapshotSchemaVersion(schemaVersion: unknown): void {
  if (schemaVersion === undefined || schemaVersion === SESSION_SNAPSHOT_SCHEMA_VERSION) return
  throw new SessionSnapshotVersionError({
    receivedVersion: schemaVersion,
    supportedVersion: SESSION_SNAPSHOT_SCHEMA_VERSION,
    message: `Unsupported session snapshot schemaVersion: ${String(schemaVersion)} (supported: ${SESSION_SNAPSHOT_SCHEMA_VERSION})`,
  })
}

export function collectSnapshotAttachmentReferences(messages: readonly Message.WithParts[]): SnapshotAttachmentReference[] {
  const byUrl = new Map<string, SnapshotAttachmentReference>()
  const add = (candidate: { url?: string; mime?: string; filename?: string }) => {
    if (!candidate.url || !candidate.mime) return
    const located = AttachmentStore.nameFromUrl(candidate.url)
    if (!located || byUrl.has(candidate.url)) return
    byUrl.set(candidate.url, {
      url: candidate.url,
      projectID: located.projectID,
      name: located.name,
      mime: candidate.mime,
      ...(candidate.filename ? { filename: candidate.filename } : {}),
    })
  }
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "file") {
        add({ url: part.url, mime: part.mime, filename: part.filename })
        continue
      }
      if (part.type === "tool" && part.state.status === "completed" && part.state.attachments) {
        for (const attachment of part.state.attachments) {
          add({ url: attachment.url, mime: attachment.mime, filename: attachment.filename })
        }
      }
    }
  }
  return Array.from(byUrl.values())
}

function decodeSnapshotBase64(encoded: string): Buffer | undefined {
  const trimmed = encoded.trim()
  if (!trimmed) return Buffer.alloc(0)
  if (trimmed.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return undefined
  return Buffer.from(trimmed, "base64")
}

export async function materializeSnapshotAttachments(input: {
  projectID: string
  messages: readonly Message.WithParts[]
  attachments?: readonly SessionSnapshotAttachment[]
}): Promise<void> {
  const references = collectSnapshotAttachmentReferences(input.messages)
  if (references.length === 0) return

  const bundledByUrl = new Map<string, SessionSnapshotAttachment>()
  const invalidUrls: string[] = []
  for (const item of input.attachments ?? []) {
    const existing = bundledByUrl.get(item.url)
    if (existing) {
      if (
        existing.sha !== item.sha ||
        existing.size !== item.size ||
        existing.mime !== item.mime ||
        existing.base64 !== item.base64
      ) {
        invalidUrls.push(item.url)
      }
      continue
    }
    bundledByUrl.set(item.url, item)
  }

  const missingUrls: string[] = []
  const toRestore: Array<{
    reference: SnapshotAttachmentReference
    bundle: SessionSnapshotAttachment
    bytes: Buffer
  }> = []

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
      toRestore.push({ reference: ref, bundle: bundled, bytes })
      continue
    }
    const existing = await AttachmentStore.readVerifiedReference({
      projectID: input.projectID,
      url: ref.url,
    }).catch(() => undefined)
    if (!existing) missingUrls.push(ref.url)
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

  for (const { reference, bundle, bytes } of toRestore) {
    const restored = await AttachmentStore.restoreReference(
      input.projectID,
      {
        url: reference.url,
        mime: bundle.mime,
        filename: bundle.filename ?? reference.filename,
      },
      bytes,
    )
    if (!restored) {
      throw new SessionSnapshotAttachmentError({
        missingUrls: [],
        invalidUrls: [reference.url],
        message: `Session snapshot attachment could not be materialized into AttachmentStore: ${reference.url}`,
      })
    }
  }
}
